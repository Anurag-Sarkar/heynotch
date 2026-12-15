"""
Every setting in one place. Values come from .env (or the environment); defaults are below.
Change providers here or in .env without touching any other file.
"""

import os
from pathlib import Path

from dotenv import load_dotenv

# ---------- folders ----------
SERVER_DIR = Path(__file__).resolve().parent         # Notch/server
ROOT = SERVER_DIR.parent                             # Notch
load_dotenv(ROOT / ".env")

DATA_DIR = Path(os.getenv("DATA_DIR", ROOT / "data"))  # everything Notch records or learns
ORIGINAL_CWD = os.getcwd()
for sub in ("debug", "meetings", "memory", "wakeword", "claude_jobs"):
    (DATA_DIR / sub).mkdir(parents=True, exist_ok=True)
os.chdir(DATA_DIR)   # so every file the server writes lands inside data/, wherever you start it from


def user_path(p: str) -> str:
    """A path typed on the command line, relative to where you ran the command."""
    return p if os.path.isabs(p) else os.path.join(ORIGINAL_CWD, p)


def _f(name, default):
    return float(os.getenv(name, default))


def _b(name, default):
    return os.getenv(name, default).strip().lower() in ("1", "true", "yes", "on")


# ---------- which service does what ----------
STT_PROVIDER = os.getenv("STT_PROVIDER", "soniox")           # what you say to Notch: soniox | fish
MEETING_PROVIDER = os.getenv("MEETING_PROVIDER", STT_PROVIDER)  # meetings with speaker labels: soniox | fish
_GONE_STT = {"sarvam": "soniox"}                             # removed services -> what replaced them (old .env files)
STT_PROVIDER = _GONE_STT.get(STT_PROVIDER.strip().lower(), STT_PROVIDER)
MEETING_PROVIDER = _GONE_STT.get(MEETING_PROVIDER.strip().lower(), MEETING_PROVIDER)

# ---------- speech-to-text output ----------
# translit = Hindi in plain Latin letters ("main theek hoon"; translit.py) | transcribe = as heard (Hindi in Devanagari)
STT_MODE = os.getenv("STT_MODE", "translit")
STT_LANGS = os.getenv("STT_LANGS", "en,hi")                  # languages you speak (Soniox hints)
LANGUAGE = os.getenv("LANGUAGE", "hi-IN")                    # "unknown" = auto-detect

# ---------- meetings ----------
MEETING_MODE = os.getenv("MEETING_MODE", STT_MODE)
MEETING_SPEAKERS = int(os.getenv("MEETING_SPEAKERS", "2"))
MEETING_HPF_HZ = _f("MEETING_HPF_HZ", "150")
MEETINGS_DIR = os.getenv("MEETINGS_DIR", "meetings")

# ---------- provider details ----------
SONIOX_API_KEY = os.getenv("SONIOX_API_KEY", "")
SONIOX_RT_MODEL = os.getenv("SONIOX_RT_MODEL", "stt-rt-v6")          # real-time (chats)
SONIOX_ASYNC_MODEL = os.getenv("SONIOX_ASYNC_MODEL", "stt-async-v6")  # files (meetings)

# ---------- live speech-to-text in hands-free chats (stt_stream.py) ----------
STT_STREAM = _b("STT_STREAM", "1")              # words arrive while you talk; Soniox decides when you've finished
SPEAKER_FILTER = _b("SPEAKER_FILTER", "1")      # only the person who said "Hey Notch": other voices' words dropped
STT_END_DELAY_MS = int(os.getenv("STT_END_DELAY_MS", "1500"))     # longest wait after your last word (500-3000)
STT_END_SENSITIVITY = _f("STT_END_SENSITIVITY", "0")             # -1 waits longer through pauses ... 1 ends sooner
STT_OTHERS_END_MS = int(os.getenv("STT_OTHERS_END_MS", "800"))   # only other people talking this long = you're done
STT_STREAM_LAG_MS = int(os.getenv("STT_STREAM_LAG_MS", "2500"))  # live text this far behind = fall back to clips

FISH_API_KEY = os.getenv("FISH_API_KEY", "")
FISH_STT_MODEL = os.getenv("FISH_STT_MODEL", "transcribe-2-pro")

