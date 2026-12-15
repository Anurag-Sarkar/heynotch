"""
Audio lab (website, "Lab" tab): take one of your saved recordings, change the clean-up settings, and hear /
measure / transcribe the result straight away. "Apply to Notch" saves the settings you liked.
"""

import base64
import time

from fastapi import APIRouter, Request

import audio_dsp
import config
import denoise
import recordings
import settings
import stt
from web_admin import _allowed

router = APIRouter()

# lab knob -> (settings.py key, config attribute)
KNOBS = {"hpf": ("hpf_hz", "HPF_HZ"), "lpf": ("lpf_hz", "LPF_HZ"), "gate": ("gate", "GATE"),
         "noise": ("noise_suppress", "NOISE_SUPPRESS"), "keep": ("noise_keep", "NOISE_KEEP"),
         "dereverb": ("dereverb", "DEREVERB"), "clarity": ("clarity_db", "CLARITY_DB"),
         "level": ("level_target_db", "LEVEL_TARGET_DB")}


def _load(rid: str) -> bytes | None:
    import wave
    p = recordings.path(rid, "raw")
    if not p:
        return None
    with wave.open(p) as w:
        return w.readframes(w.getnframes())


def _run(raw: bytes, p: dict) -> tuple[bytes, dict]:
    t = {}
    t0 = time.perf_counter()
    x = audio_dsp.process(raw, config.SAMPLE_RATE, float(p.get("hpf", 0)), float(p.get("lpf", 0)), float(p.get("gate", 0)))
    t["filters"] = round((time.perf_counter() - t0) * 1000)
    t1 = time.perf_counter()
    y = denoise.clean(x, config.SAMPLE_RATE, {"NOISE_SUPPRESS": p.get("noise", "off"), "NOISE_KEEP": float(p.get("keep", 0.1)),
                                               "DEREVERB": p.get("dereverb", "off"), "CLARITY_DB": float(p.get("clarity", 0)),
                                               "LEVEL_TARGET_DB": float(p.get("level", config.LEVEL_TARGET_DB))})
    t["cleanup"] = round((time.perf_counter() - t1) * 1000)
    return y, t


