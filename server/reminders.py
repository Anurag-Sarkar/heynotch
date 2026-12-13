"""
Timers and reminders. "Timer for 5 minutes", "remind me at 7 pm to call Harsh", "what reminders do I have?".
Saved in data/reminders.json, so they survive restarts. When one is due, Notch says it out loud on its own
(no Haiku involved at that moment). Set by Haiku through the tools below, or instantly (no Haiku at all) for
simple timers - see quick_timer().
"""

import asyncio
import json
import re
import time
from datetime import datetime, timedelta

FILE = "reminders.json"          # inside data/
_items: list | None = None


def _load() -> list:
    global _items
    if _items is None:
        try:
            with open(FILE, encoding="utf-8") as f:
                _items = json.load(f)
        except (OSError, ValueError):
            _items = []
    return _items


def _save():
    with open(FILE, "w", encoding="utf-8") as f:
        json.dump(_load(), f, indent=1, ensure_ascii=False)


def _say_when(ts: float) -> str:
    d = datetime.fromtimestamp(ts)
    now = datetime.now()
    day = "today" if d.date() == now.date() else "tomorrow" if d.date() == (now + timedelta(days=1)).date() \
        else d.strftime("%a %d %b")
    return f"{day} at {d.strftime('%I:%M %p').lstrip('0')}"


def add(text: str, at: float, kind: str = "reminder") -> dict:
    items = _load()
    item = {"id": max([i["id"] for i in items] or [0]) + 1, "at": at, "text": text.strip(), "kind": kind,
            "made": time.time()}
    items.append(item)
    _save()
    return item


def _parse_at(args: dict) -> float | None:
    if args.get("in_minutes") not in (None, ""):
        return time.time() + float(args["in_minutes"]) * 60
    at = str(args.get("at") or "").strip()
    if not at:
        return None
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(at[:19], fmt).timestamp()
        except ValueError:
            pass
    return None


TOOLS = [
    {"name": "set_reminder",
     "description": "Set a timer or a reminder; Notch will say it out loud when it's due. Use for 'timer for 5 "
                    "minutes', 'remind me at 7 pm to...', 'in 2 hours remind me...'. Give in_minutes for relative "
                    "times, or at = local date-time 'YYYY-MM-DDTHH:MM' (India time) for a clock time; 'evening' "
                    "without a time means 19:00. Never say you set one without calling this.",
     "input_schema": {"type": "object", "properties": {
         "text": {"type": "string", "description": "what to remind him of; for a plain timer e.g. '5 minute timer'"},
         "in_minutes": {"type": "number"},
         "at": {"type": "string", "description": "YYYY-MM-DDTHH:MM, local time"},
         "kind": {"type": "string", "enum": ["timer", "reminder"]}}, "required": ["text"]}},
    {"name": "list_reminders", "description": "List the timers and reminders still to come.",
     "input_schema": {"type": "object", "properties": {}}},
    {"name": "cancel_reminder", "description": "Cancel a timer/reminder by its number or words from it. ONLY when he "
     "explicitly asks to cancel a timer, reminder or alarm ('cancel my timer', 'cancel the 7 pm reminder'). "
     "'Cancel', 'cancel everything', 'never mind' or 'forget it' after some other request means: drop THAT request - "
     "do not touch existing timers or reminders.",
     "input_schema": {"type": "object", "properties": {"match": {"type": "string"}}, "required": ["match"]}},
]
NAMES = {t["name"] for t in TOOLS}


_TIMER_WORDS = ("timer", "reminder", "remind", "alarm")


def run_tool(name: str, args: dict, said: str = "") -> str | None:
    if name == "set_reminder":
        at = _parse_at(args)
        if at is None:
            return "ERROR: give in_minutes or at (YYYY-MM-DDTHH:MM)."
        if at < time.time() - 60:
            return f"ERROR: that time ({_say_when(at)}) has already passed - ask him which day he meant."
        it = add(args.get("text", "reminder"), at, args.get("kind") or "reminder")
        return f"Set #{it['id']}: '{it['text']}' {_say_when(at)}."
    if name == "list_reminders":
        items = sorted(_load(), key=lambda i: i["at"])
        return "\n".join(f"#{i['id']} {_say_when(i['at'])}: {i['text']}" for i in items) or "Nothing scheduled."
    if name == "cancel_reminder":
        if said and not any(w in said.lower() for w in _TIMER_WORDS):
            return ("NOT CANCELLED: he didn't mention a timer or reminder, so 'cancel' means dropping the current "
                    "request, not his existing timers. Leave them alone and just confirm you dropped it.")
        m = str(args.get("match", "")).strip().lower().lstrip("#")
        items = _load()
        hit = [i for i in items if m and (str(i["id"]) == m or m in i["text"].lower())]
        if not hit:
            return "No matching reminder."
        for i in hit:
            items.remove(i)
        _save()
        return "Cancelled: " + "; ".join(i["text"] for i in hit)
    return None


# ---- instant timers: "timer for 5 minutes" never waits for Haiku ----
_NUM = {"one": 1, "a": 1, "an": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
        "nine": 9, "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30, "forty": 40, "forty-five": 45,
        "sixty": 60, "half an": 0.5}
_TIMER = re.compile(r"^(?:(?:please|can you|could you|hey notch)\W+)*(?:set|start|put)?\s*(?:a|an)?\s*timer\s+(?:for\s+)?"
                    r"(?P<n>\d+(?:\.\d+)?|[a-z-]+(?: an)?)\s*(?P<u>sec|second|min|minute|hour|hr)s?\W*$"
                    r"|^(?:(?:please)\W+)?(?:set|start)?\s*(?:a|an)?\s*(?P<n2>\d+|[a-z-]+)[\s-]*"
                    r"(?P<u2>sec|second|min|minute|hour|hr)s?\s+timer\W*$", re.I)


def quick_timer(text: str) -> str | None:
    """'Set a timer for 5 minutes' / '10 minute timer' -> sets it and returns what to say. Else None."""
    m = _TIMER.match((text or "").strip().lower())
    if not m:
        return None
    n, u = (m.group("n") or m.group("n2")), (m.group("u") or m.group("u2"))
    try:
        n = float(n)
    except ValueError:
        n = _NUM.get(n)
    if not n or n <= 0:
        return None
    secs = n * {"sec": 1, "second": 1, "min": 60, "minute": 60, "hour": 3600, "hr": 3600}[u]
    unit = 'second' if secs < 60 else 'minute' if u.startswith('min') else 'hour'
    label = f"{n:g} {unit}{'s' if n != 1 else ''}"
    add(f"{n:g}-{unit} timer", time.time() + secs, "timer")
    return f"Timer set for {label}."


async def run(say):
    """Background: speak whatever is due. say(text, item) speaks it (and rings for timers)."""
    while True:
        await asyncio.sleep(1)
        now = time.time()
        due = [i for i in _load() if i["at"] <= now]
        if not due:
            continue
        for i in due:
            _load().remove(i)
            late = now - i["at"]
            if i["kind"] == "timer":
                msg = f"Your {i['text']} is done." if "timer" in i["text"] else f"Timer done: {i['text']}."
            else:
                msg = f"Reminder: {i['text']}."
            if late > 120:                       # the server was off when it was due
                msg = f"Missed while I was off, at {datetime.fromtimestamp(i['at']).strftime('%I:%M %p').lstrip('0')}: " + msg
            await say(msg, i)
        _save()

# (cancel only on an explicit timer/reminder request - see run_tool)
