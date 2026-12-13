"""
How each thing that can tell you something reaches you. For every source:
  speak  - Notch (the robot) says it out loud: True / False
  popup  - a pop-up notification on your devices: "all" (every app that's connected), "active" (the one you're
           using: the computer you're at, a phone or browser that has Notch open in front; every device if none is),
           or "off" (it only lands in the Alerts list)

Sources:
  - built in: the print farm, reminders and timers, WhatsApp, finished jobs, things that failed
  - every connected app (MCP server, website -> Apps), e.g. Kokoon Task, including ones added later
  - anything that sends one to POST /api/notify (a webhook with the key shown on the admin page)

A connected MCP server can send one itself: an MCP log message (notifications/message) at level "notice" or higher
on its open connection becomes a notification from that app (see mcp_client.py).

Kept in data/notify_rules.json. The pop-ups themselves are sent by desktop_bridge.py (when an alert is added).
"""

import asyncio
import json
import re
import secrets
import time

from fastapi import APIRouter, HTTPException, Request

FILE = "notify_rules.json"      # inside data/
POPUPS = ("all", "active", "off")
BUILTIN = [
    ("printer", "Print farm", "Finished prints and printer problems"),
    ("reminder", "Reminders & timers", "When one goes off"),
    ("whatsapp", "WhatsApp", "Messages from the chats Notch watches"),
    ("job", "Finished jobs", "Claude Code / Codex jobs, meeting notes"),
    ("failed", "Things that failed", "A tool that didn't work"),
]
DEFAULTS = {"failed": {"speak": False, "popup": "active"}}   # failures were never said out loud
DEFAULT = {"speak": True, "popup": "active"}
SAME_AS = {"print_farm": "printer", "whatsapp": "whatsapp"}  # apps that already have a built-in source

say = None                      # set by server.py: say a fact in Notch's words, async (fact, kind, source=)
listeners: list = []            # fn() when the rules change (desktop_bridge tells the apps)
_data = None


def _load() -> dict:
    global _data
    if _data is None:
        try:
            with open(FILE, encoding="utf-8") as f:
                _data = json.load(f)
        except (OSError, ValueError):
            _data = {}
        _data.setdefault("rules", {})
        _data.setdefault("seen", {})          # webhook / MCP sources that aren't connected apps: key -> label
    return _data


def _save():
    tmp = FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_load(), f, indent=1)
    import os
    os.replace(tmp, FILE)
    for fn in list(listeners):
        try:
            fn()
        except Exception as e:
            print("notify_rules listener:", repr(e))


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", str(name).strip().lower()).strip("_")[:40] or "app"


def key_for(app: str) -> str:
    """The source key for an app (an MCP server's name, or the name a webhook sends)."""
    s = _slug(app)
    if s in {k for k, _, _ in BUILTIN}:
        return s
    return SAME_AS.get(s, f"app:{s}")


def _pretty(name: str) -> str:
    return " ".join(w.capitalize() for w in re.split(r"[_\-\s]+", str(name)) if w) or "App"


def label(key: str) -> str:
    for k, lab, _ in BUILTIN:
        if k == key:
            return lab
    return _load()["seen"].get(key) or _pretty(key.split(":", 1)[-1])


def sources() -> list:
    """Every source with its rule, for the settings pages: built-in ones, then connected apps, then others seen."""
    import mcp_store
    out, have = [], set()

    def add(key, lab, sub, kind):
        if key in have:
            return
        have.add(key)
        out.append({"key": key, "label": lab, "sub": sub, "kind": kind, **rule(key)})

    for k, lab, sub in BUILTIN:
        add(k, lab, sub, "builtin")
    try:
        apps = mcp_store.active()
    except Exception:
        apps = []
    for s in apps:
        add(key_for(s["name"]), _pretty(s["name"]), "Connected app", "app")
    for k, lab in _load()["seen"].items():
        add(k, lab, "Sends notifications to Notch", "app")
    return out


