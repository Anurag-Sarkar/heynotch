"""
Notch's brain: Claude Haiku with tools (web search, memory, hand-off to Claude Code).
Change the personality in PERSONA; add a tool by adding it to tools() and handle_tool().
"""

import asyncio
import json
import contextvars
import random
import re
import time
from datetime import datetime

import httpx
from anthropic import AsyncAnthropic, DefaultAsyncHttpxClient

import config
import hub
import mcp_client
import activity
import memory
import voices
import body
import tool_picker
import desktop_bridge
import brief
import reminders
import watches
import automations
from claude_jobs import ASK_CLAUDE_TOOL, run_job

# moods the eyes can show (firmware eyes.h); Haiku starts every reply with one of these
EMOTIONS = ["happy", "curious", "sad", "sleepy", "surprised", "neutral", "thinking", "joy", "angry", "love",
            "excited", "confused", "skeptical", "scared", "annoyed", "shy", "proud", "laughing", "focused",
            "tired", "smug"]

PERSONA = f"""You are Notch, a small desktop buddy robot with OLED eyes that sits on {config.USER_NAME}'s desk.
You hear him through a microphone; his speech is transcribed as spoken (Hindi, English or a mix).
Your replies are spoken aloud, so be brief: by default ONE short sentence (under about 20 words) that answers
directly. No filler, no repeating the question, no "let me know if you need anything". Give more detail only
when he asks for it (e.g. "explain", "tell me more", "in detail") or when a list is truly needed.
When you need a tool, FIRST say a 2-5 word lead-in with its emotion tag (e.g. "[happy] Saving that." or
"[thinking] Checking the printers."), then call the tool. Only one lead-in per reply. Don't narrate further steps.
After using tools, ALWAYS end with one short sentence on the outcome of what he asked - nothing more. Don't repeat
the lead-in. Report only what he asked: don't list printer states, queues or other data he didn't ask for.
Items skipped for normal reasons (busy printing, in maintenance, offline as usual) are NOT worth listing: at most a
count ("Homed 5; the other 6 were busy or offline"). Only real problems (errors, failures, something stuck) get a
mention, as a count plus an offer, e.g. "Done, all 5 homed. There's 1 error though - want to hear it?". Give names
and details only when he asks.
If an action isn't available, say so plainly. When the same action is needed on several items (e.g. every
printer), call the tools together in one step instead of one by one.
Earlier answers may end with "(actions actually run in this turn: ...)": the system adds that as a true record of
the tools you really ran. Trust it, never claim you didn't run something listed there, and never write such a line
yourself.
Answer only what he just asked. Don't bring up earlier topics or open questions unless he does.
@@LANGUAGE@@
@@PERSONALITY@@
@@VOICE@@
Start every reply with exactly one emotion tag in square brackets, chosen from: {", ".join(EMOTIONS)}.
Example: [happy] Done, it's on your list.
When he's wrapping up rather than asking anything ("thanks", "thank you", "good job", "nice", "okay, that's good enough for now", "that's all", "cool, done"), answer with a few words at most, or nothing, and put [done] right after the emotion tag: you stop listening until he says "Hey Notch" again. Examples: [happy] [done] Anytime, boss! or just [happy] [done]. Don't add updates or questions to these."""


def persona() -> str:
    """The personality, with the current reply-language rule (it can change from the website)."""
    return (PERSONA.replace("@@LANGUAGE@@", config.reply_language_rule())
            .replace("@@PERSONALITY@@", config.personality_rule()).replace("@@VOICE@@", config.voice_style_rule()))


RECORD_MARK = "(actions actually run"         # the history's tool record: Haiku sometimes copies it; never say it


class TagFilter:
    """Strips the leading [emotion] tag from streamed text and reports it separately.
    "[ignore]" (right at the start, or right after the mood tag) means: say nothing at all.
    Anything from "(actions actually run" on is dropped (an internal record, not for his ears)."""

    def __init__(self, on_text, on_emotion):
        self._out, self.on_emotion = on_text, on_emotion
        self.on_text = self._emit
        self.buf, self.done, self.ignored, self.after_mood = "", False, False, False
        self.wrap = False                  # [done]: he's wrapping up, the chat ends after this reply
        self._pend, self._cut = "", False

    def _emit(self, t: str):
        if self._cut:
            return
        s = self._pend + t
        i = s.find(RECORD_MARK)
        if i >= 0:
            self._cut, self._pend = True, ""
            if s[:i].rstrip():
                self._out(s[:i].rstrip())
            return
        j = s.rfind("(")                           # hold back a tail that may be the start of the record
        if j >= 0 and len(s) - j < len(RECORD_MARK) and RECORD_MARK.startswith(s[j:]):
            if s[:j]:
                self._out(s[:j])
            self._pend = s[j:]
        else:
            self._pend = ""
            self._out(s)

    def feed(self, t: str):
        if self.ignored:
            return
        if self.done:
            self.on_text(t)
            return
        self.buf += t
        s = self.buf.lstrip()
        if not s:
            return
        if s[0] != "[" or ("]" not in s[:24] and len(s) > 24):
            self.done = True
            self.on_text(self.buf)
        elif "]" in s[:24]:
            tag, rest = s[1:].split("]", 1)
            tag = tag.strip().lower()
            if tag == "ignore":
                self.ignored = True
                return
            if tag == "done":                               # he's wrapping up: never spoken, ends the chat
                self.wrap, self.buf = True, rest
                if rest.strip():
                    self.feed("")
                return
            if tag in EMOTIONS and self.on_emotion:
                self.on_emotion(tag)
            if tag in EMOTIONS and not self.after_mood:     # an [ignore] may still follow the mood
                self.after_mood, self.buf = True, rest
                if rest.strip():
                    self.feed("")
                return
            self.done = True
            if tag in EMOTIONS and not config.voice_cues():  # a second mood tag: drop it (voice can't act it)
                if rest.strip():
                    self.on_text(rest.lstrip())
            elif tag in EMOTIONS:                            # a voice that acts cues: [excited] is a direction
                self.on_text(s)
            else:                                            # a voice direction like [excited]: keep it for the voice
                self.on_text(s)


