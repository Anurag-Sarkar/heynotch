"""What should reach you even when you're not talking to Notch: an approval waiting on a computer, a job that
finished or failed, print farm updates, reminders and timers going off, WhatsApp messages, a computer task that
failed. Kept in data/alerts.jsonl (the last 300). The apps get new ones live and the list when they ask.

Alerts can be acted on from the apps (allow/deny an approval, reply to WhatsApp, retry, snooze, dismiss): see
desktop_bridge.py. Quiet hours and which kinds he wants are kept in data/alert_prefs.json.
"""
import json
import time

FILE = "alerts.jsonl"          # inside data/
PREFS_FILE = "alert_prefs.json"
KEEP = 300
KINDS = ("approval", "job", "printer", "reminder", "whatsapp", "failed")
ACTIONS = {"approval": ["allow", "deny"], "whatsapp": ["reply"], "failed": ["retry"], "reminder": ["snooze"]}
DEFAULT_PREFS = {"approval": "on", "job": "on", "reminder": "on", "whatsapp": "on", "failed": "on", "printer": "all"}
listeners: list = []           # fn(alert) for every new one (desktop_bridge sends it to the apps)
update_listeners: list = []    # fn(alert) when one changes (acted on, expired)
quiet_listeners: list = []     # fn() when quiet hours / prefs change
_items = None
_prefs = None
_n = 0


# ---------------- quiet hours and which alerts he wants ----------------

def _load_prefs() -> dict:
    global _prefs
    if _prefs is None:
        try:
            with open(PREFS_FILE, encoding="utf-8") as f:
                _prefs = json.load(f)
        except (OSError, ValueError):
            _prefs = {}
        _prefs.setdefault("prefs", dict(DEFAULT_PREFS))
        _prefs.setdefault("quiet_until", 0)
    return _prefs


def _save_prefs():
    with open(PREFS_FILE, "w", encoding="utf-8") as f:
        json.dump(_load_prefs(), f, indent=1)
    for fn in list(quiet_listeners):
        try:
            fn()
        except Exception as e:
            print("quiet listener:", repr(e))


def prefs() -> dict:
    return {**DEFAULT_PREFS, **_load_prefs()["prefs"]}


def set_prefs(p: dict) -> dict:
    clean = {}
    for k, v in (p or {}).items():
        if k == "printer" and v in ("all", "errors", "off"):
            clean[k] = v
        elif k in DEFAULT_PREFS and k != "printer" and v in ("on", "off"):
            clean[k] = v
    _load_prefs()["prefs"] = {**prefs(), **clean}
    _save_prefs()
    return prefs()


def quiet_until() -> float:
    u = float(_load_prefs().get("quiet_until") or 0)
    return u if u > time.time() else 0


def quiet() -> bool:
    return quiet_until() > 0


def set_quiet(until) -> float:
    until = float(until or 0)
    _load_prefs()["quiet_until"] = until if until > time.time() else 0
    _save_prefs()
    return quiet_until()


def state() -> dict:
    return {"until": quiet_until(), "prefs": prefs()}


def urgent(kind: str, text: str = "") -> bool:
    """What gets through quiet hours: approvals, failures, reminders/timers, print farm errors."""
    t = str(text).lower()
    return kind in ("approval", "failed", "reminder") or (kind == "printer" and ("error" in t or "problem" in t))


def _wanted(kind: str, text: str) -> bool:
    p = prefs().get(kind, "on")
    if p == "off":
        return False
    if kind == "printer" and p == "errors":
        t = str(text).lower()
        return "error" in t or "problem" in t
    return True


# ---------------- the alerts ----------------

def _load() -> list:
    global _items
    if _items is None:
        _items = []
        try:
            with open(FILE, encoding="utf-8") as f:
                for line in f:
                    try:
                        _items.append(json.loads(line))
                    except ValueError:
                        pass
        except OSError:
            pass
        del _items[:-KEEP]
    return _items


def _rewrite():
    items = _load()
    del items[:-KEEP]
    with open(FILE, "w", encoding="utf-8") as f:
        f.writelines(json.dumps(i, ensure_ascii=False) + "\n" for i in items)


def public(item: dict) -> dict:
    """What the apps see (keys starting with _ stay on the server, e.g. how to retry)."""
    out = {k: v for k, v in item.items() if not k.startswith("_")}
    if out.get("state", "open") == "open" and out.get("expires") and out["expires"] < time.time():
        out["state"] = "expired"
    return out


def add(kind: str, title: str, text: str = "", **extra) -> dict | None:
    global _n
    if not _wanted(kind, f"{title} {text}"):
        return None
    items = _load()
    _n += 1
    item = {"id": f"a{int(time.time() * 1000)}{_n}", "t": time.time(), "kind": kind,
            "title": " ".join(str(title).split())[:140], "text": str(text).strip()[:500], "state": "open",
            "actions": list(ACTIONS.get(kind, [])) + ["dismiss"], **extra}
    if quiet() and not (extra.get("urgent") or urgent(kind, f"{title} {text}")):
        item["quiet"] = True
    items.append(item)
    try:
        if len(items) > KEEP * 2:          # trim the file now and then
            _rewrite()
        else:
            with open(FILE, "a", encoding="utf-8") as f:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")
    except OSError as e:
        print("alerts: not saved:", repr(e))
    for fn in list(listeners):
        try:
            fn(public(item))
        except Exception as e:
            print("alerts listener:", repr(e))
    return item


def get(aid: str) -> dict | None:
    return next((i for i in _load() if i.get("id") == aid), None)


def find(**match) -> dict | None:
    """The newest alert whose fields equal these (e.g. approval_id=...)."""
    for i in reversed(_load()):
        if all(i.get(k) == v for k, v in match.items()):
            return i
    return None


def update(aid: str, **patch) -> dict | None:
    item = get(aid)
    if not item:
        return None
    item.update(patch)
    try:
        _rewrite()
    except OSError as e:
        print("alerts: not saved:", repr(e))
    for fn in list(update_listeners):
        try:
            fn(public(item))
        except Exception as e:
            print("alerts update listener:", repr(e))
    return item


def recent(limit: int = 100) -> list:
    """Newest first."""
    return [public(i) for i in reversed(_load()[-max(1, min(int(limit or 100), KEEP)):])]
