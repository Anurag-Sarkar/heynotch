"""
Notch's apps: the phone app and Notch Desktop connect here. Full protocol: ../PROTOCOL.md.

  ws(s)://<server>/client   (/desktop is the same)     every app, after pairing
  POST /api/pair                                         a new device swaps a pairing code for its own token
  /devices                                               website page: make a pairing code, see / unpair devices
  /app                                                   the web app (the phone app's web build, mobile/dist)

A computer (Notch Desktop) also lends Notch its tools: Haiku sees them as <device>__<tool> (desktop__open_app, ...),
exactly like a connected app's tools (mcp_client.py hands them over). A phone sends no tools; it chats, talks, and
follows what Notch is doing.

Who may connect: a paired device's token (data/devices.json keeps only a hash), DESKTOP_TOKEN from .env (a shared
token, still works), or, with no token at all, only an app on this same computer that isn't coming through a proxy.
"""

import asyncio
import base64
import contextvars
import hashlib
import hmac
import itertools
import json
import re
import secrets
import socket
import time
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel

import activity
import alerts
import config
import conversations
import volume
import watches
import automations
import morning
import meeting_notes
import robot
import notify_rules

router = APIRouter()
RESULT_LIMIT = 8000          # characters of tool output passed back to Haiku
MAX_IMAGES = 6
MIRROR = {"heard", "notch", "tool", "result", "error", "claude", "ignored"}   # activity kinds shown in the apps
CAPTIONS = {"heard", "notch", "ignored"}   # what he said / Notch answered: shown only on the computer he's at
AT_COMPUTER_S = 120          # he's "at" the computer he touched last, for this long after his last touch
TOOL_REPLY_S = 45            # a computer that just ran a tool for him also gets Notch's answer
DEVICES_FILE = "devices.json"  # inside data/
CODE_TTL = 600
CODE_CHARS = "0123456789"   # digits: easy to hear when the robot reads one out, and to type on a phone
CODE_LEN = 6
WRONG_CODES_MAX = 20         # wrong codes from anyone within CODE_TTL: then every open code is cancelled

_clients: dict = {}          # key -> Client (key = device id when paired, else the device prefix)
_codes: dict = {}            # pairing code -> {"exp": expiry time, "account": whose code (None = the owner's)}
_tries: dict = {}            # ip -> recent failed pairing attempts
_wrong: list = []            # every recent failed pairing attempt (guessing from many addresses at once)


def _slug(s) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", str(s or "").strip().lower()).strip("_")[:24] or "desktop"


# ---------------- paired devices ----------------

def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _devices() -> list:
    try:
        with open(DEVICES_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _save_devices(devs: list):
    with open(DEVICES_FILE, "w", encoding="utf-8") as f:
        json.dump(devs, f, indent=1)


def _device_for(token: str):
    if not token:
        return None
    h = _hash(token)
    return next((d for d in _devices() if hmac.compare_digest(d.get("token_hash", ""), h)), None)


def _touch(device_id: str):
    devs = _devices()
    for d in devs:
        if d["id"] == device_id:
            d["last_seen"] = time.time()
    _save_devices(devs)


def new_code(account=None) -> dict:
    now = time.time()
    for c in [c for c, v in _codes.items() if v["exp"] < now]:
        _codes.pop(c)
    code = "".join(secrets.choice(CODE_CHARS) for _ in range(CODE_LEN))
    while code in _codes:
        code = "".join(secrets.choice(CODE_CHARS) for _ in range(CODE_LEN))
    _codes[code] = {"exp": now + CODE_TTL, "account": account}
    urls = server_urls()
    link = f"notch://pair?c={code}&u=" + "|".join(quote(u, safe="") for u in urls)
    activity.log("session", f"pairing code made (valid {CODE_TTL // 60} min)")
    return {"code": code, "expires_in": CODE_TTL, "urls": urls, "link": link}


def server_urls() -> list:
    """Addresses a phone could reach this server at: the public address first, then this computer's Wi-Fi ones."""
    urls = [config.PUBLIC_URL] if config.PUBLIC_URL else []
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))              # picks the outgoing interface; sends nothing
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    for ip in dict.fromkeys(ips):
        if not ip.startswith("127.") and not ip.startswith("169.254."):
            urls.append(f"http://{ip}:{config.PORT}")
    return urls


def device_list() -> list:
    import accounts
    online = {c.device_id for c in _clients.values() if c.device_id}
    return [{"id": d["id"], "name": d["name"], "kind": d.get("kind", "phone"), "created": d.get("created"),
             "last_seen": d.get("last_seen"), "online": d["id"] in online, "account": accounts.device_account(d)}
            for d in _devices()]


def add_device(name: str, kind: str, account) -> tuple:
    """A new paired device (a phone signing in, a computer with a code): (its token, the device)."""
    token = secrets.token_urlsafe(32)
    now = time.time()
    dev = {"id": "d_" + secrets.token_hex(5), "name": str(name or "").strip()[:60] or "Device",
           "kind": kind if kind in ("phone", "desktop", "browser") else "phone",
           "token_hash": _hash(token), "created": now, "last_seen": now, "account": account}
    _save_devices(_devices() + [dev])
    activity.log("session", f"paired a new {dev['kind']}: {dev['name']}")
    return token, dev


def adopt_devices(account_id: str) -> int:
    """The first (owner) account takes over the devices paired before accounts existed."""
    devs = _devices()
    n = 0
    for d in devs:
        if not d.get("account"):
            d["account"], n = account_id, n + 1
    _save_devices(devs)
    return n


async def revoke(device_id: str) -> bool:
    devs = _devices()
    left = [d for d in devs if d["id"] != device_id]
    if len(left) == len(devs):
        return False
    _save_devices(left)
    for c in [c for c in _clients.values() if c.device_id == device_id]:
        try:
            await c.send({"type": "error", "error": "This device was unpaired."})
            await c.ws.close(code=4401)
        except Exception:
            pass
    activity.log("session", f"device unpaired: {device_id}")
    return True


class PairBody(BaseModel):
    code: str
    name: str = "Device"
    kind: str = "phone"


@router.post("/api/pair")
async def pair(body: PairBody, request: Request):
    import accounts
    import web_admin
    ip = web_admin._who(request)                    # through the tunnel everyone is 127.0.0.1: use the real address
    now = time.time()
    recent = [t for t in _tries.get(ip, []) if now - t < 300]
    if len(recent) >= 10:
        raise HTTPException(429, "Too many tries. Wait a few minutes.")
    code = re.sub(r"[^A-Z0-9]", "", body.code.upper())
    entry = _codes.pop(code, None)
    if not entry or entry["exp"] < now:
        _tries[ip] = recent + [now]
        if len(_tries) > 1000:
            _tries.clear()
        _wrong[:] = [t for t in _wrong if now - t < CODE_TTL] + [now]
        if len(_wrong) >= WRONG_CODES_MAX and _codes:   # someone is guessing: no open code can be found by luck
            _codes.clear()
            activity.log("error", f"pairing: {len(_wrong)} wrong codes in {CODE_TTL // 60} min, open codes cancelled")
            _wrong.clear()                               # the next code starts with a fresh allowance
            raise HTTPException(429, "Too many wrong codes were tried. Ask Notch for a new code.")
        raise HTTPException(404, "That code is wrong or has expired.")
    token, dev = add_device(body.name, body.kind, entry["account"] or accounts.owner_id())
    _broadcast({"type": "devices", "devices": device_list(), "added": dev["id"]})   # lists refresh; a shown code is used up
    return {"token": token, "device_id": dev["id"], "server": "Notch", "user": config.USER_NAME,
            "url": accounts.public_url(request)}


