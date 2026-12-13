"""
Print farm announcements: Notch watches the farm and speaks up on its own when something happens.
  - a print finished  -> "KL-P03 finished its print, please clear the plate."
  - a printer error   -> "KL-P05 has an error, please check it."
  - (optional) a printer went offline
It never talks over you: if you're mid-conversation or it's speaking, it waits until things are quiet.
Finished prints are gathered, not announced one by one: after a print finishes Notch waits FARM_GATHER_S for others to
finish too, says them together, and then says "finished" at most once every FARM_DONE_GAP_S (later ones wait and join
the next one). More than FARM_MANY printers at once: "a lot of printers" instead of every name. Errors are said at once.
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


def _names(items) -> str:
    items = sorted(items)
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def _many(items) -> bool:
    return len(items) > max(1, config.FARM_MANY)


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


def events(old: dict, new: dict) -> tuple[list, list, list]:
    """What happened between two checks: (finished, errors, went offline) printer names."""
    done = [n for n, s in new.items() if old.get(n) == "printing" and s in ("plate", "ready")]
    errors = [n for n, s in new.items() if s == "error" and old.get(n) != "error"]
    offline = [n for n, s in new.items() if s == "offline" and old.get(n) not in (None, "offline")]
    return done, errors, offline


def sentences(done, errors, offline) -> list:
    """Short sentences to say. More than FARM_MANY printers: "a lot of printers" instead of reading out every name."""
    said = []
    if done:
        if _many(done):
            said.append("A lot of printers finished their prints and are waiting for you to clear them.")
        else:
            said.append(f"{_names(done)} finished {'its print' if len(done) == 1 else 'their prints'}, "
                        f"please check and clear the plate{'s' if len(done) > 1 else ''}.")
    if errors:
        said.append("A lot of printers have errors, please check the farm." if _many(errors) else
                    f"{_names(errors)} {'has' if len(errors) == 1 else 'have'} an error, please check.")
    if offline:
        said.append("A lot of printers went offline." if _many(offline) else f"{_names(offline)} went offline.")
    return said


def changes(old: dict, new: dict) -> list:
    """What happened between two checks, as sentences (all at once, nothing held back)."""
    done, errors, offline = events(old, new)
    return sentences(done if config.FARM_SAY_DONE else [], errors if config.FARM_SAY_ERRORS else [],
                     offline if config.FARM_SAY_OFFLINE else [])


class Gather:
    """Holds finished prints so they're said together, and not more than once every FARM_DONE_GAP_S.
    Errors and offline printers go out at the next announcement (straight away), with any finished prints waiting."""

    def __init__(self):
        self.done: dict = {}         # printer -> when it finished (not said yet)
        self.errors: set = set()
        self.offline: set = set()
        self.last_done_said = float("-inf")   # nothing said yet

    def add(self, done, errors, offline, now: float):
        for n in done:
            self.done.setdefault(n, now)
        self.errors |= set(errors)
        self.offline |= set(offline)

    def take(self, states: dict, now: float) -> list:
        """Sentences to say now ([] = nothing yet). `states` is the farm right now."""
        # a finished printer that's printing again was cleared already: nothing to say about it
        for n in [n for n in self.done if states.get(n) == "printing"]:
            self.done.pop(n)
        urgent = bool(self.errors or self.offline)
        done_due = bool(self.done) and (now - min(self.done.values()) >= config.FARM_GATHER_S
                                        and now - self.last_done_said >= config.FARM_DONE_GAP_S)
        if not urgent and not done_due:
            return []
        # finished prints ride along with an error only when they could have been said anyway (not inside the gap)
        say_done = self.done and (done_due or now - self.last_done_said >= config.FARM_DONE_GAP_S)
        done = list(self.done) if say_done else []
        out = sentences(done, sorted(self.errors), sorted(self.offline))
        if done:
            self.done.clear()
            self.last_done_said = now
        self.errors.clear()
        self.offline.clear()
        return out


async def run():
    global _last
    gather = Gather()
    while True:
        await asyncio.sleep(max(10, config.FARM_POLL_S))
        if not config.FARM_WATCH:
            _last = None
            gather = Gather()
            continue
        try:
            raw = await mcp_client.call(TOOL, {})
            if raw.startswith("ERROR"):
                continue
            now = _states(json.loads(raw))
        except Exception as e:
            print("farm watch:", repr(e))
            continue
        t = time.time()
        if _last is not None:
            done, errors, offline = events(_last, now)
            gather.add(done if config.FARM_SAY_DONE else [], errors if config.FARM_SAY_ERRORS else [],
                       offline if config.FARM_SAY_OFFLINE else [], t)
            try:
                import automations
                if done:
                    automations.fire("print_finished", done)
                if errors:
                    automations.fire("print_error", errors)
            except Exception as e:
                print("farm triggers:", repr(e))
        _last = now
        pending = gather.take(now, t)
        if not pending:
            continue
        try:
            import alerts
            alerts.add("printer", "Print farm", " ".join(pending))
        except Exception as e:
            print("farm alert:", repr(e))
        if _quiet_now():
            activity.log("session", f"print farm (quiet hours, not said): {' '.join(pending)}")
            continue
        for _ in range(60):                      # wait up to ~2 min for a quiet moment
            if is_idle():
                break
            await asyncio.sleep(2)
        text = "Print farm update: " + " ".join(pending)
        if say:
            await say(text, "print farm update")
        else:
            await hub.notify(text, "happy" if "error" not in text else "surprised", source="printer")
