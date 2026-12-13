"""
Text-to-speech providers. Pick one by name:

    import tts
    voice = tts.get("inworld")

TTS_PROVIDER=none in .env turns speaking off.
"""

from tts.base import TTSProvider  # noqa: F401

PROVIDERS = {
    "inworld": "tts.inworld:InworldTTS",
    "fish": "tts.fish:FishTTS",
}

_cache: dict = {}


def get(name: str):
    """Returns the provider, or None when speaking is turned off."""
    name = (name or "none").strip().lower()
    if name in ("none", "off", ""):
        return None
    if name not in PROVIDERS:
        raise ValueError(f"Unknown TTS provider '{name}'. Options: none, {', '.join(PROVIDERS)}")
    if name not in _cache:
        module, cls = PROVIDERS[name].split(":")
        _cache[name] = getattr(__import__(module, fromlist=[cls]), cls)()
    return _cache[name]
