"""
Voice ID: Notch only answers YOUR voice.

How it works
  - A speaker-embedding model (WeSpeaker ResNet34, ONNX, ~26 MB, runs on this computer, free) turns a few seconds
    of speech into 256 numbers: a "voice fingerprint". The same person gives similar numbers every time,
    different people give different ones.
  - You enrol once: on the website (Voice ID tab) tick 5-10 of your own recordings (only you talking) and press
    "This is me". Their fingerprints are averaged into your voice profile (data/voiceid.json).
  - Every sentence Notch hears is fingerprinted (~50 ms, in parallel with speech-to-text) and compared with your
    profile (cosine similarity: about 0.6-0.8 for you, near 0-0.3 for other people). Below the threshold: not
    you -> no answer.
  - Long turns are also checked while they're still going: if the last couple of seconds clearly aren't you
    (someone else talking after "Hey Notch"), the turn is cut there instead of listening on and on.

Auto-learning (so it keeps up with your voice on noisy days, mornings, further away), with safeguards:
  - Only sentences of 2 s+ that Notch already accepted, and judged against your HAND-PICKED samples only
    (so the profile can't slowly drift towards someone else).
  - "best"   (very sure, 3 s+): used straight away, shown for you to check.          max 5 a day
  - "medium" (fairly sure):     NOT used until you press Keep on the Voice ID tab.   max 10 a day
  - Your hand-picked samples always count for 60% of the profile; learned ones 40% at most.
  - Each learned sample keeps its audio (data/voiceid_samples/) so you can listen before keeping it.

Settings (website -> Settings -> Voice ID): mode off / follow-ups / all, threshold, auto-learning levels.
"""

import json
import os
import re
import threading
import time
import wave

import numpy as np
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

import config
import recordings
from web_admin import _allowed

router = APIRouter()

MODEL_URL = "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx"
MODEL_PATH = os.path.join("models", "voxceleb_resnet34_LM.onnx")      # inside data/
PROFILE = "voiceid.json"                                                 # inside data/
SAMPLES = "voiceid_samples"                                              # inside data/: audio of learned samples
MIN_SECONDS = 1.0               # shorter clips are too short to judge reliably (they're let through)
AUTO_MAX = 40                   # learned samples kept in total (oldest go first)
PER_DAY = {"best": 5, "medium": 10}
MANUAL_WEIGHT = 0.6             # your hand-picked samples' share of the profile

_sess = None
_lock = threading.Lock()
_status = "not loaded"
_scores: dict = {}              # recording id -> score (for the website)
_embv: dict = {}                # recording id -> its fingerprint (to spot recordings already added as samples)
MANUAL_DIR = os.path.join(SAMPLES, "manual")   # audio of the samples you added by hand ("This is me")
SAME = 0.999                    # a recording whose fingerprint matches a stored sample this closely IS that sample
_plock = threading.Lock()       # profile file read-modify-write
_cache = {"mtime": None, "prof": None}


# ------------------------------------------------------------------ model
def _download():
    global _status
    import httpx
    os.makedirs("models", exist_ok=True)
    _status = "downloading the voice model (26 MB, once)..."
    print("voice id:", _status)
    tmp = MODEL_PATH + ".part"
    with httpx.stream("GET", MODEL_URL, follow_redirects=True, timeout=120) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_bytes():
                f.write(chunk)
    os.replace(tmp, MODEL_PATH)


def load() -> bool:
    """Load (and the first time download) the model. Safe to call often; returns True when ready."""
    global _sess, _status
    if _sess is not None:
        return True
    with _lock:
        if _sess is not None:
            return True
        try:
            if not os.path.exists(MODEL_PATH):
                _download()
            import onnxruntime as ort
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            _sess = ort.InferenceSession(MODEL_PATH, opts, providers=["CPUExecutionProvider"])
            import torch  # noqa: F401   (load it now, so the first sentence isn't slowed down)
            from torchaudio.compliance import kaldi  # noqa: F401
            _status = "ready"
            print("voice id: model ready")
            return True
        except Exception as e:
            _status = f"couldn't load the voice model: {e!r}"
            print("voice id:", _status)
            return False


def _fbank(pcm: np.ndarray, rate: int) -> np.ndarray:
    """80 log-mel features per 10 ms, Kaldi style (what the model was trained on), mean-normalised."""
    import torch
    from torchaudio.compliance import kaldi
    wav = torch.from_numpy(pcm.astype(np.float32)).unsqueeze(0)          # int16 scale, like Kaldi
    feats = kaldi.fbank(wav, num_mel_bins=80, frame_length=25, frame_shift=10, dither=0.0,
                        sample_frequency=rate, window_type="hamming", use_energy=False)
    feats = feats - feats.mean(dim=0, keepdim=True)
    return feats.numpy()


