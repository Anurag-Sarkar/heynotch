"""
Accounts, robots and who owns what: Notch as a hosted service.

  Accounts    email + password (scrypt). Signing in on a phone also makes that phone a paired device of the account,
              so the rest of the app works exactly as with pairing.
  Robots      each robot makes its own key pair the first time it starts; the private key never leaves the robot.
              To connect it signs a random challenge from the server, so copying the firmware, reading the code or
              recording the connection gives nobody a way in. data/robots.json keeps only public keys.
                pending   a robot the server has never seen: it proved it owns its key, but nobody sold it yet
                sold      the admin page marked it sold to a buyer's email
                blocked   refused, e.g. stolen or a clone
  Claiming    the buyer signs in with the email they bought with. The robot shows a 6-digit code on its screen; typing
              it in the app links the robot to the account (proof the robot is in their hands). A claimed robot can't
              be claimed by anyone else until its owner releases it.
  Computers   the app's "Add a computer" makes a code; Notch Desktop swaps it for a token (POST /api/pair) that belongs
              to that account.
  Bluetooth   setting a robot up from Notch Desktop / the app (firmware ble_setup.h): the app gets a one-time claim
  set-up      ticket for its account (POST /api/account/robot-ticket, or ws robot_ticket) and hands it to the robot over
              Bluetooth with the Wi-Fi. The robot brings it when it signs in (auth "ticket", or a "ticket" message while
              it waits): it's added to that account with no code. Being next to the robot is the proof it's in your
              hands. The owner's account may add any robot this way (a new one is marked sold to the owner); other
              accounts only a robot sold to their email.

One brain for now: Notch's memory, chats and settings are the owner's (the first account made on this server). Other
accounts can sign in, claim robots and add computers, but their robots and apps aren't let into Notch until each
account gets its own brain: no one ever sees the owner's things.

  POST /api/account/signup | /login | /logout     GET /api/account/me
  POST /api/account/claim {code}                  POST /api/account/release {serial}
  POST /api/account/computer-code                 DELETE /api/account/devices/{id}
  admin (PIN): GET /api/robots, POST /api/robots/{serial}/sell {email} | /block | /release, DELETE /api/robots/{serial},
               GET /api/accounts, page /robots
"""

import asyncio
import base64
import hashlib
import hmac
import json
import re
import secrets
import time

from fastapi import APIRouter, HTTPException, Request, WebSocket
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

import activity
import config

router = APIRouter()

ACCOUNTS_FILE = "accounts.json"    # inside data/
ROBOTS_FILE = "robots.json"
SESSION_DAYS = 90
CLAIM_TTL = 900                    # a robot's claim code lasts 15 minutes, then it shows a new one
TICKET_TTL = 900                   # a Bluetooth set-up ticket lasts 15 minutes and works once
MAX_PENDING = 100                  # unknown robots waiting to be sold (a flood of fakes can't fill the disk)
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[a-z]{2,}$", re.I)

_claims: dict = {}                 # serial -> {"code", "exp"}
_tickets: dict = {}                # sha(ticket) -> {"account", "exp"}  (Bluetooth set-up, works once)
_bad: dict = {}                    # who -> recent failed sign-ins / claims
_rtt: dict = {}                    # serial -> {"ms", "at", "avg"}


# ---------------- files ----------------

def _load(name, empty):
    try:
        with open(name, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return empty


def _save(name, data):
    tmp = name + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    import os
    os.replace(tmp, name)


def _db() -> dict:
    d = _load(ACCOUNTS_FILE, {})
    d.setdefault("accounts", [])
    d.setdefault("sessions", [])
    return d


def _robots() -> list:
    return _load(ROBOTS_FILE, [])


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def _who(request) -> str:
    h = request.headers
    return (h.get("cf-connecting-ip") or h.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else "?"))


def _limit(who: str, n=10, window=300):
    now = time.time()
    recent = [t for t in _bad.get(who, []) if now - t < window]
    _bad[who] = recent
    if len(recent) >= n:
        raise HTTPException(429, "Too many tries. Wait a few minutes and try again.")


def _fail(who: str):
    _bad.setdefault(who, []).append(time.time())
    if len(_bad) > 5000:
        _bad.clear()


# ---------------- accounts ----------------

def _pw_hash(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return "scrypt$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def _pw_ok(pw: str, stored: str) -> bool:
    try:
        _, salt, want = stored.split("$")
        h = hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), n=2 ** 14, r=8, p=1, dklen=32)
        return hmac.compare_digest(h, base64.b64decode(want))
    except Exception:
        return False


def owner_id():
    """The first account: the one whose Notch (memory, chats, settings) this server runs."""
    return next((a["id"] for a in _db()["accounts"] if a.get("owner")), None)