# Notch reads a code out loud: the way to pair the very first phone or computer (owning the robot is the proof)
PAIR_TOOL = {
    "name": "make_pairing_code",
    "description": ("Make a one-time code that connects a NEW phone or computer to you (the Notch app or Notch "
                    "Desktop asks for it). Use when he wants to pair, connect, set up or add a phone, laptop, PC, "
                    "tablet or browser. The code works once, for 10 minutes."),
    "input_schema": {"type": "object", "properties": {}},
}


def pairing_code_for_voice() -> str:
    c = new_code()
    spoken = " ".join(c["code"][:3]) + ", " + " ".join(c["code"][3:])
    return (f"Pairing code: {c['code']} (say it as: {spoken}). Works once, for 10 minutes. Read the six digits out "
            f"slowly, one at a time, in two groups of three, then tell him to type them in the Notch app on the new "
            f"phone or computer. If he asks, say it again; don't make a new one.")


def _admin(request: Request):
    import web_admin
    web_admin._allowed(request)


@router.post("/api/devices/code")
async def admin_code(request: Request):
    _admin(request)
    return new_code()


@router.get("/api/devices")
async def admin_devices(request: Request):
    _admin(request)
    return device_list()


@router.delete("/api/devices/{device_id}")
async def admin_revoke(device_id: str, request: Request):
    _admin(request)
    return {"ok": await revoke(device_id)}


@router.get("/devices", include_in_schema=False)
async def devices_page():
    from fastapi.responses import RedirectResponse
    return RedirectResponse("/admin#accounts", 302)        # replaced by the admin page


# The web app: the phone app's web build (mobile/, `npx expo export --platform web` -> mobile/dist), served at /app
WEB_DIR = config.ROOT / "mobile" / "dist"


@router.get("/app")
@router.get("/app/{path:path}")
async def web_app(path: str = ""):
    base = WEB_DIR.resolve()
    if not (base / "index.html").exists():
        raise HTTPException(404, "The web app isn't built yet: cd mobile && npx expo export --platform web")
    target = (base / path).resolve()
    if target != base and base not in target.parents:
        raise HTTPException(404)
    if target.is_dir():
        target = target / "index.html"
    if not target.exists():
        html = target.with_suffix(".html")
        target = html if html.exists() else base / "index.html"     # client-side routes
    return FileResponse(target)


# ---------------- a connected app ----------------

class Client:
    """One connected app: a computer (with tools) or a phone."""

    def __init__(self, ws: WebSocket, hello: dict, device: dict | None):
        self.ws = ws
        self.device_id = device["id"] if device else ""
        self.kind = str(hello.get("kind") or ("desktop" if hello.get("tools") else "phone"))
        self.name = _slug(hello.get("device") or ("iphone" if self.kind == "phone" else "desktop"))
        self.label = str(hello.get("label") or (device or {}).get("name") or self.name)[:80]
        self.platform = str(hello.get("platform") or "")
        self.version = str(hello.get("version") or "")
        self.key = self.device_id or self.name
        self.since = time.time()
        self.pending: dict = {}
        self._ids = itertools.count(1)
        self._lock = asyncio.Lock()
        self.tools: dict = {}            # exposed name -> (real name, definition for Haiku, timeout s)
        self.tracking: dict = {}         # computers: their folder rules and running jobs (for Home in the apps)
        self.last_input = 0.0            # computers: when he last touched its keyboard / mouse (it reports "presence")
        self.open = self.kind != "desktop"   # phones / browsers: Notch is open in front (they report "presence")
        self.tool_at = 0.0               # when Notch last ran a tool on it
        self.set_tools(hello.get("tools") or [])

    # mcp_client / panel treat a computer like a connected app: these match mcp_client.Server
    class _Ready:
        @staticmethod
        def is_set():
            return True
    ready = _Ready()
    error = ""

    def set_tools(self, tools: list):
        out = {}
        for t in tools if isinstance(tools, list) else []:
            real = str((t or {}).get("name") or "").strip()
            if not real:
                continue
            exposed = re.sub(r"[^a-zA-Z0-9_-]", "_", f"{self.name}__{real}")[:64]
            schema = t.get("input_schema") or {"type": "object", "properties": {}}
            timeout = float(t.get("timeout") or config.DESKTOP_TIMEOUT)
            out[exposed] = (real, {"name": exposed, "input_schema": schema,
                                   "description": f"[{self.name}] " + str(t.get("description") or real)[:1500]},
                            timeout)
        self.tools = out

    async def send(self, msg: dict):
        async with self._lock:
            await self.ws.send_text(json.dumps(msg, ensure_ascii=False, default=str))

    async def call(self, exposed: str, args: dict):
        """Run a tool on this computer. Returns text, or a list of content blocks when there are images."""
        real, d, timeout = self.tools[exposed]
        args = _coerce(args, d.get("input_schema"))
        cid = f"c{next(self._ids)}"
        self.tool_at = time.time()
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        self.pending[cid] = fut
        state = turn_state.get()
        parked_here = False

        def park():
            nonlocal parked_here
            parked_here = True
            _park(True)
            if state is not None:
                state["parked"] = True
            activity.log("session", f"{self.label}: {real} is {'waiting for him' if real in PARK_NOW else 'still working'}"
                                    " - listening only for \"Hey Notch\" until it's done")
        parker = loop.call_later(0 if real in PARK_NOW else PARK_AFTER_S, park)
        try:
            await self.send({"type": "call", "id": cid, "tool": real, "args": args or {}})
            res = await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            return (f"ERROR: {self.label} didn't finish within {timeout:.0f} s. It may still be working on it, "
                    f"so don't try again; tell him to check the computer.")
        except Exception as e:
            return f"ERROR: couldn't reach {self.label} ({e})."
        finally:
            parker.cancel()
            if parked_here:
                _park(False)
            self.pending.pop(cid, None)
        out = str(res.get("output", "") or "(done)")[:RESULT_LIMIT]
        if not res.get("ok", True):
            return "ERROR: " + out
        images = [i for i in (res.get("images") or []) if isinstance(i, dict) and i.get("data")][:MAX_IMAGES]
        if not images:
            return out
        return [{"type": "text", "text": out}] + [
            {"type": "image", "source": {"type": "base64", "media_type": i.get("media_type") or "image/jpeg",
                                         "data": i["data"]}} for i in images]

    def fail_pending(self, why: str):
        for fut in self.pending.values():
            if not fut.done():
                fut.set_result({"ok": False, "output": why})
        self.pending.clear()


Desktop = Client          # older name, used by mcp_client.py


def _coerce(args, schema) -> dict:
    """Haiku now and then writes a list as the text of a list ('["/Users/me/a.png"]'), a number as "80" or yes/no as
    "false". Turn each argument into what the tool's schema says, before the call goes to the computer: an older
    Notch Desktop read '["…"]' as ONE path and failed ("… is outside the folders Notch may use"), so conversions,
    moves and renames failed now and then, each with a "… failed" alert even when the retry worked."""
    if not isinstance(args, dict):
        return {}
    props = (schema or {}).get("properties") or {}
    out = dict(args)
    for k, v in args.items():
        p = props.get(k) if isinstance(props.get(k), dict) else {}
        kind = p.get("type")
        if not isinstance(v, str) or not kind:
            continue
        s = v.strip()
        if kind in ("array", "object"):
            if s[:1] in ("[", "{"):
                try:
                    j = json.loads(s)
                    if isinstance(j, list if kind == "array" else dict):
                        out[k] = j
                        continue
                except ValueError:
                    pass                      # not JSON: a name that starts with a bracket
            if kind == "array" and (p.get("items") or {}).get("type", "string") == "string":
                out[k] = [v]                  # one item on its own
        elif kind in ("number", "integer"):
            try:
                n = float(s)
                out[k] = int(n) if kind == "integer" and n.is_integer() else n
            except ValueError:
                pass
        elif kind == "boolean" and s.lower() in ("true", "false"):
            out[k] = s.lower() == "true"
    return out