def _measure(pcm: bytes) -> dict:
    import numpy as np
    a = np.frombuffer(pcm, dtype=np.int16).astype(float)
    fs = config.SAMPLE_RATE
    win = fs // 50                                                   # 20 ms blocks
    n = max(1, len(a) // win)
    rms = np.sqrt(np.mean(a[:n * win].reshape(n, win) ** 2, axis=1)) + 1e-9
    db = 20 * np.log10(rms / 32768)
    s = np.sort(db)
    floor, loud = float(s[len(s) // 10]), float(s[int(len(s) * 0.95)])
    spec = np.abs(np.fft.rfft(a)) ** 2
    fr = np.fft.rfftfreq(len(a), 1 / fs)
    band = lambda lo, hi: 10 * np.log10(spec[(fr >= lo) & (fr < hi)].sum() + 1)
    return {"noise_db": round(floor, 1), "voice_db": round(loud, 1), "gap_db": round(loud - floor, 1),
            "highs_db": round(float(band(1000, 3000) - band(300, 1000)), 1),
            "peak_db": round(float(20 * np.log10((np.max(np.abs(a)) + 1) / 32768)), 1),
            "clipped": int(np.sum(np.abs(a) >= 32700)),
            "envelope": [round(max(-80.0, float(v)), 1) for v in db]}


def _wav64(pcm: bytes) -> str:
    return base64.b64encode(audio_dsp.pcm_to_wav(pcm, config.SAMPLE_RATE)).decode()


@router.get("/api/lab/defaults")
async def defaults(request: Request):
    _allowed(request)
    return {k: getattr(config, attr) for k, (_, attr) in KNOBS.items()}


@router.post("/api/lab/process")
async def process(request: Request):
    _allowed(request)
    body = await request.json()
    raw = _load(str(body.get("rid", "")))
    if raw is None:
        return {"ok": False, "error": "recording not found"}
    out, timing = _run(raw, body.get("params", {}))
    return {"ok": True, "raw": _measure(raw), "out": _measure(out), "timing": timing,
            "raw_wav": _wav64(raw), "out_wav": _wav64(out)}


@router.post("/api/lab/transcribe")
async def transcribe(request: Request):
    """Speech-to-text on the raw and the processed version, so you can see which one it understands better."""
    _allowed(request)
    body = await request.json()
    raw = _load(str(body.get("rid", "")))
    if raw is None:
        return {"ok": False, "error": "recording not found"}
    out, _ = _run(raw, body.get("params", {}))
    engine = stt.get(body.get("provider") or config.STT_PROVIDER)
    res = {}
    for name, pcm in (("raw", raw), ("out", out)):
        t0 = time.perf_counter()
        try:
            text = await engine.transcribe(audio_dsp.pcm_to_wav(pcm, config.SAMPLE_RATE),
                                           body.get("mode") or config.STT_MODE, config.LANGUAGE)
        except Exception as e:
            text = f"(error: {e})"
        res[name] = {"text": text, "ms": round((time.perf_counter() - t0) * 1000)}
    return {"ok": True, **res}


@router.post("/api/lab/apply")
async def apply(request: Request):
    """Save the lab knobs as Notch's real settings."""
    _allowed(request)
    p = (await request.json()).get("params", {})
    changes = {KNOBS[k][0]: v for k, v in p.items() if k in KNOBS}
    try:
        done = settings.update(changes)
    except (ValueError, TypeError) as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "saved": done}


# ---------------- speech-to-text lab (admin page, "Speech lab"): a saved recording through Soniox ----------------

def _stt_source(kind: str, sid: str) -> str | None:
    import os
    if kind == "rec":
        return recordings.path(sid, "raw")
    if kind == "meeting":
        name = os.path.basename(sid)
        p = os.path.join(config.MEETINGS_DIR, name)
        return p if name.lower().endswith(".wav") and os.path.exists(p) else None
    return None


@router.get("/api/lab/stt/sources")
async def stt_sources(request: Request):
    _allowed(request)
    import glob
    import os
    import wave
    out = []
    for r in reversed(recordings.load()[-30:]):
        if recordings.path(r["id"], "raw"):
            out.append({"kind": "rec", "id": r["id"], "seconds": r.get("seconds"),
                        "label": f"{r.get('date', '')} {r.get('time', '')} · {r.get('seconds', '?')} s · {(r.get('text') or '')[:70]}"})
    for p in sorted(glob.glob(os.path.join(config.MEETINGS_DIR, "*.wav")), reverse=True)[:20]:
        try:
            with wave.open(p) as w:
                secs = w.getnframes() / w.getframerate()
        except Exception:
            continue
        out.append({"kind": "meeting", "id": os.path.basename(p), "seconds": round(secs, 1),
                    "label": f"Meeting {os.path.basename(p)[8:-4]} · {secs / 60:.1f} min"})
    return {"sources": out}


async def soniox_live(pcm: bytes) -> dict:
    """Feed audio through the live socket exactly as a chat does (32 ms at a time, in real time)."""
    import asyncio
    import stt_stream
    from stt import soniox
    s = stt_stream.LiveStream()
    g = stt_stream.Segmenter(s, config.SPEAKER_FILTER, config.STT_OTHERS_END_MS)
    await s.open()
    if s.failed:
        return {"ok": False, "error": s.failed}
    sents = []

    def take():
        for x in g.poll():
            sents.append({"text": x.text, "start": x.t0 / 1000, "end": x.t1 / 1000, "why": x.reason,
                          "ready_ms": round((x.ready_at - s.wall_at(x.t1)) * 1000), "dropped": x.dropped,
                          "ambiguous": x.ambiguous, "labels": x.labels})
    t0 = time.perf_counter()
    try:
        for i in range(0, len(pcm), 1024):
            s.feed(pcm[i:i + 1024])
            take()
            await asyncio.sleep(max(0.0, t0 + (i + 1024) / 32000 - time.perf_counter()))
        quiet = bytes(1024)                                    # then silence, as a robot would send
        for _ in range(int((config.STT_END_DELAY_MS + 1500) / 32)):
            s.feed(quiet)
            take()
            await asyncio.sleep(0.032)
        take()
    finally:
        await s.close()
    return {"ok": not s.failed, "error": s.failed, "sentences": sents, "connect_ms": s.connect_ms,
            "turns": [t.__dict__ for t in soniox.turns_of(s.final)], "text": soniox.text_of(s.final)}


@router.post("/api/lab/stt/try")
async def stt_try(request: Request):
    _allowed(request)
    import asyncio
    import wave
    body = await request.json()
    p = _stt_source(str(body.get("kind", "")), str(body.get("id", "")))
    if not p:
        return {"ok": False, "error": "recording not found"}
    how = "file" if body.get("how") == "file" else "live"
    with wave.open(p) as w:
        rate, secs = w.getframerate(), w.getnframes() / w.getframerate()
        pcm = w.readframes(w.getnframes()) if how == "live" else b""
    t0 = time.perf_counter()
    try:
        if how == "live":
            if rate != config.SAMPLE_RATE or secs > 180:
                return {"ok": False, "error": "Live works on recordings up to 3 minutes at 16 kHz: use File for this one."}
            res = await soniox_live(pcm)
        else:
            tr = await asyncio.to_thread(stt.get("soniox").transcribe_meeting, p, config.MEETING_SPEAKERS,
                                         config.STT_MODE, config.LANGUAGE)
            res = {"ok": True, "text": tr.text, "turns": [t.__dict__ for t in tr.turns]}
    except Exception as e:
        return {"ok": False, "error": f"{e}"[:300]}
    res.update(how=how, seconds=round(secs, 1), ms=round((time.perf_counter() - t0) * 1000),
               cost=round(secs / 3600 * (0.12 if how == "live" else 0.10), 5))
    return res


@router.get("/api/lab/stt/meeting/{name}")
async def stt_meeting_audio(name: str, request: Request):
    _allowed(request)
    from fastapi import HTTPException
    from fastapi.responses import FileResponse
    p = _stt_source("meeting", name)
    if not p:
        raise HTTPException(404, "Recording not found.")
    return FileResponse(p, media_type="audio/wav")