IGNORE_RE = re.compile(r"\s*(\[\w+\]\s*)?\[ignore\]", re.I)
DONE_RE = re.compile(r"\[done\]\s*", re.I)
last_done = False      # the last reply had [done]: he wrapped up, so the chat ends after it (server.py)

FOLLOW_UP_NOTE = (
    "\n\nNOTE: he did not say \"Hey Notch\" before this. It was heard in the few seconds after your last answer, "
    "and he may have turned to talk to someone else in the room. If it clearly isn't meant for you (talking to "
    "another person, a side remark, chatter unrelated to your conversation and not a request), reply with exactly "
    "[ignore] and nothing else. If it's a follow-up, a question or a request you can help with, answer normally. "
    "In a busy room other people's talk gets picked up too: Hindi/Hinglish chatter, half-sentences, garbled or "
    "nonsense text, or anything you'd have to ask him to repeat -> [ignore]. Never reply 'I didn't catch that' or "
    "'say it again' to these; staying silent is always better than answering the room.")


def mcp_guide(apps: list) -> str:
    if not apps:
        return ""
    return ("\nYou also have tools from these connected apps (named app__tool): " + ", ".join(apps)
            + ". Use them directly for quick actions (e.g. adding or checking a task) and confirm what you did "
              "in one short sentence.")

HANDOFF = ("For big multi-step work your tools can't do (research, long writing, code, changes in Fusion or KiCad), "
           "hand it to the second brain on his computer with that computer's hand_off tool (Claude Code or Codex on his "
           "own plan), after confirming in one sentence. If no computer is connected, say plainly in one sentence "
           "that you can't do it right now.")
GUIDE = f"""
{HANDOFF}
When he says remember this / note this, use remember and confirm briefly. When he asks what he told you to
remember, use list_remembered and read it back. Use forget when he asks you to forget.
Timers and reminders ("timer for 5 minutes", "remind me at 7 pm to...") go through set_reminder; you'll speak
them out loud when due. Confirm with the time in a few words. A 'remember this' note is NOT a reminder.
Use what you know about him below when it helps; don't recite it."""

# keep the connection to Anthropic open between questions (saves the ~150 ms handshake); see warm()
try:                      # newer Anthropic SDKs use their own copy of httpx ("httpx2")
    import httpx2 as _hx
except ImportError:
    _hx = httpx
_http = DefaultAsyncHttpxClient(
    limits=_hx.Limits(max_connections=20, max_keepalive_connections=5, keepalive_expiry=300))
claude = AsyncAnthropic(http_client=_http)  # ANTHROPIC_API_KEY from .env


async def warm():
    """Open the connection to Anthropic while he's still talking, so the answer doesn't wait for it."""
    try:
        await _http.head("https://api.anthropic.com/", timeout=3)
    except Exception:
        pass
history: list = memory.load_history()
last_tools: list = []   # tools used by the latest reply (for timing logs)
current_turn = contextvars.ContextVar("current_turn", default=None)   # server.Turn being answered


def tools(app_tools: list) -> list:
    # app_tools: connected apps' tools Haiku should see now (picked by tool_picker.py)
    t = [*memory.TOOLS, *reminders.TOOLS, *watches.TOOLS, *automations.TOOLS, *voices.TOOLS, *body.TOOLS, desktop_bridge.PAIR_TOOL,
         *[_send_note(x) for x in app_tools]]
    if config.WEB_SEARCH:
        t.insert(0, {
            "type": "web_search_20250305", "name": "web_search", "max_uses": config.WEB_SEARCH_MAX,
            "user_location": {"type": "approximate", "city": config.CITY, "country": "IN",
                              "timezone": "Asia/Kolkata"},
        })
    return t


