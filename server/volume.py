"""Notch's speaking volume as 10 simple levels, shared by the website and the apps.

Underneath it's the loudness boost TTS_GAIN_DB (-12 to +15 dB, saved as volume_db): level 1 = -12 dB, each level
3 dB louder, level 10 = +15 dB (the old default +6 dB is level 7). "louder" / "quieter" by voice moves 3 dB too,
so it's always on a level. Anyone can listen for changes (the apps update their slider live).
"""
import asyncio

import config

LEVELS = 10
MIN_DB = -12.0
STEP_DB = 3.0
TEST_LINES = ["Like this?", "This loud?", "How's this?"]
listeners: list = []           # fn(info) on every change
_tested = 0


def level() -> int:
    return max(1, min(LEVELS, round((float(config.TTS_GAIN_DB) - MIN_DB) / STEP_DB) + 1))


def info() -> dict:
    return {"level": level(), "levels": LEVELS, "db": float(config.TTS_GAIN_DB)}


def set_level(n) -> dict:
    import settings
    n = max(1, min(LEVELS, int(round(float(n)))))
    settings.update({"volume_db": MIN_DB + (n - 1) * STEP_DB})     # saves, remakes the quick phrases, calls changed()
    return info()


def step(d) -> dict:
    return set_level(level() + (1 if float(d) > 0 else -1))


def changed():
    now = info()
    for fn in list(listeners):
        try:
            fn(now)
        except Exception as e:
            print("volume listener:", repr(e))


def test():
    """Say a few words at the new volume (only if the robot is connected; never queued for later)."""
    import hub
    global _tested
    if not hub.clients or hub.busy():
        return False
    _tested += 1
    try:
        asyncio.get_running_loop().create_task(hub.speak(TEST_LINES[_tested % len(TEST_LINES)]))
    except RuntimeError:
        return False
    return True
