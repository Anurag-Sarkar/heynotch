"""Things Notch keeps an eye on for you, and the "Keeping track of" list the apps show on Home.

WhatsApp: every direct message becomes an alert in the apps (not group chats: too many). Chats he asks Notch to
watch ("watch the family group", "tell me when Ravi messages about the invoice") also alert, groups included, and
Notch says them out loud if he asked. Read from the WhatsApp bridge's own message store; nothing is sent anywhere.
Saved in data/watches.json.
"""
import asyncio
import json
import sqlite3
import time

import activity
import config

FILE = "watches.json"          # inside data/
POLL_S = 20
_items = None
_seen_rowid = None             # the newest message already looked at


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


def _changed():
    try:
        import desktop_bridge
        desktop_bridge.changed("tracking")
    except Exception:
        pass


# ---------------- tools for Haiku ----------------

TOOLS = [
    {"name": "watch_whatsapp_chat",
     "description": "Keep an eye on a WhatsApp chat (a person or a group) and tell him when a message comes in: it shows "
                    "up as an alert on his phone and computer, and Notch says it out loud if say_aloud is true. Use for "
                    "'watch the family group', 'tell me when Ravi messages', 'let me know if anyone mentions the "
                    "invoice in the office group'. words: only alert when one of these words is in the message. "
                    "Direct messages already show up as alerts without this.",
     "input_schema": {"type": "object", "properties": {
         "chat": {"type": "string", "description": "the chat's name as in WhatsApp (person or group), or part of it"},
         "words": {"type": "array", "items": {"type": "string"}, "description": "optional: only messages with these"},
         "say_aloud": {"type": "boolean", "description": "Notch says it out loud too (default true)"}},
         "required": ["chat"]}},
    {"name": "list_watches", "description": "What Notch is watching for him (WhatsApp chats, the print farm).",
     "input_schema": {"type": "object", "properties": {}}},
    {"name": "stop_watching", "description": "Stop watching a WhatsApp chat. match = its number or words from it.",
     "input_schema": {"type": "object", "properties": {"match": {"type": "string"}}, "required": ["match"]}},
]
NAMES = {t["name"] for t in TOOLS}


def _describe(w: dict) -> str:
    bits = [f"WhatsApp: {w['chat']}"]
    if w.get("words"):
        bits.append("when it mentions " + " / ".join(w["words"]))
    if w.get("say_aloud", True):
        bits.append("said out loud")
    return ", ".join(bits)


def run_tool(name: str, args: dict) -> str | None:
    items = _load()
    if name == "watch_whatsapp_chat":
        chat = " ".join(str(args.get("chat", "")).split())[:80]
        if not chat:
            return "Which chat should I watch?"
        words = [w.strip() for w in (args.get("words") or []) if str(w).strip()][:8]
        w = {"id": max([i["id"] for i in items] or [0]) + 1, "kind": "whatsapp", "chat": chat, "words": words,
             "say_aloud": args.get("say_aloud", True) is not False, "made": time.time()}
        known = _chat_names()
        items.append(w)
        _save()
        _changed()
        hit = [n for n in known if chat.lower() in n.lower()][:3]
        note = (f" Matches: {', '.join(hit)}." if hit else
                " (No chat with that name yet; it'll match as soon as one shows up.)" if known else "")
        return f"Watching {_describe(w)}.{note}"
    if name == "list_watches":
        lines = [f"{i['id']}. {_describe(i)}" for i in items]
        if config.FARM_WATCH:
            lines.append("Print farm: says when prints finish or printers have problems")
        return "\n".join(lines) or "Not watching anything right now."
    if name == "stop_watching":
        m = str(args.get("match", "")).strip().lower()
        gone = [i for i in items if m and (m == str(i["id"]) or m in i["chat"].lower())]
        if not gone:
            return f"Not watching anything matching '{m}'."
        for i in gone:
            items.remove(i)
        _save()
        _changed()
        return "Stopped watching " + "; ".join(i["chat"] for i in gone) + "."
    return None