def signin_required() -> bool:
    """Every app must sign in: there's an account, or the server was started over (fresh_start.py)."""
    return bool(owner_id()) or bool(_db().get("signin_required"))


def account(acc_id):
    return next((a for a in _db()["accounts"] if a["id"] == acc_id), None)


def device_account(dev: dict):
    """A paired device's account. Devices paired before accounts existed are the owner's."""
    return dev.get("account") or owner_id()


def device_allowed(dev) -> str:
    """'' if this paired device may use Notch, else why not."""
    if dev is None:
        return ""
    acc = dev.get("account")
    if acc and acc != owner_id():
        return "Your account is set up, but Notch isn't running for it on this server yet."
    return ""


def _session_account(request: Request) -> dict:
    tok = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    if not tok:
        raise HTTPException(401, "Sign in first.")
    h, now = _sha(tok), time.time()
    d = _db()
    s = next((s for s in d["sessions"] if hmac.compare_digest(s["hash"], h)), None)
    if not s or now - s["created"] > SESSION_DAYS * 86400:
        raise HTTPException(401, "Your sign-in has expired. Sign in again.")
    acc = account(s["account"])
    if not acc:
        raise HTTPException(401, "That account doesn't exist anymore.")
    return acc


def _new_session(acc_id: str) -> str:
    tok = secrets.token_urlsafe(32)
    d = _db()
    now = time.time()
    d["sessions"] = [s for s in d["sessions"] if now - s["created"] < SESSION_DAYS * 86400]
    d["sessions"].append({"hash": _sha(tok), "account": acc_id, "created": now})
    _save(ACCOUNTS_FILE, d)
    return tok


def _public(acc: dict) -> dict:
    return {"id": acc["id"], "email": acc["email"], "owner": bool(acc.get("owner"))}


class SignBody(BaseModel):
    email: str
    password: str
    name: str = "Phone"          # this device's name (the phone signing in)
    kind: str = "phone"


def _signed_in(acc: dict, body: SignBody, request: Request) -> dict:
    import desktop_bridge
    session = _new_session(acc["id"])
    if body.kind == "web":                  # the website (heynotch.in): just a sign-in, no device to pair
        return {"session": session, "account": _public(acc), "url": public_url(request)}
    token, dev = desktop_bridge.add_device(body.name, body.kind, acc["id"])
    return {"session": session, "token": token, "device_id": dev["id"], "account": _public(acc),
            "server": "Notch", "user": config.USER_NAME, "url": public_url(request)}


def public_url(request: Request) -> str:
    return (config.PUBLIC_URL or str(request.base_url)).rstrip("/")


@router.post("/api/account/signup")
async def signup(body: SignBody, request: Request):
    who = _who(request)
    _limit(who, n=5, window=3600)          # at most 5 new accounts an hour from one place
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Enter a valid email address.")
    if len(body.password) < 8:
        raise HTTPException(400, "Use a password of at least 8 characters.")
    d = _db()
    if any(a["email"] == email for a in d["accounts"]):
        raise HTTPException(409, "There's already an account with that email. Sign in instead.")
    first = not d["accounts"]
    acc = {"id": "a_" + secrets.token_hex(6), "email": email, "pw": _pw_hash(body.password),
           "created": time.time(), "owner": first}
    d["accounts"].append(acc)
    _save(ACCOUNTS_FILE, d)
    _fail(who)                              # counts toward the hourly limit
    if first:
        import desktop_bridge
        n = desktop_bridge.adopt_devices(acc["id"])
        activity.log("session", f"owner account made: {email} (took over {n} paired devices)")
    else:
        activity.log("session", f"new account: {email}")
    return _signed_in(acc, body, request)


@router.post("/api/account/login")
async def login(body: SignBody, request: Request):
    who = _who(request)
    email = body.email.strip().lower()
    _limit(who)
    _limit("email:" + email)
    acc = next((a for a in _db()["accounts"] if a["email"] == email), None)
    if not acc or not _pw_ok(body.password, acc["pw"]):
        _fail(who)
        _fail("email:" + email)
        raise HTTPException(401, "Wrong email or password.")
    activity.log("session", f"signed in: {email} ({body.name})")
    return _signed_in(acc, body, request)


@router.post("/api/account/logout")
async def logout(request: Request):
    tok = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    d = _db()
    d["sessions"] = [s for s in d["sessions"] if s["hash"] != _sha(tok)]
    _save(ACCOUNTS_FILE, d)
    return {"ok": True}


def _robot_view(r: dict, mine=True) -> dict:
    online = r["serial"] in _live
    rt = _rtt.get(r["serial"]) or {}
    out = {"serial": r["serial"], "name": r.get("name") or "Notch", "online": online,
           "claimed": bool(r.get("account")), "last_seen": r.get("last_seen"),
           "latency_ms": rt.get("ms"), "latency_avg_ms": rt.get("avg")}
    if not mine:
        out.update({"status": r["status"], "sold_to": r.get("sold_to", ""), "account": r.get("account"),
                    "first_seen": r.get("first_seen"), "fw": r.get("fw", "")})
    return out