# ---------------- computer jobs that take a while ("parked") ----------------
# While a job waits for him on the computer (the drop zone) or works for more than a moment (converting), the
# robot shouldn't keep transcribing the room: server.py ends the open chat once Notch stops talking, so only
# "Hey Notch" starts a new one. Other questions still work meanwhile; the job's reply is spoken when it's done.
PARK_NOW = {"ask_for_files", "ask_choice"}     # waiting for his hands, not his voice
PARK_AFTER_S = 2.5                             # anything else still running after this long
parked = 0                                     # computer jobs parked right now
parked_since = 0.0                             # perf_counter time the latest one parked
turn_state: contextvars.ContextVar = contextvars.ContextVar("desktop_turn_state", default=None)


def _park(on: bool):
    global parked, parked_since
    if on:
        parked += 1
        parked_since = time.perf_counter()
    else:
        parked = max(0, parked - 1)


# ---------------- what mcp_client.py / brain.py / panel.py use ----------------

def _with_tools():
    return [c for c in _clients.values() if c.tools]


def tool_defs() -> list:
    return [d for c in _with_tools() for _, d, _ in c.tools.values()]


def connected() -> list:
    return [c.name for c in _with_tools()]


def owner(tool_name: str):
    for c in _with_tools():
        if tool_name in c.tools:
            return c
    return None


def computers() -> list:
    return [{"name": c.name, "label": c.label, "platform": c.platform} for c in _clients.values()
            if c.kind == "desktop"]


_at_name = None              # the computer he's at, as last told to the apps


def at_computer():
    """The computer he touched most recently (keyboard / mouse, or asked something on it), if within AT_COMPUTER_S.
    None = not known (no computer reports it, or he hasn't touched any lately): then every computer gets captions
    and each decides by itself, as before."""
    comps = [c for c in _clients.values() if c.kind == "desktop" and c.last_input]
    if not comps:
        return None
    c = max(comps, key=lambda x: x.last_input)
    return c if time.time() - c.last_input < AT_COMPUTER_S else None


def _touched(c, idle: float = 0.0):
    """He used this computer `idle` seconds ago: if that makes it the one he's at, tell every app."""
    c.last_input = max(c.last_input, time.time() - max(0.0, idle))
    _announce_at()


def _announce_at():
    global _at_name
    cur = at_computer()
    name = cur.name if cur else None
    if name != _at_name:
        _at_name = name
        _broadcast({"type": "at_computer", "name": name, "label": cur.label if cur else None})


def _gets_captions(c, now: float) -> bool:
    """Should this app see what he said and what Notch answered?"""
    if c.kind != "desktop":
        return True                               # phones show the whole conversation
    at = at_computer()
    return at is None or at is c or now - c.tool_at < TOOL_REPLY_S


def panel_apps() -> list:
    return [{"name": f"{c.name} (computer: {c.label})", "ready": True, "error": "", "tools": sorted(c.tools)}
            for c in _with_tools()]


def guide() -> str:
    """Extra instructions for Haiku while a computer is connected."""
    comps = _with_tools()
    if not comps:
        return ""
    names = ", ".join(f"{c.name}__ ({c.label})" for c in comps)
    return (
        f"\n{config.USER_NAME}'s computer is connected; its tools start with {names}. Use them to open apps, "
        "websites, files and folders; find, read, move, rename, organize and convert files; look at his screen or at "
        "photos; read the page open in his browser; paste text where his cursor is. When he says 'this file' or "
        "'this photo', get the selected files first; if nothing is selected, call ask_for_files straight away (a drop "
        "zone opens on his screen) instead of telling him nothing is selected. To write something into the app he has open (an email in "
        "Gmail, a message, code), read what's open if it helps, compose the complete text yourself and pass it to "
        "type_text; never press send for him. Organizing a folder: preview first, tell him the plan in one sentence, "
        "apply only after he agrees. For big or multi-step work (research, long writing, coding, changes in Fusion "
        "360 or KiCad, anything your tools can't do), hand it to his second brain on the computer with hand_off "
        "after confirming in one sentence."
        + ("" if len(comps) < 2 else
           " Several computers are connected: use the one he is on. If he typed it on a computer ('typed on ...'), "
           "that one. If he names one (Mac, laptop, PC, Windows), that one. Files live on the computer they're on, so "
           "find them there. If it's unclear, ask which computer in a few words."
           + (lambda at: f" He is using {at.label} right now (its tools start with {at.name}__): unless he says "
                         f"otherwise, 'this file', 'my screen', 'open ...' mean that computer." if at else "")
           (at_computer())))


# ---------------- talking to the apps ----------------

