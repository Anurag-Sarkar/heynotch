"""
Notch server. Start it from the Notch folder:   python server/server.py
Talks to the device; everything else lives in its own module:

  config.py       every setting (.env)          stt/          speech-to-text providers (soniox, fish, ...)
  brain.py        Haiku, tools, personality      meeting.py    meeting transcripts with speaker labels
  memory.py       remember list + life memory    claude_jobs.py  hand-off to Claude Code
  audio_dsp.py    mic clean-up                   hub.py        pushing messages + Notch's voice to the device
  tts/            text-to-speech (Fish Audio)
  wakeword_samples.py   collects your own wake-word clips for training
  mcp_store.py + web_admin.py   the "Connected apps" page at http://localhost:8765/mcp
  desktop_bridge.py   the phone app and Notch Desktop connect at /client (pairing, chat; computers lend their tools)
  brief.py      morning brief, welcome back, evening recap

Device protocol on /ws:
  -> {"type": "start", "mode": "command" | "meeting" | "wake_pos" | "wake_neg"}, binary PCM (16-bit, 16 kHz, mono),
     {"type": "end"}
  <- transcript | reply | notify | meeting | samples | stop | error   (JSON)
  <- {"type": "audio_start", "sample_rate": 16000}, binary PCM chunks, {"type": "audio_end"}   (Notch speaking)
"""

import config  # first: loads .env and moves file output into data/

import asyncio
import hmac
import json
import re
import random
import os
import time
import wave
from datetime import datetime

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

import activity
import brain
import recordings
import denoise
import lab
import wakelog
import wakeword_samples
import farmwatch
import voiceid
import wakecheck
import reminders
import whatsapp_bridge
import panel
import voices
import hub
import meeting
import stt
import stt_stream
import tts
import mcp_client
import web_admin
import desktop_bridge
import accounts
import website
import admin_page
import notify_rules
import brief
import alerts
import watches
import robot
import automations
from audio_dsp import pcm_to_wav, process
from wakeword_samples import SampleCollector
from vad import Turns, make_vad

app = FastAPI()
app.add_middleware(website.SiteMiddleware)   # heynotch.in: the public website only (server/site/)
app.include_router(web_admin.router)   # settings page: http://localhost:8765/mcp
app.include_router(panel.router)       # control website: http://localhost:8765/
app.include_router(lab.router)         # audio lab on the website
app.include_router(wakelog.router)
app.include_router(voiceid.router)    # Voice ID tab: enrol your voice     # wake-word test page
app.include_router(accounts.router)        # accounts, robots that sign in with their own key, /robots
app.include_router(desktop_bridge.router)   # phone app + Notch Desktop: /client, pairing, /devices
app.include_router(admin_page.router)       # the admin website (looks like Notch Desktop): /admin
app.include_router(notify_rules.router)     # POST /api/notify: any tool can send a notification (key on /admin)


@app.on_event("shutdown")
async def shut_down():
    # the WhatsApp bridge is left running on purpose: every reload used to log WhatsApp out and back in, and
    # messages that arrived in between could go missing. (To stop it: WHATSAPP_BRIDGE=off, or quit it yourself.)
    pass


async def _start_whatsapp():
    status = await asyncio.to_thread(whatsapp_bridge.start)
    print("whatsapp bridge:", status)
    activity.log("session", f"whatsapp bridge: {status}")


@app.on_event("startup")
async def warm_up():
    voices.load_settings()                                   # voice / volume you picked last time
    if config.TTS_GONE:                                      # an old .env still names a voice service that was removed
        print(f"voice: TTS_PROVIDER={config.TTS_GONE} was removed, using {config._GONE_TTS[config.TTS_GONE]} instead "
              f"(change TTS_PROVIDER in .env)")
    asyncio.create_task(hub.prepare(brain.GENERIC_ACKS))   # so "one sec" plays instantly
    mcp_client.sync()                                        # connect to apps in the background now
    asyncio.create_task(_load_vad())                         # hands-free voice detector, ready before you need it
    asyncio.create_task(brain.keep_warm())                   # keeps answers starting fast between questions
    asyncio.create_task(_start_whatsapp())                   # WhatsApp login (Go program), if set up
    asyncio.create_task(farmwatch.run())
    if voiceid.enrolled() and config.VOICE_ID != "off":
        asyncio.create_task(asyncio.to_thread(voiceid.load))     # voice fingerprint model, ready before you talk
    if wakecheck.ready():
        asyncio.create_task(asyncio.to_thread(wakecheck.load))   # wake-word double-check, ready before the first wake
    asyncio.create_task(reminders.run(_due))                 # timers / reminders (say it, then ring)
    asyncio.create_task(watches.run())
    asyncio.create_task(automations.loop())                  # schedules: "every weekday at 9:30 start work"                       # WhatsApp messages -> alerts (and chats he asked to watch)
    asyncio.create_task(brief.run())                         # evening recap (morning brief / welcome back: brief.py)


async def _load_vad():
    if not hasattr(ws_endpoint, "vad"):
        ws_endpoint.vad = await asyncio.to_thread(make_vad)
        activity.status["vad"] = ("silero (good)" if type(ws_endpoint.vad).__name__ == "SileroVAD"
                                  else "loudness only (install onnxruntime)")
os.makedirs(config.MEETINGS_DIR, exist_ok=True)


def log_timing(line: str):
    print("TIMING", line)
    with open("debug/timings.log", "a", encoding="utf-8") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M:%S}  {line}\n")


# "Hey Notch" at the start of what you said (the device sends the wake word along with your question)
WAKE_RE = re.compile(r"^\W*(?:(?:hey|hi|hay|he|ay|a|ए|हे|है|हाय)\W*)?"
                     r"(?:notch|notches|nach|nautch|nauch|noch|नॉच|नोच|नौच|नच)\b\W*", re.I)


# right after "Hey Notch" woke it, the start of the clip IS the wake word, however it got transcribed
WAKE_RE_BROAD = re.compile(r"^\W*(?:(?:hey|hi|hay|he|ay|a|ए|हे|है|हाय)\W*)?"
                           r"(?:notch\w*|nach|nautch|nauch|noch|not|nut|knot|launch|lunch|lunge|match|watch|"
                           r"nosh|notes?|नॉच|नोच|नौच|नच|नाच|लॉन्च|लंच)\b\W*", re.I)


_DEV = dict(zip("कखगघचछजझटठडढणतथदधनपफबभमयरलवशषसह",
                ["k", "kh", "g", "gh", "ch", "chh", "j", "jh", "t", "th", "d", "dh", "n", "t", "th", "d", "dh", "n",
                 "p", "ph", "b", "bh", "m", "y", "r", "l", "v", "sh", "sh", "s", "h"]))
_MATRA = dict(zip("ािीुूेैोौॉॅंँ", ["a", "i", "i", "u", "u", "e", "ai", "o", "au", "o", "e", "n", "n"]))
_VOWEL = dict(zip("अआइईउऊएऐओऔऑ", ["a", "a", "i", "i", "u", "u", "e", "ai", "o", "au", "o"]))
_WAKE_SOUND = re.compile(r"n[aou]{1,2}(?:tch|ch|sh|s|t|j)")


