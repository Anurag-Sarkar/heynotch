"""
Keeps the last few things you said (default 10): what the mic sent, what speech-to-text got after
clean-up, and the text it heard. In data/recordings/, listed on the website's Recordings tab.
"""

import json
import os
import time
import wave

import config

DIR = "recordings"                 # inside data/
INDEX = os.path.join(DIR, "index.json")


def _wav(path: str, pcm: bytes, rate: int):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)


def load() -> list:
    try:
        with open(INDEX, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def save(raw: bytes, clean: bytes, text: str, rate: int = 16000, note: str = "") -> str:
    """Store one utterance; drops the oldest beyond KEEP_RECORDINGS. Returns its id."""
    os.makedirs(DIR, exist_ok=True)
    rid = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    _wav(os.path.join(DIR, f"{rid}_raw.wav"), raw, rate)
    _wav(os.path.join(DIR, f"{rid}_clean.wav"), clean, rate)
    items = load()
    items.append({"id": rid, "time": time.strftime("%H:%M:%S"), "date": time.strftime("%Y-%m-%d"),
                  "seconds": round(len(raw) / (2 * rate), 1), "text": text, "note": note})
    keep = max(1, int(getattr(config, "KEEP_RECORDINGS", 10)))
    for old in items[:-keep]:
        for kind in ("raw", "clean"):
            try:
                os.remove(os.path.join(DIR, f"{old['id']}_{kind}.wav"))
            except OSError:
                pass
    items = items[-keep:]
    with open(INDEX, "w", encoding="utf-8") as f:
        json.dump(items, f, indent=1, ensure_ascii=False)
    return rid


def update_text(rid: str, text: str):
    items = load()
    for it in items:
        if it["id"] == rid:
            it["text"] = text
    with open(INDEX, "w", encoding="utf-8") as f:
        json.dump(items, f, indent=1, ensure_ascii=False)


def path(rid: str, kind: str) -> str | None:
    if kind not in ("raw", "clean") or not rid.replace("-", "").isdigit():
        return None
    p = os.path.join(DIR, f"{rid}_{kind}.wav")
    return p if os.path.exists(p) else None