@router.get("/api/account/me")
async def me(request: Request):
    import desktop_bridge
    acc = _session_account(request)
    robots = [r for r in _robots() if r.get("account") == acc["id"]]
    waiting = [r for r in _robots() if r["status"] == "sold" and not r.get("account")
               and r.get("sold_to", "").lower() == acc["email"]]
    devices = [d for d in desktop_bridge.device_list() if d.get("account") == acc["id"]]
    return {"account": _public(acc), "robots": [_robot_view(r) for r in robots],
            "waiting": [{"serial": r["serial"], "online": _robot_view(r)["online"]} for r in waiting],
            "devices": devices, "notch_ready": acc["id"] == owner_id()}


class ClaimBody(BaseModel):
    code: str


@router.post("/api/account/claim")
async def claim(body: ClaimBody, request: Request):
    return claim_code(_session_account(request), body.code, _who(request))


def claim_code(acc: dict, code: str, who: str) -> dict:
    """The code on a robot's screen, typed in an app signed in to `acc`: adds the robot to the account (or lets a
    reflashed robot of his back in). Raises HTTPException with what went wrong."""
    _limit("claim:" + acc["id"])
    _limit(who)
    code = re.sub(r"\D", "", str(code or ""))
    now = time.time()
    back = _rekey_by_code(acc, code)                 # a robot of his that came back with a new key (reflashed)
    if back is not None:
        return back
    serial = next((s for s, c in _claims.items() if c["exp"] > now and hmac.compare_digest(c["code"], code)), None)
    if not serial:
        _fail("claim:" + acc["id"])
        _fail(who)
        raise HTTPException(404, "That code is wrong or has expired. Use the code on your Notch's screen right now.")
    robots = _robots()
    r = next((r for r in robots if r["serial"] == serial), None)
    if not r or r["status"] != "sold":
        raise HTTPException(409, "This Notch isn't activated yet.")
    if r.get("account"):
        raise HTTPException(409, "This Notch already belongs to an account. Its owner can release it in the app.")
    if r.get("sold_to", "").lower() != acc["email"]:
        _fail("claim:" + acc["id"])
        raise HTTPException(403, "This Notch was bought with a different email. Sign in with that one.")
    r["account"], r["claimed_at"] = acc["id"], now
    _save(ROBOTS_FILE, robots)
    _claims.pop(serial, None)
    activity.log("session", f"robot {serial} added to {acc['email']}")
    return {"ok": True, "robot": _robot_view(r)}


class SerialBody(BaseModel):
    serial: str


async def release_robot(acc_id, serial: str, who: str = "") -> str:
    """Take a robot out of this account (unpair it). Returns "" when done, or why not. The robot is disconnected and
    shows a new claim code: anyone with it in hand can add it to an account again."""
    robots = _robots()
    r = next((r for r in robots if acc_id and r["serial"] == str(serial) and r.get("account") == acc_id), None)
    if not r:
        return "That Notch isn't in your account."
    r["account"] = None
    _save(ROBOTS_FILE, robots)
    activity.log("session", f"robot {r['serial']} unpaired from its account" + (f" by {who}" if who else ""))
    await _kick(r["serial"])
    return ""


@router.post("/api/account/release")
async def release(body: SerialBody, request: Request):
    acc = _session_account(request)
    why = await release_robot(acc["id"], body.serial, acc["email"])
    if why:
        raise HTTPException(404, why)
    return {"ok": True}


def new_ticket(acc_id: str) -> dict:
    """A one-time ticket the app gives a robot over Bluetooth: the robot brings it back and joins this account."""
    now = time.time()
    for k in [k for k, t in _tickets.items() if t["exp"] < now]:
        _tickets.pop(k)
    tok = secrets.token_urlsafe(24)                  # 32 characters: A-Z a-z 0-9 - _
    _tickets[_sha(tok)] = {"account": acc_id, "exp": now + TICKET_TTL}
    return {"ticket": tok, "expires_in": TICKET_TTL}