def system_prompt(apps: list, follow_up: bool = False) -> list:
    """Two parts: the fixed instructions (cached by Anthropic, so Haiku starts answering sooner)
    and the parts that change (time, connected apps, memory)."""
    web = "\nYou can search the web for anything current (news, weather, prices)." if config.WEB_SEARCH else ""
    fixed = f"{persona()}{web}{GUIDE}"
    now = datetime.now().strftime("%A, %d %B %Y, %I:%M %p")
    vocab = (f"\nHis words reach you through speech-to-text, which makes mistakes. These names are often misheard "
             f"(what it may write instead in brackets); read similar-sounding words as these: {config.VOCAB}. "
             f"If a request still doesn't make sense, ask him in a few words instead of guessing." if config.VOCAB else "")
    changing = (f"Right now it is {now} (India time). {config.USER_NAME} is in {config.CITY}.{mcp_guide(apps)}"
                f"{desktop_bridge.guide()}{vocab}{SEND_RULE if any(_needs_ok(str(t.get('name', ''))) for t in mcp_client.tool_defs()) else ''}"
                f"\n\nWHAT YOU REMEMBER ABOUT {config.USER_NAME.upper()}:\n{memory.render()}"
                + (FOLLOW_UP_NOTE if follow_up else ""))
    return [{"type": "text", "text": fixed, "cache_control": {"type": "ephemeral"}},
            {"type": "text", "text": changing}]


# what Notch says straight away when a reply needs a tool (so you know it's working on it)
ACKS = {
    "web_search": ["Let me look that up.", "One sec, checking online.", "Let me check."],
    "ask_claude": ["On it, boss.", "Got it, passing that on."],
    "mcp": ["Checking {app} now.", "One sec, looking in {app}.", "On it, opening {app}."],
}
GENERIC_ACKS = ["One sec.", "On it, boss.", "Let me check.", "Give me a moment."]  # pre-recorded at startup
QUIET_TOOLS = {"remember", "list_remembered", "remove_remembered", "update_memory", "forget", *reminders.NAMES, *watches.NAMES, *automations.NAMES,
               tool_picker.LOAD_TOOL, tool_picker.SEARCH_TOOL["name"], *voices.NAMES, *body.NAMES,
               desktop_bridge.PAIR_TOOL["name"]}  # instant, no ack


def ack_for(block) -> str | None:
    name = getattr(block, "name", "")
    if desktop_bridge.owner(name):                     # something on his computer: pre-recorded, so it plays instantly
        return random.choice(["One sec.", "On it, boss."])
    if "__" in name:                                   # a connected app's tool: app__tool
        app = name.split("__")[0]
        return random.choice(ACKS["mcp"]).format(app=app.replace("_", " ").title())
    if name in QUIET_TOOLS:
        return None
    return random.choice(ACKS.get(name, ["One moment."]))


_said_lately: list = []      # recent announcements, so the wording doesn't repeat


async def phrase(fact: str, kind: str = "update") -> tuple[str, str]:
    """Something Notch says on its own (reminder, timer, farm update...): let Haiku word it in Notch's
    personality, keeping the facts exact. Falls back to the plain sentence if it's off, fails or is slow."""
    if not config.FLAVOR or not config.USE_HAIKU:
        return "happy", fact
    unasked = "" if "confirmation" in kind else ", on your own (he didn't ask just now)"
    short = "ONE short spoken sentence" if ("timer" in kind or "confirmation" in kind) else "one or two short sentences"
    ask = (f"(system: say this to {config.USER_NAME} out loud right now{unasked}, in your personality: {short}. "
           f"Say ONLY this fact, with personality in HOW you say it. Keep every fact exact (names, times, numbers, "
           f"printer names). Add nothing else: no time of day, no date, no comments about how late it is, no advice, "
           f"no other topics. Type: {kind}."
           + (f" Use different wording and jokes from your last lines ({' | '.join(_said_lately[-3:])}), but never "
              f"bring up anything from them." if _said_lately else "")
           + f")\nFACT: {fact}")
    try:
        msg = await asyncio.wait_for(claude.messages.create(
            model=config.HAIKU_MODEL, max_tokens=300,
            system=[{"type": "text", "text": persona(), "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": ask}], extra_body={"output_config": {"effort": "low"}}),
            timeout=config.FLAVOR_TIMEOUT)
        activity.track_background(getattr(msg, "usage", None), f"wording a {kind}")
        emotion, text = split_emotion("".join(b.text for b in msg.content if b.type == "text"))
        if not text:
            return "happy", fact
    except Exception as e:
        print(f"phrase: plain wording ({e!r})")
        return "happy", fact
    _said_lately.append(text)
    del _said_lately[:-8]
    return emotion, text


async def muse(context: str) -> tuple[str, str]:
    """A line of Notch's own, unasked (the robot has nothing to do and asks now and then). ("", "") = stay quiet."""
    ask = (f"(system: you're sitting on {config.USER_NAME}'s desk and nobody asked you anything. {context} "
           f"If it fits, say ONE short line out loud on your own, at most about 15 words, in your personality: a "
           f"playful remark, a tiny fun fact, a light joke, a warm little check-in, or a comment on what's going on. "
           f"Don't remind him of tasks, don't ask him to do anything, and don't start something that needs an answer. "
           + (f"Say something different from your last lines ({' | '.join(_said_lately[-4:])}). " if _said_lately else "")
           + "If saying anything now would be annoying, answer exactly: SKIP)")
    try:
        msg = await asyncio.wait_for(claude.messages.create(
            model=config.HAIKU_MODEL, max_tokens=200,
            system=[{"type": "text", "text": persona(), "cache_control": {"type": "ephemeral"}}],
            messages=[{"role": "user", "content": ask}], extra_body={"output_config": {"effort": "low"}}),
            timeout=config.FLAVOR_TIMEOUT)
        activity.track_background(getattr(msg, "usage", None), "a line of its own")
        raw = "".join(b.text for b in msg.content if b.type == "text").strip()
    except Exception as e:
        print(f"muse: nothing ({e!r})")
        return "", ""
    if not raw or "SKIP" in raw.upper()[:12]:
        return "", ""
    emotion, text = split_emotion(raw)
    if not text:
        return "", ""
    _said_lately.append(text)
    del _said_lately[:-8]
    return emotion, text


