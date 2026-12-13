"""
Notch's voice: say "change your voice to Dennis" or "what voices do you have?".

The chosen voice is saved in data/settings.json, so it survives restarts (it overrides INWORLD_VOICE
from .env). The list of voices comes from your Inworld account; to keep only a few favourites, set
INWORLD_VOICES=Ashley,Dennis,... in .env.
"""

import json
import os

import httpx

import config

SETTINGS = "settings.json"          # inside data/
_voices: list = []                  # [{"id", "desc"}] from Inworld, fetched once


def load_settings():
    """Apply saved settings (voice, volume and the rest) at startup."""
    import settings
    settings.load()


def _save(**changes):
    try:
        with open(SETTINGS, encoding="utf-8") as f:
            s = json.load(f)
    except (OSError, ValueError):
        s = {}
    s.update(changes)
    with open(SETTINGS, "w", encoding="utf-8") as f:
        json.dump(s, f, indent=1)


# favourites offered first (from Inworld's voice library); INWORLD_VOICES in .env replaces this list
FAVOURITES = ["Ashley", "Blake", "Jason", "Hades", "Simon", "Reed", "Tyler", "Mark", "Clive", "Arthur",
              "Alistair", "Wade", "Winston"]


ACCENTS = {  # words in a voice's tags/description/language code -> accent shown on the website
    "american": "American", "en-us": "American", "us": "American", "southern": "American (Southern)",
    "british": "British", "en-gb": "British", "uk": "British", "english accent": "British", "london": "British",
    "australian": "Australian", "en-au": "Australian", "aussie": "Australian",
    "indian": "Indian", "en-in": "Indian", "irish": "Irish", "en-ie": "Irish", "scottish": "Scottish",
    "canadian": "Canadian", "en-ca": "Canadian", "south african": "South African", "en-za": "South African",
    "new zealand": "New Zealand", "kiwi": "New Zealand", "welsh": "Welsh", "nigerian": "Nigerian",
    "jamaican": "Jamaican", "french": "French", "german": "German", "spanish": "Spanish", "italian": "Italian",
    "russian": "Russian", "middle eastern": "Middle Eastern", "asian": "Asian",
}


# voices whose gender/accent Inworld's list doesn't always spell out (from Inworld's voice library)
KNOWN = {"blake": ("male", "American"), "jason": ("male", "American"), "hades": ("male", "American"),
         "simon": ("male", "American"), "reed": ("male", "American"), "tyler": ("male", "American"),
         "mark": ("male", "American"), "arthur": ("male", "American"), "wade": ("male", "American"),
         "clive": ("male", "British"), "alistair": ("male", "British"), "winston": ("male", "British"),
         "ashley": ("female", ""), "alex": ("male", ""), "dennis": ("male", ""), "deborah": ("female", ""),
         "edward": ("male", ""), "olivia": ("female", ""), "wendy": ("female", ""), "timothy": ("male", ""),
         "julia": ("female", ""), "sarah": ("female", ""), "craig": ("male", ""), "theodore": ("male", ""),
         "elizabeth": ("female", ""), "ronald": ("male", ""), "priya": ("female", "Indian")}


def _classify(desc: str, tags: list, langs: list) -> dict:
    text = " ".join([desc.lower(), " ".join(t.lower() for t in tags), " ".join(langs)])
    words = set(re_words(text))
    gender = ("female" if words & {"female", "woman", "girl", "feminine", "lady"} else
              "male" if words & {"male", "man", "boy", "masculine", "guy", "gentleman"} else "")
    accent = ""
    for key, name in ACCENTS.items():
        if (" " in key or "-" in key) and key in text or key in words:
            accent = name
            break
    age = ("young" if words & {"young", "youthful", "teen", "teenage"} else
           "older" if words & {"old", "elderly", "senior", "older", "aged"} else
           "middle-aged" if "middle" in text else "")
    return {"gender": gender, "accent": accent or "Not stated", "age": age}


def re_words(text: str) -> list:
    import re
    return re.findall(r"[a-z][a-z-]*", text)


