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