def rule(key: str) -> dict:
    r = {**DEFAULT, **DEFAULTS.get(key, {}), **_load()["rules"].get(key, {})}
    return {"speak": bool(r["speak"]), "popup": r["popup"] if r["popup"] in POPUPS else "active"}


def set_rule(key: str, speak=None, popup=None) -> dict:
    key = str(key or "")[:60]
    if not key:
        raise ValueError("Which source?")
    cur = dict(_load()["rules"].get(key, {}))
    if speak is not None:
        cur["speak"] = bool(speak)
    if popup is not None:
        if popup not in POPUPS:
            raise ValueError("Pop-up should be all, active or off.")
        cur["popup"] = popup
    _load()["rules"][key] = cur
    _save()
    return rule(key)


def speaks(key: str | None) -> bool:
    return True if not key else rule(key)["speak"]


def popup(key: str | None) -> str:
    return "active" if not key else rule(key)["popup"]


def token(new: bool = False) -> str:
    """The key a webhook sends (Authorization: Bearer <key>). Made the first time it's asked for."""
    d = _load()
    if new or not d.get("token"):
        d["token"] = secrets.token_urlsafe(24)
        _save()
    return d["token"]


# ---------------- a notification comes in (connected app or webhook) ----------------

_recent: list = []               # times of the last ones, so a misbehaving app can't flood you


def incoming(app: str, title: str, text: str = "", urgent: bool = False, app_label: str = "") -> dict | None:
    """A notification from an app: listed in Alerts (pop-ups follow its rule) and said if its rule says so."""
    import activity
    import alerts
    now = time.time()
    _recent[:] = [t for t in _recent if now - t < 60]
    if len(_recent) >= 30:
        activity.log("warn", f"notification from {app} dropped: more than 30 in a minute")
        return None
    _recent.append(now)
    key = key_for(app)
    title = " ".join(str(title or "").split())[:140]
    text = str(text or "").strip()[:500]
    if not title and not text:
        return None
    if key.startswith("app:"):
        lab = (app_label or "").strip()[:40] or label(key)
        d = _load()
        import mcp_store
        connected = any(key_for(s["name"]) == key for s in mcp_store.active())
        if not connected and d["seen"].get(key) != lab:
            d["seen"][key] = lab
            _save()
    lab = label(key)
    kind = key if key in ("printer", "reminder", "whatsapp", "job", "failed") else "app"
    item = alerts.add(kind, title or lab, text if title else "", source=key, app=lab,
                      **({"urgent": True} if urgent else {}))
    activity.log("session", f"notification from {lab}: {activity.short(f'{title} {text}', 200)}")
    if speaks(key) and say:
        fact = f"{lab}: {title}" + (f". {text}" if text and title else (text if not title else ""))
        try:
            asyncio.get_running_loop().create_task(say(fact, f"update from {lab}", source=key))
        except RuntimeError:
            pass
    return item


# ---------------- the webhook ----------------

router = APIRouter()


@router.post("/api/notify")
async def webhook(request: Request):
    """Any tool can tell you something:  POST /api/notify  with  Authorization: Bearer <key from the admin page>
    and JSON  {"app": "kokoon_task", "title": "Task due today", "text": "...", "urgent": false}."""
    got = request.headers.get("authorization", "")
    got = got[7:] if got.lower().startswith("bearer ") else request.headers.get("x-notch-key", "")
    if not got or not secrets.compare_digest(got.strip(), token()):
        raise HTTPException(401, "Wrong or missing key.")
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "Send JSON.")
    app = str(body.get("app") or body.get("source") or "webhook")
    item = incoming(app, body.get("title", ""), body.get("text", "") or body.get("message", ""),
                    urgent=bool(body.get("urgent")), app_label=str(body.get("app_label") or ""))
    if item is None:
        return {"ok": False, "error": "Nothing to show (empty, switched off in Alerts, or too many at once)."}
    return {"ok": True, "id": item["id"]}
