"""
Text-to-speech providers. Notch speaks with Fish Audio:

    import tts
    voice = tts.get("fish")

TTS_PROVIDER=none in .env turns speaking off.
"""

from tts.base import TTSProvider  # noqa: F401

PROVIDERS = {
    "fish": "tts.fish:FishTTS",
}

_cache: dict = {}
GONE = {"inworld": "fish"}     # services that were removed -> what replaced them (an old .env still works)


def get(name: str):
    """Returns the provider, or None when speaking is turned off."""
    name = (name or "none").strip().lower()
    if name in ("none", "off", ""):
        return None
    if name in GONE:
        if name not in _cache:
            print(f"voice: '{name}' was removed, using '{GONE[name]}' (set TTS_PROVIDER in .env)")
        _cache[name] = get(GONE[name])
        return _cache[name]
    if name not in PROVIDERS:
        raise ValueError(f"Unknown TTS provider '{name}'. Options: none, {', '.join(PROVIDERS)}")
    if name not in _cache:
        module, cls = PROVIDERS[name].split(":")
        _cache[name] = getattr(__import__(module, fromlist=[cls]), cls)()
    return _cache[name]