def use_ticket(r: dict, ticket: str) -> str:
    """The robot r (a dict from robots.json, changed in place) brought a set-up ticket. Returns what happened."""
    t = _tickets.pop(_sha(str(ticket)[:64]), None)
    serial = r["serial"]
    if not t or t["exp"] < time.time():
        activity.log("warn", f"robot {serial}: its set-up ticket was wrong or expired (it shows a code instead)")
        return "expired"
    acc = account(t["account"])
    if not acc:
        return "no account"
    if r["status"] == "blocked":
        return "blocked"
    if r.get("account") == acc["id"]:
        return "already yours"
    if r.get("account"):
        activity.log("warn", f"robot {serial} already belongs to another account: set-up ticket from {acc['email']} ignored")
        return "taken"
    if acc["id"] != owner_id() and not (r["status"] == "sold" and r.get("sold_to", "").lower() == acc["email"]):
        activity.log("warn", f"robot {serial}: set up by {acc['email']}, but it wasn't sold to that email")
        return "not sold to you"
    if r["status"] == "pending":                     # the owner's own robot: setting it up activates it
        r["status"], r["sold_to"] = "sold", acc["email"]
    r["account"], r["claimed_at"] = acc["id"], time.time()
    _claims.pop(serial, None)
    activity.log("session", f"robot {serial} added to {acc['email']} (set up over Bluetooth, no code)")
    return "added"


@router.post("/api/account/robot-ticket")
async def robot_ticket(request: Request):
    acc = _session_account(request)
    return {**new_ticket(acc["id"]), "url": public_url(request)}


def robots_of(acc_id) -> list:
    """The robots in this account, as the apps show them (online, claimed, latency)."""
    return [_robot_view(r) for r in _robots() if acc_id and r.get("account") == acc_id]


class DeviceBody(BaseModel):
    name: str = "Browser"
    kind: str = "browser"


@router.post("/api/account/device-token")
async def device_token(body: DeviceBody, request: Request):
    """Signed in on the website: make this browser one of the account's devices (the web app's live connection)."""
    import desktop_bridge
    acc = _session_account(request)
    token, dev = desktop_bridge.add_device(body.name, body.kind if body.kind in ("browser", "phone") else "browser", acc["id"])
    return {"token": token, "device_id": dev["id"], "account": _public(acc), "url": public_url(request)}


@router.post("/api/account/computer-code")
async def computer_code(request: Request):
    import desktop_bridge
    acc = _session_account(request)
    c = desktop_bridge.new_code(account=acc["id"])
    return {"code": c["code"], "expires_in": c["expires_in"], "url": public_url(request)}


@router.delete("/api/account/devices/{device_id}")
async def remove_device(device_id: str, request: Request):
    import desktop_bridge
    acc = _session_account(request)
    if not any(d["id"] == device_id and d.get("account") == acc["id"] for d in desktop_bridge.device_list()):
        raise HTTPException(404, "That device isn't in your account.")
    return {"ok": await desktop_bridge.revoke(device_id)}


# ---------------- robots: signing in with their own key ----------------