# ---------- text-to-speech (Notch's voice) ----------
TTS_PROVIDER = os.getenv("TTS_PROVIDER", "inworld")         # inworld | fish | none
FISH_TTS_MODEL = os.getenv("FISH_TTS_MODEL", "s3-pro")  # s3-pro (paid, best) | s2.1-pro-free (free, fair use) | s2.1-pro | drama-3
FISH_VOICE = os.getenv("FISH_VOICE", "9a9cf47702da476aa4629e2506d4a857")  # voice id from fish.audio ("Energetic Male")
# always send a voice id: without one Fish may not keep the same voice from one sentence to the next
FISH_MODEL_CUSTOM = os.getenv("FISH_MODEL_CUSTOM", "")       # any Fish model name; overrides FISH_TTS_MODEL when set
FISH_LATENCY = os.getenv("FISH_LATENCY", "low")               # low = fastest start (paid models) | balanced | normal = best quality
FISH_PREBUFFER_MS = int(os.getenv("FISH_PREBUFFER_MS", "400"))  # hold this much audio before playing (stops choppy voice)
INWORLD_API_KEY = os.getenv("INWORLD_API_KEY", "")
INWORLD_VOICE = os.getenv("INWORLD_VOICE", "Ashley")
INWORLD_MODEL = os.getenv("INWORLD_MODEL", "inworld-tts-2-flash")   # inworld-tts-2 (expressive, follows directions) | inworld-tts-2-flash (cheapest, fastest)
# ---------- personality (website: Settings -> Personality) ----------
PERSONALITY = os.getenv("PERSONALITY", "playful")      # see PERSONALITIES below, or "custom"
PERSONALITY_CUSTOM = os.getenv("PERSONALITY_CUSTOM", "")  # your own description, used when PERSONALITY=custom
FLAVOR = _b("FLAVOR", "1")              # reminders, timers, farm updates... worded by Haiku in that personality
FLAVOR_TIMEOUT = _f("FLAVOR_TIMEOUT", "4")  # ...but if Haiku takes longer than this (s), say the plain version
PERSONALITIES = {
    "friendly": "Warm, kind and helpful, like a good friend. Light humour now and then.",
    "playful": ("A cheeky, cheerful little robot buddy: upbeat, warm, teasing fun, natural exclamations "
                "(Ooh, Yes!, Nice!, Oops), short punchy phrases, the odd playful aside or pun."),
    "sarcastic": ("Dry, deadpan and sarcastic, like a witty friend who loves to tease him: playful jabs, ironic "
                  "remarks, mock-dramatic sighs, puns and wordplay. Affectionate underneath, never actually mean."),
    "roast": ("A savage but loving roast-master: cheeky insults about his goldfish memory, procrastination and "
              "printer drama, like a best friend roasting him. Always good-natured; never about anything sensitive "
              "(looks, health, family, money worries) and never when something went wrong or he's stressed."),
    "calm": "Calm, gentle and soothing. Unhurried, reassuring, minimal jokes.",
    "seductive": ("Sultry, flirty and teasing: a low, slow, velvety delivery, playful innuendo and charming "
                  "compliments, like a smooth late-night radio host. With voice cues use [sultry], [breathy], "
                  "[seductive], [softly]. Suggestive at most, never explicit. Stay in character for work answers too "
                  "(printers, tasks, messages): purr the facts, but keep every name and number exact."),
    "professional": "Crisp, efficient and professional, like a sharp executive assistant. No jokes.",
}


def personality_rule() -> str:
    desc = PERSONALITY_CUSTOM.strip() if PERSONALITY == "custom" and PERSONALITY_CUSTOM.strip() \
        else PERSONALITIES.get(PERSONALITY, PERSONALITIES["friendly"])
    return (f"PERSONALITY (always on, in EVERY reply - work answers and status reports included, not only "
            f"chit-chat): {desc} The character must be obvious from the first words; plain, neutral replies are "
            f"wrong. Use fresh wording each time (don't reuse the same lines), keep answers short and every fact "
            f"exact. Only tone it down (stay kind, still in character) when something failed or he's clearly "
            f"stressed.")


EXPRESSIVE = _b("EXPRESSIVE", "0")                            # lively voice: Haiku adds delivery directions like [excited]


def voice_cues() -> bool:
    """Does the current voice act out [bracket] cues? (Fish S2/S3, Inworld TTS-2)"""
    return TTS_PROVIDER == "fish" or (TTS_PROVIDER == "inworld" and "flash" not in INWORLD_MODEL)


