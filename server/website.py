"""The public website at heynotch.in: what Notch is, create an account, sign in, your account page (your robots,
adding one with the code on its screen, adding a computer, your devices), and Notch on the web at /app/ (Notch
Desktop's window in a browser: chats, Home, alerts, reminders, robot controls; desktop/web/notch-web.js).

The same server answers notch.heynotch.in (the robot, the apps, the admin pages). Requests for the website's addresses
(SITE_HOSTS) only ever reach the pages in server/site/ and the account API (/api/account/...): nothing else on this
server (the control panel, admin pages, robot and app connections) can be reached through heynotch.in.
"""
import os
from pathlib import Path

from starlette.responses import FileResponse, HTMLResponse, PlainTextResponse, RedirectResponse

SITE_DIR = Path(__file__).parent / "site"
APP_DIR = Path(__file__).parent.parent / "desktop" / "src" / "renderer"     # Notch on the web = Notch Desktop's window
WEB_SHIM = Path(__file__).parent.parent / "desktop" / "web" / "notch-web.js"   # ... talking to the server, not to an app
APP_FILES = {"/app/app.js": APP_DIR / "app.js", "/app/styles.css": APP_DIR / "styles.css", "/app/notch-web.js": WEB_SHIM}
SITE_HOSTS = {h.strip().lower() for h in os.getenv("SITE_HOSTS", "heynotch.in,www.heynotch.in").split(",") if h.strip()}
MAIN_HOST = next((h for h in sorted(SITE_HOSTS, key=len) if not h.startswith("www.")), "")

PAGES = {"/": "index.html", "/login": "account.html", "/signup": "account.html", "/account": "account.html"}
FILES = {"/site.css": "site.css", "/site.js": "site.js", "/favicon.png": "favicon.png", "/favicon.ico": "favicon.png"}
API = (  # the account API, as the website and the web app use it
    "/api/account/signup", "/api/account/login", "/api/account/logout", "/api/account/me", "/api/account/claim",
    "/api/account/release", "/api/account/computer-code", "/api/account/devices/", "/api/account/device-token",
    "/api/account/robot-ticket", "/api/pair",
)

HEADERS = {
    "content-security-policy": "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; "
                               "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "strict-transport-security": "max-age=31536000",
}


def _host(scope) -> str:
    for k, v in scope.get("headers") or []:
        if k == b"host":
            return v.decode("latin-1").lower()
    return ""


class SiteMiddleware:
    """heynotch.in -> the website only. Every other address goes on to the rest of the server as before."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket") or _host(scope) not in SITE_HOSTS:
            return await self.app(scope, receive, send)
        if scope["type"] == "websocket":                     # robots connect at notch.heynotch.in
            if scope["path"] == "/client":                   # the web app's live connection (a signed-in device)
                return await self.app(scope, receive, send)
            return await send({"type": "websocket.close", "code": 4404})
        host, path = _host(scope), scope["path"]
        if host.startswith("www.") and MAIN_HOST:            # www.heynotch.in -> heynotch.in
            q = scope.get("query_string", b"").decode("latin-1")
            resp = RedirectResponse(f"https://{MAIN_HOST}{path}" + (f"?{q}" if q else ""), 301)
        elif path == "/app":
            resp = RedirectResponse("/app/", 302)
        elif path == "/app/":                                # Notch on the web: the desktop window + the browser API
            html = (APP_DIR / "index.html").read_text(encoding="utf-8")
            html = html.replace('<script src="app.js"></script>', '<script src="notch-web.js"></script>\n  <script src="app.js"></script>', 1)
            resp = HTMLResponse(html, headers={"cache-control": "no-cache"})
        elif path in APP_FILES:
            resp = FileResponse(APP_FILES[path], headers={"cache-control": "no-cache"})
        elif path in PAGES:
            resp = FileResponse(SITE_DIR / PAGES[path], headers={"cache-control": "no-cache"})
        elif path in FILES:
            resp = FileResponse(SITE_DIR / FILES[path], headers={"cache-control": "no-cache"})
        elif any(path == a or (a.endswith("/") and path.startswith(a)) for a in API):
            async def send_safe(msg):                         # the account API, with the website's headers
                if msg["type"] == "http.response.start":
                    msg["headers"] = list(msg.get("headers", [])) + [(k.encode(), v.encode()) for k, v in HEADERS.items()]
                await send(msg)
            return await self.app(scope, receive, send_safe)
        else:
            resp = PlainTextResponse("Not found", 404)
        for k, v in HEADERS.items():
            resp.headers[k] = v
        await resp(scope, receive, send)