def stop(wid: str) -> bool:
    items = _load()
    gone = [i for i in items if f"w{i['id']}" == str(wid) or str(i["id"]) == str(wid)]
    for i in gone:
        items.remove(i)
    if gone:
        _save()
        _changed()
    return bool(gone)


def update(wid: str, chat=None, words=None, say_aloud=None) -> bool:
    for i in _load():
        if f"w{i['id']}" == str(wid) or str(i["id"]) == str(wid):
            if chat is not None and str(chat).strip():
                i["chat"] = " ".join(str(chat).split())[:80]
            if words is not None:
                i["words"] = [str(w).strip() for w in words if str(w).strip()][:8]
            if say_aloud is not None:
                i["say_aloud"] = bool(say_aloud)
            _save()
            _changed()
            return True
    return False


def set_source(source: str, enabled: bool) -> bool:
    """The built-in watchers: WhatsApp direct-message alerts, the print farm."""
    import settings
    key = {"whatsapp_direct": "whatsapp_alerts", "wa-direct": "whatsapp_alerts", "print_farm": "farm_watch", "farm": "farm_watch"}.get(source)
    if not key:
        return False
    settings.update({key: bool(enabled)})
    _changed()
    return True


# ---------------- WhatsApp on his computer (Notch Desktop runs the bridge; PROTOCOL.md section 4) ----------------

RECENT_FILE = "whatsapp_recent.json"   # inside data/: the last incoming messages (brief, names, no repeats)
DEVICE_FILE = "whatsapp_device.json"   # inside data/: which computer holds WhatsApp (the server runs none then)
_recent = None
_known: set = set()


def _recent_load() -> list:
    global _recent
    if _recent is None:
        try:
            with open(RECENT_FILE, encoding="utf-8") as f:
                _recent = json.load(f)
        except (OSError, ValueError):
            _recent = []
    return _recent


def _recent_save():
    try:
        with open(RECENT_FILE, "w", encoding="utf-8") as f:
            json.dump(_recent_load()[-400:], f, ensure_ascii=False)
    except OSError as e:
        print("whatsapp recent:", repr(e))


def device() -> dict:
    """{"computer", "since"} once a computer has linked WhatsApp, else {}."""
    try:
        with open(DEVICE_FILE, encoding="utf-8") as f:
            return json.load(f) or {}
    except (OSError, ValueError):
        return {}


def holder():
    """The connected computer whose WhatsApp is online right now (or None)."""
    try:
        import desktop_bridge
        return next((c for c in desktop_bridge._clients.values() if (getattr(c, "whatsapp", None) or {}).get("connected")), None)
    except Exception:
        return None


def on_device() -> bool:
    return bool(device()) or holder() is not None


def device_status(computer: str, st: dict):
    """A computer told us how its WhatsApp is: remember who holds it; the server's own bridge stands down."""
    d = device()
    if st.get("linked") and d.get("computer") != computer:
        try:
            with open(DEVICE_FILE, "w", encoding="utf-8") as f:
                json.dump({"computer": computer, "since": time.time()}, f)
        except OSError as e:
            print("whatsapp device:", repr(e))
        activity.log("session", f"WhatsApp now runs in Notch Desktop on {computer}")
        try:
            import mcp_client
            mcp_client.sync()                         # the server's own WhatsApp app stops (the computer has it now)
        except Exception as e:
            print("whatsapp device sync:", repr(e))
    elif st.get("linked") is False and d.get("computer") == computer:
        try:
            import os
            os.remove(DEVICE_FILE)
        except OSError:
            pass
        activity.log("session", f"WhatsApp was unlinked on {computer}")
    _changed()


def known_chats(names: list):
    for n in names or []:
        if isinstance(n, str) and n.strip():
            _known.add(n.strip()[:80])