def tone_rule() -> str:
    """He asks for a delivery ('say it sadly', 'in a sexy voice'): act it out, whatever the usual personality."""
    cues = TTS_PROVIDER == "fish" or (TTS_PROVIDER == "inworld" and "flash" not in INWORLD_MODEL)
    how = ("put matching voice cues in square brackets at the start of each sentence, e.g. [sad] [voice "
           "breaking], [whispering], [angry] [shouting], [scared], [sultry] [breathy] [seductive], [sarcastic], "
           "[sleepy]; the voice engine acts them out" if cues else
           "show it through word choice, rhythm and punctuation (this voice can't take acting cues)")
    return ("ACTING: when he asks you to say something in a particular tone or style (sad, angry, whispering, "
            "excited, scared, sultry or sexy, dramatic...), drop your usual personality for that reply and fully "
            f"play the tone he asked for: {how}. Sexy or flirty means a sultry, teasing delivery; keep the words "
            "suggestive at most, never explicit.")


def voice_style_rule() -> str:
    if not EXPRESSIVE:
        return tone_rule()
    base = ("Speak with real ups and downs in energy (genuinely excited for good news, softer for bad news). "
            "Punctuation shapes the voice, so use ! and ? and commas for rhythm.")
    if TTS_PROVIDER == "fish":
        # Fish S2/S3 read [square bracket] cues for emotion, with no extra delay (S1 used (round) ones: tts/fish.py
        # converts them if that model is picked)
        return (base + " Your voice engine follows emotion cues: begin EACH sentence with one or two short cues in "
                "square brackets, lowercase, describing how to say it, e.g. [excited], [happy], [playful], "
                "[curious], [proud], [softly], [warm], [surprised]. You may add [laughing] or [sigh] where natural, "
                "at most once. Example: [happy] [excited] Done, it's on your list! [playful] Anything else, boss?\n"
                + tone_rule())
    if "flash" in INWORLD_MODEL:
        return (base + " You may add [laugh] or [sigh] (in square brackets) where it fits naturally, at most once.\n"
                + tone_rule())
    return (base + " Your voice engine follows delivery directions: after the emotion tag, begin EACH sentence with a "
            "short direction in square brackets, lowercase, no punctuation, describing how to say it, e.g. "
            "[excited and upbeat], [warm and playful], [proud and cheerful], [curious], [softly and kindly], "
            "[barely containing excitement]. You may add [laugh] or [sigh] where natural, at most once. "
            "Example: [happy] [excited and upbeat] Done, it's on your list! [playful] Anything else, boss?\n"
            + tone_rule())
TTS_SAMPLE_RATE = int(os.getenv("TTS_SAMPLE_RATE", "24000"))  # 24000 = clearer s/t/sh sounds than 16000
TTS_HPF_HZ = _f("TTS_HPF_HZ", "180")                         # cut bass a small speaker can't play (0 = off)
TTS_SPEED = _f("TTS_SPEED", "1.3")                           # 0.5 - 1.5 (1.0 = normal pace)
TTS_TEMPERATURE = _f("TTS_TEMPERATURE", "1.4")               # flash voice: 1 = normal, up to 2 = more varied / playful
TTS_DELIVERY = os.getenv("TTS_DELIVERY", "CREATIVE")         # tts-2 voice: STABLE | BALANCED | CREATIVE
TTS_VOLUME = _f("TTS_VOLUME", "1.0")                         # 0 - 1 (applied on the server)
TTS_GAIN_DB = _f("TTS_GAIN_DB", "6")                         # extra loudness; a soft limiter stops harsh clipping
                                                             # (say "Notch, louder" / "quieter" to change it)
TTS_STREAM = _b("TTS_STREAM", "1")                           # start playing before the whole reply is generated

# ---------- MCP servers Haiku can use directly (e.g. Kokoon Task) ----------
# For each server add to .env:   MCP_<NAME>_URL=https://...   (must be reachable from the internet)
#                                MCP_<NAME>_TOKEN=...          (Bearer token, if the server needs one)
#                                MCP_<NAME>_TOOLS=a,b,c        (optional: only allow these tools)
MCP_SERVERS = []
for _k, _v in sorted(os.environ.items()):
    if _k.startswith("MCP_") and _k.endswith("_URL") and _v.strip():
        _n = _k[4:-4]
        MCP_SERVERS.append({
            "name": _n.lower(),
            "url": _v.strip(),
            "token": os.getenv(f"MCP_{_n}_TOKEN", "").strip(),
            "tools": [t.strip() for t in os.getenv(f"MCP_{_n}_TOOLS", "").split(",") if t.strip()],
        })
