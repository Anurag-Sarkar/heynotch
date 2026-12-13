"""
The MCP servers Haiku can use. Added from the web page (http://<server>:8765/mcp) or from .env.
Saved in data/mcp_servers.json. Notch connects to them itself (see mcp_client.py), so local
addresses like 192.168.x.x work too. Changes take effect on the next thing you say.
"""

import asyncio
import contextlib
import json
import re

import config

PATH = "mcp_servers.json"   # inside data/ (the server runs from there)


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", name.strip().lower()).strip("_") or "app"


def load() -> list:
    try:
        with open(PATH, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save(servers: list):
    with open(PATH, "w", encoding="utf-8") as f:
        json.dump(servers, f, indent=2)


def active() -> list:
    """Servers Haiku should get right now: enabled ones from the page, plus any from .env."""
    out = {s["name"]: s for s in config.MCP_SERVERS}
    for s in load():
        if s.get("enabled", True):
            out[s["name"]] = s
        else:
            out.pop(s["name"], None)
    return list(out.values())


def upsert(name: str, url: str, token: str, tools: list, enabled: bool = True) -> dict:
    name = slug(name)
    servers = load()
    old = next((s for s in servers if s["name"] == name), None)
    entry = {"name": name, "url": url.strip(), "token": token.strip() or (old or {}).get("token", ""),
             "tools": tools, "enabled": enabled}
    servers = [s for s in servers if s["name"] != name] + [entry]
    save(servers)
    return entry


def remove(name: str):
    save([s for s in load() if s["name"] != slug(name)])


@contextlib.asynccontextmanager
async def open_session(url: str, token: str = "", on_log=None):
    """Open an MCP client session (works with mcp 1.x and 2.x). Yields an initialized session."""
    from mcp import ClientSession

    headers = {"Authorization": f"Bearer {token}"} if token else {}
    if url.startswith("stdio:"):
        # a server that runs on this computer as a Python script, e.g.
        #   stdio:integrations/whatsapp/whatsapp-mcp-server/main.py   (path from the Notch folder)
        # started with the same Python as Notch, so it works the same on Mac and Windows
        import sys
        from mcp import StdioServerParameters
        from mcp.client.stdio import stdio_client
        script = (config.ROOT / url[len("stdio:"):].strip()).resolve()
        if not script.exists():
            raise FileNotFoundError(f"{script} not found")
        ctx = stdio_client(StdioServerParameters(command=sys.executable, args=[str(script)], cwd=str(script.parent)))
    elif url.rstrip("/").endswith("/sse"):
        from mcp.client.sse import sse_client
        ctx = sse_client(url, headers=headers)
    else:
        import mcp.client.streamable_http as sh
        if hasattr(sh, "streamable_http_client"):        # mcp 2.x
            ctx = sh.streamable_http_client(url, http_client=sh.create_mcp_http_client(headers=headers))
        else:                                            # mcp 1.x
            ctx = sh.streamablehttp_client(url, headers=headers)
    async with ctx as streams:
        async with ClientSession(streams[0], streams[1], logging_callback=on_log) as session:
            await session.initialize()
            yield session


async def check(url: str, token: str) -> dict:
    """Connect like Notch will, and list the server's tools."""
    result = {"ok": False, "tools": [], "error": "", "warning": ""}
    if not url.startswith(("http://", "https://", "stdio:")):
        result["error"] = "The address should start with http://, https:// or stdio: (a script on this computer)"
        return result
    try:
        import mcp  # noqa: F401
    except ImportError:
        result["error"] = "Missing package: run  pip install mcp  in the Notch folder's .venv"
        return result
    try:
        async with open_session(url, token) as session:
            listed = await asyncio.wait_for(session.list_tools(), timeout=20)
        result["tools"] = [{"name": t.name, "description": (t.description or "").strip().split("\n")[0][:160]}
                           for t in listed.tools]
        result["ok"] = True
    except Exception as e:
        while getattr(e, "exceptions", None):        # unwrap "TaskGroup" errors to the real one
            e = e.exceptions[0]
        msg = str(e) or e.__class__.__name__
        if "401" in msg or "403" in msg:
            msg = "The server refused the token (401/403). Check the token."
        result["error"] = msg[:300]
    return result