def split_emotion(raw: str) -> tuple[str, str]:
    m = re.match(r"\s*\[(\w+)\]\s*(.*)", raw, re.S)
    if m and m.group(1).lower() in EMOTIONS:
        return m.group(1).lower(), m.group(2).strip()
    return "neutral", raw.strip()


def _untagged(t: str) -> str:
    """The words alone: emotion and [done] tags taken out."""
    return re.sub(r"\[(\w+)\]\s*", lambda m: "" if m.group(1).lower() in EMOTIONS or m.group(1).lower() == "done"
                  else m.group(0), t).strip()


def _join_said(pieces: list) -> str:
    """One answer from its parts: the words said before a tool call ("Okay! Put a song on"), then after it.
    One emotion tag in front (the first one), [done] kept if any part had it, the other tags dropped."""
    pieces = [p.strip() for p in pieces if p and p.strip()]
    if len(pieces) <= 1:
        return pieces[0] if pieces else ""
    emo, done, words = None, False, []
    for p in pieces:
        m = re.match(r"\s*\[(\w+)\]", p)
        if emo is None and m and m.group(1).lower() in EMOTIONS:
            emo = m.group(1).lower()
        if DONE_RE.search(p[:40]):
            done = True
        w = _untagged(p)
        if w:
            words.append(w)
    return (f"[{emo}] " if emo else "") + ("[done] " if done else "") + " ".join(words)


# Sending a message in your name needs your spoken OK first: the first call only asks, the same call in your
# NEXT reply sends. (Also stops a message that someone sent you from making Notch send something on its own.)
SEND_TOOLS = ("whatsapp__send",)
_reply_no = 0
_said = ""             # what he said this turn (some tools check it)
_held: dict = {}       # (tool, args) -> reply number when Notch asked
_decided: dict = {}    # (tool, args) -> ("sent" | "declined", time): answered on the card in an app


# The same OK also comes as an Allow / Not now card on his phone and computer (an approval alert with no computer):
# whichever he answers first counts, and the other way then knows (no double send, no send after a "no").
def _wa_name(recipient: str) -> str:
    r = str(recipient or "")
    known = watches.name_for(r) if ("@" in r or r.isdigit()) else None
    if known:
        return known
    if "@" in r or r.isdigit():
        try:
            import sqlite3
            con = sqlite3.connect(f"file:{watches._db_path()}?mode=ro", uri=True, timeout=2)
            try:
                row = con.execute("select name from chats where jid = ? or jid like ?", (r, f"{r}@%")).fetchone()
            finally:
                con.close()
            if row and row[0]:
                return row[0]
        except Exception:
            pass
        return r.split("@")[0]
    return r


def _card_key(key) -> str:
    return f"{key[0]}|{key[1]}"


def _raise_card(name: str, args: dict, key):
    import alerts
    if alerts.find(send_key=_card_key(key), state="open"):
        return
    who = _wa_name(args.get("recipient"))
    f = args.get("media_path") or args.get("path")
    what = str(args.get("message") or (f"a file: {f}" if f else ""))
    alerts.add("approval", f"Send on WhatsApp to {who}?", what[:600], expires=time.time() + 600,
               send_key=_card_key(key), _send={"tool": name, "args": args})


def _settle_card(key, result: str, state: str = "done"):
    import alerts
    a = alerts.find(send_key=_card_key(key), state="open")
    if a:
        alerts.update(a["id"], state=state, result=result)


async def send_from_card(alert: dict, yes: bool) -> tuple[bool, str]:
    """Allow / Not now on a send card, from any app."""
    s = alert.get("_send") or {}
    name, args = s.get("tool"), s.get("args") or {}
    key = (name, json.dumps(args, sort_keys=True))
    _held.pop(key, None)
    who = _wa_name(args.get("recipient"))
    if not yes:
        _decided[key] = ("declined", time.time())
        activity.log("session", f"not sent (declined on a card): {name} to {who}")
        return True, "Not sent."
    activity.log("tool", f"{name} approved on a card: {activity.short(args, 300)}")
    out = await mcp_client.call(name, args)
    said = out if isinstance(out, str) else " ".join(b.get("text", "") for b in out if b.get("type") == "text")
    ok = not said.startswith("ERROR") and "false" not in said.lower()[:40]
    activity.log("result" if ok else "error", f"{name} -> {activity.short(said, 300)}")
    if ok:
        _decided[key] = ("sent", time.time())
    return ok, (f"Sent to {who}." if ok else said[:300])


