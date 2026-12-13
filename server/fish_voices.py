"""
Notch's Fish Audio voice, picked from the apps (Notch Desktop, the web app, the phone app).

The apps ask over their live connection (desktop_bridge.py):
  {"type": "voices", "query": "", "gender": "", "lang": "en", "page": 1}  -> {"type": "voices", "current", "items", ...}
  {"type": "voice_sample", "id": "..."}   -> {"type": "voice_sample", "id", "mime", "data": base64}  (Fish's own free
                                             sample clip, fetched here so the apps' strict security rules can play it)
  {"type": "voice_set", "id": "..."}      -> {"type": "voice_set", "ok": true, "current": {...}} or {"error": "..."}
The list is Fish Audio's public voice library (fish.audio/discovery) plus your own cloned voices, most popular first.
Choosing a voice saves it like the website does (settings.json "fish_voice") and switches Notch to Fish Audio.
"""

import base64
import re
from urllib.parse import urlparse
import time

import httpx

import config

API = "https://api.fish.audio"
SAMPLE_HOSTS = (".fish.audio", ".r2.cloudflarestorage.com")   # where Fish keeps its sample clips
MAX_SAMPLE = 2_000_000          # bytes: a sample clip is normally ~100-300 KB
CACHE_S = 1800
ID_RE = re.compile(r"^[0-9a-f]{32}$")
GENDERS = ("male", "female")

_http = httpx.AsyncClient(timeout=15)
_cache: dict = {}               # key -> (time, value)


def _headers() -> dict:
    return {"Authorization": f"Bearer {config.FISH_API_KEY}"}


def _cached(key):
    hit = _cache.get(key)
    return hit[1] if hit and time.time() - hit[0] < CACHE_S else None


def _keep(key, value):
    if len(_cache) > 300:
        _cache.clear()
    _cache[key] = (time.time(), value)
    return value


def _view(m: dict) -> dict:
    tags = [str(t) for t in (m.get("tags") or [])][:12]
    return {"id": m.get("_id", ""), "title": (m.get("title") or "Untitled").strip()[:80],
            "description": (m.get("description") or "").strip()[:240],
            "tags": tags, "gender": next((g for g in GENDERS if g in tags), ""),
            "languages": m.get("languages") or [], "likes": m.get("like_count") or 0,
            "uses": m.get("task_count") or 0, "has_sample": bool(m.get("samples")),
            "mine": (m.get("visibility") or "") != "public" and bool(m.get("author"))}


def voice_id(v: str) -> str:
    """A fish.audio link or a bare id -> the id ("" if it isn't one)."""
    v = str(v or "").strip()
    m = re.search(r"([0-9a-f]{32})", v)
    return m.group(1) if m else ""


async def _model(vid: str) -> dict:
    vid = voice_id(vid)
    if not vid:
        raise ValueError("That isn't a Fish Audio voice.")
    hit = _cached(("model", vid))
    if hit:
        return hit
    r = await _http.get(f"{API}/model/{vid}", headers=_headers())
    if r.status_code == 404:
        raise ValueError("Fish Audio doesn't have that voice (removed or private).")
    r.raise_for_status()
    return _keep(("model", vid), r.json())


async def current() -> dict:
    vid = voice_id(config.FISH_VOICE)
    out = {"id": vid, "title": "", "provider": config.TTS_PROVIDER}
    if vid and config.FISH_API_KEY:
        try:
            out["title"] = _view(await _model(vid))["title"]
        except Exception:
            pass
    return out