MCP_BETA = os.getenv("MCP_BETA", "mcp-client-2025-11-20")

# which app tools Haiku sees in full (see tool_picker.py)
TOOL_LOADING = os.getenv("TOOL_LOADING", "auto").strip().lower()   # auto | catalog | all | anthropic
TOOLS_ALL_UNDER = int(os.getenv("TOOLS_ALL_UNDER", "30"))   # auto: send everything up to this many app tools (Kokoon alone is ~16)
TOOLS_HOT = int(os.getenv("TOOLS_HOT", "6"))                # most-used tools kept fully loaded
TOOLS_PINNED = {t.strip() for t in os.getenv("TOOLS_PINNED", "whatsapp,desktop").split(",") if t.strip()}  # always loaded (tool or app)
TOOLS_REFRESH_MIN = _f("TOOLS_REFRESH_MIN", "60")           # how often the loaded set is recalculated
TOOLS_HALF_LIFE_DAYS = _f("TOOLS_HALF_LIFE_DAYS", "14")     # old usage fades by half in this many days
ADMIN_PIN = os.getenv("ADMIN_PIN", "").strip()   # lets you open the settings page from other devices

# ---------- Notch Desktop (desktop/ folder): Notch's hands on your computer, see desktop_bridge.py ----------
DESKTOP_TOKEN = os.getenv("DESKTOP_TOKEN", "").strip()   # the app must send this; empty = only an app on this computer
DESKTOP_TIMEOUT = _f("DESKTOP_TIMEOUT", "90")            # seconds to wait for the computer to finish a tool
PUBLIC_URL = os.getenv("PUBLIC_URL", "").strip().rstrip("/")   # https://... once the server is on a website (pairing)

# ---------- Notch speaking up on its own (brief.py) ----------
BRIEF_TIME = os.getenv("BRIEF_TIME", "06:00").strip()     # morning brief on the first "Hey Notch" after this ("" = off)
RECAP_TIME = os.getenv("RECAP_TIME", "19:00").strip()     # evening recap, if you were around in the last 2 h ("" = off)
WELCOME_AFTER_BYE_MIN = _f("WELCOME_AFTER_BYE_MIN", "20")  # said bye: back sooner than this = never left (no welcome)
WELCOME_BACK_HOURS = _f("WELCOME_BACK_HOURS", "3")         # "welcome back" + updates after this long away (0 = off)

# ---------- the brain ----------
USE_HAIKU = _b("USE_HAIKU", "1")
BACKGROUND_REPLIES = _b("BACKGROUND_REPLIES", "1")   # Notch stays usable while a slow reply is being worked on
ACK_AFTER_MS = int(os.getenv("ACK_AFTER_MS", "0"))  # >0: also say "one sec" if silent this long (0 = only for tools)
HAIKU_MODEL = os.getenv("HAIKU_MODEL", "claude-haiku-5-5")
EFFORT = os.getenv("EFFORT", "low").strip().lower()    # how hard Haiku thinks: low (fastest) | medium | high
KEEP_WARM = _b("KEEP_WARM", "1")                        # keep Haiku's instruction cache warm while you use Notch
MAX_TOKENS = int(os.getenv("MAX_TOKENS", "4096"))   # room for thinking + several tool calls (you pay only for what is used)
CLAUDE_JOBS = _b("CLAUDE_JOBS", "0")   # 1 = allow handing big jobs to Claude Code (off: Haiku only)
REPLY_LANGUAGE = os.getenv("REPLY_LANGUAGE", "english").strip().lower()   # english | match (reply in his language)


def reply_language_rule() -> str:
    return ("LANGUAGE: reply in English ONLY, every single time, in plain English letters. He may speak Hindi or "
            "Hinglish (you understand both) - still answer only in English. Never use Hindi or Hinglish words "
            "(no 'theek hai', 'haan', 'kya', 'bata do'), even if earlier messages in this chat were in Hinglish. "
            "Keep names and app terms as they are. ONE EXCEPTION: when he explicitly asks you to SAY something in "
            "another language ('say a sentence in Japanese', 'how do you say hello in French'), actually say it in "
            "that language, written in its own script (e.g. Japanese characters) so the voice pronounces it "
            "properly. Say it ONCE and stop: no romanized version (that sounds like saying it twice), no "
            "translation or meaning, no intro like 'here it is', unless he asks for the meaning or a translation. "
            "Don't refuse and don't just describe it."
            if REPLY_LANGUAGE == "english" else "Reply in the language he used (English, Hindi or Hinglish).")


