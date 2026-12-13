"""
Decides which connected-app tools Haiku sees in full, so 10-20 apps don't slow every question down.

  - Tools you use a lot (and any you pin) are sent in full, ready to call straight away.
  - The rest are listed by name with a few words each, inside one small tool: load_tools.
    When a question needs one of them, Haiku calls load_tools(["printers__pause_print"]) or
    load_tools(["printers"]) for a whole app, gets the full tools, and carries on, all in the same reply.
  - Every call is counted (data/tool_usage.json), so a tool you start using often moves into the
    "always loaded" set by itself. Unused ones fade out (counts halve every TOOLS_HALF_LIFE_DAYS).

The loaded set is only recalculated every TOOLS_REFRESH_MIN minutes, so the tool list stays the same between
questions and Anthropic's prompt cache keeps working (that's what keeps the first word fast).

TOOL_LOADING in .env:
  auto      (default) send everything while there are few tools, switch to the catalogue past TOOLS_ALL_UNDER
  catalog   always use the catalogue
  all       always send every tool in full (the old behaviour)
  anthropic use Anthropic's own tool search (defer_loading) instead of load_tools; needs a model that supports it
"""

import json
import math
import time

import config

USAGE_FILE = "tool_usage.json"   # inside data/ (config.py moves there at startup)
LOAD_TOOL = "load_tools"
SEARCH_TOOL = {"type": "tool_search_tool_bm25_20251119", "name": "tool_search_tool_bm25"}

_usage: dict = {}
_cache = {"key": None, "at": 0.0, "hot": set()}


def _load():
    global _usage
    try:
        with open(USAGE_FILE, encoding="utf-8") as f:
            _usage = json.load(f)
    except (OSError, ValueError):
        _usage = {}


def _save():
    try:
        with open(USAGE_FILE, "w", encoding="utf-8") as f:
            json.dump(_usage, f, indent=1)
    except OSError as e:
        print(f"tool usage not saved: {e}")


def record(name: str):
    """Count one use of an app tool (name like kokoon__create_task)."""
    if "__" not in name:
        return
    u = _usage.setdefault(name, {"score": 0.0, "at": time.time(), "count": 0})
    u["score"] = _score(u) + 1
    u["at"] = time.time()
    u["count"] = u.get("count", 0) + 1
    _save()


def _score(u: dict) -> float:
    days = (time.time() - u.get("at", time.time())) / 86400
    return u.get("score", 0.0) * math.pow(0.5, days / max(config.TOOLS_HALF_LIFE_DAYS, 0.1))


def _mode(n_tools: int) -> str:
    m = config.TOOL_LOADING
    if m == "auto":
        return "all" if n_tools <= config.TOOLS_ALL_UNDER else "catalog"
    return m


def _hot(defs: list) -> set:
    """Names that stay fully loaded: pinned ones + the most used, recalculated now and then."""
    names = tuple(sorted(d["name"] for d in defs))
    now = time.time()
    if _cache["key"] == names and now - _cache["at"] < config.TOOLS_REFRESH_MIN * 60:
        return _cache["hot"]
    pinned = {n for n in names if n in config.TOOLS_PINNED or n.split("__")[0] in config.TOOLS_PINNED}
    used = sorted((n for n in names if n not in pinned and _score(_usage.get(n, {})) > 0.05),
                  key=lambda n: -_score(_usage[n]))
    hot = pinned | set(used[:config.TOOLS_HOT])
    _cache.update(key=names, at=now, hot=hot)
    print(f"tools: {len(hot)} always loaded, {len(names) - len(hot)} on demand")
    return hot


def _short(d: dict) -> str:
    desc = d.get("description", "")
    if desc.startswith("["):                      # drop the "[app] " prefix mcp_client adds
        desc = desc.split("]", 1)[-1]
    desc = " ".join(desc.split())
    first = desc.split(". ")[0]
    return (first[:90] + "…") if len(first) > 90 else first


def _load_tool_def(rare: list) -> dict:
    by_app: dict = {}
    for d in rare:
        app = d["name"].split("__")[0]
        by_app.setdefault(app, []).append(f"  {d['name']}: {_short(d)}")
    catalogue = "\n".join(f"{app}:\n" + "\n".join(lines) for app, lines in sorted(by_app.items()))
    return {
        "name": LOAD_TOOL,
        "description": (
            "More tools from his connected apps are available but not loaded yet. If his request needs one of "
            "them, call this first with the tool names (or an app name to get all its tools); they become "
            "callable right after. Don't mention loading to him.\nAvailable:\n" + catalogue),
        "input_schema": {
            "type": "object",
            "properties": {"names": {"type": "array", "items": {"type": "string"},
                                     "description": "Tool names from the list, or app names"}},
            "required": ["names"],
        },
    }


def pick(defs: list) -> tuple[list, list]:
    """Split the apps' tool definitions into (sent in full now, loadable later).
    The first list is ready to put in the request (it includes load_tools when needed)."""
    mode = _mode(len(defs))
    if mode == "all" or not defs:
        return list(defs), []
    hot = _hot(defs)
    full = [d for d in defs if d["name"] in hot]
    rare = [d for d in defs if d["name"] not in hot]
    if not rare:
        return full, []
    if mode == "anthropic":
        return full + [dict(d, defer_loading=True) for d in rare] + [SEARCH_TOOL], []
    return full + [_load_tool_def(rare)], rare


def load(names: list, rare: list) -> tuple[str, list]:
    """Haiku asked for more tools: returns (message for Haiku, definitions to add)."""
    wanted = {str(n).strip() for n in names or []}
    got = [d for d in rare if d["name"] in wanted or d["name"].split("__")[0] in wanted][:20]
    if not got:
        return "None of those names matched. Use names exactly as listed in load_tools.", []
    print(f"tools: loaded {[d['name'] for d in got]}")
    return "Loaded: " + ", ".join(d["name"] for d in got) + ". You can call them now.", got


_load()
