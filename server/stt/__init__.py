"""
Speech-to-text providers. Pick one by name:

    import stt
    engine = stt.get("soniox")     # or "fish"

Add a new service by writing stt/<name>.py (see stt/base.py) and listing it below.
"""

from stt.base import STTProvider, Transcript, Turn  # noqa: F401

PROVIDERS = {
    "soniox": "stt.soniox:SonioxSTT",
    "sarvam": "stt.sarvam:SarvamSTT",
    "fish": "stt.fish:FishSTT",
}

_cache: dict = {}


def get(name: str) -> STTProvider:
    name = name.strip().lower()
    if name not in PROVIDERS:
        raise ValueError(f"Unknown STT provider '{name}'. Options: {', '.join(PROVIDERS)}")
    if name not in _cache:
        module, cls = PROVIDERS[name].split(":")
        _cache[name] = getattr(__import__(module, fromlist=[cls]), cls)()
    return _cache[name]
