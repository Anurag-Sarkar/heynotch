"""
The admin website:  http://localhost:8765/admin
Everything the old admin pages do (/, /mcp, /activity, /robots, /devices) in one page that looks like Notch Desktop:
the same stylesheet (desktop/src/renderer/styles.css), sidebar, settings rows, buttons, modals and toasts.
The page itself is static (server/admin/); every call it makes goes to the existing admin APIs, with the admin PIN.
Not reachable through heynotch.in: website.py only lets that host reach the website's own pages.
"""

from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

router = APIRouter()

HERE = Path(__file__).parent
ADMIN_DIR = HERE / "admin"
NO_CACHE = {"cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "same-origin"}

# a fixed list of files: nothing from the address is ever turned into a path
FILES = {
    "admin.js": (ADMIN_DIR / "admin.js", "text/javascript"),
    "admin.css": (ADMIN_DIR / "admin.css", "text/css"),
    "styles.css": (HERE.parent / "desktop" / "src" / "renderer" / "styles.css", "text/css"),
}


@router.get("/admin", include_in_schema=False)
async def admin_index():
    """The page, with each file's address carrying its change time (?v=...): Cloudflare tells browsers to keep .js/.css
    for 4 hours whatever we say, so a changed file must get a new address or browsers keep showing the old admin."""
    from fastapi.responses import HTMLResponse
    html = (ADMIN_DIR / "index.html").read_text(encoding="utf-8")
    for name, (path, _kind) in FILES.items():
        try:
            v = int(path.stat().st_mtime)
        except OSError:
            continue
        html = html.replace(f'/admin/{name}"', f'/admin/{name}?v={v}"')
    return HTMLResponse(html, headers=NO_CACHE)


@router.get("/admin/admin.js", include_in_schema=False)
async def admin_js():
    path, kind = FILES["admin.js"]
    return FileResponse(path, media_type=kind, headers=NO_CACHE)


@router.get("/admin/admin.css", include_in_schema=False)
async def admin_css():
    path, kind = FILES["admin.css"]
    return FileResponse(path, media_type=kind, headers=NO_CACHE)


@router.get("/admin/styles.css", include_in_schema=False)
async def admin_styles():
    path, kind = FILES["styles.css"]
    return FileResponse(path, media_type=kind, headers=NO_CACHE)


# ---------------- Notch's Fish Audio voice (the Voice page), admin PIN needed ----------------

import base64

from fastapi import HTTPException, Request
from fastapi.responses import Response

import fish_voices
from web_admin import _allowed


@router.get("/api/admin/fish/voices", include_in_schema=False)
async def fish_list(request: Request, query: str = "", gender: str = "", lang: str = "en", page: int = 1):
    _allowed(request)
    try:
        return await fish_voices.browse(query, gender, lang, page, size=24)
    except Exception as e:
        raise HTTPException(502, f"Couldn't reach Fish Audio ({type(e).__name__}).")


@router.get("/api/admin/fish/sample/{vid}", include_in_schema=False)
async def fish_sample(vid: str, request: Request):
    _allowed(request)
    try:
        s = await fish_voices.sample(vid)
    except ValueError as e:
        raise HTTPException(404, str(e))
    except Exception as e:
        raise HTTPException(502, f"Couldn't reach Fish Audio ({type(e).__name__}).")
    return Response(base64.b64decode(s["data"]), media_type=s["mime"], headers={"cache-control": "private, max-age=3600"})


@router.get("/api/admin/fish/cover/{vid}", include_in_schema=False)
async def fish_cover(vid: str, request: Request):
    _allowed(request)
    try:
        data, kind = await fish_voices.cover(vid)
    except ValueError as e:
        raise HTTPException(404, str(e))
    except Exception:
        raise HTTPException(502, "Couldn't reach Fish Audio.")
    return Response(data, media_type=kind, headers={"cache-control": "private, max-age=86400"})


@router.post("/api/admin/fish/use", include_in_schema=False)
async def fish_use(request: Request):
    _allowed(request)
    body = await request.json()
    try:
        return {"ok": True, "current": await fish_voices.choose(str(body.get("id", "")))}
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/api/admin/fish/current", include_in_schema=False)
async def fish_current(request: Request):
    _allowed(request)
    return await fish_voices.current()


# ---------------- notifications: how each source tells you (notify_rules.py), admin PIN needed ----------------

import notify_rules


def _notify_state(request: Request) -> dict:
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost:8765"
    local = host.startswith(("localhost", "127.", "192.168.", "10."))
    return {"sources": notify_rules.sources(), "url": f"{'http' if local else 'https'}://{host}/api/notify",
            "token": notify_rules.token()}


@router.get("/api/admin/notify", include_in_schema=False)
async def notify_state(request: Request):
    _allowed(request)
    return _notify_state(request)


@router.post("/api/admin/notify/rule", include_in_schema=False)
async def notify_rule(request: Request):
    _allowed(request)
    b = await request.json()
    try:
        notify_rules.set_rule(b.get("key"), b.get("speak"), b.get("popup"))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return _notify_state(request)


@router.post("/api/admin/notify/token", include_in_schema=False)
async def notify_token(request: Request):
    """A new webhook key: anything using the old one stops working."""
    _allowed(request)
    notify_rules.token(new=True)
    return _notify_state(request)


@router.post("/api/admin/notify/test", include_in_schema=False)
async def notify_test(request: Request):
    """Send a test notification from one source, through its rule (pop-ups and speaking)."""
    _allowed(request)
    b = await request.json()
    key = str(b.get("key") or "")
    app = key.split(":", 1)[1] if key.startswith("app:") else key
    item = notify_rules.incoming(app or "test", "Test notification", f"This is how {notify_rules.label(key)} reaches you.")
    return {"ok": bool(item)}