def embed(pcm_bytes: bytes, rate: int = 16000) -> np.ndarray | None:
    """Voice fingerprint of a clip (unit length), or None if it's too short / the model isn't there."""
    x = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32)
    if len(x) < rate * MIN_SECONDS or not load():
        return None
    x = x - x.mean()
    feats = _fbank(x, rate)[None, :, :]
    inp = _sess.get_inputs()[0].name
    out = _sess.run(None, {inp: feats})[0][0].astype(np.float64)
    n = np.linalg.norm(out)
    return out / n if n else None


# ------------------------------------------------------------------ your profile
def _profile() -> dict:
    try:
        mt = os.path.getmtime(PROFILE)
        if _cache["mtime"] == mt and _cache["prof"] is not None:
            return _cache["prof"]
        with open(PROFILE, encoding="utf-8") as f:
            prof = json.load(f)
        _cache.update(mtime=mt, prof=prof)
        return prof
    except (OSError, ValueError):
        return {"embeddings": [], "auto": []}


def _save(prof: dict):
    prof["updated"] = time.strftime("%Y-%m-%d %H:%M")
    tmp = PROFILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(prof, f)
    os.replace(tmp, PROFILE)
    _cache.update(mtime=None, prof=None)
    _scores.clear()


def _unit(m):
    n = np.linalg.norm(m)
    return m / n if n else None


def _manual_mean(prof=None):
    e = (prof or _profile()).get("embeddings", [])
    return _unit(np.mean(np.array(e), axis=0)) if e else None


def enrolled() -> int:
    return len(_profile().get("embeddings", []))


def _mean() -> np.ndarray | None:
    prof = _profile()
    man = _manual_mean(prof)
    if man is None:
        return None
    kept = [a["emb"] for a in prof.get("auto", []) if a.get("status") == "kept"]
    if not kept:
        return man
    auto = _unit(np.mean(np.array(kept), axis=0))
    return _unit(MANUAL_WEIGHT * man + (1 - MANUAL_WEIGHT) * auto)


def score(pcm_bytes: bytes, rate: int = 16000) -> float | None:
    """How much this sounds like you: about 0.6-0.8 = you, 0-0.3 = someone else. None = can't tell."""
    m = _mean()
    if m is None:
        return None
    v = embed(pcm_bytes, rate)
    return None if v is None else float(np.dot(v, m))


# ------------------------------------------------------------------ auto-learning
def _drop_audio(sid: str):
    try:
        os.remove(os.path.join(SAMPLES, sid + ".wav"))
    except OSError:
        pass


