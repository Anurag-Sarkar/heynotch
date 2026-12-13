"""Schedules and triggers: things Notch does by itself.

schedule: on these days at this time ("every weekday at 9:30, start work")
trigger:  when something happens ("when a print finishes, open Bambu Studio"): print_finished, print_error, whatsapp

Each one does an action: run a routine on a computer, open an app / site / file there, say something on the robot,
or ask Notch something (as if typed; the answer is said on the robot). Saved in data/automations.json; the apps
list, switch, run and delete them, and Haiku can make them by voice.
"""
import asyncio
import json
import time
from datetime import datetime

import activity

FILE = "automations.json"      # inside data/
listeners: list = []           # fn() when the list changed
_items = None
DAY_NAMES = {"mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6, "sun": 7}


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
        json.dump(_load(), f, ensure_ascii=False, indent=1)
    for fn in list(listeners):
        try:
            fn()
        except Exception as e:
            print("automations listener:", repr(e))


def items() -> list:
    return [dict(i) for i in _load()]


def _days(v) -> list:
    """[1..7] from [1,2], "weekdays", "mon,wed", "every day"…"""
    if isinstance(v, list):
        return sorted({int(d) for d in v if 1 <= int(d) <= 7}) or list(range(1, 8))
    s = str(v or "").lower()
    if not s or "every" in s and "day" in s and "week" not in s or s in ("daily", "all"):
        return list(range(1, 8))
    if "weekday" in s:
        return [1, 2, 3, 4, 5]
    if "weekend" in s:
        return [6, 7]
    got = sorted({n for k, n in DAY_NAMES.items() if k in s})
    return got or list(range(1, 8))


def _clean(item: dict) -> dict:
    kind = "trigger" if item.get("kind") == "trigger" else "schedule"
    a = item.get("action") or {}
    atype = a.get("type") if a.get("type") in ("routine", "open", "say", "ask") else "say"
    action = {"type": atype}
    for k in ("name", "target", "text", "computer"):
        if a.get(k):
            action[k] = str(a[k]).strip()[:300]
    out = {"id": item.get("id") or f"au{int(time.time() * 1000)}", "kind": kind, "enabled": item.get("enabled", True) is not False,
           "title": str(item.get("title") or "").strip()[:80], "action": action}
    if kind == "schedule":
        w = item.get("when") or {}
        t = str(w.get("time") or "09:00").strip()
        try:
            hh, mm = [int(x) for x in t.split(":")[:2]]
            t = f"{max(0, min(23, hh)):02d}:{max(0, min(59, mm)):02d}"
        except ValueError:
            t = "09:00"
        out["when"] = {"days": _days(w.get("days")), "time": t}
    else:
        on = item.get("on") if item.get("on") in ("print_finished", "print_error", "whatsapp") else "print_finished"
        out["on"] = on
        if item.get("match"):
            out["match"] = str(item["match"]).strip()[:80]
    if not out["title"]:
        out["title"] = describe(out)
    if item.get("last_run"):
        out["last_run"] = item["last_run"]
    return out


def describe(a: dict) -> str:
    act = a["action"]
    what = {"routine": f"run “{act.get('name', '')}”", "open": f"open {act.get('target', '')}",
            "say": f"say “{act.get('text', '')}”", "ask": f"ask “{act.get('text', '')}”"}[act["type"]]
    if a["kind"] == "schedule":
        d = a["when"]["days"]
        days = ("every day" if len(d) == 7 else "weekdays" if d == [1, 2, 3, 4, 5] else "weekends" if d == [6, 7]
                else ", ".join(k.capitalize() for k, n in DAY_NAMES.items() if n in d))
        return f"{days.capitalize()} at {a['when']['time']}: {what}"
    on = {"print_finished": "a print finishes", "print_error": "a printer has an error", "whatsapp": "a WhatsApp message comes"}[a["on"]]
    return f"When {on}{' (' + a['match'] + ')' if a.get('match') else ''}: {what}"


def save(item: dict) -> dict:
    a = _clean(item)
    lst = _load()
    for i, old in enumerate(lst):
        if old["id"] == a["id"]:
            if "last_run" in old and "last_run" not in a:
                a["last_run"] = old["last_run"]
            lst[i] = a
            break
    else:
        lst.append(a)
    _save()
    return a


def delete(aid: str) -> bool:
    lst = _load()
    gone = [i for i in lst if i["id"] == aid]
    for i in gone:
        lst.remove(i)
    if gone:
        _save()
    return bool(gone)


# ---------------- doing it ----------------

async def run(a: dict, why: str = "") -> tuple[bool, str]:
    """Do an automation's action now. (ok, what happened)"""
    import alerts
    import desktop_bridge
    import hub
    act = a["action"]
    activity.log("session", f"automation: {a['title']}{f' ({why})' if why else ''}")
    try:
        if act["type"] in ("routine", "open"):
            tool = "run_routine" if act["type"] == "routine" else "open"
            args = {"name": act.get("name", "")} if tool == "run_routine" else {"target": act.get("target", "")}
            out = await desktop_bridge.call_on(act.get("computer"), tool, args)
            ok = not str(out).startswith("ERROR")
        elif act["type"] == "say":
            await hub.notify(act.get("text", ""), "happy", urgent=True)
            ok, out = True, "said it"
        else:
            import brain
            emotion, reply = await brain.reply(f"(system: scheduled by him: {a['title']}) {act.get('text', '')}")
            await hub.notify(reply, emotion, urgent=False)
            ok, out = True, reply
    except Exception as e:
        ok, out = False, f"ERROR: {e}"
    a = next((x for x in _load() if x["id"] == a["id"]), None)
    if a is not None:
        a["last_run"] = time.time()
        _save()
    if not ok:
        alerts.add("failed", f"Automation failed: {act.get('name') or act.get('target') or act['type']}", str(out)[:300])
    return ok, str(out)[:500]


def fire(event: str, names: list | None = None, text: str = ""):
    """Something happened (print_finished / print_error with printer names, whatsapp with the chat name)."""
    hay = " ".join([*(names or []), text]).lower()
    for a in _load():
        if a["kind"] != "trigger" or not a.get("enabled", True) or a.get("on") != event:
            continue
        if a.get("match") and a["match"].lower() not in hay:
            continue
        try:
            asyncio.get_running_loop().create_task(run(a, f"{event}: {', '.join(names or []) or text[:40]}"))
        except RuntimeError:
            pass


async def loop():
    """Background: run schedules when their minute comes."""
    last = None
    while True:
        await asyncio.sleep(15)
        now = datetime.now()
        stamp = now.strftime("%Y-%m-%d %H:%M")
        if stamp == last:
            continue
        last = stamp
        hm, wd = now.strftime("%H:%M"), now.isoweekday()
        for a in list(_load()):
            if a["kind"] == "schedule" and a.get("enabled", True) and a["when"]["time"] == hm and wd in a["when"]["days"]:
                asyncio.get_running_loop().create_task(run(a, "on schedule"))


# ---------------- tools for Haiku ----------------

TOOLS = [
    {"name": "add_automation",
     "description": "Make Notch do something by itself, on a schedule or when something happens. Use for 'every "
                    "weekday at 9:30 start work', 'every morning at 8 brief me', 'when a print finishes open Bambu "
                    "Studio', 'when the family group messages, read it out'. action_type: routine (run one of his "
                    "routines on his computer, value = routine name), open (open an app / website / file on his "
                    "computer, value = what to open), say (Notch says value out loud), ask (Notch answers value as "
                    "if he asked it, out loud). Confirm in one short sentence what you set.",
     "input_schema": {"type": "object", "properties": {
         "kind": {"type": "string", "enum": ["schedule", "trigger"]},
         "days": {"type": "string", "description": "schedule: 'weekdays', 'every day', 'weekends' or days like 'mon,wed,fri'"},
         "time": {"type": "string", "description": "schedule: HH:MM, 24 h, local time"},
         "on": {"type": "string", "enum": ["print_finished", "print_error", "whatsapp"], "description": "trigger: what happens"},
         "match": {"type": "string", "description": "trigger, optional: only this printer / WhatsApp chat"},
         "action_type": {"type": "string", "enum": ["routine", "open", "say", "ask"]},
         "value": {"type": "string"},
         "title": {"type": "string", "description": "a few words"}},
         "required": ["kind", "action_type", "value"]}},
    {"name": "list_automations", "description": "The schedules and triggers Notch runs by itself.",
     "input_schema": {"type": "object", "properties": {}}},
    {"name": "remove_automation", "description": "Delete a schedule or trigger. match = its number or words from it.",
     "input_schema": {"type": "object", "properties": {"match": {"type": "string"}}, "required": ["match"]}},
]
NAMES = {t["name"] for t in TOOLS}


def run_tool(name: str, args: dict) -> str | None:
    if name == "add_automation":
        t = args.get("action_type") if args.get("action_type") in ("routine", "open", "say", "ask") else "say"
        key = {"routine": "name", "open": "target", "say": "text", "ask": "text"}[t]
        a = save({"kind": args.get("kind"), "title": args.get("title") or "",
                  "when": {"days": args.get("days"), "time": args.get("time")},
                  "on": args.get("on"), "match": args.get("match"),
                  "action": {"type": t, key: args.get("value", "")}})
        return f"Saved: {describe(a)}."
    if name == "list_automations":
        return "\n".join(f"{i + 1}. {describe(a)}{'' if a.get('enabled', True) else ' (off)'}" for i, a in enumerate(_load())) \
            or "No schedules or triggers yet."
    if name == "remove_automation":
        m = str(args.get("match", "")).strip().lower()
        lst = _load()
        hit = [a for i, a in enumerate(lst) if m and (m == str(i + 1) or m in describe(a).lower() or m in a["title"].lower())]
        for a in hit:
            lst.remove(a)
        if hit:
            _save()
        return ("Removed: " + "; ".join(describe(a) for a in hit)) if hit else f"Nothing matching '{m}'."
    return None