def _verify(pub_b64: str, message: bytes, sig_b64: str) -> bool:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    try:
        raw = base64.b64decode(pub_b64)
        if len(raw) != 65:
            return False
        key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
        key.verify(base64.b64decode(sig_b64), message, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def _rekey(r: dict, pub: str, ticket) -> bool:
    """A known robot came with a NEW key: its flash was erased (a full reflash, a factory reset), so it made a new
    identity. Let it back in only with proof that its owner has it in hand: a fresh Bluetooth set-up ticket (made by
    the app signed in to the account the robot belongs to, 15 min, once). The serial alone is printed on the box, so it
    proves nothing; a clone can't get a ticket from his account. A robot not in an account yet: the ticket must be one
    that could claim it (the owner's, or the email it was sold to). Changes r in place; the caller saves."""
    if not ticket or r.get("status") == "blocked":
        return False
    h = _sha(str(ticket)[:64])
    t = _tickets.get(h)
    if not t or t["exp"] < time.time():
        return False
    acc = account(t["account"])
    if not acc:
        return False
    if r.get("account"):
        if r["account"] != acc["id"]:
            activity.log("warn", f"robot {r['serial']}: new key with a set-up ticket from {acc['email']}, "
                                 f"but it belongs to another account - refused")
            return False
    elif not (acc["id"] == owner_id() or (r.get("status") == "sold" and r.get("sold_to", "").lower() == acc["email"])):
        return False
    _tickets.pop(h, None)
    r["pubkey"], r["rekeyed_at"] = pub, time.time()
    if not r.get("account"):
        if r.get("status") == "pending":
            r["status"], r["sold_to"] = "sold", acc["email"]
        r["account"], r["claimed_at"] = acc["id"], time.time()
        _claims.pop(r["serial"], None)
    activity.log("session", f"robot {r['serial']} came back with a new key (its flash was erased): accepted, "
                            f"{acc['email']} set it up over Bluetooth")
    return True


_rekeys: dict = {}              # serial -> {"code", "exp", "pub", "account", "done"}: robots back with a new key
REKEY_WAIT_S = 1800             # how long a robot with a new key waits on the line for its owner


async def _rekey_wait(ws: WebSocket, serial: str, pub: str, acc_id, sold_to: str = "") -> bool:
    """A robot in an account came back with a new key and no ticket. Keep it on the line, show a code on its screen
    (and open its Bluetooth "add me" mode, see the firmware's "claim" message), and wait for its owner: the code typed
    in the app (claim(), signed in to the account it belongs to) or a ticket over Bluetooth. True = proven, key saved."""
    activity.log("session", f"robot {serial} came back with a new key (reflashed?): waiting for its owner to add it "
                            f"again (the code on its screen, or Notch Desktop over Bluetooth)")
    start = time.time()
    try:
        while time.time() - start < REKEY_WAIT_S:
            w = _rekeys.get(serial)
            if w and w.get("done"):
                return True
            if not w or w["pub"] != pub or w["exp"] < time.time() + 30:
                w = _rekeys[serial] = {"code": f"{secrets.randbelow(10 ** 6):06d}", "exp": time.time() + CLAIM_TTL,
                                       "pub": pub, "account": acc_id, "sold_to": str(sold_to or "").lower(),
                                       "done": False}
                await ws.send_json({"type": "claim", "code": w["code"], "serial": serial,
                                    "expires_in": int(w["exp"] - time.time())})
            try:
                msg = await asyncio.wait_for(ws.receive(), 3)
            except asyncio.TimeoutError:
                continue
            if msg.get("type") == "websocket.disconnect":
                return False
            try:
                j = json.loads(msg.get("text") or "null")
            except ValueError:
                j = None
            if isinstance(j, dict) and j.get("type") == "ticket" and j.get("ticket"):
                robots = _robots()
                rr = next((x for x in robots if x["serial"] == serial), None)
                if rr is not None and _rekey(rr, pub, j["ticket"]):
                    _save(ROBOTS_FILE, robots)
                    return True
        await ws.close(code=4408)
        return False
    except Exception:
        return False
    finally:
        _rekeys.pop(serial, None)


def _rekey_by_code(acc: dict, code: str):
    """The code typed in the app is one a robot with a new key is showing: None if not, else the result."""
    now = time.time()
    serial = next((s for s, w in _rekeys.items() if w["exp"] > now and not w["done"]
                   and hmac.compare_digest(w["code"], code)), None)
    if not serial:
        return None
    w = _rekeys[serial]
    mine = (w["account"] == acc["id"]) if w["account"] else (acc["email"] == w.get("sold_to") or acc["id"] == owner_id())
    if not mine:
        activity.log("warn", f"robot {serial}: its re-add code was typed by {acc['email']}, who doesn't own it - refused")
        raise HTTPException(403, "This Notch belongs to another account.")
    robots = _robots()
    r = next((x for x in robots if x["serial"] == serial), None)
    if r is None or r.get("account") not in (None, "", acc["id"]) or r.get("status") == "blocked":
        raise HTTPException(409, "This Notch isn't yours to add.")
    r["pubkey"], r["rekeyed_at"] = w["pub"], now
    if not r.get("account"):                         # it had been unpaired: back into his account
        r["account"], r["claimed_at"] = acc["id"], now
        _claims.pop(serial, None)
    _save(ROBOTS_FILE, robots)
    w["done"] = True
    activity.log("session", f"robot {serial} came back with a new key (its flash was erased): accepted, "
                            f"{acc['email']} typed the code on its screen")
    return {"ok": True, "robot": _robot_view(r)}


async def _recv_json(ws: WebSocket, timeout: float):
    msg = await asyncio.wait_for(ws.receive(), timeout)
    if msg.get("type") == "websocket.disconnect" or msg.get("text") is None:
        return None
    try:
        return json.loads(msg["text"])
    except ValueError:
        return None


_live: dict = {}                   # serial -> the robot's websocket (one connection per robot)


async def _kick(serial: str):
    ws = _live.get(serial)
    if ws is not None:
        try:
            await ws.close(code=4401)
        except Exception:
            pass


async def robot_login(ws: WebSocket):
    """Challenge, check the signature, then wait for it to be sold and claimed. Returns the serial once the robot
    may talk to Notch, or None (the connection is closed by then)."""
    who = ws.headers.get("cf-connecting-ip") or (ws.client.host if ws.client else "?")
    try:
        _limit("robot:" + who, n=30, window=300)
    except HTTPException:
        await ws.close(code=4429)
        return None
    nonce = secrets.token_hex(16)
    await ws.send_json({"type": "challenge", "nonce": nonce})
    try:
        m = await _recv_json(ws, 15)
    except asyncio.TimeoutError:
        m = None
    if not m or m.get("type") != "auth":
        await ws.close(code=4400)
        return None
    serial = str(m.get("serial", ""))[:24]
    pub, sig = str(m.get("pubkey", "")), str(m.get("sig", ""))
    if not re.fullmatch(r"NTCH-[0-9A-F]{6}", serial) or not _verify(pub, f"{nonce}:{serial}".encode(), sig):
        _fail("robot:" + who)
        activity.log("warn", f"robot sign-in refused: bad signature ({serial or 'no serial'}, from {who})")
        await ws.close(code=4403)
        return None

    robots = _robots()
    r = next((r for r in robots if r["serial"] == serial), None)
    now = time.time()
    if r is None:
        if sum(1 for x in robots if x["status"] == "pending") >= MAX_PENDING:
            await ws.close(code=4429)
            return None
        r = {"serial": serial, "pubkey": pub, "status": "pending", "first_seen": now}
        robots.append(r)
        activity.log("session", f"new robot {serial} is waiting to be activated (admin page: Robots)")
    elif not hmac.compare_digest(r["pubkey"], pub):
        if not _rekey(r, pub, m.get("ticket")):
            if r.get("status") == "blocked" or not (r.get("account") or (r.get("status") == "sold" and r.get("sold_to"))):
                _fail("robot:" + who)
                activity.log("warn", f"robot sign-in refused: {serial} came with a different key (a clone?)")
                await ws.close(code=4403)
                return None
            # in an account: its flash was probably erased (reflashed). Its owner adds it again: the code on its
            # screen in the app, or Notch Desktop over Bluetooth (a ticket). Until then it gets nothing else.
            if not await _rekey_wait(ws, serial, pub, r.get("account"), r.get("sold_to", "")):
                return None
            robots = _robots()
            r = next((x for x in robots if x["serial"] == serial), None)
            if r is None:
                await ws.close(code=4403)
                return None
        m["ticket"] = ""                    # used up by the re-key
    r["last_seen"], r["fw"] = now, str(m.get("fw", ""))[:40]
    if m.get("ticket"):                     # set up over Bluetooth: join the account that sent the ticket
        use_ticket(r, m["ticket"])
    _save(ROBOTS_FILE, robots)

    if r["status"] == "blocked":
        await ws.send_json({"type": "setup", "state": "blocked", "serial": serial})
        await ws.close(code=4403)
        return None
    if serial in _live:                     # one connection per robot: the newest wins
        await _kick(serial)
    _live[serial] = ws
    ok = False
    try:
        # wait until it's sold and claimed (the robot shows what's needed on its screen)
        while True:
            r = next((x for x in _robots() if x["serial"] == serial), None)
            if r is None or r["status"] == "blocked":
                await ws.close(code=4403)
                return None
            if r["status"] == "pending":
                await ws.send_json({"type": "setup", "state": "pending", "serial": serial})
            elif not r.get("account"):
                c = _claims.get(serial)
                if not c or c["exp"] < time.time() + 30:
                    c = _claims[serial] = {"code": f"{secrets.randbelow(10 ** 6):06d}", "exp": time.time() + CLAIM_TTL}
                    await ws.send_json({"type": "claim", "code": c["code"], "serial": serial,
                                        "expires_in": int(c["exp"] - time.time())})
            elif r["account"] != owner_id():
                await ws.send_json({"type": "setup", "state": "no_brain", "serial": serial})
            else:
                _claims.pop(serial, None)
                await ws.send_json({"type": "ready", "serial": serial})
                ok = True
                return serial
            try:                                # answer pings / notice it leaving / a ticket, while we wait
                m = await asyncio.wait_for(ws.receive(), 3)
                if m.get("type") == "websocket.disconnect":
                    return None
                try:
                    j = json.loads(m.get("text") or "null")
                except ValueError:
                    j = None
                if isinstance(j, dict) and j.get("type") == "ticket" and j.get("ticket"):
                    robots = _robots()
                    rr = next((x for x in robots if x["serial"] == serial), None)
                    if rr is not None:
                        use_ticket(rr, j["ticket"])
                        _save(ROBOTS_FILE, robots)
            except asyncio.TimeoutError:
                pass
    except Exception:
        return None
    finally:
        if not ok and _live.get(serial) is ws:
            _live.pop(serial, None)


def robot_gone(serial: str, ws: WebSocket):
    if _live.get(serial) is ws:
        _live.pop(serial, None)


async def rtt_pinger(ws: WebSocket, serial: str):
    """Every 20 s: how long a message takes to the robot and back (through Cloudflare and Wi-Fi)."""
    while True:
        await asyncio.sleep(20)
        try:
            await ws.send_json({"type": "rtt", "t": round(time.perf_counter() * 1000, 1)})
        except Exception:
            return


_rtt_logged: dict = {}


def rtt(serial: str, event: dict):
    try:
        ms = round(time.perf_counter() * 1000 - float(event.get("t")), 1)
    except (TypeError, ValueError):
        return
    if not 0 <= ms < 60000:
        return
    old = _rtt.get(serial)
    avg = ms if not old else round(old["avg"] * 0.8 + ms * 0.2, 1)
    _rtt[serial] = {"ms": ms, "avg": avg, "at": time.time()}
    if time.time() - _rtt_logged.get(serial, 0) > 300:
        _rtt_logged[serial] = time.time()
        activity.log("session", f"robot {serial}: round trip {ms:.0f} ms (average {avg:.0f} ms)")


# ---------------- admin (PIN) ----------------

def _admin(request: Request):
    import web_admin
    web_admin._allowed(request)


@router.get("/api/robots")
async def admin_robots(request: Request):
    _admin(request)
    return [_robot_view(r, mine=False) for r in _robots()]


class SellBody(BaseModel):
    email: str


@router.post("/api/robots/{serial}/sell")
async def admin_sell(serial: str, body: SellBody, request: Request):
    _admin(request)
    email = body.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(400, "Enter the buyer's email.")
    robots = _robots()
    r = next((r for r in robots if r["serial"] == serial), None)
    if not r:
        raise HTTPException(404, "No robot with that serial.")
    if r.get("account") and r.get("sold_to") != email:
        r["account"] = None                     # sold again: the old owner loses it
    r["status"], r["sold_to"], r["sold_at"] = "sold", email, time.time()
    _save(ROBOTS_FILE, robots)
    activity.log("session", f"robot {serial} marked sold to {email}")
    return _robot_view(r, mine=False)


@router.post("/api/robots/{serial}/block")
async def admin_block(serial: str, request: Request):
    _admin(request)
    robots = _robots()
    r = next((r for r in robots if r["serial"] == serial), None)
    if not r:
        raise HTTPException(404, "No robot with that serial.")
    r["status"] = "blocked"
    _save(ROBOTS_FILE, robots)
    await _kick(serial)
    activity.log("warn", f"robot {serial} blocked")
    return _robot_view(r, mine=False)


@router.post("/api/robots/{serial}/release")
async def admin_release(serial: str, request: Request):
    _admin(request)
    robots = _robots()
    r = next((r for r in robots if r["serial"] == serial), None)
    if not r:
        raise HTTPException(404, "No robot with that serial.")
    r["account"] = None
    if r["status"] == "blocked":
        r["status"] = "sold" if r.get("sold_to") else "pending"
    _save(ROBOTS_FILE, robots)
    await _kick(serial)
    return _robot_view(r, mine=False)


@router.delete("/api/robots/{serial}")
async def admin_forget(serial: str, request: Request):
    _admin(request)
    robots = _robots()
    left = [r for r in robots if r["serial"] != serial]
    _save(ROBOTS_FILE, left)
    await _kick(serial)
    return {"ok": len(left) != len(robots)}


@router.get("/api/accounts")
async def admin_accounts(request: Request):
    import desktop_bridge
    _admin(request)
    devs = desktop_bridge.device_list()
    return [{**_public(a), "created": a["created"],
             "robots": [r["serial"] for r in _robots() if r.get("account") == a["id"]],
             "devices": len([d for d in devs if d.get("account") == a["id"]])} for a in _db()["accounts"]]


@router.get("/robots", include_in_schema=False)
async def robots_page():
    from fastapi.responses import RedirectResponse
    return RedirectResponse("/admin#robots", 302)          # replaced by the admin page


ROBOTS_PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch: robots and accounts</title>
<style>
body{font:15px/1.45 -apple-system,Segoe UI,sans-serif;margin:0;background:#111;color:#eee}
main{max-width:860px;margin:0 auto;padding:28px 18px}h1{font-weight:600;margin:0 0 4px}
.sub{color:#999;margin:0 0 22px}.card{background:#1b1b1b;border:1px solid #2a2a2a;border-radius:12px;padding:6px 16px;margin:14px 0}
table{width:100%;border-collapse:collapse}td,th{padding:10px 6px;border-bottom:1px solid #262626;text-align:left;vertical-align:middle}
th{color:#888;font-weight:500;font-size:13px}tr:last-child td{border-bottom:0}code{font:13px ui-monospace,Consolas,monospace}
button{background:#2a2a2a;color:#eee;border:1px solid #3a3a3a;border-radius:8px;padding:6px 11px;cursor:pointer;margin:2px}
button.p{background:#e8e8e8;color:#111;border-color:#e8e8e8}button.d{color:#f08a7a}
input{background:#0d0d0d;color:#eee;border:1px solid #333;border-radius:8px;padding:6px 9px;width:200px}
.tag{font-size:12px;padding:2px 8px;border-radius:99px;background:#2a2a2a;color:#bbb}.on{color:#7cd992}.warn{color:#e8b35a}
h2{font-size:16px;margin:26px 0 6px;font-weight:600}.empty{color:#777;padding:12px 0}
</style></head><body><main>
<h1>Robots and accounts</h1><p class="sub">New robots appear here as <b>waiting</b> the first time they connect. Mark one sold to the
buyer's email; the buyer signs in with that email in the Notch app and types the code on the robot's screen.</p>
<h2>Robots</h2><div class="card"><table id="robots"><tr><td class="empty">Loading…</td></tr></table></div>
<h2>Accounts</h2><div class="card"><table id="accounts"><tr><td class="empty">Loading…</td></tr></table></div>
<script>
let PIN = sessionStorage.getItem('pin') || '', PIN_REFUSED = false;
async function api(path, opts = {}) {
  for (let i = 0; i < 2; i++) {
    const sent = PIN;
    const r = await fetch(path, {...opts, headers: {'content-type': 'application/json', 'x-admin-pin': sent, ...(opts.headers || {})}});
    if (r.status !== 401) { const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.detail || r.status); return b; }
    if (PIN !== sent) continue;
    if (PIN_REFUSED) break;
    const p = (prompt('Admin PIN') || '').trim();
    if (!p) { PIN_REFUSED = true; break; }
    PIN = p; sessionStorage.setItem('pin', p);
  }
  throw new Error('Admin PIN needed: reload the page to enter it');
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ago = (t) => { if (!t) return ''; const s = Date.now()/1000 - t; return s < 90 ? 'just now' : s < 3600 ? Math.round(s/60)+' min ago' : s < 86400 ? Math.round(s/3600)+' h ago' : Math.round(s/86400)+' days ago'; };
async function load() {
  try {
    const robots = await api('/api/robots'), accounts = await api('/api/accounts');
    const byId = Object.fromEntries(accounts.map(a => [a.id, a.email]));
    document.getElementById('robots').innerHTML = robots.length ? '<tr><th>Serial</th><th>Status</th><th>Owner</th><th>Latency</th><th></th></tr>' + robots.map(r => `<tr>
      <td><code>${esc(r.serial)}</code><br><span class="tag">${r.online ? '<span class=on>online</span>' : 'seen ' + esc(ago(r.last_seen))}</span> <span class="tag">${esc(r.fw)}</span></td>
      <td>${r.status === 'pending' ? '<span class=warn>waiting</span>' : esc(r.status)}${r.sold_to ? '<br><span class=tag>sold to ' + esc(r.sold_to) + '</span>' : ''}</td>
      <td>${r.account ? esc(byId[r.account] || r.account) : (r.status === 'sold' ? '<span class=warn>not claimed yet</span>' : '')}</td>
      <td>${r.latency_ms != null ? esc(r.latency_ms) + ' ms<br><span class=tag>avg ' + esc(r.latency_avg_ms) + ' ms</span>' : ''}</td>
      <td style="text-align:right">${r.status !== 'blocked' ? `<input placeholder="buyer@email.com" id="e_${esc(r.serial)}" value="${esc(r.sold_to || '')}"><button class="p" onclick="sell('${esc(r.serial)}')">${r.status === 'sold' ? 'Change buyer' : 'Mark sold'}</button>` : ''}
        ${r.account ? `<button onclick="act('${esc(r.serial)}','release')">Release</button>` : ''}
        ${r.status !== 'blocked' ? `<button class="d" onclick="act('${esc(r.serial)}','block')">Block</button>` : `<button onclick="act('${esc(r.serial)}','release')">Unblock</button>`}
        <button class="d" onclick="forget('${esc(r.serial)}')">Forget</button></td></tr>`).join('') : '<tr><td class="empty">No robots yet. Turn one on with the new firmware.</td></tr>';
    document.getElementById('accounts').innerHTML = accounts.length ? '<tr><th>Email</th><th>Robots</th><th>Devices</th><th>Made</th></tr>' + accounts.map(a => `<tr>
      <td>${esc(a.email)} ${a.owner ? '<span class=tag>owner</span>' : ''}</td><td>${a.robots.map(s => '<code>' + esc(s) + '</code>').join(' ') || '-'}</td>
      <td>${a.devices}</td><td>${esc(ago(a.created))}</td></tr>`).join('') : '<tr><td class="empty">No accounts yet. Make one in the Notch app.</td></tr>';
  } catch (e) { document.getElementById('robots').innerHTML = '<tr><td class="empty">' + esc(e.message) + '</td></tr>'; }
}
async function sell(s) { try { await api('/api/robots/' + s + '/sell', {method: 'POST', body: JSON.stringify({email: document.getElementById('e_' + s).value})}); load(); } catch (e) { alert(e.message); } }
async function act(s, what) { if (what === 'block' && !confirm('Block ' + s + '? It disconnects and can\\'t come back until unblocked.')) return; try { await api('/api/robots/' + s + '/' + what, {method: 'POST'}); load(); } catch (e) { alert(e.message); } }
async function forget(s) { if (!confirm('Forget ' + s + '? If it connects again it shows up as waiting.')) return; try { await api('/api/robots/' + s, {method: 'DELETE'}); load(); } catch (e) { alert(e.message); } }
load(); setInterval(load, 5000);
</script></main></body></html>"""
