"""
Notch's loudness by voice: say "Notch, louder" or "quieter".

Notch speaks with Fish Audio; the voice itself is picked in the apps or on the admin page's Voice page
(fish_voices.py). The volume is saved in data/settings.json, so it survives restarts.
"""

import json

import config

SETTINGS = "settings.json"          # inside data/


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


TOOLS = [
    {
        "name": "change_volume",
        "description": "Make Notch louder or quieter. step: +3 louder, -3 quieter (decibels; +6 is about twice "
                       "as loud). Use bigger steps if he says 'much louder'. (The voice itself can't be changed "
                       "by talking: he picks it in the Notch app's voice settings.)",
        "input_schema": {"type": "object", "properties": {"step": {"type": "number"}}, "required": ["step"]},
    },
]
NAMES = {t["name"] for t in TOOLS}


async def run_tool(name: str, args: dict) -> str:
    import hub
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