def _latin(word: str) -> str:
    """Rough Hindi-script -> English letters, only for spotting the wake word ("चेनोस" -> "chenosa")."""
    out = []
    for k, c in enumerate(word):
        nxt = word[k + 1] if k + 1 < len(word) else ""
        if c in _DEV:
            out.append(_DEV[c] + ("" if nxt in _MATRA or nxt in "़्" else "a"))
        else:
            out.append(_MATRA.get(c) or _VOWEL.get(c) or ("" if c in "़्" else c))
    return "".join(out).lower()


def wake_match(text: str) -> tuple[bool, str]:
    """Is "Hey Notch" (however speech-to-text spelled it) among the first 3 words? Returns (found, what came after).
    The 1.5 s sent from before the wake was detected always holds the wake word when it was real."""
    rest, found = strip_wake(text)
    if found:
        return True, rest
    for i, m in enumerate(re.finditer(r"[\w\u0900-\u097F]+", text or "")):
        if i >= 3:
            break
        w = _latin(m.group())
        if len(w) <= 10 and _WAKE_SOUND.search(w):
            return True, text[m.end():].strip(" ,.!?।-")
    return False, text


def strip_wake(text: str, broad: bool = False) -> tuple[str, bool]:
    m = (WAKE_RE_BROAD if broad else WAKE_RE).match(text or "")
    return ((text[m.end():].strip(), True) if m else (text, False))


class Turn:
    """One thing you said in a hands-free chat. If you pause mid-sentence it arrives in two pieces;
    as long as Notch hasn't started answering or touched any app yet, the pieces are joined and the
    half-sentence answer is cancelled."""

    def __init__(self, audio: bytes, note: str = ""):
        self.audio, self.note = audio, note
        self.outer = self.inner = None          # the tasks working on it
        self.committed = False                  # Notch started speaking or called a tool: too late to join
        self.ended = time.perf_counter()
        self.text = None                        # live speech-to-text: what was heard (None = transcribe the audio)
        self.t1_ms = None                       # ... and where in the chat's audio your last word ended
        self.on_you = None                      # called when voice ID says it was you (live: adopt that speaker label)

    def busy(self) -> bool:
        return any(t is not None and not t.done() for t in (self.outer, self.inner))

    def joinable(self, within_s: float) -> bool:
        busy = any(t is not None and not t.done() for t in (self.outer, self.inner))
        return busy and not self.committed and time.perf_counter() - self.ended < within_s

    def cancel(self):
        for t in (self.outer, self.inner):
            if t is not None and not t.done():
                t.cancel()


end_live = False  # a reply decided the chat is over (you turned to talk to someone else)

# Only YOUR voice keeps a hands-free chat open. Other people talking nearby used to restart the quiet timer with
# every fragment, so in a busy room the chat (the green light) never ended. Set as each sentence is judged:
_you_at = 0.0           # when a sentence last passed as yours (voice ID) in the open chat
_not_you = 0            # sentences in a row judged "not your voice" in the open chat
_not_you_at = 0.0       # when the last of them was judged
NOT_YOU_GRACE_S = 3.0   # after ONE "not you" sentence the chat waits this much longer (it may have been him, misjudged)


def _heard_you():
    global _you_at, _not_you
    _you_at, _not_you = time.perf_counter(), 0


def _heard_not_you():
    global _not_you, _not_you_at
    _not_you, _not_you_at = _not_you + 1, time.perf_counter()


def _end_live_chat():
    """End the hands-free chat: with its next bit of audio the chip gets "stop" and waits for "Hey Notch" again."""
    global end_live
    end_live = True
thinking = 0   # replies being worked on (so a hands-free chat doesn't time out while Notch thinks)
_user_speaking = False   # someone is mid-sentence in the open chat (a finished computer job waits for that)
_speaking_at = 0.0       # when that was last seen (a chat that ended mid-sentence doesn't count for long)


def busy_thinking() -> int:
    """Replies being worked on, not counting ones parked on a computer job (those mustn't keep a chat open)."""
    return max(0, thinking - desktop_bridge.parked)


async def _floor(state: dict):
    """Before a computer job's reply starts talking: let him finish his sentence first (up to 15 s).
    (Other replies already wait their turn on the speaker.)"""
    if not state.get("parked"):
        return
    for _ in range(150):
        if not _user_speaking or time.perf_counter() - _speaking_at > 1.0:
            return
        await asyncio.sleep(0.1)


def speech_db(pcm: bytes) -> float:
    """How loud the speech in a clip is (the loud 20 ms moments), in dB. Your voice close to Notch is much
    louder at the mic than a TV across the room, even when the TV sounds loud to you."""
    import numpy as np
    a = np.frombuffer(pcm, dtype=np.int16).astype(np.float32)
    n = len(a) // 320
    if n == 0:
        return -90.0
    rms = np.sqrt(np.mean(a[:n * 320].reshape(n, 320) ** 2, axis=1)) + 1e-3
    return float(np.percentile(20 * np.log10(rms / 32768), 90))


wakelog.matcher = wake_match   # the website's Wake tab can test transcripts against it

# "okay", "got it", "perfect, thanks"...: you're just acknowledging. Notch stays quiet and the chat ends.
_ACK_WORDS = set("""ok okay okey okk k kk done yeah yea ya yes yep yup got it gotcha right alright all good nice perfect
cool great awesome fine sure thanks thank you thx ty so much noted understood hmm hm mm mhm haan han ha haa achha acha
accha theek thik hai sahi badhiya bas chalo shukriya sounds that's thats it all great job well super wow oh ah love
excellent brilliant fair enough no problem worries np amazing the for and then very much too also buddy boss notch
bro dude man""".split())
_ACK_NEEDS = set("""ok okay okey okk k kk done yeah yea ya yes yep yup got gotcha right alright good nice perfect cool
great awesome fine sure thanks thank thx ty noted understood hmm hm mm mhm haan han ha haa achha acha accha theek thik
sahi badhiya bas chalo shukriya excellent brilliant amazing super wow love fair""".split())


def is_ack(text: str) -> bool:
    """Only acknowledgement words, at most 6 of them, nothing to act on ("okay", "got it, thanks", "theek hai")."""
    words = re.findall(r"[a-z']+", (text or "").lower())
    return 0 < len(words) <= 6 and all(w in _ACK_WORDS for w in words) and any(w in _ACK_NEEDS for w in words)


def idle_window() -> float:
    """How long to keep listening after an answer: longer when Notch asked something ("Send it?")."""
    if last_reply_asked():
        return max(config.LIVE_IDLE_S, config.LIVE_QUESTION_S)
    return config.LIVE_IDLE_S if config.FOLLOW_UPS else 0.5     # busy-room mode: done after each answer


def last_reply_asked() -> bool:
    """Did Notch's last answer end with a question? Then "yes" / "okay" IS an answer and must go to Haiku."""
    for m in reversed(brain.history):
        if m.get("role") == "assistant":
            c = m.get("content")
            c = c if isinstance(c, str) else " ".join(getattr(b, "text", "") or (b.get("text", "") if isinstance(b, dict) else "") for b in c)
            c = c.split("\n(actions actually run", 1)[0]     # not the tool record (it may contain "?")
            return "?" in c            # "Send it? Say yes to send." also counts
    return False


_cleaned: dict = {}      # audio -> task cleaning it (started during your pause, before the turn even ends)
_warmed = 0.0


def _clean_now(audio: bytes) -> bytes:
    clip = process(audio, config.SAMPLE_RATE, config.HPF_HZ, config.LPF_HZ, config.GATE)
    return denoise.clean(clip, config.SAMPLE_RATE)          # take room / fan / keyboard noise out