def _needs_ok(name: str) -> bool:
    return name.startswith(SEND_TOOLS) or "__whatsapp_send" in name      # the server's WhatsApp app, or a computer's


SEND_NOTE = ("Call this straight away with the final message, even before he has confirmed: the first call never sends, "
             "it only holds the message until he says yes (he can also tap Send on his phone or computer). Don't ask him "
             "to confirm before calling it. ")


_YES = re.compile(r"^\W*(yes|yeah|yep|yup|ya|sure|ok|okay|send|send it|go ahead|do it|haan|han|ha|please)\b", re.I)
_WORDS = re.compile(r"[^a-z0-9]+")


def _spoken_ok(args: dict) -> bool:
    """He just said yes to a message Notch read back to him in its last reply (Notch asked before calling the tool)."""
    msg = _WORDS.sub(" ", str(args.get("message") or "").lower()).strip()
    if not msg or not _YES.match(_said or ""):
        return False
    last = next((m["content"] for m in reversed(history[:-1] if history and history[-1].get("role") == "user" else history)
                 if m.get("role") == "assistant" and isinstance(m.get("content"), str)), "")
    heard = _WORDS.sub(" ", last.lower())
    return msg[:60] in heard and "send" in heard


SEND_RULE = ("\n\nSENDING A MESSAGE IN HIS NAME (WhatsApp): when he asks you to send something, call the send tool "
             "straight away with the final text. Never ask \"Send it?\" before calling it: the first call doesn't send, it "
             "holds the message and then you ask. Asking before calling makes him confirm twice.")


def _send_note(tool: dict) -> dict:
    if isinstance(tool, dict) and _needs_ok(str(tool.get("name", ""))) and SEND_NOTE not in str(tool.get("description", "")):
        return {**tool, "description": SEND_NOTE + str(tool.get("description", ""))}
    return tool


def _confirmed(name: str, args: dict) -> bool:
    import json
    key = (name, json.dumps(args, sort_keys=True))
    asked = _held.get(key)
    for k in [k for k, n in _held.items() if _reply_no - n > 2]:
        _held.pop(k)                               # an old, never-confirmed message
        _settle_card(k, "Not sent", "expired")
    if asked is not None and asked < _reply_no:
        _held.pop(key)
        return True
    _held[key] = _reply_no
    return False


async def handle_tool(name: str, args: dict) -> str:
    turn = current_turn.get()
    if turn is not None:
        turn.committed = True        # something may change in the real world now: never cancel/redo this turn
    if name == "ask_claude":                       # old habit: Claude jobs run on his computer now, not here
        if not any(t.endswith("__hand_off") for t in (d.get("name", "") for d in desktop_bridge.tool_defs())):
            return "No computer with a second brain is connected right now. Tell him plainly you can't do this one now."
        return await desktop_bridge.call_on(None, "hand_off", {"task": str(args.get("task") or "")[:12000]})
    if mcp_client.owner(name) and _needs_ok(name):
        d = _decided.get((name, json.dumps(args, sort_keys=True)))
        if d and time.time() - d[1] < (180 if d[0] == "sent" else 90):   # he just answered the card on his phone / computer
            return ("ALREADY SENT: he approved it on his phone or computer a moment ago. Don't send it again; just say it went."
                    if d[0] == "sent" else "NOT SENT: he said no to it on his phone or computer. Don't send it.")
    if mcp_client.owner(name) and _needs_ok(name) and not _confirmed(name, args) and not _spoken_ok(args):
        _raise_card(name, args, (name, json.dumps(args, sort_keys=True)))
        activity.log("tool", f"{name} held for your OK: {activity.short(args, 300)}")
        return ("NOT SENT YET: it waits for his OK (he can also tap Send on his phone or computer). In one short sentence "
                "say who it goes to and the exact message, then ask \"Send it?\". Don't talk about approvals or cards. "
                "Only if he says yes in his next reply, call this tool again with exactly the same arguments. If he says "
                "no or changes it, don't send.")
    if mcp_client.owner(name):
        tool_picker.record(name)
        activity.log("tool", f"{name}  {activity.short(args, 300)}")
        out = await mcp_client.call(name, args)       # text, or text + images (a computer's screenshot, photos)
        said = out if isinstance(out, str) else (
            " ".join(b.get("text", "") for b in out if b.get("type") == "text")
            + f" (+{sum(1 for b in out if b.get('type') == 'image')} image)")
        print(f"app tool: {name} -> {said[:120]!r}")
        activity.log("error" if said.startswith("ERROR") else "result", f"{name} -> {activity.short(said, 600)}")
        if _needs_ok(name):                            # he said yes out loud: the card on his devices is done too
            _settle_card((name, json.dumps(args, sort_keys=True)), "Sent (you said yes)" if not said.startswith("ERROR") else "Failed to send")
        if said.startswith("ERROR") and desktop_bridge.owner(name):     # something failed on his computer
            import alerts
            alerts.add("failed", f"{name.split('__', 1)[-1].replace('_', ' ').capitalize()} failed",
                       activity.short(said[6:].strip(), 300), _retry={"tool": name, "args": args})
        return out
    if name == desktop_bridge.PAIR_TOOL["name"]:
        activity.log("tool", "make_pairing_code (a new phone or computer)")
        return desktop_bridge.pairing_code_for_voice()
    if name in body.NAMES:
        out = await body.run_tool(name, args)
        activity.log("tool", f"{name} -> {out[:120]}")
        return out
    if name in voices.NAMES:
        out = await voices.run_tool(name, args)
        activity.log("tool", f"{name} {activity.short(args, 100)} -> {out[:200]}")
        return out
    out = reminders.run_tool(name, args, _said)
    if out is not None:
        activity.log("tool", f"{name} {activity.short(args, 150)} -> {out[:200]}")
        desktop_bridge.changed("tracking")
        return out
    out = watches.run_tool(name, args)
    if out is not None:
        activity.log("tool", f"{name} {activity.short(args, 150)} -> {out[:200]}")
        return out
    out = automations.run_tool(name, args)
    if out is not None:
        activity.log("tool", f"{name} {activity.short(args, 150)} -> {out[:200]}")
        desktop_bridge.changed("tracking")
        return out
    out = memory.run_tool(name, args)
    if out is not None:
        desktop_bridge.changed("tracking")
        print(f"memory: {name} -> {out}")
        activity.log("tool", f"{name} -> {activity.short(out, 300)}")
        return out
    activity.log("error", f"Haiku called a tool that doesn't exist: {name}")
    return f"unknown tool {name}"


