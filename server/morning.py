"""The morning brief card on Home: today's reminders, the print farm, unread WhatsApp, what finished overnight.
Built from what Notch already knows (no Haiku call); `show` is true in the morning so the apps put it on top.
"""
import sqlite3
import time
from datetime import datetime, timedelta

import alerts


def _whatsapp_since(since: float) -> dict | None:
    import watches
    if watches.on_device():                        # WhatsApp on his computer: from the messages it sent us
        by: dict = {}
        for m in watches.recent_since(since):
            if not m.get("group"):
                by[m["chat"]] = by.get(m["chat"], 0) + 1
        if not by:
            return {"unread": 0, "from": []}
        rows = sorted(by.items(), key=lambda x: -x[1])
        names = [n for n, _ in rows if not n.isdigit()]
        unknown = sum(1 for n, _ in rows if n.isdigit())
        return {"unread": sum(by.values()), "from": names[:5] + ([f"{unknown} other{'s' if unknown > 1 else ''}"] if unknown else [])}
    try:
        import watches
        path = watches._db_path()
        if not path.exists():
            return None
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
        try:
            since_s = datetime.fromtimestamp(since).strftime("%Y-%m-%d %H:%M:%S")
            rows = con.execute(
                "select coalesce(c.name, m.chat_jid), count(*) from messages m left join chats c on c.jid = m.chat_jid "
                "where m.is_from_me = 0 and m.chat_jid not like '%@g.us' and substr(m.timestamp, 1, 19) > ? "
                "group by m.chat_jid order by count(*) desc", (since_s,)).fetchall()
        finally:
            con.close()
        names = [str(n) for n, _ in rows if not str(n).split("@")[0].isdigit()]       # chats with a name
        unknown = sum(1 for n, _ in rows if str(n).split("@")[0].isdigit())              # just a number: count them
        return {"unread": sum(n for _, n in rows),
                "from": names[:5] + ([f"{unknown} other{'s' if unknown > 1 else ''}"] if unknown else [])}
    except Exception as e:
        print("brief whatsapp:", repr(e))
        return None


def snapshot() -> dict:
    import reminders
    now = datetime.now()
    day_end = now.replace(hour=23, minute=59, second=59).timestamp()
    last_night = (now - timedelta(days=1)).replace(hour=20, minute=0, second=0).timestamp()
    rem = sorted((i for i in reminders._load() if time.time() - 60 < i["at"] <= day_end), key=lambda i: i["at"])
    printing = None
    try:
        import config
        import farmwatch
        last = getattr(farmwatch, "_last", None)
        if config.FARM_WATCH and isinstance(last, dict) and last:
            by = {}
            for name, st in last.items():
                by.setdefault(st, []).append(name)
            printing = {"printing": sorted(by.get("printing", [])), "done": sorted(by.get("plate", [])),
                        "errors": sorted(by.get("error", [])), "ready": len(by.get("ready", [])),
                        "offline": len(by.get("offline", []))}
    except Exception:
        printing = None
    overnight = [a for a in alerts.recent(300) if a["t"] >= last_night]
    jobs = [{"title": a["title"], "ok": "fail" not in a["title"].lower()} for a in overnight if a["kind"] == "job"][:6]
    h = now.hour
    part = "Good morning" if 5 <= h < 12 else "Good afternoon" if 12 <= h < 17 else "Good evening"
    return {"date": now.strftime("%A, %d %B"), "show": 5 <= h < 12, "greeting": part,
            "reminders": [{"text": i["text"], "at": i["at"], "kind": i.get("kind", "reminder")} for i in rem],
            "printing": printing, "whatsapp": _whatsapp_since(last_night),
            "overnight": {"jobs": jobs, "alerts": len(overnight)}}
