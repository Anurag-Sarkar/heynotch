"""The robot as the apps see it: online, firmware, Wi-Fi strength, uptime, and whether its microphone is muted.

The chip reports {"type":"status", fw, rssi, uptime, heap, muted, ip} when it connects and every 30 s. The apps can
mute its microphone (privacy: it stops listening for "Hey Notch" altogether) or restart it. Mute is saved
(ROBOT_MUTED, data/settings.json) and sent to the chip in device_config, so it survives restarts on both sides.
"""
import asyncio
import time

import config

listeners: list = []           # fn(info) when anything changes (desktop_bridge tells the apps)
_status: dict = {}
_online = False


def info() -> dict:
    s = _status
    return {"online": _online, "fw": s.get("fw"), "rssi": s.get("rssi"), "uptime": s.get("uptime"),
            "muted": bool(getattr(config, "ROBOT_MUTED", False)), "ip": s.get("ip"),
            "seen": s.get("t")}


def _changed():
    now = info()
    for fn in list(listeners):
        try:
            fn(now)
        except Exception as e:
            print("robot listener:", repr(e))


def connected(online: bool):
    global _online
    _online = online
    if not online:
        _status.pop("uptime", None)
    _changed()


def from_chip(ev: dict):
    """A status message from the chip."""
    for k in ("fw", "rssi", "uptime", "heap", "ip"):
        if k in ev:
            _status[k] = ev[k]
    _status["t"] = time.time()
    if "muted" in ev and bool(ev["muted"]) != bool(config.ROBOT_MUTED):
        _save_muted(bool(ev["muted"]))          # e.g. unmuted with its button
    _changed()


def _save_muted(on: bool):
    import settings
    settings.update({"robot_muted": on})


def _send(msg: dict) -> bool:
    import wakelog
    ws = wakelog.device_ws
    if ws is None:
        return False
    try:
        asyncio.get_running_loop().create_task(ws.send_json(msg))
        return True
    except RuntimeError:
        return False


def set_muted(on: bool) -> dict:
    import activity
    _save_muted(bool(on))
    _send({"type": "mute", "on": bool(on)})
    activity.log("session", "robot microphone muted" if on else "robot microphone on again")
    _changed()
    return info()


def restart() -> bool:
    import activity
    ok = _send({"type": "restart"})
    activity.log("session", "restart sent to the robot" if ok else "restart: the robot isn't connected")
    return ok