def _auth(ws: WebSocket, token: str):
    """(device or None, error text or '')"""
    if token:
        dev = _device_for(token)
        if dev:
            import accounts
            why = accounts.device_allowed(dev)
            return (None, why) if why else (dev, "")
        if config.DESKTOP_TOKEN and hmac.compare_digest(str(token), config.DESKTOP_TOKEN):
            return None, ""
        return None, "This device was signed out of Notch. Sign in again."
    host = ws.client.host if ws.client else ""
    proxied = any(h in ws.headers for h in ("x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "cf-ray"))
    import accounts
    # Without a token, only an app on the server's own computer, and only before anyone has an account (first set-up).
    # Once there's an account, every computer signs in, the server's own included: it's just another device.
    if host in ("127.0.0.1", "::1", "localhost") and not proxied and not accounts.signin_required():
        return None, ""
    return None, "Sign in to your Notch account on this device first."


def _device_online() -> bool:
    import hub
    return bool(hub.clients)


async def _pinger(c: Client):
    while True:
        await asyncio.sleep(20)
        try:
            _announce_at()                        # he may have walked away: "the computer he's at" times out
            await c.send({"type": "ping", "device_online": _device_online(), "computers": computers(), "robot": robot.info(),
                          "at_computer": _at_name})
        except Exception:
            return


VOICE_DIRECTION = re.compile(r"\[[a-z][a-z ]{0,60}\]\s*")


def history(limit: int = 50) -> list:
    import brain
    out = []
    for m in brain.history:
        text = m.get("content")
        if not isinstance(text, str):
            continue
        if m["role"] == "user":
            if text.startswith("(system:"):
                continue
            out.append({"role": "user", "text": text, "emotion": ""})
        else:
            emo, clean = brain.split_emotion(text)
            clean = re.sub(r"^\(Claude job #\d+ finished\)\s*", "", VOICE_DIRECTION.sub("", clean)).strip()
            out.append({"role": "assistant", "text": clean, "emotion": emo})
    return out[-max(1, min(int(limit or 50), 200)):]


async def _answer(c: Client, msg: dict, text: str, images: list | None = None, spoken: bool = False, note: str = ""):
    """spoken: he SAID it (the mic in the app). Asked by voice on a computer, the robot says the answer out loud too:
    talking to Notch always gets Notch's voice, whichever mic heard it (typing stays quiet).
    note: for Notch only, after his words (not in the activity log)."""
    import brain
    import brief
    import hub
    activity.log("heard", f"(typed on {c.label}) {text}")
    brief.typed.set(True)                 # not him at the desk: no "welcome back" on the robot
    try:
        emotion, reply = await brain.reply(text + note, images=images)
    except Exception as e:
        activity.log("error", f"{c.label}: question failed: {e!r}")
        await c.send({"type": "answer", "id": msg.get("id"), "error": str(e) or e.__class__.__name__})
        return
    reply = VOICE_DIRECTION.sub("", reply).strip()
    activity.log("notch", f"[{emotion}] {reply}")
    await c.send({"type": "answer", "id": msg.get("id"), "emotion": emotion, "text": reply,
                  "tools": list(dict.fromkeys(brain.last_tools))})
    if (msg.get("speak") or (spoken and c.kind == "desktop")) and hub.clients and reply:
        asyncio.create_task(hub.speak(reply))


# A snip from a Notch Desktop that sends only its picture (before snips came with their file, msg["snip"]): Notch
# could see it but had nothing to convert, so it called convert_file with no file ("No file given") and offered to try
# again. Say so up front, so it explains instead of failing.
SNIP_NO_FILE = ("\n\n(system: the picture is the part of his screen he snipped. It isn't saved as a file your tools "
                "can reach, so it can't be converted, saved or edited. If he wants it as a file, tell him that and ask "
                "him to take it as a normal screenshot (on a Mac, Cmd+Shift+4 saves it on his Desktop), then use that "
                "file.)")


async def _ask(c: Client, msg: dict):
    text = str(msg.get("text") or "").strip()[:4000]
    images = [i for i in (msg.get("images") or []) if isinstance(i, dict) and i.get("data")][:4]
    if text or images:
        no_file = images and c.kind == "desktop" and not msg.get("snip")     # a desktop's pictures are snips
        await _answer(c, msg, text or "What's this?", images, note=SNIP_NO_FILE if no_file else "")


_voice_msgs: dict = {}      # (client, message id) -> {"stream", "pcm", "at"}: voice messages streaming in (mic button)
VOICE_MAX_BYTES = 30 * 32000


def voice_start(c: Client, msg: dict):
    """The mic button was pressed in an app: stream what it records to Soniox while he talks, so the text is ready
    the moment he lets go (a whole clip sent at the end takes Soniox about half its length)."""
    import stt_stream
    key = (id(c), str(msg.get("id") or ""))
    old = _voice_msgs.pop(key, None)
    if old and old["stream"]:
        asyncio.create_task(old["stream"].close())
    for k in [k for k in _voice_msgs if k[0] == id(c)]:          # one at a time per app
        v = _voice_msgs.pop(k)
        if v["stream"]:
            asyncio.create_task(v["stream"].close())
    s = None
    if config.STT_PROVIDER == "soniox" and config.SONIOX_API_KEY:
        s = stt_stream.LiveStream(diarize=False, endpoints=False)
        asyncio.create_task(s.open())
    _voice_msgs[key] = {"stream": s, "pcm": bytearray(), "at": time.time()}


def voice_chunk(c: Client, msg: dict):
    v = _voice_msgs.get((id(c), str(msg.get("id") or "")))
    if v is None:
        return
    try:
        pcm = base64.b64decode(msg.get("pcm") or "", validate=False)
    except ValueError:
        return
    pcm = pcm[:len(pcm) & ~1]
    if len(v["pcm"]) + len(pcm) > VOICE_MAX_BYTES:
        return
    v["pcm"] += pcm
    if v["stream"]:
        v["stream"].feed(pcm)


def voice_cancel(c: Client, msg: dict | None = None):
    for k in [k for k in _voice_msgs if k[0] == id(c) and (msg is None or k[1] == str(msg.get("id") or ""))]:
        v = _voice_msgs.pop(k)
        if v["stream"]:
            asyncio.create_task(v["stream"].close())


async def voice_end(c: Client, msg: dict):
    """He let go of the mic: the last words, then the same as a recorded voice message."""
    import stt
    from audio_dsp import pcm_to_wav
    v = _voice_msgs.pop((id(c), str(msg.get("id") or "")), None)
    if v is None:
        await c.send({"type": "transcript", "id": msg.get("id"), "error": "That recording got lost. Try again?"})
        return
    pcm = bytes(v["pcm"])
    t0 = time.perf_counter()
    text, how = None, "live"
    try:
        if len(pcm) < 16000:                              # under half a second
            if v["stream"]:
                await v["stream"].close()
            raise ValueError("That recording was too short.")
        if v["stream"]:
            text = await v["stream"].finish()
            if text is None:
                print(f"voice message: live text failed ({v['stream'].failed}) - sending the clip instead")
        if text is None:
            how = "clip"
            text = await stt.get(config.STT_PROVIDER).transcribe(pcm_to_wav(pcm, config.SAMPLE_RATE),
                                                                 config.STT_MODE, config.LANGUAGE)
        text = (text or "").strip()
    except Exception as e:
        await c.send({"type": "answer", "id": msg.get("id"), "error": f"Couldn't hear that: {e}"})
        await c.send({"type": "transcript", "id": msg.get("id"), "error": f"Couldn't hear that: {e}"})
        return
    ms = round((time.perf_counter() - t0) * 1000)
    print(f"voice message ({len(pcm) / 32000:.1f}s, {how}): let go -> text ready {ms} ms")
    activity.log("heard", f"{text}   (voice message from {c.label}, {len(pcm) / 32000:.1f}s, text ready {ms} ms "
                          f"after you let go, {how})")
    await _heard_message(c, msg, text)


async def _heard_message(c: Client, msg: dict, text: str):
    await c.send({"type": "transcript", "id": msg.get("id"), "text": text})
    if not text:
        await c.send({"type": "answer", "id": msg.get("id"), "error": "I didn't catch anything. Try again?"})
        return
    await _answer(c, msg, text, spoken=True)


async def _ask_audio(c: Client, msg: dict):
    import stt
    try:
        wav = base64.b64decode(msg.get("audio") or "", validate=False)
        if len(wav) < 4000:
            raise ValueError("That recording was too short.")
        if len(wav) > 3_000_000:
            raise ValueError("That recording was too long (30 seconds at most).")
        text = (await stt.get(config.STT_PROVIDER).transcribe(wav, config.STT_MODE, config.LANGUAGE) or "").strip()
    except Exception as e:
        await c.send({"type": "answer", "id": msg.get("id"), "error": f"Couldn't hear that: {e}"})
        return
    await _heard_message(c, msg, text)


async def _event(c: Client, msg: dict):
    import brain
    import hub
    kind = msg.get("event")
    if kind == "job_done":                 # a second-brain job on the computer finished: Notch tells him
        task, ok, output = str(msg.get("task", "")), bool(msg.get("ok")), str(msg.get("output", ""))
        who = str(msg.get("brain") or "Claude")
        alerts.add("job", f"{who} {'finished' if ok else 'failed'}: {activity.short(task, 80)}", activity.short(output, 300),
                   computer=c.label)
        activity.log("claude" if ok else "error",
                     f"{c.label}: {who} job #{msg.get('job_id')} {'finished' if ok else 'FAILED'}: "
                     f"{activity.short(output, 500)}")
        try:
            await brain.job_done(msg.get("job_id"), task, ok, output)
        except Exception as e:
            activity.log("error", f"couldn't report the job: {e!r}")
            await hub.notify(f"{who} finished the job on your computer{'' if ok else ', but it failed'}.",
                             "happy" if ok else "sad")
    elif kind == "whatsapp_status":        # WhatsApp in Notch Desktop: linked? online?
        c.whatsapp = {k: msg.get(k) for k in ("linked", "connected", "name", "jid")}
        watches.device_status(c.label, c.whatsapp)
    elif kind == "whatsapp_message":       # a WhatsApp message, as it arrives on his computer
        asyncio.create_task(watches.on_message(msg, c.label))
    elif kind == "whatsapp_chats":
        watches.known_chats(msg.get("names") or [])
    elif kind == "alert":                  # e.g. an approval waiting on the computer
        a_kind = str(msg.get("kind") or "approval")
        extra = {k: msg[k] for k in ("approval_id", "expires") if msg.get(k) is not None}
        alerts.add(a_kind if a_kind in alerts.KINDS else "approval", str(msg.get("title") or "Notch needs you"),
                   str(msg.get("text") or ""), computer=c.label, **extra)
    elif kind == "alert_resolve":          # the approval was answered on the computer (or timed out)
        a = alerts.find(approval_id=msg.get("approval_id"), computer=c.label)
        if a and a.get("state", "open") == "open":
            res = str(msg.get("result") or "done")
            alerts.update(a["id"], state="expired" if res == "expired" else "done",
                          result={"allowed": "Allowed", "denied": "Not allowed", "expired": "No answer in time"}.get(res, res))
    elif kind == "tracking":               # the computer's folder rules and running jobs
        c.tracking = {"folders": msg.get("folders") or [], "jobs": msg.get("jobs") or []}
        changed("tracking")
    elif kind == "job_progress":
        text = str(msg.get("text") or "").strip()[:300]
        if text:
            activity.log("claude", f"job #{msg.get('job_id')}: {text}")
    elif kind == "notify":                 # something the app wants said out loud, as is
        text = str(msg.get("text") or "").strip()[:500]
        if text:
            await hub.notify(text, str(msg.get("emotion") or "happy"))


def _broadcast(msg: dict):
    if not _clients:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for c in list(_clients.values()):
        loop.create_task(_safe_send(c, msg))


_changed_timers: dict = {}


def changed(what: str):
    """Tell the apps something changed ("conversations", "tracking") so they fetch it again. Bursts become one."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    if what in _changed_timers:
        return
    _changed_timers[what] = loop.call_later(1.5, lambda: (_changed_timers.pop(what, None),
                                                          _broadcast({"type": f"{what}_changed"})))


def _mirror(entry: dict):
    """activity.log listener: copy what Notch hears / does / says to every connected app."""
    if entry.get("kind") in ("heard", "notch", "ignored"):
        changed("conversations")
    if entry.get("kind") not in MIRROR or not _clients:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    msg = {"type": "activity", **{k: entry.get(k) for k in ("kind", "time", "text")}}
    caption, now = entry.get("kind") in CAPTIONS, time.time()
    for c in list(_clients.values()):
        if caption and not _gets_captions(c, now):
            continue                              # he's at another computer: only that one shows it
        loop.create_task(_safe_send(c, msg))


async def _voices(c, kind: str, msg: dict):
    """The apps' voice picker: list / search Fish voices, play a voice's sample, make one Notch's voice."""
    import fish_voices
    try:
        if kind == "voices":
            out = await fish_voices.browse(msg.get("query", ""), msg.get("gender", ""), msg.get("lang", "en"),
                                           msg.get("page", 1))
        elif kind == "voice_sample":
            out = await fish_voices.sample(msg.get("id", ""))
        else:
            out = {"ok": True, "current": await fish_voices.choose(msg.get("id", ""))}
            activity.log("session", f"voice chosen from {c.label}")
    except ValueError as e:
        out = {"error": str(e)}
    except Exception as e:
        out = {"error": f"Couldn't reach Fish Audio ({type(e).__name__}). Try again."}
    await _safe_send(c, {"type": kind, **out})


async def _safe_send(c: Client, msg: dict):
    try:
        await c.send(msg)
    except Exception:
        pass


if _mirror not in activity.listeners:
    activity.listeners.append(_mirror)


def _volume_changed(info: dict):
    """The volume changed (website, an app, the robot, or "louder"): every app's slider follows."""
    if not _clients:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for c in list(_clients.values()):
        loop.create_task(_safe_send(c, {"type": "volume", **info}))


if _volume_changed not in volume.listeners:
    volume.listeners.append(_volume_changed)


def _alert_added(item: dict):
    _broadcast({"type": "alert", **item})
    _popup(item)


def in_use() -> list:
    """The apps he's using right now: the computer he's at, and phones / browsers with Notch open in front.
    If none of them is (he's away from everything), every app, so nothing is missed."""
    out = [c for c in _clients.values() if c.kind != "desktop" and c.open]
    at = at_computer()
    if at:
        out.insert(0, at)
    return out or list(_clients.values())


def _popup(item: dict):
    """A pop-up for a new alert on the apps its source's rule says (notify_rules.py). Approvals have their own (they
    need an answer), and quiet hours keep everything but urgent ones in the Alerts list."""
    if item.get("kind") == "approval" or item.get("quiet") or not _clients:
        return
    key = item.get("source") or item.get("kind")
    mode = notify_rules.popup(key)
    if mode == "off":
        return
    targets = list(_clients.values()) if mode == "all" else in_use()
    msg = {"type": "popup", "id": item.get("id"), "kind": item.get("kind"), "source": key,
           "app": item.get("app") or notify_rules.label(key), "title": item.get("title", ""), "text": item.get("text", ""),
           "computer": item.get("computer") or ""}
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for c in targets:
        loop.create_task(_safe_send(c, msg))


def _rules_changed():
    _broadcast({"type": "notify_rules", "sources": notify_rules.sources()})


if _rules_changed not in notify_rules.listeners:
    notify_rules.listeners.append(_rules_changed)


if _alert_added not in alerts.listeners:
    alerts.listeners.append(_alert_added)


def _alert_updated(item: dict):
    _broadcast({"type": "alert_update", "alert": item})


def _quiet_changed():
    _broadcast({"type": "quiet_state", **alerts.state()})
    changed("tracking")


def _robot_changed(info: dict):
    _broadcast({"type": "robot", "robot": info})


def _automations_changed():
    changed("automations")
    changed("tracking")


for _lst, _fn in ((alerts.update_listeners, _alert_updated), (alerts.quiet_listeners, _quiet_changed),
                  (robot.listeners, _robot_changed), (automations.listeners, _automations_changed)):
    if _fn not in _lst:
        _lst.append(_fn)


# ---------------- the apps' controls (PROTOCOL.md section 3) ----------------

CONTROL = {"track", "alert_action", "quiet", "alert_prefs", "automations", "automation_save", "automation_delete",
           "automation_run", "robot", "conversations_search", "pins", "pin", "unpin", "conversation_delete",
           "conversation_handoff", "brief"}


def _computer(label: str | None):
    """A connected computer by its label, or the first one."""
    comps = [x for x in _clients.values() if x.kind == "desktop"]
    if label:
        for x in comps:
            if x.label == label or x.name == label:
                return x
    return comps[0] if comps else None


async def call_on(label: str | None, tool: str, args: dict) -> str:
    """Run one of a computer's tools (e.g. run_routine, open, hand_off) from the server."""
    c = _computer(label)
    if c is None:
        return "ERROR: no computer is connected."
    exposed = next((e for e, (real, _, _) in c.tools.items() if real == tool), None)
    if exposed is None:
        return f"ERROR: {c.label} can't {tool.replace('_', ' ')} (switched off there?)."
    out = await c.call(exposed, args)
    return out if isinstance(out, str) else " ".join(b.get("text", "") for b in out if b.get("type") == "text")


async def _forward(label: str | None, msg: dict) -> bool:
    c = _computer(label)
    if c is None:
        return False
    await c.send(msg)
    return True


def _whatsapp_send_tool():
    import mcp_client
    for t in mcp_client.tool_defs():
        n = t.get("name", "")
        if n.endswith("__send_message") and "whatsapp" in n.lower():
            return n
    return None


async def _control(c: Client, kind: str, msg: dict):
    try:
        await _control_inner(c, kind, msg)
    except Exception as e:
        activity.log("error", f"{c.label}: {kind} failed: {e!r}")
        reply = {"track": "track_result", "alert_action": "alert_result", "automation_run": "automation_result",
                 "conversation_handoff": "handoff_result"}.get(kind)
        if reply:
            await c.send({"type": reply, "ok": False, "error": str(e)[:300], **({"id": msg.get("id")} if "id" in msg else {}),
                          **({"action": msg.get("action")} if "action" in msg else {})})


async def _control_inner(c: Client, kind: str, msg: dict):
    import memory
    import reminders
    if kind == "track":
        act, ok, err = msg.get("action"), False, ""
        if act == "cancel_reminder":
            items = reminders._load()
            hit = [i for i in items if str(i["id"]) == str(msg.get("id"))]
            for i in hit:
                items.remove(i)
            reminders._save()
            ok = bool(hit)
        elif act == "update_reminder":
            for i in reminders._load():
                if str(i["id"]) == str(msg.get("id")):
                    if msg.get("at"):
                        if float(msg["at"]) < time.time() - 60:
                            err = "That time has already passed."
                            break
                        i["at"] = float(msg["at"])
                    if str(msg.get("text") or "").strip():
                        i["text"] = str(msg["text"]).strip()[:300]
                    reminders._save()
                    ok = True
                    break
        elif act == "stop_watch":
            ok = watches.stop(str(msg.get("id")))
        elif act == "update_watch":
            ok = watches.update(str(msg.get("id")), msg.get("chat"), msg.get("words"), msg.get("say_aloud"))
        elif act in ("forget_note", "update_note"):
            items = memory._read_list()
            i = int(msg.get("index", -1))
            text = str(msg.get("text") or "")
            if 0 <= i < len(items) and items[i].split(" — ", 1)[-1] == text:
                if act == "forget_note":
                    ok = memory.remove_note(str(i + 1)).startswith("removed")
                else:
                    new = " ".join(str(msg.get("new_text") or "").split())
                    if new:
                        head = items[i].split(" — ", 1)[0] if " — " in items[i] else time.strftime("%d %b %Y")
                        items[i] = f"{head} — {new}"
                        with open(memory.LIST_PATH, "w", encoding="utf-8") as f:
                            f.writelines(l + "\n" for l in items)
                        ok = True
            else:
                err = "That note changed meanwhile; refresh and try again."
        elif act == "stop_job":
            ok = await _forward(msg.get("computer"), {"type": "job_stop", "id": msg.get("id")})
        elif act == "toggle_rule":
            ok = await _forward(msg.get("computer"), {"type": "rule_toggle", "id": msg.get("id"), "enabled": bool(msg.get("enabled"))})
        elif act == "source":
            ok = watches.set_source(str(msg.get("source")), bool(msg.get("enabled")))
        else:
            err = f"unknown action {act}"
        if ok:
            activity.log("session", f"{c.label}: {act.replace('_', ' ')}")
            changed("tracking")
        await c.send({"type": "track_result", "action": act, "ok": ok, **({"error": err or "Not found."} if not ok else {})})

    elif kind == "alert_action":
        a = alerts.get(str(msg.get("id")))
        act = msg.get("action")
        if not a:
            await c.send({"type": "alert_result", "id": msg.get("id"), "ok": False, "error": "That alert is gone."})
            return
        if act != "dismiss" and a.get("state", "open") != "open":      # answered already (another device, or by voice)
            await c.send({"type": "alert_result", "id": a["id"], "ok": False,
                          "error": f"Already answered: {a.get('result') or a.get('state')}."})
            return
        ok, text, err = True, "", ""
        if act == "dismiss":
            alerts.update(a["id"], state="done", result=a.get("result") or "Dismissed", dismissed=True)
        elif act in ("allow", "deny") and a["kind"] == "approval" and a.get("_send"):     # a message in his name
            if a.get("expires") and a["expires"] < time.time():
                ok, err = False, "Too late: that one timed out. Ask Notch again."
            else:
                import brain
                ok, text = await brain.send_from_card(a, act == "allow")
                if ok:
                    alerts.update(a["id"], state="done", result=text.rstrip(".") if act == "allow" else "Not sent")
                else:
                    err = text
        elif act in ("allow", "deny") and a["kind"] == "approval":
            if a.get("expires") and a["expires"] < time.time():
                ok, err = False, "Too late: it already timed out on the computer."
            else:
                ok = await _forward(a.get("computer"), {"type": "approval_answer", "id": a.get("approval_id"), "yes": act == "allow"})
                if ok:
                    alerts.update(a["id"], state="done", result="Allowed" if act == "allow" else "Not allowed")
                else:
                    err = "That computer isn't connected."
        elif act == "reply" and a["kind"] == "whatsapp":
            body = str(msg.get("text") or "").strip()
            tool = _whatsapp_send_tool()
            h = watches.holder()                   # WhatsApp on his computer: reply through it
            if body and h and a.get("jid"):
                out = await call_on(h.label, "whatsapp_send_message", {"recipient": a["jid"], "message": body[:2000]})
                ok = not out.startswith("ERROR") and "false" not in out.lower()[:40]
                text = f"Sent to {a.get('chat') or 'them'}." if ok else out[:200]
                if ok:
                    activity.log("session", f"WhatsApp reply sent to {a.get('chat')} from {c.label} (via {h.label})")
                    alerts.update(a["id"], state="done", result=f"You replied: {body[:120]}")
                else:
                    err = text
            elif not body:
                ok, err = False, "Nothing to send."
            elif not tool or not a.get("jid"):
                ok, err = False, "WhatsApp isn't connected to Notch right now."
            else:
                import mcp_client
                out = await mcp_client.call(tool, {"recipient": a["jid"], "message": body[:2000]})
                out = out if isinstance(out, str) else str(out)
                ok = not out.startswith("ERROR") and "false" not in out.lower()[:40]
                text = f"Sent to {a.get('chat') or 'them'}." if ok else out[:200]
                if ok:
                    activity.log("session", f"WhatsApp reply sent to {a.get('chat')} from {c.label}")
                    alerts.update(a["id"], state="done", result=f"You replied: {body[:120]}")
                else:
                    err = text
        elif act == "retry" and a["kind"] == "failed":
            r = a.get("_retry") or {}
            if not r.get("tool"):
                ok, err = False, "Notch doesn't know how to try that again; ask it again instead."
            else:
                import mcp_client
                out = await mcp_client.call(r["tool"], r.get("args") or {})
                out = out if isinstance(out, str) else " ".join(b.get("text", "") for b in out if b.get("type") == "text")
                ok = not out.startswith("ERROR")
                text = activity.short(out, 300)
                alerts.update(a["id"], state="done" if ok else "open", result=("Worked this time: " if ok else "Failed again: ") + text[:200])
                if not ok:
                    err = text
        elif act == "snooze" and a["kind"] == "reminder":
            mins = max(1, min(48 * 60, int(msg.get("minutes") or 10)))      # up to "tomorrow morning" from late at night
            r = a.get("_reminder") or {"text": a.get("text") or a.get("title"), "kind": "reminder"}
            it = reminders.add(r["text"].removeprefix("Reminder: ").rstrip("."), time.time() + mins * 60, r.get("kind") or "reminder")
            at = time.localtime(it["at"])
            day = "" if time.strftime("%Y%m%d", at) == time.strftime("%Y%m%d") else "tomorrow " if mins < 48 * 60 else ""
            alerts.update(a["id"], state="done", result=f"Snoozed for {mins} min" if mins < 60
                          else f"Snoozed until {day}{time.strftime('%H:%M', at)}")
            text = f"I'll remind you again {day}at {time.strftime('%H:%M', at)}."
            changed("tracking")
        else:
            ok, err = False, f"Can't {act} this alert."
        await c.send({"type": "alert_result", "id": a["id"], "ok": ok, **({"text": text} if text else {}), **({"error": err} if err else {})})

    elif kind == "quiet":
        until = alerts.set_quiet(msg.get("until") or 0)
        activity.log("session", f"quiet hours until {time.strftime('%H:%M', time.localtime(until))}" if until else "quiet hours off")
        await c.send({"type": "quiet_state", **alerts.state()})
    elif kind == "alert_prefs":
        alerts.set_prefs(msg.get("prefs") or {})
        await c.send({"type": "quiet_state", **alerts.state()})

    elif kind == "automations":
        await c.send({"type": "automations", "items": automations.items()})
    elif kind == "automation_save":
        automations.save(msg.get("item") or {})
        await c.send({"type": "automations", "items": automations.items()})
    elif kind == "automation_delete":
        automations.delete(str(msg.get("id")))
        await c.send({"type": "automations", "items": automations.items()})
    elif kind == "automation_run":
        a = next((x for x in automations.items() if x["id"] == str(msg.get("id"))), None)
        if not a:
            await c.send({"type": "automation_result", "id": msg.get("id"), "ok": False, "text": "Not found."})
            return
        ok, out = await automations.run(a, f"run now from {c.label}")
        await c.send({"type": "automation_result", "id": a["id"], "ok": ok, "text": out})

    elif kind == "robot":
        if msg.get("restart"):
            robot.restart()
        elif "mute" in msg:
            robot.set_muted(bool(msg.get("mute")))
        await c.send({"type": "robot", "robot": robot.info()})

    elif kind == "conversations_search":
        q = str(msg.get("q") or "")
        await c.send({"type": "conversations_search", "q": q, "items": conversations.search(q)})
    elif kind == "pins":
        await c.send({"type": "pins", "items": conversations.pins()})
    elif kind == "pin":
        conversations.pin(msg.get("conversation"), msg.get("t"), msg.get("text"))
        changed("pins")
        await c.send({"type": "pins", "items": conversations.pins()})
    elif kind == "unpin":
        conversations.unpin(str(msg.get("id")))
        changed("pins")
        await c.send({"type": "pins", "items": conversations.pins()})
    elif kind == "conversation_delete":
        ok = conversations.delete(str(msg.get("id")))
        await c.send({"type": "conversation_deleted", "id": msg.get("id"), "ok": ok})
        changed("conversations")
        changed("pins")
    elif kind == "conversation_handoff":
        script = conversations.transcript(str(msg.get("id")))
        if not script:
            await c.send({"type": "handoff_result", "ok": False, "text": "That conversation is gone."})
            return
        task = (f"Continue this conversation {config.USER_NAME} had with Notch, his desk robot, and finish what he asked "
                f"for. Work in his usual folder; when you're done, say in a few lines what you did.\n\n{script}")
        out = await call_on(msg.get("computer"), "hand_off", {"task": task[:12000]})
        ok = not out.startswith("ERROR")
        await c.send({"type": "handoff_result", "ok": ok, "text": out[:400]})

    elif kind == "brief":
        await c.send({"type": "brief", **morning.snapshot()})


def _titles_made():
    changed("conversations")


if _titles_made not in conversations.listeners:
    conversations.listeners.append(_titles_made)


@router.websocket("/client")
@router.websocket("/desktop")
async def client_ws(ws: WebSocket):
    await ws.accept()
    try:
        hello = json.loads(await asyncio.wait_for(ws.receive_text(), 15))
    except Exception:
        await ws.close(code=4400)
        return
    if not isinstance(hello, dict) or hello.get("type") != "hello":
        await ws.close(code=4400)
        return
    device, err = _auth(ws, hello.get("token", ""))
    if err:
        activity.log("warn", f"an app was turned away: {err[:80]}")
        await ws.send_text(json.dumps({"type": "error", "error": err}))
        await ws.close(code=4401)
        return

    c = Client(ws, hello, device)
    old = _clients.get(c.key)
    if old is not None:                     # the same app reconnected: drop the stale connection
        old.fail_pending("the app reconnected")
        try:
            await old.ws.close(code=4409)
        except Exception:
            pass
    _clients[c.key] = c
    if c.device_id:
        _touch(c.device_id)
    activity.log("session", f"{'computer' if c.kind == 'desktop' else c.kind} connected: {c.label}"
                 + (f" ({c.platform}, {len(c.tools)} tools)" if c.tools else ""))
    await c.send({"type": "welcome", "name": c.name, "device_online": _device_online(), "user": config.USER_NAME,
                  "computers": computers(), "device_id": c.device_id, "volume": volume.info(),
                  "robot": robot.info(), "quiet": alerts.state(), "at_computer": _at_name,
                  "features": ["voice_stream"]})          # the mic button may stream (voice_start below)
    pinger = asyncio.create_task(_pinger(c))
    try:
        while True:
            try:
                msg = json.loads(await ws.receive_text())
            except (ValueError, TypeError):
                continue
            kind = msg.get("type")
            if kind == "result":
                fut = c.pending.get(msg.get("id"))
                if fut is not None and not fut.done():
                    fut.set_result(msg)
            elif kind == "tools":
                c.set_tools(msg.get("tools") or [])
                activity.log("session", f"{c.label}: tool list updated ({len(c.tools)} tools)")
            elif kind == "presence":                 # a computer: he touched its keyboard / mouse `idle` s ago
                if c.kind != "desktop":              # a phone / browser: is Notch open in front? (for pop-ups)
                    c.open = bool(msg.get("open", True))
                    continue
                try:
                    _touched(c, float(msg.get("idle") or 0))
                except (TypeError, ValueError):
                    pass
            elif kind == "ask":
                if c.kind == "desktop":
                    _touched(c)                      # typing to Notch on a computer = he's at it
                asyncio.create_task(_ask(c, msg))
            elif kind == "voice_start":              # the mic button, streamed while he talks (voice_start below)
                if c.kind == "desktop":
                    _touched(c)
                voice_start(c, msg)
            elif kind == "voice_chunk":
                voice_chunk(c, msg)
            elif kind == "voice_cancel":
                voice_cancel(c, msg)
            elif kind == "voice_end":
                asyncio.create_task(voice_end(c, msg))
            elif kind == "ask_audio":
                if c.kind == "desktop":
                    _touched(c)
                asyncio.create_task(_ask_audio(c, msg))
            elif kind == "history":
                await c.send({"type": "history", "messages": history(msg.get("limit") or 50)})
            elif kind == "pair_code":
                await c.send({"type": "pair_code", **new_code()})
            elif kind in ("robot_ticket", "robots", "robot_release", "robot_claim"):   # robots in this account (accounts.py)
                import accounts
                dev = next((d for d in _devices() if d["id"] == c.device_id), None) if c.device_id else None
                acc = accounts.device_account(dev) if dev else accounts.owner_id()
                if kind == "robot_release":             # unpair a robot from this account
                    why = await accounts.release_robot(acc, str(msg.get("serial") or "")[:64], c.label or "an app")
                    await c.send({"type": "robots", "robots": accounts.robots_of(acc),
                                  **({"error": why} if why else {"ok": True})})
                elif kind == "robots":
                    await c.send({"type": "robots", "robots": accounts.robots_of(acc)})
                elif kind == "robot_claim":             # the code on a robot's screen, typed in the app
                    from fastapi import HTTPException as _HE
                    a = accounts.account(acc) if acc else None
                    out = {}
                    if not a:
                        out["error"] = "Sign in to your Notch account first."
                    else:
                        try:
                            accounts.claim_code(a, str(msg.get("code") or "")[:12], "app:" + (c.device_id or c.label))
                            out["ok"] = True
                        except _HE as e:
                            out["error"] = str(e.detail)
                    await c.send({"type": "robots", "robots": accounts.robots_of(acc), **out})
                elif not acc:
                    await c.send({"type": "robot_ticket", "error": "Make your Notch account first (heynotch.in), then set up the robot."})
                else:
                    await c.send({"type": "robot_ticket", **accounts.new_ticket(acc)})
            elif kind == "devices":
                await c.send({"type": "devices", "devices": device_list()})
            elif kind == "revoke":
                target = str(msg.get("id") or msg.get("revoke") or "")   # the phone app sends "revoke"
                await revoke(target)                 # unpairing itself: revoke() already said so and closed it
                if target != c.device_id:
                    await c.send({"type": "devices", "devices": device_list()})
            elif kind == "event":
                asyncio.create_task(_event(c, msg))
            elif kind == "conversations":            # the grouped chat list (newest first)
                await c.send({"type": "conversations", "items": conversations.listing(msg.get("limit") or 60)})
            elif kind == "conversation":             # one conversation's messages
                await c.send({"type": "conversation", "id": str(msg.get("id") or ""),
                              "conversation": conversations.get(str(msg.get("id") or ""))})
            elif kind == "alerts":
                await c.send({"type": "alerts", "items": alerts.recent(msg.get("limit") or 100)})
            elif kind == "tracking":                 # reminders, timers, what Notch watches, notes, jobs
                await c.send({"type": "tracking", **watches.snapshot()})
            elif kind in CONTROL:                    # PROTOCOL.md section 3
                asyncio.create_task(_control(c, kind, msg))
            elif kind == "meeting_upload":           # a recorded meeting, in pieces
                await meeting_notes.chunk(c, msg)
            elif kind == "volume":                   # {} = what is it; {level: 1-10} or {step: +1/-1}; test: say a few words
                if msg.get("level") is not None or msg.get("step"):
                    v = (volume.set_level(msg["level"]) if msg.get("level") is not None else volume.step(msg["step"]))
                    activity.log("session", f"volume {v['level']}/{v['levels']} (from {c.label})")
                if msg.get("test"):
                    volume.test()
                await c.send({"type": "volume", **volume.info()})
            elif kind in ("voices", "voice_sample", "voice_set"):   # pick Notch's Fish Audio voice (fish_voices.py)
                asyncio.create_task(_voices(c, kind, msg))
            elif kind in ("notify_rules", "notify_rule_set"):     # how each source tells him (notify_rules.py)
                out = {"type": "notify_rules"}
                if kind == "notify_rule_set":
                    try:
                        notify_rules.set_rule(msg.get("key"), msg.get("speak"), msg.get("popup"))
                        out["ok"] = True
                    except ValueError as e:
                        out["error"] = str(e)
                await c.send({**out, "sources": notify_rules.sources()})
    except WebSocketDisconnect:
        pass
    except Exception as e:
        activity.log("warn", f"{c.label}: connection error {e!r}")
    finally:
        pinger.cancel()
        voice_cancel(c)                              # a voice message half-recorded: stop streaming it
        c.fail_pending(f"{c.label} disconnected before finishing")
        if _clients.get(c.key) is c:
            _clients.pop(c.key)
            activity.log("session", f"{'computer' if c.kind == 'desktop' else c.kind} disconnected: {c.label}")
            if c.kind == "desktop":
                _announce_at()                       # it may have been the one he was at


DEVICES_PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch · Devices</title><style>
:root{--bg:#FAF9F7;--surface:#fff;--s2:#F2F0EC;--line:#E7E4DE;--ink:#1A1A19;--ink2:#6B6862;--ink3:#A19D95;--danger:#C2453A;--ok:#3F8F5F}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--surface:#1C1C1B;--s2:#262624;--line:#2F2E2B;--ink:#ECEAE4;--ink2:#A3A09A;--ink3:#6E6B66;--danger:#E06C5F;--ok:#5BB07A}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:560px;margin:0 auto;padding:48px 20px}
h1{font:400 30px/1.2 ui-serif,"Iowan Old Style",Georgia,serif;letter-spacing:-.01em;margin:0 0 6px}
p{color:var(--ink2);margin:0 0 24px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:20px;margin-bottom:16px}
button{font:inherit;border:0;border-radius:10px;padding:9px 16px;background:var(--ink);color:var(--bg);cursor:pointer}
button.quiet{background:none;color:var(--danger);padding:6px 8px}
.code{font:600 34px/1 ui-monospace,Menlo,monospace;letter-spacing:.18em;margin:14px 0 6px}
.small{font-size:13px;color:var(--ink3)}
.row{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line)}
.row:first-child{border-top:0}.row div{flex:1}.dot{width:7px;height:7px;border-radius:50%;background:var(--ink3)}.dot.on{background:var(--ok)}
</style></head><body><main>
<h1>Devices</h1><p>Pair the Notch app on your phone or another computer, and see what's connected.</p>
<div class="card"><button id="make">Make a pairing code</button><div id="code"></div></div>
<div class="card" id="list"><span class="small">Loading…</span></div>
</main><script>
let pin = localStorage.getItem('notchPin') || '', pinRefused = false;
async function api(path, opts = {}) {
  const sent = pin;
  const r = await fetch(path, {...opts, headers: {'x-admin-pin': pin, 'content-type': 'application/json'}});
  if (r.status === 401) {
    if (pin && pin !== sent) return api(path, opts);   // another request already got the new PIN
    if (pinRefused) throw new Error('Admin PIN needed: reload the page to enter it');
    pin = (prompt("Enter the ADMIN_PIN from the server's .env") || '').trim();
    localStorage.setItem('notchPin', pin);
    if (!pin) { pinRefused = true; throw new Error('Admin PIN needed: reload the page to enter it'); }   // cancelled or blocked: stop, don't loop
    return api(path, opts);
  }
  return r.json();
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load() {
  const devs = await api('/api/devices');
  document.getElementById('list').innerHTML = devs.length ? devs.map(d => `<div class="row"><span class="dot ${d.online ? 'on' : ''}"></span>
    <div>${esc(d.name)}<div class="small">${d.kind} · paired ${new Date(d.created * 1000).toLocaleDateString()}</div></div>
    <button class="quiet" data-id="${d.id}">Unpair</button></div>`).join('') : '<span class="small">No paired devices yet.</span>';
  document.querySelectorAll('[data-id]').forEach(b => b.onclick = async () => { if (confirm('Unpair this device?')) { await api('/api/devices/' + b.dataset.id, {method: 'DELETE'}); load(); } });
}
document.getElementById('make').onclick = async () => {
  const c = await api('/api/devices/code', {method: 'POST'});
  document.getElementById('code').innerHTML = `<div class="code">${c.code}</div><div class="small">In the Notch app choose “Enter code”, then type this code and one of these addresses: ${c.urls.map(esc).join(', ') || location.origin}. Valid for 10 minutes.</div>`;
};
load(); setInterval(load, 10000);
</script></body></html>"""
