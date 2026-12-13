"""
Print farm announcements: Notch watches the farm and speaks up on its own when something happens.
  - a print finished  -> "KL-P03 finished its print, please clear the plate."
  - a printer error   -> "KL-P05 has an error, please check it."
  - (optional) a printer went offline
It never talks over you: if you're mid-conversation or it's speaking, it waits until things are quiet.
Settings (website -> Settings -> Print farm announcements): on/off, how often to check, which events, quiet hours.
"""

import asyncio
import json
import time

import activity
import config
import hub
import mcp_client

TOOL = "print_farm__farm_overview"
is_idle = lambda: True          # set by server.py: no chat going on and Notch isn't talking
say = None                       # set by server.py: speak a fact in Notch's personality (else plain)
_last: dict | None = None        # printer -> state at the previous check


def _states(data: dict) -> dict:
    p = data.get("printers", {})
    out = {}
    for key, state in (("withErrors", "error"), ("plateNeedsClearing", "plate"), ("readyForNextJob", "ready"),
                       ("printing", "printing"), ("offline", "offline")):
        for name in p.get(key) or []:
            name = name.get("name", str(name)) if isinstance(name, dict) else str(name)
            out.setdefault(name, state)          # first bucket wins: an error beats "printing"
    return out


def _names(items: list) -> str:
    items = sorted(items)
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def _quiet_now() -> bool:
    """Quiet hours like "23-8" (no announcements from 11 pm to 8 am). Empty = always allowed."""
    q = (config.FARM_QUIET or "").strip()
    if "-" not in q:
        return False
    try:
        a, b = (int(x) for x in q.split("-", 1))
    except ValueError:
        return False
    h = time.localtime().tm_hour
    return a <= h < b if a < b else (h >= a or h < b)


def changes(old: dict, new: dict) -> list:
    """What happened between two checks, as short sentences to say."""
    done = [n for n, s in new.items() if old.get(n) == "printing" and s in ("plate", "ready")]
    errors = [n for n, s in new.items() if s == "error" and old.get(n) != "error"]
    offline = [n for n, s in new.items() if s == "offline" and old.get(n) not in (None, "offline")]
    said = []
    if done and config.FARM_SAY_DONE:
        said.append(f"{_names(done)} finished {'its print' if len(done) == 1 else 'their prints'}, "
                    f"please check and clear the plate{'s' if len(done) > 1 else ''}.")
    if errors and config.FARM_SAY_ERRORS:
        said.append(f"{_names(errors)} {'has' if len(errors) == 1 else 'have'} an error, please check.")
    if offline and config.FARM_SAY_OFFLINE:
        said.append(f"{_names(offline)} went offline.")
    return said


async def run():
    global _last
    pending: list = []
    while True:
        await asyncio.sleep(max(10, config.FARM_POLL_S))
        if not config.FARM_WATCH:
            _last = None
            continue
        try:
            raw = await mcp_client.call(TOOL, {})
            if raw.startswith("ERROR"):
                continue
            now = _states(json.loads(raw))
        except Exception as e:
            print("farm watch:", repr(e))
            continue
        if _last is not None:
            pending += changes(_last, now)
            try:
                import automations
                done = [n for n, s in now.items() if _last.get(n) == "printing" and s in ("plate", "ready")]
                errors = [n for n, s in now.items() if s == "error" and _last.get(n) != "error"]
                if done:
                    automations.fire("print_finished", done)
                if errors:
                    automations.fire("print_error", errors)
            except Exception as e:
                print("farm triggers:", repr(e))
        _last = now
        if not pending:
            continue
        try:
            import alerts
            alerts.add("printer", "Print farm", " ".join(pending))
        except Exception as e:
            print("farm alert:", repr(e))
        if _quiet_now():
            activity.log("session", f"print farm (quiet hours, not said): {' '.join(pending)}")
            pending = []
            continue
        for _ in range(60):                      # wait up to ~2 min for a quiet moment
            if is_idle():
                break
            await asyncio.sleep(2)
        text = "Print farm update: " + " ".join(pending)
        pending = []
        if say:
            await say(text, "print farm update")
        else:
            await hub.notify(text, "happy" if "error" not in text else "surprised")
