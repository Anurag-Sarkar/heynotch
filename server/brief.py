"""
Notch speaks up on its own, at the right moments:
  - morning brief: the first time he talks to Notch after BRIEF_TIME (tasks due, printers, messages, jobs)
  - welcome back: the first time he talks to Notch after WELCOME_BACK_HOURS away
  - evening recap: at RECAP_TIME, if he talked to Notch in the last two hours and the robot is online
Each is one Haiku answer (with tools), said after his own question has been answered. Typed questions from the
phone or a computer don't count as "being at the desk". State lives in data/brief.json.
"""

import asyncio
import contextvars
import json
import re
import time
from datetime import datetime

import activity
import config

STATE_FILE = "brief.json"     # inside data/
typed = contextvars.ContextVar("typed", default=False)   # set by desktop_bridge for typed / phone questions

PROMPTS = {
    "morning": ("(system: it's the start of {user}'s day and he just spoke to you. After that, give him a short "
                "spoken morning brief: tasks due today and anything overdue, printers that need him, WhatsApp messages "
                "worth knowing about, finished Claude jobs. Use your tools. 2-4 short sentences, most important first; "
                "leave out anything with nothing to report. Don't repeat your previous answer.)"),
    "welcome": ("(system: {user} is back at his desk after about {hours} hours away. Welcome him back in a few words "
                "and tell him anything important that happened or is due soon (use your tools). 1-3 short sentences; "
                "if nothing matters, just welcome him back. Don't repeat your previous answer.)"),
    "evening": ("(system: it's the end of {user}'s day. Give him a short spoken recap: what got done today, what's still "
                "open for tomorrow, anything urgent. Use your tools. 2-3 short sentences.)"),
}

_running = False


def _state() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _save(st: dict):
    try:
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(st, f)
    except OSError:
        pass


def _past(hhmm: str, now: datetime) -> bool:
    try:
        h, m = (int(x) for x in hhmm.split(":"))
    except ValueError:
        return False
    return (now.hour, now.minute) >= (h, m)


# "bye", "going out", "good night", "chalta hoon"...: he's leaving the desk
BYE = re.compile(r"\b(bye|good ?night|see (?:you|ya)|going out|heading out|i'?m (?:off|leaving|out)|leaving now|"
                 r"gotta go|got to go|signing off|logging off|chalta hoon|chalti hoon|nikal raha|nikalta hoon|"
                 r"kal milte|tata)\b", re.I)


def _dur(mins: float) -> str:
    if mins < 90:
        return f"about {max(1, round(mins / 5) * 5) if mins >= 10 else round(mins)} minutes"
    h = mins / 60
    return f"about {round(h)} hours" if h >= 1.5 else "about an hour"


def on_voice(text: str = "") -> str:
    """brain.reply calls this for every question he asks (typed ones are skipped). Returns a note for THIS answer
    when he's back after being away: Notch then opens with "welcome back" and answers his question in one go.
      - said bye, back within WELCOME_AFTER_BYE_MIN: he never really left -> just answer
      - said bye, back later: welcome back ("gone for about 2 hours")
      - no bye, but silent for WELCOME_BACK_HOURS: welcome back too"""
    if typed.get():
        return ""
    st = _state()
    now_t = time.time()
    now = datetime.now()
    today = now.strftime("%Y-%m-%d")
    last = st.get("last_voice", 0)
    left = st.pop("left_at", None)
    st["last_voice"] = now_t
    away = None
    if left:
        if (now_t - left) / 60 >= config.WELCOME_AFTER_BYE_MIN:
            away = (now_t - left) / 60
    elif config.WELCOME_BACK_HOURS and last and (now_t - last) / 3600 >= config.WELCOME_BACK_HOURS:
        away = (now_t - last) / 60
    if BYE.search(text or ""):
        st["left_at"] = now_t                 # he's heading off: the next time counts from now
    morning = bool(config.BRIEF_TIME and st.get("morning") != today and _past(config.BRIEF_TIME, now))
    if morning:
        st["morning"] = today
    _save(st)
    if morning:                               # the morning brief (after his answer) covers the welcome
        asyncio.get_running_loop().create_task(say("morning"))
        return ""
    if away is None:
        return ""
    activity.log("session", f"he's back after {_dur(away)} away - welcoming him in this answer")
    return (f"\n\n(system: he's back at his desk after {_dur(away)} away"
            + (" - he said bye when he left" if left else "") +
            ". Open your reply with a short, warm welcome back in your personality (a few words, you may mention "
            "how long he was gone), then answer what he just said. Only if something important happened or is due "
            "soon, add one short line about it at the end; never mention things with nothing to report (no 'no "
            "reminders', no 'nothing failing'). If he's just saying bye again, simply say bye.)")


async def _quiet_moment(max_wait: float = 120):
    """Wait until Notch has finished answering and speaking."""
    import brain
    import hub
    waited = 0.0
    calm = 0.0
    while waited < max_wait:
        if brain.active == 0 and not hub.busy():
            calm += 0.5
            if calm >= 1.5:
                return True
        else:
            calm = 0.0
        await asyncio.sleep(0.5)
        waited += 0.5
    return False


async def say(kind: str, **extra):
    global _running
    if _running or not config.USE_HAIKU:
        return
    _running = True
    try:
        if not await _quiet_moment():
            return
        import brain
        import hub
        emotion, text = await brain.reply(PROMPTS[kind].format(user=config.USER_NAME, **extra))
        if text and emotion != "ignore":
            activity.log("session", f"{kind} brief")
            await hub.notify(text, emotion)
    except Exception as e:
        activity.log("error", f"{kind} brief failed: {e!r}")
    finally:
        _running = False


async def run():
    """Evening recap timer."""
    import hub
    while True:
        await asyncio.sleep(30)
        if not config.RECAP_TIME:
            continue
        now = datetime.now()
        today = now.strftime("%Y-%m-%d")
        st = _state()
        if st.get("evening") == today or not _past(config.RECAP_TIME, now):
            continue
        st["evening"] = today            # once a day, even if it's skipped below
        _save(st)
        recent = time.time() - st.get("last_voice", 0) < 2 * 3600
        if hub.clients and recent:
            asyncio.create_task(say("evening"))
