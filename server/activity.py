"""
A plain-English record of what Notch is doing, for when something seems off.

Every step lands here: what it heard, which app tools it called (with what, and what came back),
errors, Claude jobs, what it said. Kept in data/activity.log and shown live at
http://localhost:8765/activity  (refreshes by itself).
"""

import json
import time
from collections import deque
from datetime import datetime

FILE = "activity.log"            # inside data/
recent: deque = deque(maxlen=400)
status: dict = {"vad": "not loaded yet"}   # small facts the page shows at the top
listeners: list = []                       # fn(entry) called for every new entry (desktop_bridge.py mirrors them)


def short(x, n: int = 400) -> str:
    s = x if isinstance(x, str) else json.dumps(x, ensure_ascii=False, default=str)
    s = " ".join(s.split())
    return s if len(s) <= n else s[:n] + " …"


def log(kind: str, text: str):
    """kind: heard | notch | tool | result | error | warn | claude | session | ignored"""
    now = datetime.now()
    entry = {"t": time.time(), "time": f"{now:%H:%M:%S}", "kind": kind, "text": text}
    recent.append(entry)
    for fn in listeners:
        try:
            fn(entry)
        except Exception:
            pass
    try:
        with open(FILE, "a", encoding="utf-8") as f:
            f.write(f"{now:%Y-%m-%d %H:%M:%S}  {kind:<8} {text}\n")
    except OSError:
        pass
    if kind in ("error", "warn"):
        print(f"!! {kind}: {text}")


# ---------------- what Haiku costs ----------------
import os  # noqa: E402

PRICE_IN = float(os.getenv("HAIKU_PRICE_IN", "0.10"))     # $ per million input tokens
PRICE_OUT = float(os.getenv("HAIKU_PRICE_OUT", "0.50"))   # $ per million output tokens
PRICE_SEARCH = 0.01                                        # $ per web search
spend = {"day": "", "answers": 0.0, "background": 0.0, "count": 0}


def usage_cost(usage) -> tuple[float, str]:
    """(dollars, short description) for one API response's usage."""
    if usage is None:
        return 0.0, ""
    g = lambda k: getattr(usage, k, 0) or 0
    fresh, written, cached, out = g("input_tokens"), g("cache_creation_input_tokens"), g("cache_read_input_tokens"), g("output_tokens")
    searches = getattr(getattr(usage, "server_tool_use", None), "web_search_requests", 0) or 0
    dollars = ((fresh + 1.25 * written + 0.1 * cached) * PRICE_IN + out * PRICE_OUT) / 1e6 + searches * PRICE_SEARCH
    desc = f"in {fresh + written + cached:,} ({cached:,} cached), out {out:,}" + (f", {searches} web search" if searches else "")
    return dollars, desc


def add_spend(dollars: float, background: bool = False):
    today = time.strftime("%Y-%m-%d")
    if spend["day"] != today:
        spend.update(day=today, answers=0.0, background=0.0, count=0)
    spend["background" if background else "answers"] += dollars
    if not background:
        spend["count"] += 1
    status["cost"] = (f"${spend['answers'] + spend['background']:.3f} today "
                      f"({spend['count']} answers ${spend['answers']:.3f}, memory/reports ${spend['background']:.3f})")


def track_background(usage, what: str):
    d, desc = usage_cost(usage)
    add_spend(d, background=True)
    log("cost", f"{what}: ${d:.4f}  ({desc})")


# ---- voice usage: characters sent to each voice service, per day (data/tts_usage.json) ----
def tts_chars(provider: str, model: str, text: str):
    """Count what each voice service bills for (characters of text sent), to compare costs later."""
    import json
    import time as _t
    path = "tts_usage.json"
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    day = d.setdefault(_t.strftime("%Y-%m-%d"), {})
    k = f"{provider}/{model}"
    e = day.setdefault(k, {"chars": 0, "bytes": 0, "requests": 0})
    e["chars"] += len(text)
    e["bytes"] += len(text.encode("utf-8"))
    e["requests"] += 1
    with open(path, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