def preclean(audio: bytes) -> asyncio.Future:
    """Clean a sentence in the background. Called as soon as you pause; if you don't carry on talking,
    the finished turn is exactly this audio and the clean-up is already done when it's needed."""
    task = _cleaned.get(audio)
    if task is None:
        if len(_cleaned) > 4:
            _cleaned.pop(next(iter(_cleaned)))
        task = _cleaned[audio] = asyncio.ensure_future(asyncio.to_thread(_clean_now, audio))
    return task


_heard: dict = {}       # audio -> task transcribing it (started during your pause, like the clean-up)


def live_end_ms_used() -> int:
    return int(config.LIVE_END_MS)


def pretranscribe(audio: bytes, clip: bytes | None = None) -> asyncio.Future:
    """Speech-to-text for a sentence, started as soon as you pause. If you don't carry on talking, the text is
    (nearly) ready when the turn ends - this hides most of the speech-to-text wait inside the end-of-speech wait."""
    task = _heard.get(audio)
    if task is None:
        if len(_heard) > 4:
            _heard.pop(next(iter(_heard)))

        async def go():
            c = clip if clip is not None else await preclean(audio)
            return await stt.get(config.STT_PROVIDER).transcribe(pcm_to_wav(c), config.STT_MODE, config.LANGUAGE)
        task = _heard[audio] = asyncio.ensure_future(go())
    return task


def warm_connections():
    """You started talking: open the connections to speech-to-text, Haiku and the voice now (in parallel),
    so none of them waits for a handshake when your sentence ends."""
    global _warmed
    if time.perf_counter() - _warmed < 15:
        return
    _warmed = time.perf_counter()
    try:
        for obj in (stt.get(config.STT_PROVIDER), tts.get(config.TTS_PROVIDER)):
            if hasattr(obj, "warm"):
                asyncio.create_task(obj.warm())
        asyncio.create_task(brain.warm())
    except Exception as e:
        print("warm-up:", repr(e))


async def handle_command(ws: WebSocket, audio: bytes, t_end: float, follow_up: bool = False,
                         turn: "Turn | None" = None, first_wake: bool = False, heard: str | None = None):
    """Transcribe, ask Haiku, speak. Counts itself in `thinking` until the reply has been sent."""
    global thinking, _last_turn
    thinking += 1
    _last_turn = time.time()
    task = None
    try:
        task = await _handle_command(ws, audio, t_end, follow_up, turn, first_wake, heard)
        if turn is not None:
            turn.inner = task
    finally:
        if task is None:
            thinking -= 1
        else:                                  # reply continues in the background
            task.add_done_callback(_done_thinking)


_last_turn = 0.0


async def announce(fact: str, kind: str = "update", source: str = ""):
    """Notch says something on its own (reminder, timer, farm update): worded by Haiku in its personality.
    Timers, reminders and print farm errors still get through quiet hours; the rest waits for later.
    source: where it came from (notify_rules.py): not said at all if he turned speaking off for it."""
    if not source:
        source = "printer" if "farm" in kind else "reminder" if ("timer" in kind or "reminder" in kind) else ""
    if source and not notify_rules.speaks(source):
        await hub.notify(fact, "happy", kind="notify", source=source)    # logged as "not said"
        return
    urgent = "timer" in kind or "reminder" in kind or ("farm" in kind and "error" in fact.lower())
    if alerts.quiet() and not urgent:
        await hub.notify(fact, "happy", kind="notify")          # logged only
        return
    emotion, text = await brain.phrase(fact, kind)
    brain.spoke_up(text, emotion, kind)                         # so "what did you say?" repeats this
    await hub.notify(text, emotion, kind="notify", urgent=urgent)


_last_muse = 0.0
import body
body.end_chat = lambda: _end_live_chat()


# the activity pack (life_pack.json: what the robot does on its own, with its props). data/life_pack.json, if there,
# replaces the one that comes with the code. The robot gets its fingerprint on sign-in and downloads it when it changed.
def _life_pack_path() -> str:
    own = config.DATA_DIR / "life_pack.json"
    return str(own) if own.exists() else os.path.join(os.path.dirname(os.path.abspath(__file__)), "life_pack.json")


def life_pack_hash() -> str:
    import hashlib
    try:
        with open(_life_pack_path(), "rb") as f:
            return hashlib.sha1(f.read()).hexdigest()[:12]
    except OSError:
        return ""


async def muse(event: dict):
    """The robot is idle and asks for a line of its own (life.h on the chip). Most of the time it gets nothing: at
    most one every MUSE_MIN_GAP_MIN minutes, never in quiet hours, never while Notch is busy or just after a chat,
    and Haiku can still decide to stay quiet. why: idle | sitting_long | music | asked (`life do talk`: always tries)."""
    global _last_muse
    why = str(event.get("why") or "idle")
    if not config.MUSE or not config.USE_HAIKU:
        return
    now = time.time()
    if why != "asked":
        if now - _last_muse < config.MUSE_MIN_GAP_MIN * 60 or alerts.quiet():
            return
        if hub.busy() or busy_thinking() or now - _last_turn < 180:
            return
    _last_muse = now
    when = datetime.now().strftime("It's %A, %H:%M.")
    context = {
        "music": "Music is playing in the room and you've been dancing to it.",
        "sitting_long": f"He has been sitting at his desk for about {int(event.get('present_min') or 0)} minutes.",
        "asked": "He's testing whether you can say something on your own.",
    }.get(why, "It's quiet." + (" He's at his desk." if event.get("present") else ""))
    emotion, text = await brain.muse(f"{when} {context}")
    if not text:
        print(f"muse ({why}): stayed quiet")
        return
    brain.spoke_up(text, emotion, "a thought of its own")
    await hub.notify(text, emotion, kind="notify")


farmwatch.say = announce
notify_rules.say = announce
_alarm_stopped_at = 0.0


async def alarm(on: bool):
    """Make the chip ring (repeating chime) until it's stopped, or stop it."""
    for c in list(hub.clients):
        try:
            await c.send_json({"type": "alarm", "on": on})
        except Exception:
            pass


async def _due(text: str, item: dict):
    alerts.add("reminder", "Timer done" if item.get("kind") == "timer" else "Reminder", text,
               _reminder={"text": item.get("text") or text, "kind": item.get("kind") or "reminder"})
    desktop_bridge.changed("tracking")
    await announce(text, "timer going off" if item.get("kind") == "timer" else "reminder going off")
    if (config.TIMER_ALARM and item.get("kind") == "timer") or (config.REMINDER_ALARM and item.get("kind") != "timer"):
        await alarm(True)


_STOP_WORDS = re.compile(r"^\W*(?:ok(?:ay)?\W*)?(?:stop|stop it|stop the (?:alarm|timer|ringing)|turn it off|shut up|"
                         r"enough|quiet|band karo|bas)\W*(?:please|now|notch)?\W*$", re.I)


def _idle() -> bool:
    """No chat going on: not answering, not talking, and nothing said in the last few seconds."""
    return busy_thinking() == 0 and not hub.busy() and time.time() - _last_turn > config.LIVE_IDLE_S + 3


farmwatch.is_idle = _idle


def _done_thinking(_):
    global thinking, _last_turn
    thinking -= 1
    _last_turn = time.time()


