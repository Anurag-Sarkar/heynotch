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
    return FileResponse(ADMIN_DIR / "index.html", media_type="text/html", headers=NO_CACHE)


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
