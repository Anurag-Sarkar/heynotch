"""
Notch's own connections to MCP servers (instead of asking Anthropic to connect on every question).

Each server gets one long-lived connection, opened in the background at startup and kept warm.
Its tool list is fetched once. Haiku sees the tools as normal tools named  <server>__<tool>,
and calls go straight from this computer to the server, so:
  - simple questions aren't slowed down by MCP at all
  - tool calls skip the extra hop through Anthropic
  - servers on your own network (192.168.x.x, localhost) work too
"""

import asyncio
import re

import desktop_bridge   # Notch Desktop: a computer's tools, handed over like a connected app's
import mcp_store

RESULT_LIMIT = 8000   # characters of tool output passed back to Haiku
NOTIFY_LEVELS = ("notice", "warning", "error", "critical", "alert", "emergency")   # MCP log levels = notifications


def _tool_name(server: str, tool: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]", "_", f"{server}__{tool}")[:64]


def _text(result) -> str:
    parts = []
    for c in getattr(result, "content", []) or []:
        if getattr(c, "type", "") == "text":
            parts.append(c.text)
        else:
            parts.append(f"[{getattr(c, 'type', 'item')}]")
    out = "\n".join(parts) or str(getattr(result, "structured_content", "") or "(no output)")
    if getattr(result, "is_error", None) or getattr(result, "isError", None):
        out = "ERROR: " + out
    return out[:RESULT_LIMIT]


class Server:
    """One MCP server: a background task holds the connection and runs calls sent to it."""

    def __init__(self, cfg: dict):
        self.cfg = dict(cfg)
        self.name = cfg["name"]
        self.tools: dict = {}            # exposed name -> (real tool name, definition for Haiku)
        self.ready = asyncio.Event()
        self.error = ""
        self.calls: asyncio.Queue = asyncio.Queue()
        self.task = asyncio.create_task(self._run())

    def same(self, cfg: dict) -> bool:
        return all(self.cfg.get(k) == cfg.get(k) for k in ("url", "token", "tools"))

    async def _run(self):
        delay = 2
        while True:
            try:
                async with mcp_store.open_session(self.cfg["url"], self.cfg.get("token", ""), on_log=self._log) as session:
                    listed = await session.list_tools()
                    allowed = set(self.cfg.get("tools") or [])
                    self.tools = {}
                    for t in listed.tools:
                        if allowed and t.name not in allowed:
                            continue
                        schema = getattr(t, "input_schema", None) or getattr(t, "inputSchema", None) \
                            or {"type": "object", "properties": {}}
                        exposed = _tool_name(self.name, t.name)
                        self.tools[exposed] = (t.name, {
                            "name": exposed,
                            "description": f"[{self.name}] " + (t.description or t.name)[:900],
                            "input_schema": schema,
                        })
                    self.error, delay = "", 2
                    self.ready.set()
                    print(f"mcp: {self.name} connected, {len(self.tools)} tools")
                    while True:                                   # serve tool calls on this connection
                        real, args, fut = await self.calls.get()
                        try:
                            res = await asyncio.wait_for(session.call_tool(real, args), timeout=60)
                            if not fut.done():
                                fut.set_result(_text(res))
                        except Exception as e:
                            if not fut.done():
                                fut.set_result(f"ERROR calling {real}: {e}")
                            raise                                  # reconnect after a failed call
            except asyncio.CancelledError:
                raise
            except Exception as e:
                while getattr(e, "exceptions", None):
                    e = e.exceptions[0]
                self.error = str(e) or e.__class__.__name__
                self.ready.clear()
                print(f"mcp: {self.name} unavailable ({self.error[:120]}), retrying in {delay}s")
                await asyncio.sleep(delay)
                delay = min(delay * 2, 60)

    async def _log(self, params):
        """The server sent a log message (MCP notifications/message). "notice" and above are notifications for him:
        data can be text, or {"title": ..., "text": ..., "urgent": ...}. Lower levels are just printed."""
        level = str(getattr(params, "level", "info"))
        data = getattr(params, "data", "")
        if level not in NOTIFY_LEVELS:
            print(f"mcp: {self.name} log [{level}]: {str(data)[:200]}")
            return
        if isinstance(data, dict):
            title, text = data.get("title") or "", data.get("text") or data.get("message") or ""
            urgent = bool(data.get("urgent"))
        else:
            title, text, urgent = "", str(data), False
        import notify_rules
        notify_rules.incoming(self.name, title, text, urgent=urgent or level in ("alert", "critical", "emergency"))

    async def call(self, exposed: str, args: dict) -> str:
        real = self.tools[exposed][0]
        fut = asyncio.get_running_loop().create_future()
        await self.calls.put((real, args, fut))
        return await fut

    def stop(self):
        self.task.cancel()


_servers: dict = {}


def sync():
    """Match open connections to the current list (from the settings page and .env)."""
    import watches
    on_device = bool(watches.device())             # WhatsApp runs in Notch Desktop: not the server's own app
    wanted = {s["name"]: s for s in mcp_store.active() if not (on_device and s["name"] == "whatsapp")}
    for name in list(_servers):
        if name not in wanted or not _servers[name].same(wanted[name]):
            _servers.pop(name).stop()
    for name, cfg in wanted.items():
        if name not in _servers:
            _servers[name] = Server(cfg)


def reload(name: str | None = None):
    """Drop the connection(s) and connect again, fetching the tool list fresh (picks up new tools)."""
    for n in list(_servers):
        if name in (None, n):
            _servers.pop(n).stop()
    sync()


def tool_defs() -> list:
    """Tools of every connected server, ready to hand to Haiku."""
    return [d for s in _servers.values() if s.ready.is_set() for _, d in s.tools.values()] + desktop_bridge.tool_defs()


def connected() -> list:
    return [s.name for s in _servers.values() if s.ready.is_set()] + desktop_bridge.connected()


def owner(tool_name: str):
    for s in _servers.values():
        if tool_name in s.tools:
            return s
    return desktop_bridge.owner(tool_name)


async def call(tool_name: str, args: dict) -> str:
    s = owner(tool_name)
    if isinstance(s, desktop_bridge.Desktop):
        return await s.call(tool_name, args)
    if not s or not s.ready.is_set():
        return f"ERROR: {tool_name.split('__')[0]} is not connected right now."
    return await s.call(tool_name, args)
