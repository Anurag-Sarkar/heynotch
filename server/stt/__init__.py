"""
Speech-to-text providers. Pick one by name:

    import stt
    engine = stt.get("soniox")     # or "fish"

Add a new service by writing stt/<name>.py (see stt/base.py) and listing it below.
"""

from stt.base import STTProvider, Transcript, Turn  # noqa: F401

PROVIDERS = {
    "soniox": "stt.soniox:SonioxSTT",
    "fish": "stt.fish:FishSTT",
}

_cache: dict = {}
GONE = {"sarvam": "soniox"}     # services that were removed -> what replaced them (an old .env still works)


def get(name: str) -> STTProvider:
    name = name.strip().lower()
    if name in GONE:
        if name not in _cache:
            print(f"speech-to-text: '{name}' was removed, using '{GONE[name]}' (set STT_PROVIDER / MEETING_PROVIDER in .env)")
        _cache[name] = get(GONE[name])
        return _cache[name]
    if name not in PROVIDERS:
        raise ValueError(f"Unknown STT provider '{name}'. Options: {', '.join(PROVIDERS)}")
    if name not in _cache:
        module, cls = PROVIDERS[name].split(":")
        _cache[name] = getattr(__import__(module, fromlist=[cls]), cls)()
    return _cache[name]