def name_for(jid_or_phone: str) -> str | None:
    """A chat's or person's name from what the computer sent us."""
    r = str(jid_or_phone or "")
    user = r.split("@")[0]
    for m in reversed(_recent_load()):
        if m.get("jid") == r or m.get("jid", "").split("@")[0] == user:
            return m.get("chat")
        if m.get("sender_jid") and m["sender_jid"].split("@")[0] == user:
            return m.get("sender")
    return None


def recent_since(since: float) -> list:
    return [m for m in _recent_load() if m.get("t", 0) > since]


async def on_message(m: dict, computer: str = ""):
    """A message from WhatsApp on his computer."""
    if m.get("from_me"):
        return
    mid = str(m.get("id") or "")
    if mid and any(x.get("id") == mid for x in _recent_load()[-400:]):
        return                                        # already had it (the computer reconnected, or two computers)
    jid = str(m.get("chat_jid") or "")
    text = (m.get("text") or "").strip() or (f"[{m['media_type']}]" if m.get("media_type") else "")
    if not text:
        return
    t = float(m.get("time") or time.time())
    msg = {"id": mid, "t": t, "jid": jid, "group": bool(m.get("is_group")) or jid.endswith("@g.us"),
           "chat": m.get("chat_name") or jid.split("@")[0], "sender": m.get("sender_name") or str(m.get("sender_jid") or "").split("@")[0],
           "sender_jid": str(m.get("sender_jid") or ""), "text": text}
    _recent_load().append(msg)
    if len(_recent) > 500:
        del _recent[:-400]
    _recent_save()
    if not getattr(config, "WHATSAPP_ALERTS", True):
        return
    await _handle(msg, away=bool(m.get("offline")) or time.time() - t > 600)


async def _handle(m: dict, away: bool = False):
    """One incoming message: an alert (direct chats and watched ones), triggers, and said out loud if he asked."""
    import alerts
    import hub
    who = f"{m['sender']} in {m['chat']}" if m["group"] else m["chat"]
    watched = [w for w in _load() if w["kind"] == "whatsapp" and w["chat"].lower() in m["chat"].lower()
               and (not w.get("words") or any(x.lower() in m["text"].lower() for x in w["words"]))]
    if not watched and m["group"]:
        return                                        # groups: only the ones he asked about
    alerts.add("whatsapp", who, m["text"][:300], watched=bool(watched), chat=m["chat"], jid=m["jid"],
               **({"away": True} if away else {}))
    try:
        import automations
        automations.fire("whatsapp", [m["chat"], m["sender"]], m["text"])
    except Exception as e:
        print("whatsapp triggers:", repr(e))
    if not away and any(w.get("say_aloud", True) for w in watched):
        activity.log("session", f"watched WhatsApp chat: message from {who}")
        await hub.notify(f"WhatsApp from {who}: {m['text'][:140]}", "surprised", source="whatsapp")


# ---------------- the old way: the server's own bridge (until a computer holds WhatsApp) ----------------

def _db_path():
    import whatsapp_bridge
    return whatsapp_bridge.DIR / "store" / "messages.db"


def _chat_names() -> list:
    if on_device():
        return sorted(_known | {m["chat"] for m in _recent_load() if m.get("chat")})
    try:
        con = sqlite3.connect(f"file:{_db_path()}?mode=ro", uri=True, timeout=2)
        try:
            return [r[0] for r in con.execute("select name from chats where name is not null and name != ''")]
        finally:
            con.close()
    except Exception:
        return []