async def browse(query: str = "", gender: str = "", lang: str = "en", page: int = 1, size: int = 20) -> dict:
    """One page of voices, most popular first. Page 1 of a plain list also brings your own cloned voices."""
    if not config.FISH_API_KEY:
        return {"error": "Fish Audio isn't set up on the server (no FISH_API_KEY).", "items": [], "current": await current()}
    query, gender = str(query or "").strip()[:60], (gender if gender in GENDERS else "")
    lang = lang if re.fullmatch(r"[a-z]{2}", str(lang or "")) else "en"
    page, size = max(1, min(int(page or 1), 50)), max(5, min(int(size or 20), 40))
    key = ("list", query.lower(), gender, lang, page, size)
    data = _cached(key)
    if data is None:
        params = {"page_size": size, "page_number": page, "sort_by": "score", "language": lang, "type": "tts"}
        if query:
            params["title"] = query
        if gender:
            params["tag"] = gender
        r = await _http.get(f"{API}/model", params=params, headers=_headers())
        r.raise_for_status()
        d = r.json()
        items = [_view(m) for m in d.get("items") or [] if m.get("_id")]
        mine = []
        if page == 1 and not query and not gender:
            try:
                r2 = await _http.get(f"{API}/model", params={"page_size": 20, "self": "true", "type": "tts"}, headers=_headers())
                if r2.status_code == 200:
                    mine = [{**_view(m), "mine": True} for m in r2.json().get("items") or [] if m.get("_id")]
            except Exception:
                pass
        data = _keep(key, {"items": items, "mine": mine, "has_more": bool(d.get("has_more"))})
    return {**data, "page": page, "query": query, "gender": gender, "lang": lang, "current": await current()}


def _sample_ok(url: str) -> bool:
    u = urlparse(url)
    return u.scheme == "https" and ("." + (u.hostname or "")).endswith(SAMPLE_HOSTS)


async def sample(vid: str) -> dict:
    """Fish's own sample clip of this voice (free: no speech is generated), as base64 for the apps to play."""
    m = await _model(vid)
    url = next((s.get("audio") for s in m.get("samples") or [] if _sample_ok(str(s.get("audio") or ""))), "")
    if not url:
        raise ValueError("This voice has no sample to play.")
    hit = _cached(("sample", url))
    if hit:
        return hit
    async with _http.stream("GET", url) as r:
        r.raise_for_status()
        buf = bytearray()
        async for chunk in r.aiter_bytes():
            buf += chunk
            if len(buf) > MAX_SAMPLE:
                raise ValueError("That sample is too big to play here.")
        mime = (r.headers.get("content-type") or "audio/mpeg").split(";")[0]
    if not mime.startswith("audio/"):
        mime = "audio/mpeg"
    return _keep(("sample", url), {"id": voice_id(vid), "mime": mime, "data": base64.b64encode(bytes(buf)).decode()})


async def choose(vid: str) -> dict:
    """Make this Fish voice Notch's voice (and Fish Audio the voice service). Saved in settings.json."""
    m = await _model(vid)
    if (m.get("type") or "tts") != "tts":
        raise ValueError("That Fish model isn't a voice.")
    import activity
    import settings
    changes = {"fish_voice": m["_id"]}
    if config.TTS_PROVIDER != "fish":
        changes["tts_provider"] = "fish"
    settings.update(changes)
    view = _view(m)
    activity.log("session", f"voice changed to {view['title']} (Fish Audio)")
    return {"id": m["_id"], "title": view["title"], "provider": config.TTS_PROVIDER}


COVER_BASE = "https://public-platform.r2.fish.audio/coverimage/"
MAX_COVER = 600_000


async def cover(vid: str) -> tuple[bytes, str]:
    """A voice's picture from Fish Audio (for the admin page's voice cards). Raises ValueError if there's none."""
    vid = voice_id(vid)
    if not vid:
        raise ValueError("That isn't a Fish Audio voice.")
    hit = _cached(("cover", vid))
    if hit:
        return hit
    r = await _http.get(COVER_BASE + vid)
    kind = (r.headers.get("content-type") or "").split(";")[0]
    if r.status_code != 200 or not kind.startswith("image/") or len(r.content) > MAX_COVER:
        raise ValueError("No picture for this voice.")
    if len([k for k in _cache if k[0] == "cover"]) > 120:          # pictures are the big items: keep at most ~120
        for k in [k for k in _cache if k[0] == "cover"][:60]:
            _cache.pop(k, None)
    return _keep(("cover", vid), (r.content, kind))