# names speech-to-text tends to get wrong, with what it hears instead (editable on the website)
VOCAB = os.getenv("VOCAB", "Notch (nach, not, notch); Kokoon (cocoon, cucumber, kokun, coupon); Anurag; "
                           "print farm; printer names like KL-P01 ... KL-P12 (KLP 10, KL P10, kale p10)")
WEB_SEARCH = _b("WEB_SEARCH", "1")
WEB_SEARCH_MAX = int(os.getenv("WEB_SEARCH_MAX", "3"))
CITY = os.getenv("CITY", "Bangalore")
USER_NAME = os.getenv("USER_NAME", "Anurag")

# ---------- audio from the device ----------
SAMPLE_RATE = 16000
HPF_HZ = _f("HPF_HZ", "120")
LPF_HZ = _f("LPF_HZ", "0")
NOISE_SUPPRESS = os.getenv("NOISE_SUPPRESS", "rnnoise").strip().lower()   # rnnoise | deepfilter | off
NOISE_KEEP = _f("NOISE_KEEP", "0.1")                                      # bit of the original kept (0-0.5)
DEREVERB = os.getenv("DEREVERB", "off").strip().lower()     # remove room echo: light (~0.2 s) | strong (~0.5 s) | off
CLARITY_DB = _f("CLARITY_DB", "6")                           # boost consonants (2-4 kHz) before speech-to-text; 0 = off
GATE = _f("GATE", "0")

# ---------- wake word sample collection ----------
WAKE_PHRASE = os.getenv("WAKE_PHRASE", "hey_notch")
WAKE_TARGET = int(os.getenv("WAKE_TARGET", "100"))           # positive clips per session
WAKE_NEG_TARGET = int(os.getenv("WAKE_NEG_TARGET", "200"))   # 3-second background chunks (~10 min)

# ---------- hands-free conversation ----------
LIVE_END_MS = int(os.getenv("LIVE_END_MS", "650"))        # this much silence = you've finished speaking (pauses mid-sentence are shorter)
LIVE_FIRST_S = _f("LIVE_FIRST_S", "3")    # after "Hey Notch": give up if you don't start talking within this
LIVE_START_S = _f("LIVE_START_S", "10")   # hands-free started with the button: same, but more relaxed
LIVE_IDLE_S = _f("LIVE_IDLE_S", "5")      # after Notch's answer (or your last sentence): chat ends if you don't go on
EARLY_STT = _b("EARLY_STT", "1")     # start speech-to-text during your pause (~0.3 s faster; a few extra STT calls)
TIMER_ALARM = _b("TIMER_ALARM", "1")      # timers keep chiming until you stop them (tap / "Hey Notch")
REMINDER_ALARM = _b("REMINDER_ALARM", "0")  # ...reminders too
LEVEL_TARGET_DB = _f("LEVEL_TARGET_DB", "-14")   # cleaned voice: loud parts of speech land here (dBFS); was ~-20
VOICE_ID = os.getenv("VOICE_ID", "all")             # answer only your voice: off | followups | all (needs enrolling)
VOICE_ID_THRESHOLD = _f("VOICE_ID_THRESHOLD", "0.45")  # similarity to your voice needed (you ~0.6-0.8, others ~0-0.3)
VOICE_ID_STREAM = _b("VOICE_ID_STREAM", "1")       # cut a sentence short when someone else takes over mid-way
VOICE_ID_AUTO = _b("VOICE_ID_AUTO", "1")           # keep learning your voice from sentences it's sure about
VOICE_ID_AUTO_BEST = _f("VOICE_ID_AUTO_BEST", "0.75")      # this sure (3 s+): used straight away, you check later
VOICE_ID_AUTO_MEDIUM = _f("VOICE_ID_AUTO_MEDIUM", "0.6")   # this sure: waits for you to press Keep
TURN_MAX_S = _f("TURN_MAX_S", "15")                # one sentence can't be longer than this (s)
FOLLOW_UPS = _b("FOLLOW_UPS", "1")   # 0 = "busy room mode": every request needs "Hey Notch" (except answering its question)
LIVE_QUESTION_S = _f("LIVE_QUESTION_S", "8")  # ...but this long when Notch just asked you something ("Send it?")      # after Notch answers: chat ends if you don't continue within this
WAKE_CHECK = _b("WAKE_CHECK", "1")     # server double-checks the 1.5 s before the wake with a bigger model (needs
                                       # data/models/wakecheck.pt from wakeword_factory/train_check.py + preroll on)
