"""
Wake-word test page (website, "Wake" tab): what the chip heard, how sure it was, how loud, and what the
server then decided. Live scores stream from the chip only while the page asks for them.
"""

import time
from collections import deque

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

import wakeword_samples
from web_admin import _allowed

router = APIRouter()

events: deque = deque(maxlen=40)     # one per "Hey Notch" the chip detected
scores: deque = deque(maxlen=240)    # live scores (4 a second, ~1 min)
device_ws = None                     # the chip's connection (set by server.py)
matcher = None                       # server.wake_match (set by server.py)
streaming = False


def device_event(ev: dict):
    """The chip says it heard the wake word (and whether it acted on it)."""
    events.append({"t": time.strftime("%H:%M:%S"), "ts": time.time(), "score": ev.get("score"), "db": ev.get("db"),
                   "min_db": ev.get("min_db"), "device": ev.get("result", "ok"), "heard": None, "verdict": None,
                   "rid": None})


def device_score(ev: dict):
    scores.append({"ts": time.time(), "score": ev.get("score", 0), "db": ev.get("db", -90), "th": ev.get("th"),
                   "listening": ev.get("listening", True)})


def _latest():
    """The wake this turn belongs to: the newest one the chip acted on, in the last 30 s."""
    for e in reversed(events):
        if e["device"] == "ok" and time.time() - e["ts"] < 30:
            return e
    return None


def note(heard=None, verdict=None, rid=None, only_if_empty=False):
    e = _latest()
    if e is None:
        return
    if heard is not None and (e["heard"] is None or not only_if_empty):
        e["heard"] = heard
    if rid and not e["rid"]:
        e["rid"] = rid
    if verdict and (e["verdict"] is None or not only_if_empty):
        e["verdict"] = verdict


@router.get("/api/wake/state")
async def state(request: Request, since: float = 0):
    _allowed(request)
    return {"connected": device_ws is not None, "streaming": streaming,
            "events": list(events)[::-1], "scores": [s for s in scores if s["ts"] > since]}


@router.post("/api/wake/stream")
async def stream(request: Request):
    """Turn the chip's live score stream on/off (it only sends while this page is open)."""
    global streaming
    _allowed(request)
    on = bool((await request.json()).get("on"))
    if device_ws is None:
        return {"ok": False, "error": "Notch isn't connected"}
    try:
        await device_ws.send_json({"type": "wake_debug", "on": on})
    except Exception as e:
        return {"ok": False, "error": repr(e)}
    streaming = on
    return {"ok": True, "streaming": on}


@router.post("/api/wake/check")
async def check(request: Request):
    """Would this transcript count as "Hey Notch"? (the server's word check)"""
    _allowed(request)
    text = str((await request.json()).get("text", ""))
    found, rest = matcher(text) if matcher else (False, text)
    return {"found": found, "rest": rest}


# ---------------- review: false wakes saved automatically, before they count as noise ----------------

@router.get("/api/wake/review")
async def review_list(request: Request):
    _allowed(request)
    return {"items": wakeword_samples.review_items()}


@router.get("/api/wake/review/{name}.wav")
async def review_audio(name: str, request: Request):
    _allowed(request)
    p = wakeword_samples.review_path(name)
    if not p:
        raise HTTPException(404, "That clip isn't in review.")
    with open(p, "rb") as f:
        return Response(f.read(), media_type="audio/wav", headers={"Cache-Control": "no-store"})


@router.post("/api/wake/review/{name}")
async def review_sort(name: str, request: Request):
    """{"to": "noise" | "positive" | "remove"}: noise -> negative/, positive -> positive/, remove -> review/removed/."""
    _allowed(request)
    to = str((await request.json()).get("to", ""))
    if to not in wakeword_samples.REVIEW_TO:
        return {"ok": False, "error": "to must be noise, positive or remove"}
    try:
        dest = wakeword_samples.review_move(name, to)
    except FileNotFoundError:
        return {"ok": False, "error": "That clip isn't in review any more."}
    return {"ok": True, "to": to, "path": dest, "left": len(wakeword_samples.review_items())}