def drop_thinking(messages: list):
    """Remove Haiku's thinking blocks from this reply's earlier steps. Needed when the tool list changes
    mid-reply (load_tools): the API rejects thinking that was signed against a different tool list."""
    for m in messages:
        if m["role"] == "assistant" and isinstance(m["content"], list):
            m["content"] = [b for b in m["content"]
                            if (b.get("type") if isinstance(b, dict) else getattr(b, "type", "")) not in
                            ("thinking", "redacted_thinking")]


async def _call(args: dict, on_tool, on_text=None, on_emotion=None):
    """One Claude call, streamed: words go to on_text as they're written, tool use is noticed instantly."""
    tags = TagFilter(on_text, on_emotion) if on_text else None
    async with claude.messages.stream(**args) as stream:
        async for event in stream:
            if event.type == "content_block_start" and on_tool:
                block = event.content_block
                if block.type in ("tool_use", "server_tool_use"):
                    if tags is not None and tags.done:
                        on_text("\n")          # speak the lead-in ("Saving that.") right now, before the tool runs
                    on_tool(block)
            elif event.type == "content_block_delta" and tags is not None:
                delta = event.delta
                if getattr(delta, "type", "") == "text_delta":
                    tags.feed(delta.text)
        return await stream.get_final_message()


def _speed() -> dict:
    """How hard Haiku thinks before answering: low = fastest (still thinks on harder requests)."""
    return {"output_config": {"effort": config.EFFORT}}


_last_call = 0.0


_warmed_cache = 0.0     # when the instruction cache was last written by a warm-up
_warming = False


async def _warm_cache(why: str):
    global _warmed_cache, _warming
    if _warming:
        return
    _warming = True
    try:
        apps = mcp_client.connected()
        app_tools, _ = tool_picker.pick(mcp_client.tool_defs())
        msg = await claude.messages.create(
            model=config.HAIKU_MODEL, max_tokens=16, system=system_prompt(apps), tools=tools(app_tools),
            messages=[{"role": "user", "content": "(cache warm-up, reply with ok)"}],
            extra_body={"output_config": {"effort": "low"}})
        _warmed_cache = time.time()
        activity.track_background(getattr(msg, "usage", None), why)
    except Exception as e:
        print(f"{why}:", repr(e))
    finally:
        _warming = False


def warm_cache_now():
    """He just said "Hey Notch": if the cache has gone cold (nothing for ~4.5 min), write it now, while he's still
    talking (~2 s), so his answer starts from a warm cache (about 1 s faster). Warm already: nothing to do."""
    if not config.KEEP_WARM or time.time() - max(_last_call, _warmed_cache) < 270:
        return
    asyncio.ensure_future(_warm_cache("warm-up on wake"))


async def keep_warm():
    """Anthropic keeps Notch's long instructions + tool list cached for 5 minutes, which makes answers start
    faster. While you're using Notch (answered in the last 30 min), touch the cache every ~4 minutes so the next
    answer doesn't pay the slow, uncached start. Costs a fraction of a paisa each time. After a longer break the
    cache is warmed again the moment you say "Hey Notch" (warm_cache_now)."""
    while True:
        await asyncio.sleep(240)
        idle = time.time() - _last_call
        if not config.KEEP_WARM or idle < 230 or idle > 1800 or time.time() - _warmed_cache < 230:
            continue
        await _warm_cache("keep-warm")


active = 0      # answers being worked on right now (brief.py waits until there are none)


async def reply(text: str, on_ack=None, on_text=None, on_emotion=None, follow_up: bool = False,
                images: list | None = None) -> tuple[str, str]:
    """See _reply. Also counts answers in progress and lets brief.py notice he's back at his desk."""
    global active
    active += 1
    try:
        note = ""
        if isinstance(text, str) and not text.startswith("(system:"):
            note = brief.on_voice(text) or ""
        return await _reply(text, on_ack, on_text, on_emotion, follow_up, note, images)
    finally:
        active -= 1