async def _handle_command(ws: WebSocket, audio: bytes, t_end: float, follow_up: bool = False,
                          turn: "Turn | None" = None, first_wake: bool = False, heard: str | None = None):
    """heard: the words, already known from live speech-to-text (stt_stream.py); t_end is then when you stopped."""
    if turn is not None:
        brain.current_turn.set(turn)                 # lets a tool call mark the turn as "too late to join"
    secs = len(audio) / (config.SAMPLE_RATE * 2)
    if secs < 0.3:
        await ws.send_json({"type": "error", "message": "too short"})
        return
    with open("debug/raw_utterance.wav", "wb") as f:        # exactly what the device sent (use with tune.py)
        f.write(pcm_to_wav(audio))
    t_clean0 = time.perf_counter()
    clip, clean_ms, clip_task = b"", 0, None
    if heard is None:
        clip = await preclean(audio)                        # usually already done during your pause
        _cleaned.pop(audio, None)
        clean_ms = round((time.perf_counter() - t_clean0) * 1000)
        wav = pcm_to_wav(clip)
        with open("debug/last_utterance.wav", "wb") as f:   # exactly what goes to speech-to-text
            f.write(wav)
    else:
        clip_task = preclean(audio)                         # only for the saved recording: nothing waits for it

    # voice ID runs alongside speech-to-text (~50 ms): is this really you?
    vid_task = (asyncio.ensure_future(asyncio.to_thread(voiceid.score, audio))
                if voiceid.active(follow_up) else None)
    engine = stt.get(config.STT_PROVIDER)
    t0 = time.perf_counter()
    if heard is None:
        early = audio in _heard
        try:
            text = await pretranscribe(audio, clip)         # usually already running since your pause began
        finally:
            _heard.pop(audio, None)
        t1 = time.perf_counter()
        if early:
            print(f"speech-to-text started early (during your pause): only {round((t1 - t0) * 1000)} ms left to wait")
        print(f"heard ({secs:.1f}s, {engine.name}/{config.STT_MODE}, {round((t1 - t0) * 1000)} ms): {text}")
        if turn is not None:                                # a hands-free chat: you stopped about LIVE_END_MS before
            print(f"you stopped -> text ready: {round((t1 - t_end) * 1000 + live_end_ms_used())} ms (clip upload)")
        activity.log("heard", f"{text}   ({secs:.1f}s of audio, speech-to-text {round((t1 - t0) * 1000)} ms)")
    else:
        text, t0, t1 = heard, t_end, time.perf_counter()
        print(f"heard ({secs:.1f}s, {engine.name} live, you stopped -> text ready {round((t1 - t0) * 1000)} ms): {text}")
        activity.log("heard", f"{text}   ({secs:.1f}s of audio, live text ready {round((t1 - t0) * 1000)} ms "
                              f"after you stopped)")
    vid = None
    if vid_task is not None:
        try:
            vid = await vid_task
        except Exception as e:
            print("voice id failed:", repr(e))
    note = (turn.note if turn else "") + (f" voice {vid:.2f}" if vid is not None else "")
    rid = None
    if clip_task is None:
        try:
            rid = recordings.save(audio, clip, text, config.SAMPLE_RATE, note.strip())
        except Exception as e:
            print("recording not saved:", repr(e))
    else:
        async def keep(text=text, note=note):
            try:
                recordings.save(audio, await clip_task, text, config.SAMPLE_RATE, note.strip())
            except Exception as e:
                print("recording not saved:", repr(e))
        asyncio.create_task(keep())
    if vid is not None and not voiceid.is_you(vid, secs):
        msg_ = (f'not your voice ({vid:.2f} < {voiceid.threshold_for(secs):.2f} for {secs:.1f}s) - ignored: '
                f'"{text[:60]}"')
        print("voice id:", msg_)
        activity.log("ignored", msg_)
        _heard_not_you()
        if first_wake:                                     # what woke Notch wasn't him: back to waiting for "Hey Notch"
            _end_live_chat()
        # in an open chat (a follow-up) just skip this sentence: one misjudged sentence of his mustn't close the
        # conversation. It doesn't keep the chat open either: two in a row, or the quiet timer, end it.
        if first_wake:                                     # and what woke Notch wasn't him: a false wake
            try:
                kept = wakeword_samples.save_false_wake(audio, heard=text, score=vid)
                wakelog.note(heard=text, rid=rid, verdict=f"not your voice ({vid:.2f}): a false wake, saved for review (Wake tab)")
                activity.log("session", f"false wake (not your voice): saved {kept} for review before it's used as noise")
            except Exception as e:
                print("false wake not saved:", repr(e))
        await ws.send_json({"type": "ignored", "text": "not you", "emotion": "neutral"})
        return
    _heard_you()                                  # (or voice ID is off: every sentence counts)
    if vid is not None and turn is not None and turn.on_you:
        turn.on_you()                             # live: that speaker label is you too
    if vid is not None and config.VOICE_ID_AUTO and text.strip():
        asyncio.get_running_loop().run_in_executor(None, voiceid.learn, audio, text)   # maybe a new sample of you
    if first_wake:
        wakelog.note(heard=text, rid=rid, verdict=None if text else "nothing understood after the wake")
    if first_wake and config.WAKE_VERIFY and text:
        had_wake, text = wake_match(text)
        wakelog.note(verdict=("only \"Hey Notch\" - waiting for your question" if had_wake and not text else
                              "\"Hey Notch\" found in the words - answering" if had_wake else
                              "no \"Hey Notch\" in the words - Haiku decides if it was for Notch"))
        if not had_wake:
            # no "Hey Notch" in the words: maybe the TV. Don't answer blindly - let Haiku decide whether it was
            # meant for Notch (it stays quiet and goes back to waiting if not)
            msg_ = f'woke up, but "Hey Notch" isn\'t in what was heard ("{text[:60]}") - maybe TV, checking'
            print("live:", msg_)
            activity.log("session", msg_)
            follow_up = True
    else:
        text, had_wake = strip_wake(text, broad=first_wake)
    if had_wake and not text:                     # just "Hey Notch" on its own: keep listening quietly
        print("(only the wake word - waiting for the question)")
        return
    await ws.send_json({"type": "transcript", "text": text})
    if not text or not config.USE_HAIKU:
        return
    if _STOP_WORDS.match(text):                    # "stop" (the alarm): stop it, no reply needed
        await alarm(False)
        if time.time() - _alarm_stopped_at < 30:
            print("notch: (alarm already stopped - staying quiet)")
            await ws.send_json({"type": "ignored", "text": "ok", "emotion": "happy"})
            return
    quick = reminders.quick_timer(text)
    if quick:                                     # "timer for 5 minutes": done instantly, no Haiku
        emotion, said = await brain.phrase(quick, "timer confirmation (he just asked for it)")
        print(f"notch (timer, no full Haiku turn) [{emotion}]: {said}")
        activity.log("notch", f"(timer set directly) [{emotion}] {said}")
        brain.history += [{"role": "user", "content": text}, {"role": "assistant", "content": f"[{emotion}] {said}"}]
        await ws.send_json({"type": "reply", "text": said, "emotion": emotion})
        await hub.speak(said, [ws])
        return
    if config.ACK_QUIET and is_ack(text) and not last_reply_asked():
        # no reply. The chat then ends by itself after the usual quiet time - unless you carry on talking
        # ("okay so... add a task"), in which case both parts are joined and answered as one sentence.
        print(f"notch: (just an acknowledgement: \"{text}\" - staying quiet)")
        activity.log("ignored", f'"{text}" is just an acknowledgement - no reply')
        await ws.send_json({"type": "ignored", "text": "ok", "emotion": "happy"})
        return

    ack_at = None
    acked = False
    answered = False
    state = {"parked": False}                           # set by desktop_bridge if a computer job made us wait
    utter = hub.Utterance([ws], gate=lambda: _floor(state))   # speaks the reply while Haiku is still writing it

    def say(sentence: str):
        if turn is not None:
            turn.committed = True                       # Notch is answering: don't join more audio to this
        utter.say(sentence)
    splitter = hub.SentenceSplitter(say)

    def on_emotion(name: str):
        asyncio.create_task(ws.send_json({"type": "emotion", "emotion": name}))

    async def ack(phrase: str):
        """Something slow is happening and Notch hasn't said anything yet: say so (once per question)."""
        nonlocal ack_at, acked
        if turn is not None:
            turn.committed = True
        if acked or answered or utter.count:
            return
        acked = True
        print(f"notch (ack): {phrase}")
        await ws.send_json({"type": "ack", "text": phrase, "emotion": "thinking"})
        ack_at = await hub.speak(phrase, [ws])

    async def ack_if_slow():
        if config.ACK_AFTER_MS <= 0:          # off: only acknowledge when a tool actually starts
            return
        await asyncio.sleep(config.ACK_AFTER_MS / 1000)
        await ack(random.choice(brain.GENERIC_ACKS))

    async def work():
        nonlocal answered
        desktop_bridge.turn_state.set(state)
        timer = asyncio.create_task(ack_if_slow())
        try:
            emotion, reply = await brain.reply(text, on_ack=ack, on_text=splitter.feed, on_emotion=on_emotion,
                                               follow_up=follow_up)
            answered = True
            timer.cancel()
            if emotion == "ignore":                     # someone else was being talked to: stay quiet
                global end_live
                if first_wake:
                    wakelog.note(verdict="Haiku: not meant for Notch - ignored, back to waiting")
                print("notch: (not meant for me - staying quiet, back to waiting for \"Hey Notch\")")
                activity.log("ignored", "that didn't sound like it was meant for Notch - stayed quiet")
                end_live = True
                await utter.finish()
                await ws.send_json({"type": "ignored", "text": "not meant for me", "emotion": "neutral"})
                return
            splitter.flush()
            t2 = time.perf_counter()
            print(f"notch [{emotion}]: {reply}")
            activity.log("notch", f"[{emotion}] {reply}   (thinking {round((t2 - t1) * 1000)} ms"
                         + (f", tools: {', '.join(brain.last_tools)})" if brain.last_tools else ")"))
            if brain.last_done:                       # he wrapped up ("thanks", "good enough"): stop listening now
                end_live = True                       # (outside a hands-free chat this does nothing: the next one resets it)
                activity.log("session", "he wrapped up - chat ended")
            await ws.send_json({"type": "reply", "text": reply, "emotion": emotion,
                                "timings_ms": {"stt": round((t1 - t0) * 1000), "brain": round((t2 - t1) * 1000)}})
            if not utter.count:                         # nothing was streamed (e.g. empty text): say it now
                utter.say(reply)
            first_audio = await utter.finish()
            ms = lambda a, b: round((b - a) * 1000) if a and b else "-"
            log_timing(f"audio {secs:.1f}s | wait-for-end {ms(t_end, t0) - clean_ms} ms | clean {clean_ms} ms | "
                       f"stt {ms(t0, t1)} ms | ack {ms(t_end, ack_at)} ms | brain done {ms(t1, t2)} ms "
                       f"(tools: {', '.join(brain.last_tools) or 'none'}) | voice {utter.tts_ms} ms | "
                       f"reply audio from end of speech {ms(t_end, first_audio)} ms | "
                       f"TOTAL to first sound {ms(t_end, min(x for x in (ack_at, first_audio) if x) if (ack_at or first_audio) else None)} ms | \"{text[:40]}\"")
        except Exception as e:
            timer.cancel()
            await utter.finish()
            print("error:", repr(e))
            activity.log("error", repr(e))
            await ws.send_json({"type": "error", "message": str(e)})

    if config.BACKGROUND_REPLIES:
        return asyncio.create_task(work())   # the device can take the next command straight away
    else:
        await work()