def _new_messages() -> list:
    """Incoming messages since the last look (the first look only remembers where we are)."""
    global _seen_rowid
    path = _db_path()
    if not path.exists():
        return []
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
    try:
        if _seen_rowid is None:
            _seen_rowid = con.execute("select coalesce(max(rowid), 0) from messages").fetchone()[0]
            return []
        rows = con.execute(
            "select m.rowid, m.chat_jid, m.sender, m.content, m.media_type, c.name, "
            "(select name from chats where jid = m.sender or jid like m.sender || '@%' limit 1) "
            "from messages m left join chats c on c.jid = m.chat_jid "
            "where m.rowid > ? and m.is_from_me = 0 order by m.rowid limit 200", (_seen_rowid,)).fetchall()
    finally:
        con.close()
    if rows:
        _seen_rowid = rows[-1][0]
    out = []
    for rowid, jid, sender, content, media, chat_name, sender_name in rows:
        group = str(jid).endswith("@g.us")
        text = (content or "").strip() or (f"[{media}]" if media else "")
        if not text:
            continue
        out.append({"chat": chat_name or str(jid).split("@")[0], "group": group, "jid": str(jid),
                    "sender": sender_name or str(sender or "").split("@")[0], "text": text})
    return out


async def run():
    """Background: the server's own bridge, looked at every 20 s. Stops once a computer holds WhatsApp."""
    while True:
        await asyncio.sleep(POLL_S)
        if on_device() or not getattr(config, "WHATSAPP_ALERTS", True):
            continue
        try:
            msgs = await asyncio.to_thread(_new_messages)
        except Exception as e:
            print("whatsapp watch:", repr(e))
            continue
        for m in msgs:
            await _handle(m)


# ---------------- "Keeping track of" (Home in the apps) ----------------

def snapshot() -> dict:
    import memory
    import reminders
    now = time.time()
    upcoming = sorted((i for i in reminders._load() if i["at"] > now - 60), key=lambda i: i["at"])
    rem = [{"id": i["id"], "kind": i.get("kind", "reminder"), "text": i["text"], "at": i["at"]} for i in upcoming]
    watching = [{"id": f"w{w['id']}", "kind": "whatsapp", "title": f"WhatsApp: {w['chat']}", "removable": True,
                 "chat": w["chat"], "words": w.get("words") or [], "say_aloud": w.get("say_aloud", True),
                 "detail": ", ".join(x for x in (("when it mentions " + " / ".join(w["words"])) if w.get("words") else "",
                                                 "said out loud" if w.get("say_aloud", True) else "") if x)}
                for w in _load()]
    if on_device() or _db_path().exists():
        on = bool(getattr(config, "WHATSAPP_ALERTS", True))
        h, d = holder(), device()
        where = (f" · WhatsApp on {h.label}" if h else
                 f" · {d['computer']} is off, so nothing comes in until it's back" if d.get("computer") else "")
        watching.append({"id": "wa-direct", "kind": "whatsapp", "title": "WhatsApp direct messages", "removable": True,
                         "source": "whatsapp_direct", "enabled": on,
                         "detail": ("alerts on your phone and computer" + where) if on else "off"})
    watching.append({"id": "farm", "kind": "printer", "title": "Print farm", "removable": True, "source": "print_farm",
                     "enabled": bool(config.FARM_WATCH),
                     "detail": f"finished prints and problems, checked every {int(config.FARM_POLL_S)} s" if config.FARM_WATCH else "off"})
    jobs = []
    try:
        import desktop_bridge
        for c in desktop_bridge._clients.values():
            t = getattr(c, "tracking", None) or {}
            for r in t.get("folders") or []:
                watching.append({"id": f"{c.name}-{r.get('id')}", "kind": "folder", "title": str(r.get("title", "Folder rule")),
                                 "detail": f"{r.get('detail', '')} on {c.label}".strip(), "removable": True,
                                 "computer": c.label, "rule_id": r.get("id"), "enabled": r.get("enabled", True) is not False})
            for j in t.get("jobs") or []:
                jobs.append({**j, "computer": c.label})
    except Exception:
        pass
    notes = [l.split(" — ", 1)[-1] for l in memory._read_list()]
    import alerts
    import automations
    autos = [{"id": a["id"], "title": a["title"], "kind": a["kind"], "enabled": a.get("enabled", True)} for a in automations.items()]
    return {"reminders": rem, "watching": watching, "notes": notes, "jobs": jobs, "saved": True, "t": now,
            "quiet_until": alerts.quiet_until(), "alert_prefs": alerts.prefs(), "automations": autos}