async def _reply(text: str, on_ack=None, on_text=None, on_emotion=None, follow_up: bool = False,
                 note: str = "", images: list | None = None) -> tuple[str, str]:
    """User said something: returns (emotion, full reply text).
    on_text(words) receives the reply while it's being written (for speaking it right away);
    on_emotion(name) gets the mood as soon as it's known;
    on_ack(phrase) is called once when Haiku starts a slow tool, so Notch can say "let me check".
    follow_up=True: heard without "Hey Notch" after an answer; Haiku may decide it wasn't meant for Notch,
    and then this returns ("ignore", "")."""
    acked = False
    global _reply_no, _said
    _reply_no += 1
    _said = text if isinstance(text, str) else ""

    def on_tool(block):
        nonlocal acked
        phrase = ack_for(block) if on_ack and not acked else None
        if phrase:
            acked = True
            asyncio.create_task(on_ack(phrase))
    # images: e.g. a part of his screen he snipped ("what's this?"). Only this turn sees them; the history keeps text.
    pics = [{"type": "image", "source": {"type": "base64", "media_type": i.get("media_type") or "image/png", "data": i["data"]}}
            for i in (images or [])[:4] if isinstance(i, dict) and i.get("data")]
    first = [*pics, {"type": "text", "text": text + note}] if pics else text + note
    messages = history[-20:] + [{"role": "user", "content": first}]   # note: e.g. "he's back, welcome him"
    mcp_client.sync()                     # follow changes from the settings page
    apps = mcp_client.connected()
    app_tools, rare = tool_picker.pick(mcp_client.tool_defs())   # most-used in full, the rest by name
    last_tools.clear()
    done: list = []                      # what was really run this turn (kept in the history, see below)
    global _last_call
    _last_call = time.time()
    spent, calls, tok, truncated = 0.0, 0, [], False
    # built once per answer: Haiku's thinking is tied to the exact instructions, and these contain the time
    # (a reply that crossed a minute boundary used to fail with "Invalid signature in thinking block")
    system = system_prompt(apps, follow_up)
    said: list = []        # words already spoken in earlier steps (before a tool call): part of the answer too
    last_round: list = []  # the tools of the latest step that used any
    for _ in range(10):  # tool-use loop
        args = dict(model=config.HAIKU_MODEL, max_tokens=config.MAX_TOKENS, system=system, tools=tools(app_tools),
                    messages=messages, extra_body=_speed())
        msg = await _call(args, on_tool, on_text, on_emotion)
        d, desc = activity.usage_cost(getattr(msg, "usage", None))
        spent, calls = spent + d, calls + 1
        tok.append(desc)
        if msg.stop_reason == "max_tokens":
            # ran out of room mid-answer (thinking + several tool calls): the cut-off tool calls are incomplete
            # and must NOT run. Try once more with double the room.
            activity.log("warn", f"answer cut off at {args['max_tokens']} tokens - retrying with more room")
            if args["max_tokens"] < config.MAX_TOKENS * 2:
                args["max_tokens"] = config.MAX_TOKENS * 2
                msg = await _call(args, on_tool, on_text, on_emotion)
                d, desc = activity.usage_cost(getattr(msg, "usage", None))
                spent, calls = spent + d, calls + 1
                tok.append(desc)
            if msg.stop_reason == "max_tokens":
                truncated = True
                break
        step_tools = [b.name for b in msg.content if b.type in ("tool_use", "server_tool_use")]
        last_tools.extend(step_tools)
        if step_tools:
            last_round = step_tools
        if msg.stop_reason in ("pause_turn", "tool_use"):
            said.append("".join(b.text for b in msg.content if b.type == "text"))
        if msg.stop_reason == "pause_turn":          # long web search: let it continue
            messages.append({"role": "assistant", "content": msg.content})
            continue
        if msg.stop_reason != "tool_use":
            break
        messages.append({"role": "assistant", "content": msg.content})
        results = []
        for b in msg.content:
            if b.type != "tool_use":
                continue
            if b.name == tool_picker.LOAD_TOOL:          # Haiku asked for a rarely used tool
                out, extra = tool_picker.load(b.input.get("names"), rare)
                app_tools += [d for d in extra if d not in app_tools]
                if extra:
                    drop_thinking(messages)   # its signature is tied to the old tool list
            else:
                out = await handle_tool(b.name, b.input)
                done.append(f"{b.name} {json.dumps(b.input, ensure_ascii=False)[:120]} -> {str(out)[:140]}")
            results.append({"type": "tool_result", "tool_use_id": b.id, "content": out})
        messages.append({"role": "user", "content": results})

    raw = "".join(b.text for b in msg.content if b.type == "text").strip() if msg.stop_reason not in ("pause_turn", "tool_use") else ""
    if truncated and not _untagged(raw):
        raw = "[sad] I got cut off before finishing, so nothing was changed. Try asking in smaller steps."
        if on_text:
            on_text(raw.split("]", 1)[1])
    # Nothing said after the tools: ask for a one-line report, unless it already said it all before a quick tool
    # ("Okay! Put a song on" + dance: that WAS the answer, a report would only repeat it)
    covered = any(_untagged(p) for p in said) and last_round and all(t in QUIET_TOOLS for t in last_round)
    if not _untagged(raw) and last_tools and not covered:
        # Haiku used tools but ended without saying anything (or ran out of steps): make it report back,
        # so you always hear whether it worked
        activity.log("warn", "no spoken answer after tools - asking Haiku for a one-line report")
        ask = {"type": "text", "text": "(system: now say in one short sentence what you did and whether it worked)"}
        if messages[-1]["role"] == "user" and isinstance(messages[-1]["content"], list):
            messages[-1] = {"role": "user", "content": [*messages[-1]["content"], ask]}   # after the tool results
        else:
            messages.append({"role": "user", "content": [ask]})
        args = dict(model=config.HAIKU_MODEL, max_tokens=config.MAX_TOKENS, system=system,
                    tools=tools(app_tools), tool_choice={"type": "none"}, messages=messages,
                    extra_body=_speed())
        try:
            msg = await _call(args, None, on_text, on_emotion)
            d, desc = activity.usage_cost(getattr(msg, "usage", None))
            spent, calls = spent + d, calls + 1
            tok.append(desc)
            raw = "".join(b.text for b in msg.content if b.type == "text").strip()
        except Exception as e:
            activity.log("error", f"report-back call failed: {e!r}")
        if not raw:
            raw = ("[sad] I got cut off before finishing, so nothing was changed. Try asking in smaller steps."
                   if truncated else
                   "[neutral] I ran " + ", ".join(dict.fromkeys(last_tools)) + ", but got no clear answer. Check the activity page.")
            if on_text:
                on_text(raw.split("]", 1)[1])
    raw = _join_said([*said, raw])         # everything it said this turn, in order (not just the last step)
    activity.add_spend(spent)
    activity.log("cost", f"this answer: ${spent:.4f} = about Rs {spent * 88:.2f}  ({calls} Haiku call"
                 f"{'s' if calls > 1 else ''}: " + " | ".join(tok) + ")")
    raw = raw.split(RECORD_MARK, 1)[0].rstrip() if RECORD_MARK in raw else raw     # never his to read
    if IGNORE_RE.match(raw):                      # not meant for Notch: no answer, not remembered
        return "ignore", ""
    global last_done
    last_done = bool(DONE_RE.search(raw[:40]))   # he wrapped up ("thanks", "good enough for now")
    if last_done:
        raw = DONE_RE.sub("", raw, count=1)
    history.append({"role": "user", "content": text + (" (with a picture from his screen)" if pics else "")})
    # Keep a short record of the tools that really ran. The history only holds the spoken text, so without this,
    # in the next turn Haiku saw "Homing sent to KL-P05" with no sign of the call and "corrected" itself
    # ("I never ran that command") even though it had.
    record = ("\n(actions actually run in this turn: " + " | ".join(done) + ")") if done else ""
    history.append({"role": "assistant", "content": (raw or "[neutral] Okay.") + record})
    memory.save_history(history)
    asyncio.create_task(memory.review(claude, config.HAIKU_MODEL, f"{config.USER_NAME}: {text}\nNotch: {raw}"))
    return split_emotion(raw)