async def finish_meeting(path: str):
    try:
        clean_path = await asyncio.to_thread(meeting.clean, path)
        txt = await asyncio.to_thread(meeting.transcribe, clean_path)
        print(open(txt, encoding="utf-8").read())
        await hub.notify(f"Meeting transcript is ready: {os.path.basename(txt)}", "happy", kind="meeting")
    except Exception as e:
        print("meeting error:", repr(e))
        await hub.notify(f"Meeting transcription failed: {e}", "sad", kind="error")


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    # The old way in: older firmware, straight over the home network, no login. Never through the website (the
    # Cloudflare tunnel): robots there use /robot and sign in with their own key.
    if any(h in ws.headers for h in ("x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "cf-ray")):
        activity.log("warn", "old-style robot connection from the internet refused (update the firmware: it uses /robot)")
        await ws.close(code=4403)
        return
    await ws.accept()
    await robot_session(ws)


@app.get("/robot/life.json")
async def robot_life_pack():
    """The activity pack the robots play (props + timelines; nothing private in it)."""
    from fastapi.responses import FileResponse
    return FileResponse(_life_pack_path(), media_type="application/json")


@app.websocket("/robot")
async def robot_endpoint(ws: WebSocket):
    # Robots with the account firmware: each signs a challenge with its own key, and only a sold + claimed robot of
    # the owner's account gets through to Notch (accounts.robot_login).
    await ws.accept()
    serial = await accounts.robot_login(ws)
    if not serial:
        return
    activity.log("session", f"robot {serial} connected")
    pinger = asyncio.create_task(accounts.rtt_pinger(ws, serial))
    try:
        await robot_session(ws, serial)
    finally:
        pinger.cancel()
        accounts.robot_gone(serial, ws)


async def robot_session(ws: WebSocket, serial: str = ""):
    print("device connected" + (f": {serial}" if serial else ""))
    robot.connected(True)
    wakelog.device_ws, wakelog.streaming = ws, False
    await ws.send_json(config.device_config())        # wake-word settings from the website
    h = life_pack_hash()
    if h:
        await ws.send_json({"type": "life_pack", "hash": h})   # the robot downloads /robot/life.json if it changed
    await hub.connected(ws)
    max_bytes = int(stt.get(config.STT_PROVIDER).max_seconds * config.SAMPLE_RATE * 2)
    audio = bytearray()
    rec = None            # open WAV file while a meeting is recording
    rec_path = ""
    samples = None        # SampleCollector while collecting wake-word clips
    live = None           # Turns (voice detection) during a hands-free conversation
    live_last = 0.0       # when someone last spoke (or Notch last finished) in the conversation
    live_wake = False     # this chat was started by "Hey Notch"
    live_spoke = False    # you've said something since it started
    live_started = 0.0
    live_turns = 0        # things you've said in this chat (the first one is never ignored)
    live_ref = None
    vid_check, vid_bad, vid_next = None, 0, 0.0    # voice ID while a sentence is still going
    live_pre = True
    wc_buf, wc_task, wc_clip = None, None, b""   # wake-word double-check on the preroll (wakecheck.py)
    live_turn = None      # the latest of them (to join it with the next piece if you paused mid-sentence)
    stream = None         # live speech-to-text for this chat (stt_stream.py), when it's on
    seg = None            # ... turning its words into your sentences
    held = None           # a sentence whose reply was held because you carried on talking (answered together)
    ignore_end = False    # the device's "end" after the server itself stopped a session
    # The chip may still think it's mid-chat from before (e.g. the server was restarted while it was
    # listening): it would stay stuck "recording" (solid green) and deaf to "Hey Notch". Reset it.
    await ws.send_json({"type": "stop", "text": "server (re)started"})
    await ws.send_json({"type": "audio_end"})          # if it was cut off mid-sentence, it stops "speaking" too
    stale_end_until = time.perf_counter() + 3   # its "end" for that old chat: ignore it
    try:
        while True:
            try:
                msg = await ws.receive()
                if msg.get("type") == "websocket.disconnect":
                    break
                if msg.get("bytes") is not None:
                    if samples is not None:
                        for m in samples.feed(msg["bytes"]):
                            print(f"[{samples.label}] {m}")
                            await ws.send_json({"type": "samples", "text": m})
                        if samples.done():
                            print(f"[{samples.label}] target reached, {samples.total()} clips in {samples.dir}")
                            await ws.send_json({"type": "stop", "text": f"done: {samples.saved_now} clips saved, "
                                                                         f"{samples.total()} in total"})
                            samples = None
                            ignore_end = True
                    elif live is not None:
                        now = time.perf_counter()
                        global end_live, _user_speaking, _speaking_at, _not_you
                        if end_live:                         # Haiku: that wasn't for me (or a false wake)
                            end_live = False
                            activity.log("session", "chat ended (that wasn't for Notch)")
                            await ws.send_json({"type": "stop", "text": "conversation ended"})
                            live, ignore_end = None, True
                            continue
                        if wc_buf is not None:                 # collecting the preroll for the wake double-check
                            wc_buf += msg["bytes"]
                            if len(wc_buf) >= wakecheck.CLIP_BYTES:
                                wc_clip = bytes(wc_buf[:wakecheck.CLIP_BYTES])
                                wc_task = asyncio.ensure_future(asyncio.to_thread(wakecheck.score, wc_clip))
                                wc_buf = None
                        if wc_task is not None and wc_task.done():
                            s_ = None if wc_task.exception() else wc_task.result()
                            wc_task = None
                            if s_ is not None and s_ < wakecheck.threshold():
                                print(f'wake check: not "Hey Notch" ({s_:.2f} < {wakecheck.threshold():.2f}) - back to waiting')
                                activity.log("session", f"wake double-check said no ({s_:.2f}) - a false wake, chat ended")
                                wakelog.note(verdict=f"double-check: not \"Hey Notch\" ({s_:.2f}), saved for review (Wake tab)")
                                try:
                                    wakeword_samples.save_false_wake(wc_clip, heard="", score=s_)
                                except Exception as e:
                                    print("false wake not saved:", repr(e))
                                await ws.send_json({"type": "stop", "text": "conversation ended"})
                                live, ignore_end = None, True
                                continue
                            if s_ is not None:
                                print(f"wake check: ok ({s_:.2f})")
                        if (desktop_bridge.parked and live_started < desktop_bridge.parked_since and not hub.busy()
                                and not live.in_speech and not busy_thinking()):
                            # a job is waiting for him / working on the computer: stop transcribing the room. "Hey Notch"
                            # still starts a new chat meanwhile; the job's reply is spoken when it's done.
                            print('live: a job is running on the computer - back to waiting for "Hey Notch"')
                            activity.log("session", "a job is running on the computer - chat ended; "
                                                    "\"Hey Notch\" to talk meanwhile")
                            _user_speaking = False
                            await ws.send_json({"type": "stop", "text": "conversation ended"})
                            live, ignore_end = None, True
                            continue
                        if hub.busy():                       # Notch is talking (the device sends silence then)
                            live_last = now
                        was_speaking = live.in_speech
                        finished = live.feed(msg["bytes"])
                        if stream is not None:
                            stream.feed(msg["bytes"])
                            why = stream.trouble()
                            if why:                          # fall back to sending each sentence when it ends
                                print(f"live stt: {why} - using clip upload for the rest of this chat")
                                activity.log("warn", f"live speech-to-text: {why} - using clip upload for this chat")
                                asyncio.create_task(stream.close())
                                stream = seg = None
                                live.set_end_ms(config.LIVE_END_MS)
                                if held is not None:
                                    finished.insert(0, held["audio"])
                                    held = None
                        _user_speaking, _speaking_at = live.in_speech, now
                        if live.in_speech and not was_speaking:
                            warm_connections()
                        if live.draft:
                            preclean(live.draft)
                            if config.EARLY_STT and stream is None:
                                pretranscribe(live.draft)
                            live.draft = None
                        # voice ID, live: every second of a long sentence, is the last 2 s still you? Three "no"s in a
                        # row = someone else took over (or it's background chatter): end the sentence there. The first
                        # sentence after "Hey Notch" is checked from 2 s and needs two: if that voice isn't his, it was a
                        # false wake, and the green light shouldn't stay on while the room keeps talking.
                        first_sent = live_wake and live_turns == 0
                        if (live.in_speech and config.VOICE_ID_STREAM and voiceid.active(not first_sent)
                                and len(live.clip) > (62 if first_sent else 78)):
                            if vid_check is not None and vid_check.done():
                                s_ = None if vid_check.exception() else vid_check.result()
                                vid_check = None
                                vid_bad = vid_bad + 1 if (s_ is not None and not voiceid.is_you(s_, 2.0)) else 0
                                if vid_bad >= (2 if first_sent else 3):   # clear "no"s in a row, not a dip in his voice
                                    part = live.cut(len(live.clip) - 62)
                                    vid_bad = 0
                                    _heard_not_you()         # (right after a wake: a false wake, the chat ends below)
                                    print("voice id: someone else is talking - stopped listening to this sentence")
                                    activity.log("session", "someone else took over mid-sentence - cut it there")
                                    if part:
                                        finished.append(part)
                            elif vid_check is None and now >= vid_next:
                                vid_next = now + 1.0
                                vid_check = asyncio.ensure_future(asyncio.to_thread(voiceid.score,
                                                                                    b"".join(live.clip[-62:])))
                        elif not live.in_speech:
                            vid_check, vid_bad = None, 0
                        heard_live = []
                        if stream is not None:
                            # Soniox decides where your sentences end (it heard you finish, not just a pause); the
                            # silence rule above is only a safety net, its pieces aren't used
                            finished = []
                            if (live_turn is not None and live_turn.text is not None and held is None
                                    and not live_turn.committed and live_turn.busy()
                                    and seg.talking_after(live_turn.t1_ms)):
                                # you carried on before Notch said anything: hold that reply, answer it all together
                                live_turn.cancel()
                                held = {"text": live_turn.text, "audio": live_turn.audio}
                                live_turns = max(0, live_turns - 1)
                                print("live: you carried on talking - holding the reply to answer it all together")
                                activity.log("session", "you carried on talking - held the reply, answering it all together")
                            for sg in seg.poll():
                                if sg.dropped:
                                    print(f"live: ignored (other speaker): {sg.dropped}")
                                    activity.log("ignored", f"ignored (other speaker): {sg.dropped[:200]}")
                                if sg.ambiguous and not voiceid.active(live_turns > 0):
                                    # Soniox sometimes relabels the same voice mid-chat: with no voice profile to
                                    # check against, keep it rather than drop words that may be his
                                    print(f"live: a new speaker label, no voice ID to check it - kept: {sg.text}")
                                u_ = stream.audio_between(sg.t0 - 250, sg.t1 + 250)
                                t_ = sg.text
                                n_ = ""
                                if held is not None:
                                    u_ = held["audio"] + bytes(int(0.25 * config.SAMPLE_RATE) * 2) + u_
                                    t_ = f'{held["text"]} {t_}'.strip()
                                    n_ = "joined with what you said before you carried on"
                                    held = None
                                t_stop = stream.wall_at(sg.t1)
                                print(f"live stt: sentence over ({'you finished' if sg.reason == 'end' else 'only others since'}),"
                                      f" you stopped -> text ready {round((sg.ready_at - t_stop) * 1000)} ms")
                                heard_live.append((u_, t_, t_stop, n_, sg))
                        for utt, text_, t_stop, note0, sg in [(u, None, None, "", None) for u in finished] + heard_live:
                            note = note0
                            joining = (text_ is None and live_turn is not None
                                       and live_turn.joinable(config.JOIN_WITHIN_S))
                            lvl = speech_db(utt)
                            if live_turns == 0 and not joining:
                                live_ref = lvl                   # you, right after "Hey Notch": the reference level
                            elif (live_ref is not None and config.FOLLOW_LEVEL_DB > 0 and not joining
                                  and lvl < live_ref - config.FOLLOW_LEVEL_DB):
                                msg_ = (f"ignored a follow-up {live_ref - lvl:.0f} dB quieter than you "
                                        f"({lvl:.0f} vs {live_ref:.0f} dB) - probably TV / someone far away")
                                print("live:", msg_)
                                activity.log("session", msg_)
                                continue
                            if joining:
                                # you paused mid-sentence: join the pieces, drop the half-answer
                                live_turn.cancel()
                                utt = live_turn.audio + bytes(int(0.25 * config.SAMPLE_RATE) * 2) + utt
                                note = "joined with the part before your pause"
                                activity.log("session", "you paused mid-sentence - joined both parts")
                                live_turns = max(0, live_turns - 1)
                            t_said = t_stop or time.perf_counter()
                            live_turn = Turn(utt, note)
                            if sg is not None:
                                live_turn.text, live_turn.t1_ms = text_, sg.t1
                                if sg.ambiguous:
                                    live_turn.on_you = (lambda s=sg, g=seg: g.adopt(s))
                            live_turn.outer = asyncio.create_task(handle_command(
                                ws, utt, t_said, follow_up=live_turns > 0, turn=live_turn,
                                first_wake=live_wake and live_pre and live_turns == 0, heard=text_))
                            live_turns += 1
                        # Who keeps the chat open: YOU. The timer restarts when Notch finishes talking and when a sentence
                        # passes as yours - not when anyone in the room says something (that kept the green light on for
                        # minutes in a busy room). It holds while Notch is thinking or talking, and while a sentence is
                        # still going (voice ID judges it when it ends); two "not you" sentences in a row end the chat.
                        if _you_at > live_last:
                            live_last = _you_at
                        if _not_you and live_wake and _you_at < live_started:
                            # the first voice after "Hey Notch" wasn't his: a false wake (the room woke it). Straight back
                            # to waiting, whether or not the chip sent the wake word along (live_pre)
                            print("live: the voice after the wake isn't yours - false wake, back to waiting for \"Hey Notch\"")
                            activity.log("session", "the voice after \"Hey Notch\" wasn't yours (false wake) - chat ended")
                            wakelog.note(verdict="not your voice right after the wake: a false wake", only_if_empty=True)
                            await ws.send_json({"type": "stop", "text": "conversation ended"})
                            live, ignore_end = None, True
                            continue
                        if _not_you >= 2:
                            print("live: two sentences in a row that weren't your voice - back to waiting for \"Hey Notch\"")
                            activity.log("session", "two sentences in a row that weren't your voice - chat ended")
                            await ws.send_json({"type": "stop", "text": "conversation ended"})
                            live, ignore_end = None, True
                            continue
                        pending = live_turn is not None and live_turn.outer is not None and not live_turn.outer.done()
                        hold = bool(busy_thinking()) or hub.busy() or pending or (seg is not None and seg.pending())
                        if live.in_speech and not hold:
                            if live_turns > 0 and len(live.clip) * 0.032 > config.FOLLOW_MAX_S:
                                # a TV never pauses for a reply
                                print("live: non-stop talking after the answer - probably TV, chat ended")
                                activity.log("session", "non-stop talking after the answer (TV?) - chat ended")
                                await ws.send_json({"type": "stop", "text": "conversation ended"})
                                live, ignore_end = None, True
                                continue
                            # someone mid-sentence: wait for it to end (it may be you), unless it's far quieter than you
                            # (TV / across the room). Voice ID judges it when it ends, or cuts it short mid-way (above).
                            hold = (live_ref is None or config.FOLLOW_LEVEL_DB <= 0 or
                                    speech_db(b"".join(live.clip[-31:])) >= live_ref - config.FOLLOW_LEVEL_DB)
                        if not hold:
                            window = (idle_window() if live_turns > 0
                                      else config.LIVE_FIRST_S if live_wake else config.LIVE_START_S)
                            deadline = live_last + window
                            if _not_you == 1:                # one "not you": maybe it was him, misjudged - a little longer
                                deadline = max(deadline, _not_you_at + NOT_YOU_GRACE_S)
                            if now > deadline:
                                if live_turns == 0:
                                    print("live: nobody talking, back to waiting for \"Hey Notch\"" if live_wake
                                          else "live: nobody talking, ending the conversation")
                                    activity.log("session", "nothing said after \"Hey Notch\" - chat ended" if live_wake
                                                 else "quiet for a while - chat ended")
                                    if live_wake:
                                        wakelog.note(verdict="nothing said after the wake (or it wasn't speech)",
                                                     only_if_empty=True)
                                elif _not_you:
                                    print("live: only other people talking since the answer - back to waiting")
                                    activity.log("session", "only other people talking since the answer - chat ended")
                                else:
                                    print("live: quiet after the answer - back to waiting for \"Hey Notch\"")
                                    activity.log("session", "quiet for a while - chat ended")
                                await ws.send_json({"type": "stop", "text": "conversation ended"})
                                live, ignore_end = None, True
                    elif rec is not None:
                        rec.writeframes(msg["bytes"])        # meetings stream straight to disk
                    elif len(audio) < max_bytes:
                        audio.extend(msg["bytes"])
                    continue
                if msg.get("text") is None:
                    continue

                event = json.loads(msg["text"])
                kind = event.get("type")
                if kind == "rtt":                        # its answer to our round-trip check (latency)
                    accounts.rtt(serial, event)
                elif kind == "alarm_stopped":            # the timer chime was stopped on the chip
                    global _alarm_stopped_at
                    _alarm_stopped_at = time.time()
                    activity.log("session", "timer alarm stopped")
                elif kind == "status":                   # the chip's health: firmware, Wi-Fi, uptime, muted
                    robot.from_chip(event)
                elif kind == "muted":                    # unmuted / muted with its button
                    robot.from_chip({"muted": bool(event.get("on"))})
                elif kind == "wake":                     # the chip heard "Hey Notch" (score, loudness, what it did)
                    wakelog.device_event(event)
                elif kind == "wake_score":               # live score for the website's Wake tab
                    wakelog.device_score(event)
                elif kind == "volume":                   # + / - on the chip's Serial Monitor
                    import volume
                    v = volume.step(event.get("step", 1)) if event.get("level") is None else volume.set_level(event["level"])
                    activity.log("session", f"volume {v['level']}/{v['levels']} (from the robot)")
                    if event.get("test"):
                        volume.test()
                elif kind == "dance_result":             # after "dance": it heard a song (dancing) or none came
                    if event.get("result") == "no_music":
                        asyncio.create_task(announce(
                            "No music played in the half minute after he asked you to dance, so you didn't dance. "
                            "Tell him to ask again once a song is playing.", "dance: no music heard"))
                    else:
                        activity.log("session", "dancing to the music")
                elif kind == "muse":                     # the robot is idle: maybe a line of its own (life.h)
                    asyncio.create_task(muse(event))
                elif kind == "interrupt":                # button tapped while Notch was talking
                    hub.interrupt()
                    print("interrupted")
                elif kind == "start" and event.get("mode") == "live":
                    if not hasattr(ws_endpoint, "vad"):
                        ws_endpoint.vad = await asyncio.to_thread(make_vad)   # load once
                    live = Turns(ws_endpoint.vad, end_ms=config.LIVE_END_MS, max_seconds=config.TURN_MAX_S)
                    if stream is not None:
                        asyncio.create_task(stream.close())
                    stream = seg = held = None
                    if config.STT_STREAM and config.STT_PROVIDER == "soniox" and config.SONIOX_API_KEY:
                        stream = stt_stream.LiveStream()            # one socket for the whole chat, closed when it ends
                        asyncio.create_task(stream.open())
                        seg = stt_stream.Segmenter(stream, config.SPEAKER_FILTER, config.STT_OTHERS_END_MS)
                        live.set_end_ms(config.STT_END_DELAY_MS + 1000)   # Soniox says when you've finished
                    live_last = time.perf_counter()
                    live_wake, live_spoke, live_turns, end_live = bool(event.get("wake")), False, 0, False
                    live_turn, _not_you, vid_check, vid_bad = None, 0, None, 0
                    live_ref = None                     # how loud you are (set by your first sentence)
                    # preroll: the chip also sent the 1.5 s before the wake (so the first sentence starts with
                    # "Hey Notch"). Without it, listening starts after the beep and there's no wake word to strip.
                    live_pre = bool(event.get("preroll", True))
                    # double-check the wake word: the first 1.5 s that arrive are the preroll (what came before the beep)
                    wc_buf = bytearray() if (live_wake and live_pre and wakecheck.ready()) else None
                    wc_task, wc_clip = None, b""
                    live_started = live_last
                    if live_wake:
                        brain.warm_cache_now()              # cold after a break: warm Haiku's cache while he talks
                    print("live: woke up on \"Hey Notch\"" if live_wake else "live: hands-free conversation started")
                    activity.log("session", "woke up on \"Hey Notch\"" if live_wake else "hands-free chat started")
                    await ws.send_json({"type": "live", "text": "listening (hands-free)", "emotion": "listening"})
                elif kind == "end" and live is not None:
                    live = None
                    print("live: conversation ended")
                elif kind == "start" and event.get("mode") in ("wake_pos", "wake_neg"):
                    positive = event["mode"] == "wake_pos"
                    samples = SampleCollector("positive" if positive else "negative",
                                              config.WAKE_TARGET if positive else config.WAKE_NEG_TARGET,
                                              config.WAKE_PHRASE)
                    tip = ("say the wake word, pause about a second, repeat" if positive
                           else "just let normal sound happen: talk, TV, typing (don't say the wake word)")
                    print(f"[{samples.label}] collecting {samples.target} clips -> {samples.dir}  ({tip})")
                    await ws.send_json({"type": "samples", "text": f"collecting {samples.target}: {tip}"})
                elif kind == "end" and samples is not None:
                    print(f"[{samples.label}] stopped: {samples.saved_now} new, {samples.total()} in total")
                    await ws.send_json({"type": "samples", "text": f"stopped: {samples.saved_now} clips saved"})
                    samples = None
                elif kind == "start" and event.get("mode") == "meeting":
                    rec_path = os.path.join(config.MEETINGS_DIR, datetime.now().strftime("meeting_%Y%m%d_%H%M%S.wav"))
                    rec = wave.open(rec_path, "wb")
                    rec.setnchannels(1)
                    rec.setsampwidth(2)
                    rec.setframerate(config.SAMPLE_RATE)
                    print(f"meeting recording -> {rec_path}")
                elif kind == "end" and rec is not None:
                    mins = rec.getnframes() / config.SAMPLE_RATE / 60
                    rec.close()
                    rec = None
                    print(f"meeting saved ({mins:.1f} min), transcribing with {config.MEETING_PROVIDER}...")
                    await ws.send_json({"type": "meeting", "text": f"saved {mins:.1f} min, transcribing..."})
                    asyncio.create_task(finish_meeting(rec_path))
                elif kind == "end" and time.perf_counter() < stale_end_until and live is None and rec is None:
                    pass                                 # leftover from before the server (re)started
                elif kind == "end" and ignore_end:
                    ignore_end = False
                elif kind == "start":
                    audio.clear()
                    warm_connections()
                elif kind == "end":
                    try:
                        await handle_command(ws, bytes(audio), time.perf_counter())
                    except Exception as e:     # keep the connection alive on API errors
                        print("error:", repr(e))
                        activity.log("error", repr(e))
                        await ws.send_json({"type": "error", "message": str(e)})
            finally:
                if stream is not None and live is None:    # the chat ended (any way): stop streaming, stop paying
                    asyncio.create_task(stream.close())
                    stream = seg = held = None
    except WebSocketDisconnect:
        pass
    if stream is not None:
        await stream.close()
    hub.disconnected(ws)
    robot.connected(bool(hub.clients))
    if wakelog.device_ws is ws:
        wakelog.device_ws, wakelog.streaming = None, False
    if rec is not None:   # device dropped mid-meeting: keep what we have
        rec.close()
        print(f"device dropped mid-meeting; saved it. Run: python server/meeting.py {os.path.abspath(rec_path)}")
    print("device disconnected")


if __name__ == "__main__":
    import uvicorn

    print(f"speech-to-text: commands={config.STT_PROVIDER}/{config.STT_MODE}, "
          f"meetings={config.MEETING_PROVIDER}/{config.MEETING_MODE}, brain={config.HAIKU_MODEL}, "
          f"voice={config.TTS_PROVIDER}")
    print(f"connected apps page: http://localhost:{config.PORT}/mcp")
    print(f"what Notch is doing (debug): http://localhost:{config.PORT}/activity")
    print(f"control website: http://localhost:{config.PORT}/")
    if os.getenv("AUTO_RELOAD", "1").lower() in ("1", "true", "yes", "on"):
        # restart by itself whenever a .py file of the server (or a local app like WhatsApp) is saved
        print("auto-reload on: saving a .py file restarts the server (AUTO_RELOAD=0 in .env to turn off)")
        uvicorn.run("server:app", host=config.HOST, port=config.PORT, reload=True,
                    app_dir=str(config.SERVER_DIR),
                    reload_dirs=[str(config.SERVER_DIR), str(config.ROOT / "integrations")],
                    reload_includes=["*.py"], reload_excludes=["*.orig", "__pycache__/*"])
    else:
        uvicorn.run(app, host=config.HOST, port=config.PORT)