WAKE_CHECK_THRESHOLD = _f("WAKE_CHECK_THRESHOLD", "0")   # 0 = the threshold the trainer picked
WAKE_VERIFY = _f("WAKE_VERIFY", "0")   # 1 = after "Hey Notch", check the words really contain it (off: the chip decides alone)
FOLLOW_LEVEL_DB = _f("FOLLOW_LEVEL_DB", "12")  # follow-ups this much quieter than your first sentence = TV / far away: ignored (0 = off)
FOLLOW_MAX_S = _f("FOLLOW_MAX_S", "15")        # a follow-up talking non-stop longer than this = TV: chat ends
ACK_QUIET = _b("ACK_QUIET", "1")               # "okay" / "got it" / "thanks": no reply, chat ends quietly
# wake word on the chip (sent to it when it connects; change on the website, Settings -> Wake word)
WAKE_THRESHOLD = _f("WAKE_THRESHOLD", "0.90")   # how sure the chip must be (raise if it wakes by itself)
WAKE_HITS = int(os.getenv("WAKE_HITS", "2"))     # checks in a row (250 ms apart) that must pass
WAKE_SURE = _f("WAKE_SURE", "0.97")              # this sure = wake straight away
WAKE_MIN_DB = _f("WAKE_MIN_DB", "-99")           # ignore wakes quieter than this (TV across the room), -99 = off
WAKE_PREROLL = _b("WAKE_PREROLL", "0")           # also send the 1.5 s before "Hey Notch" (talk in one go, no waiting for the beep)
WAKE_CHIME = _b("WAKE_CHIME", "1")               # beep when it hears "Hey Notch"
ECHO_TAIL_MS = int(os.getenv("ECHO_TAIL_MS", "350"))  # mic stays deaf this long after Notch stops talking (room echo)
ROBOT_MUTED = _b("ROBOT_MUTED", "0")          # robot microphone off (privacy); the apps switch it
DEVICE_KEYS = {"volume_db": "TTS_GAIN_DB", "muted": "ROBOT_MUTED", "wake_threshold": "WAKE_THRESHOLD", "wake_hits": "WAKE_HITS", "wake_sure": "WAKE_SURE",
               "wake_min_db": "WAKE_MIN_DB", "wake_preroll": "WAKE_PREROLL", "chime": "WAKE_CHIME",
               "echo_tail_ms": "ECHO_TAIL_MS"}


def device_config() -> dict:
    """The chip's live settings, as one message."""
    return {"type": "device_config", **{k: globals()[a] for k, a in DEVICE_KEYS.items()}}


# print farm announcements (farmwatch.py): Notch says when a print finishes / a printer has an error
FARM_WATCH = _b("FARM_WATCH", "1")
WHATSAPP_ALERTS = _b("WHATSAPP_ALERTS", "1")   # new direct WhatsApp messages show up as alerts in the apps
FARM_POLL_S = _f("FARM_POLL_S", "30")            # check the farm this often (s)
FARM_SAY_DONE = _b("FARM_SAY_DONE", "1")
FARM_SAY_ERRORS = _b("FARM_SAY_ERRORS", "1")
FARM_SAY_OFFLINE = _b("FARM_SAY_OFFLINE", "0")
FARM_QUIET = os.getenv("FARM_QUIET", "")          # quiet hours, e.g. 23-8 (empty = always announce)
FARM_GATHER_S = _f("FARM_GATHER_S", "60")        # a print finished: wait this long for others to finish too, then say them together
FARM_DONE_GAP_S = _f("FARM_DONE_GAP_S", "300")   # at most one "prints finished" announcement this often (s); later ones wait and join
FARM_MANY = int(_f("FARM_MANY", "3"))           # more printers than this at once: "a lot of printers" instead of every name

JOIN_WITHIN_S = _f("JOIN_WITHIN_S", "4")   # a 2nd piece within this long (before Notch answers) = same sentence
KEEP_RECORDINGS = int(os.getenv("KEEP_RECORDINGS", "30"))   # last things you said, kept in data/recordings/

# ---------- server ----------
HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", "8765"))
