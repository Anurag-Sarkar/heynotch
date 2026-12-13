"""Your conversations with Notch, read from data/activity.log: what you said (out loud to the robot, typed on a
computer, or on the phone) and what Notch answered. A new conversation starts after 30 minutes of quiet. Each one
gets a short title from Haiku once it's over (kept in data/conversation_titles.json, so it's made only once).
"""
import asyncio
import json
import re
import time
from datetime import datetime

import activity
import config

GAP_S = 30 * 60
TITLES = "conversation_titles.json"     # inside data/
LINE = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})  (\S+)\s+(.*)$")
listeners: list = []                    # fn() when titles were added
_titles = None
_making = False


def _load_titles() -> dict:
    global _titles
    if _titles is None:
        try:
            with open(TITLES, encoding="utf-8") as f:
                _titles = json.load(f)
        except (OSError, ValueError):
            _titles = {}
    return _titles


def _entries(max_bytes: int = 4_000_000) -> list:
    """(epoch, kind, text) from the end of the activity log; lines without a time stamp continue the one before."""
    try:
        with open(activity.FILE, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            raw = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    out = []
    for line in raw.splitlines():
        m = LINE.match(line)
        if m:
            try:
                t = datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").timestamp()
            except ValueError:
                continue
            out.append([t, m.group(2), m.group(3)])
        elif out and line.strip():
            out[-1][2] += "\n" + line
    return out


def _source(label: str) -> str:
    """Typed where? computer / phone / web, from the paired devices list."""
    try:
        import desktop_bridge
        for d in desktop_bridge._devices():
            if d.get("name") == label:
                return {"phone": "phone", "web": "web", "desktop": "computer"}.get(d.get("kind"), "phone")
        for c in desktop_bridge._clients.values():
            if c.label == label:
                return "computer" if c.kind == "desktop" else ("web" if c.kind == "web" else "phone")
    except Exception:
        pass
    return "computer"


_WAKE = re.compile(r"^\s*(hey|hi|okay|ok)[ ,]+notch[,.!?]*\s*", re.I)
_AUDIO = re.compile(r"\s{2,}\(\d+(\.\d+)?s of audio.*\)\s*$", re.S)
_THINK = re.compile(r"\s{2,}\(thinking .*$", re.S)
_EMO = re.compile(r"^\[[a-z]+\]\s*", re.I)
_DIRECTION = re.compile(r"\[[a-z][a-z ]{0,40}\]\s*")


def _step(text: str) -> str:
    name = text.split()[0] if text.split() else ""
    name = name.split("__", 1)[-1]
    return name.replace("_", " ").strip().capitalize()


def messages() -> list:
    out = []
    for t, kind, text in _entries():
        if kind == "heard":
            src, label = "voice", ""
            m = re.match(r"\(typed on (.+?)\) (.*)", text, re.S)
            if m:
                label, text = m.group(1), m.group(2)
                src = _source(label)
            text = _WAKE.sub("", _AUDIO.sub("", text)).strip()
            if text:
                out.append({"t": t, "role": "user", "text": text, "source": src, **({"device": label} if label else {})})
        elif kind == "notch":
            if text.startswith("(on its own)"):
                continue                               # announcements are alerts, not chat
            text = re.sub(r"^\(timer set directly\)\s*", "", text)
            text = _DIRECTION.sub("", _EMO.sub("", _THINK.sub("", text))).strip()
            if text:
                out.append({"t": t, "role": "assistant", "text": text})
        elif kind == "ignored":                        # that wasn't for Notch: drop it
            if out and out[-1]["role"] == "user":
                out.pop()
        elif kind == "tool" and "held for your OK" not in text:
            out.append({"t": t, "role": "step", "text": _step(text)})
    return out


def _group(msgs: list) -> list:
    convs, cur = [], None
    for m in msgs:
        if cur is None or m["t"] - cur["end"] > GAP_S:
            cur = {"id": str(int(m["t"])), "start": m["t"], "end": m["t"], "messages": []}
            convs.append(cur)
        cur["messages"].append(m)
        cur["end"] = m["t"]
    for c in convs:                                    # steps before anything was said belong to nobody
        c["messages"] = [m for m in c["messages"] if m["role"] != "step" or any(x["role"] == "user" for x in c["messages"])]
    return [c for c in convs if any(m["role"] == "user" for m in c["messages"])]


def _summary(c: dict) -> dict:
    users = [m for m in c["messages"] if m["role"] == "user"]
    replies = [m for m in c["messages"] if m["role"] == "assistant"]
    return {"id": c["id"], "start": c["start"], "end": c["end"], "title": _load_titles().get(c["id"]),
            "preview": (users[0]["text"] if users else "")[:120], "last": (replies[-1]["text"] if replies else "")[:140],
            "count": len(users), "sources": sorted({m.get("source", "voice") for m in users}),
            "open": time.time() - c["end"] < GAP_S}


def listing(limit: int = 60) -> list:
    """Newest first."""
    convs = _group(messages())[-max(1, min(int(limit or 60), 300)):]
    _ensure_titles(convs)
    return [_summary(c) for c in reversed(convs)]


def get(cid: str) -> dict | None:
    for c in _group(messages()):
        if c["id"] == str(cid):
            return {**_summary(c), "messages": c["messages"]}
    return None


def _ensure_titles(convs: list):
    """Titles for conversations that are over (5 minutes quiet) and don't have one yet, in the background."""
    global _making
    if _making or not config.USE_HAIKU:
        return
    todo = [c for c in convs if c["id"] not in _load_titles() and time.time() - c["end"] > 300][-12:]
    if not todo:
        return
    _making = True
    try:
        asyncio.get_running_loop().create_task(_make_titles(todo))
    except RuntimeError:
        _making = False


async def _make_titles(todo: list):
    global _making
    import brain
    sem = asyncio.Semaphore(3)

    async def one(c):
        lines = [f"{'Anurag' if m['role'] == 'user' else 'Notch'}: {m['text'][:200]}"
                 for m in c["messages"] if m["role"] in ("user", "assistant")][:14]
        ask = ("Write a short title, 3 to 6 words, for this conversation between Anurag and his desk robot Notch. "
               "Say what it was about (e.g. 'Resizing photos for the listing'). No quotes, no full stop.\n\n"
               + "\n".join(lines))
        async with sem:
            try:
                msg = await asyncio.wait_for(brain.claude.messages.create(
                    model=config.HAIKU_MODEL, max_tokens=30, messages=[{"role": "user", "content": ask}],
                    extra_body={"output_config": {"effort": "low"}}), 20)
                activity.track_background(getattr(msg, "usage", None), "conversation title")
                title = "".join(b.text for b in msg.content if b.type == "text").strip().strip('"').rstrip(".")
                if title:
                    _load_titles()[c["id"]] = title[:80]
            except Exception as e:
                print("conversation title:", repr(e))

    try:
        await asyncio.gather(*(one(c) for c in todo))
        with open(TITLES, "w", encoding="utf-8") as f:
            json.dump(_load_titles(), f, ensure_ascii=False, indent=1)
        for fn in list(listeners):
            try:
                fn()
            except Exception:
                pass
    finally:
        _making = False


# ---------------- search inside messages, pins, delete ----------------

def search(q: str, limit: int = 30) -> list:
    """Messages containing q (newest first), with the conversation they're in."""
    q = " ".join(str(q or "").split()).lower()
    if len(q) < 2:
        return []
    out = []
    for c in reversed(_group(messages())):
        for m in reversed(c["messages"]):
            if m["role"] not in ("user", "assistant"):
                continue
            i = m["text"].lower().find(q)
            if i < 0:
                continue
            start = max(0, i - 50)
            snippet = ("…" if start else "") + m["text"][start:i + len(q) + 90] + ("…" if i + len(q) + 90 < len(m["text"]) else "")
            out.append({"id": c["id"], "title": _load_titles().get(c["id"]) or (next((x["text"] for x in c["messages"] if x["role"] == "user"), "")[:80]),
                        "t": m["t"], "role": m["role"], "snippet": snippet})
            if len(out) >= limit:
                return out
    return out


PINS = "pins.json"                      # inside data/


def _pins() -> list:
    try:
        with open(PINS, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _save_pins(items: list):
    with open(PINS, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, indent=1)


def pins() -> list:
    titles = _load_titles()
    return [{**p, "title": titles.get(p.get("conversation")) or p.get("title")} for p in reversed(_pins())]


def pin(conversation: str, t: float, text: str) -> dict:
    items = _pins()
    p = {"id": f"p{int(time.time() * 1000)}", "conversation": str(conversation or ""), "t": float(t or time.time()),
         "text": str(text or "").strip()[:4000]}
    items.append(p)
    _save_pins(items[-200:])
    return p


def unpin(pid: str) -> bool:
    items = _pins()
    left = [p for p in items if p.get("id") != pid]
    _save_pins(left)
    return len(left) != len(items)


def delete(cid: str) -> bool:
    """Remove a conversation: its lines go from the activity log, its title and pins too."""
    import os
    c = next((x for x in _group(messages()) if x["id"] == str(cid)), None)
    if not c:
        return False
    lo, hi = c["start"] - 1, c["end"] + 1
    keep_kinds = {"cost", "session", "warn"}           # bookkeeping lines stay; what was said and done goes
    try:
        with open(activity.FILE, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
    except OSError:
        return False
    out, inside = [], False
    for line in lines:
        m = LINE.match(line.rstrip("\n"))
        if m:
            try:
                t = datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").timestamp()
            except ValueError:
                t = 0
            inside = lo <= t <= hi and m.group(2) not in keep_kinds
        if not inside:
            out.append(line)
    tmp = activity.FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.writelines(out)
    os.replace(tmp, activity.FILE)
    _load_titles().pop(c["id"], None)
    with open(TITLES, "w", encoding="utf-8") as f:
        json.dump(_load_titles(), f, ensure_ascii=False, indent=1)
    _save_pins([p for p in _pins() if p.get("conversation") != c["id"]])
    activity.log("session", f"a conversation from {datetime.fromtimestamp(c['start']):%d %b %H:%M} was deleted")
    return True


def transcript(cid: str, limit: int = 40) -> str:
    c = get(cid)
    if not c:
        return ""
    lines = [f"{'Anurag' if m['role'] == 'user' else 'Notch' if m['role'] == 'assistant' else '(Notch did)'}: {m['text']}"
             for m in c["messages"]][-limit:]
    return "\n".join(lines)