async def _fetch() -> list:
    global _voices
    if not _voices:
        try:
            async with httpx.AsyncClient(timeout=15) as http:
                r = await http.get("https://api.inworld.ai/tts/v1/voices", params={"filter": "language=en"},
                                   headers={"Authorization": f"Basic {config.INWORLD_API_KEY}"})
                r.raise_for_status()
                for v in r.json().get("voices", []):
                    vid = v.get("voiceId") or v.get("name", "").split("/")[-1]
                    langs = [str(x).lower() for x in (v.get("languages") or [])]
                    tags = [str(t) for t in (v.get("tags") or [])]
                    desc = " ".join((v.get("description") or "").split())
                    if vid:
                        info = _classify(desc, tags, langs)
                        g, acc = KNOWN.get(vid.lower(), ("", ""))
                        info["gender"] = info["gender"] or g
                        if info["accent"] == "Not stated" and acc:
                            info["accent"] = acc
                        _voices.append({"id": vid, "desc": desc[:140], "langs": langs, "tags": tags, **info})
            print(f"voices: {len(_voices)} English voices from Inworld")
        except Exception as e:
            print(f"voices: couldn't fetch the list from Inworld ({e})")
    return _voices


async def available(everything: bool = False) -> list:
    """Voices to offer: your favourites (INWORLD_VOICES, or the list above), or every English voice."""
    vs = await _fetch()
    if everything:
        english = [v for v in vs if not v["langs"] or any(l.startswith("en") for l in v["langs"])]
        return english or vs
    wanted = [v.strip() for v in os.getenv("INWORLD_VOICES", "").split(",") if v.strip()] or FAVOURITES
    known = {v["id"].lower(): v for v in vs}
    return [known.get(w.lower(), {"id": w, "desc": "", "langs": [], "gender": KNOWN.get(w.lower(), ("", ""))[0],
                                  "accent": KNOWN.get(w.lower(), ("", ""))[1] or "Not stated", "age": ""})
            for w in wanted]


TOOLS = [
    {
        "name": "list_voices",
        "description": "List the voices Notch can speak with (to answer 'what voices do you have?'). "
                       "Read back just a handful of names unless he asks for all.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "change_voice",
        "description": "Switch Notch's speaking voice. Use the exact voice name. After switching, say one short "
                       "sentence so he hears the new voice.",
        "input_schema": {"type": "object", "properties": {"voice": {"type": "string"}}, "required": ["voice"]},
    },
    {
        "name": "change_volume",
        "description": "Make Notch louder or quieter. step: +3 louder, -3 quieter (decibels; +6 is about twice "
                       "as loud). Use bigger steps if he says 'much louder'.",
        "input_schema": {"type": "object", "properties": {"step": {"type": "number"}}, "required": ["step"]},
    },
]
NAMES = {t["name"] for t in TOOLS}


async def run_tool(name: str, args: dict) -> str:
    import hub
    if name == "list_voices":
        vs = await available()
        if not vs:
            return "Couldn't get the voice list from Inworld right now."
        return (f"Current voice: {config.INWORLD_VOICE}. Available ({len(vs)}): "
                + "; ".join(f"{v['id']}" + (f" - {v['desc']}" if v["desc"] else "") for v in vs[:40]))
    if name == "change_voice":
        want = str(args.get("voice", "")).strip()
        vs = (await available()) + (await available(everything=True))
        match = next((v["id"] for v in vs if v["id"].lower() == want.lower()), None)
        if vs and not match:
            close = [v["id"] for v in vs if want.lower()[:3] in v["id"].lower()][:5]
            return f"No voice called '{want}'." + (f" Close ones: {', '.join(close)}." if close else "")
        config.INWORLD_VOICE = match or want
        _save(voice=config.INWORLD_VOICE)
        hub.forget_quick_phrases()                 # the ready-made "one sec" etc. were in the old voice
        return f"Voice changed to {config.INWORLD_VOICE}."
    if name == "change_volume":
        step = max(-12.0, min(12.0, float(args.get("step", 3))))
        import volume
        config.TTS_GAIN_DB = max(-12.0, min(15.0, config.TTS_GAIN_DB + step))
        _save(volume_db=config.TTS_GAIN_DB)
        hub.forget_quick_phrases()
        import settings
        settings.push_device()             # the chip's own sounds (chime, alarm) follow the volume
        volume.changed()
        top = " (that's the maximum)" if config.TTS_GAIN_DB >= 15 else ""
        return f"Volume is now {volume.level()} of {volume.LEVELS} ({config.TTS_GAIN_DB:+.0f} dB){top}."
    return f"unknown tool {name}"