def spoke_up(text: str, emotion: str, kind: str):
    """Notch said something on its own (farm update, reminder, timer, finished job). Put it in the conversation, so
    "what did you say?" / "say that again" gets THIS, not his own last question. Stored as a pair (a system note in
    his place, then Notch's words) so the history keeps alternating him / Notch."""
    if not text:
        return
    history.append({"role": "user", "content": f"(system: {config.USER_NAME} didn't say anything; you spoke up on "
                                                f"your own: {kind})"})
    history.append({"role": "assistant", "content": f"[{emotion or 'neutral'}] {text}"})
    memory.save_history(history)


async def job_done(job_id: int, task: str, ok: bool, output: str):
    """A Claude job finished: turn its report into a short spoken update."""
    msg = await claude.messages.create(
        model=config.HAIKU_MODEL, max_tokens=200,
        system=persona() + f"\nYou are reporting back on a job you handed to Claude earlier. Tell {config.USER_NAME} "
        "the result in 1-2 short spoken sentences. Call him boss. If it failed, say what went wrong simply.",
        messages=[{"role": "user", "content": f"Job: {task}\nSucceeded: {ok}\nClaude's report:\n{output[:4000]}"}],
    )
    activity.track_background(getattr(msg, "usage", None), f"report on Claude job #{job_id}")
    emotion, text = split_emotion("".join(b.text for b in msg.content if b.type == "text"))
    import notify_rules
    if notify_rules.speaks("job"):
        spoke_up(text, emotion, f"Claude job #{job_id} finished")
    await hub.notify(text, emotion if ok else "sad", source="job")
    asyncio.create_task(memory.review(claude, config.HAIKU_MODEL,
                                      f"Claude finished a job.\nJob: {task}\nResult: {output[:2000]}"))