def learn(pcm_bytes: bytes, text: str = "", rate: int = 16000):
    """Called for sentences Notch accepted as yours. Maybe keep it as a new sample (see the top of this file)."""
    if not config.VOICE_ID_AUTO:
        return
    secs = len(pcm_bytes) / 2 / rate
    if secs < 2.0:
        return
    man = _manual_mean()
    if man is None:
        return
    v = embed(pcm_bytes, rate)
    if v is None:
        return
    s = float(np.dot(v, man))              # against your hand-picked samples only: no drift
    if s >= config.VOICE_ID_AUTO_BEST and secs >= 3.0:
        tier = "best"
    elif s >= config.VOICE_ID_AUTO_MEDIUM:
        tier = "medium"
    else:
        return
    with _plock:
        prof = json.loads(json.dumps(_profile()))
        auto = prof.setdefault("auto", [])
        today = time.strftime("%Y-%m-%d")
        if sum(1 for a in auto if a["day"] == today and a["tier"] == tier) >= PER_DAY[tier]:
            return
        sid = time.strftime("%Y%m%d-%H%M%S")
        if any(a["id"] == sid for a in auto):
            return
        os.makedirs(SAMPLES, exist_ok=True)
        with wave.open(os.path.join(SAMPLES, sid + ".wav"), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(rate)
            w.writeframes(pcm_bytes)
        auto.append({"id": sid, "day": today, "time": time.strftime("%H:%M"), "tier": tier, "score": round(s, 3),
                     "secs": round(secs, 1), "text": (text or "")[:140],
                     "status": "kept" if tier == "best" else "pending", "reviewed": False,
                     "emb": [round(float(x), 6) for x in v]})
        while len(auto) > AUTO_MAX:                      # oldest first, checked ones before unchecked ones
            old = next((a for a in auto if a.get("reviewed")), auto[0])
            auto.remove(old)
            _drop_audio(old["id"])
        _save(prof)
    print(f"voice id: learned a {tier} sample ({s:.2f}, {secs:.1f}s){'' if tier == 'best' else ' - waiting for you to check it'}")


def active(follow_up: bool) -> bool:
    mode = (config.VOICE_ID or "off").lower()
    return enrolled() > 0 and (mode == "all" or (mode == "followups" and follow_up))


SHORT_EASE = 0.2   # a 1 s clip needs this much less similarity than a 3 s one (scaled in between)


def threshold_for(secs: float | None) -> float:
    """The bar for a clip this long. Your voice scores ~0.6-0.8 on 2-6 s sentences but only ~0.3-0.45 on 1-1.5 s
    ones ("How are you doing?"), while other people stay ~0-0.3: so short clips get a lower bar, down to
    VOICE_ID_THRESHOLD - 0.2 at 1 s. 3 s and longer: VOICE_ID_THRESHOLD as set."""
    t = config.VOICE_ID_THRESHOLD
    if secs is None or secs >= 3.0:
        return t
    return t - SHORT_EASE * (3.0 - max(1.0, secs)) / 2.0


def is_you(s: float | None, secs: float | None = None) -> bool:
    return s is None or s >= threshold_for(secs)


# ------------------------------------------------------------------ website: Voice ID tab
def _recording_pcm(rid: str) -> bytes | None:
    import wave
    p = recordings.path(rid, "raw")
    if not p:
        return None
    with wave.open(p) as w:
        return w.readframes(w.getnframes())


@router.get("/api/voiceid/state")
async def state(request: Request):
    import asyncio
    _allowed(request)
    items = list(reversed(recordings.load()))
    if enrolled():
        def fill():
            m = _mean()
            for it in items:
                rid = it["id"]
                if rid not in _embv:
                    pcm = _recording_pcm(rid)
                    _embv[rid] = embed(pcm) if pcm else None
                if rid not in _scores:
                    v = _embv.get(rid)
                    _scores[rid] = None if v is None or m is None else float(np.dot(v, m))
            _mark_samples(items)
        await asyncio.to_thread(fill)
    for it in items:
        it["score"] = _scores.get(it["id"])
        it.setdefault("sample", False)
    auto = [{k: v for k, v in a.items() if k != "emb"} for a in reversed(_profile().get("auto", []))]
    meta = _manual_meta(json.loads(json.dumps(_profile())))
    manual = [{"key": m.get("id") or f"#{i}", "index": i, **m} for i, m in enumerate(meta)][::-1]
    return {"status": _status, "enrolled": enrolled(), "mode": config.VOICE_ID,
            "threshold": config.VOICE_ID_THRESHOLD, "items": items, "auto": auto, "manual": manual,
            "auto_on": config.VOICE_ID_AUTO, "best": config.VOICE_ID_AUTO_BEST, "medium": config.VOICE_ID_AUTO_MEDIUM}


@router.post("/api/voiceid/enroll")
async def enroll(request: Request):
    """'These recordings are me': add their fingerprints to your profile."""
    import asyncio
    _allowed(request)
    rids = (await request.json()).get("rids", [])

    def work():
        with _plock:
            return _enroll(rids)
    added, skipped = await asyncio.to_thread(work)
    return {"ok": added > 0, "added": added, "skipped": skipped, "enrolled": enrolled(), "status": _status}


def _manual_meta(prof: dict) -> list:
    """One entry per hand-added sample, in the same order as prof["embeddings"]. Samples added before this was kept
    have an empty entry until their recording is recognised (see state())."""
    emb, meta = prof.setdefault("embeddings", []), prof.setdefault("manual", [])
    if len(meta) < len(emb):
        meta[:0] = [{} for _ in range(len(emb) - len(meta))]
    del meta[:len(meta) - len(emb)]
    return meta


def _keep_manual(rid: str, it: dict | None) -> dict:
    """Copy a recording's audio next to the samples (recordings only keep the last 30) and describe it."""
    import shutil
    src = recordings.path(rid, "raw")
    has = False
    if src:
        try:
            os.makedirs(MANUAL_DIR, exist_ok=True)
            shutil.copyfile(src, os.path.join(MANUAL_DIR, rid + ".wav"))
            has = True
        except OSError:
            pass
    it = it or {}
    return {"id": rid, "text": it.get("text", ""), "date": it.get("date", ""), "time": it.get("time", ""),
            "secs": it.get("seconds"), "audio": has}


def _enroll(rids):
        prof = json.loads(json.dumps(_profile()))
        meta = _manual_meta(prof)
        index = {it["id"]: it for it in recordings.load()}
        added, skipped = 0, 0
        for rid in rids:
            rid = str(rid)
            pcm = _recording_pcm(rid)
            v = embed(pcm) if pcm else None
            if v is None:
                skipped += 1
                continue
            if any(m.get("id") == rid for m in meta):          # already one of your samples
                skipped += 1
                continue
            prof["embeddings"].append([round(float(a), 6) for a in v])
            meta.append(_keep_manual(rid, index.get(rid)))
            _embv[rid] = v
            added += 1
        prof["embeddings"], prof["manual"] = prof["embeddings"][-60:], meta[-60:]
        _save(prof)
        _scores.clear()                                         # the profile changed: score again
        return added, skipped


@router.post("/api/voiceid/clear")
async def clear(request: Request):
    _allowed(request)
    with _plock:
        for a in _profile().get("auto", []):
            _drop_audio(a["id"])
        _save({"embeddings": [], "auto": []})
    return {"ok": True}


@router.post("/api/voiceid/review")
async def review(request: Request):
    """Your end-of-day check of learned samples. action: keep | remove. ids: list, or "all" (keep all unchecked)."""
    _allowed(request)
    body = await request.json()
    action, ids = body.get("action"), body.get("ids", [])
    if action not in ("keep", "remove"):
        raise HTTPException(400, "action must be keep or remove")
    with _plock:
        prof = json.loads(json.dumps(_profile()))
        auto, n = prof.get("auto", []), 0
        for a in list(auto):
            if ids == "all" and not a.get("reviewed") or a["id"] in (ids if isinstance(ids, list) else []):
                n += 1
                if action == "keep":
                    a["status"], a["reviewed"] = "kept", True
                else:
                    auto.remove(a)
                    _drop_audio(a["id"])
        _save(prof)
    return {"ok": True, "changed": n}


def _mark_samples(items: list):
    """Which of the last 30 recordings are already your samples: their fingerprint equals a stored one. An old sample
    whose recording is still here gets its description and audio filled in (once)."""
    with _plock:
        prof = json.loads(json.dumps(_profile()))
        emb = np.array(prof.get("embeddings", []), dtype=np.float64)
        if not len(emb):
            return
        meta = _manual_meta(prof)
        changed = False
        for it in items:
            v = _embv.get(it["id"])
            if v is None:
                continue
            sims = emb @ v
            i = int(np.argmax(sims))
            if sims[i] >= SAME:
                it["sample"] = True
                if not meta[i].get("id"):
                    meta[i] = _keep_manual(it["id"], it)
                    changed = True
        if changed:
            _save(prof)


@router.get("/api/voiceid/manual/{rid}.wav")
async def manual_audio(rid: str, request: Request):
    _allowed(request)
    p = os.path.join(MANUAL_DIR, rid + ".wav")
    if not re.fullmatch(r"\d{8}-\d{6}-\d{3}", rid) or not os.path.exists(p):
        raise HTTPException(404, "No audio kept for this sample.")
    return FileResponse(p, media_type="audio/wav")


@router.post("/api/voiceid/manual/remove")
async def manual_remove(request: Request):
    """Take hand-added samples out of your voice profile. keys: a sample's recording id, or "#<index>" for an old one
    without a known recording. Their audio is moved to voiceid_samples/manual/removed (not deleted)."""
    _allowed(request)
    keys = {str(k) for k in (await request.json()).get("keys", [])}
    with _plock:
        prof = json.loads(json.dumps(_profile()))
        meta = _manual_meta(prof)
        drop = {i for i, m in enumerate(meta) if (m.get("id") or f"#{i}") in keys}
        for i in drop:
            rid = meta[i].get("id")
            if rid and meta[i].get("audio"):
                try:
                    os.makedirs(os.path.join(MANUAL_DIR, "removed"), exist_ok=True)
                    os.replace(os.path.join(MANUAL_DIR, rid + ".wav"), os.path.join(MANUAL_DIR, "removed", rid + ".wav"))
                except OSError:
                    pass
        prof["embeddings"] = [e for i, e in enumerate(prof["embeddings"]) if i not in drop]
        prof["manual"] = [m for i, m in enumerate(meta) if i not in drop]
        _save(prof)
        _scores.clear()
    return {"ok": True, "removed": len(drop), "enrolled": enrolled()}


@router.get("/api/voiceid/sample/{sid}.wav")
async def sample(sid: str, request: Request):
    _allowed(request)
    p = os.path.join(SAMPLES, sid + ".wav")
    if not re.fullmatch(r"[0-9-]{15}", sid) or not os.path.exists(p):
        raise HTTPException(404, "sample not found")
    return FileResponse(p, media_type="audio/wav")
