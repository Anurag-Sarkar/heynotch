"""
Hands big jobs from Notch (Haiku) to Claude Code on this computer, which runs on your Claude Max login.
When a job finishes, Haiku turns Claude's report into a short spoken update and Notch tells you.

Settings (.env):
  CLAUDE_CMD=claude                 path to the Claude Code CLI if it's not on PATH
  CLAUDE_ARGS=--permission-mode acceptEdits --allowedTools mcp__kokoon-task
                                    extra flags; list the tools Claude may use without asking
  CLAUDE_TIMEOUT_MIN=15
"""

import asyncio
import itertools
import os
import shlex
import shutil
import subprocess
from datetime import datetime

CLAUDE_CMD = os.getenv("CLAUDE_CMD", "claude")
CLAUDE_ARGS = shlex.split(os.getenv("CLAUDE_ARGS", "--permission-mode acceptEdits"))
CLAUDE_TIMEOUT = float(os.getenv("CLAUDE_TIMEOUT_MIN", "15")) * 60
# folders jobs may work in (comma-separated), e.g. CLAUDE_DIRS=/Users/you/Documents/DEVELOPMENT
CLAUDE_DIRS = [d.strip() for d in os.getenv("CLAUDE_DIRS", "").split(",") if d.strip()]
WORKDIR = os.path.abspath("claude_jobs")
os.makedirs(WORKDIR, exist_ok=True)

def _next_id() -> int:
    """Continue numbering from the logs already there, so old job logs aren't overwritten."""
    os.makedirs(WORKDIR, exist_ok=True)
    nums = [int(f[4:-4]) for f in os.listdir(WORKDIR) if f.startswith("job_") and f.endswith(".log") and f[4:-4].isdigit()]
    return max(nums, default=0) + 1


_ids = itertools.count(_next_id())
jobs: dict = {}  # id -> {"task", "status", "result"}

# Tool definition Haiku sees
ASK_CLAUDE_TOOL = {
    "name": "ask_claude",
    "description": (
        "Hand a job to Claude (a more capable assistant on Anurag's Mac with access to his tools: "
        "the same connected apps you have, plus files and whatever else is set up in his Claude Code). Use this for anything that needs to change "
        "or look up something in his apps, or any multi-step work. Write the task as a complete, "
        "self-contained instruction with every detail he gave. Returns immediately; Claude works in "
        "the background and Anurag is told when it's done. Jobs are slow and cost money, so FIRST read the "
        "task back to him in one short sentence and ask 'shall I hand it to Claude?'; only call this after he "
        "says yes (or if he already clearly said to hand it over with a complete instruction)."
    ),
    "input_schema": {
        "type": "object",
        "properties": {"task": {"type": "string", "description": "Full instruction for Claude"}},
        "required": ["task"],
    },
}

PREAMBLE = (
    "You are the back-end for Notch, Anurag's desk assistant. He asked for this by voice "
    "(it may be transcribed Hinglish). Do the task completely using your tools. If something is "
    "ambiguous, make the most sensible choice and say what you chose. Finish with a 1-3 sentence "
    "plain summary of what you did, or exactly what failed. Write your whole report in English.\n\nTask: "
)


def _app_args() -> list:
    """Give Claude jobs the same apps Notch has (print farm, Kokoon, ...), via an MCP config file."""
    try:
        import json
        import mcp_store
        servers = {}
        for s in mcp_store.active():
            name = "".join(c if c.isalnum() or c in "_-" else "_" for c in s["name"])
            entry = {"type": "sse" if s["url"].rstrip("/").endswith("/sse") else "http", "url": s["url"]}
            if s.get("token"):
                entry["headers"] = {"Authorization": f"Bearer {s['token']}"}
            servers[name] = entry
        if not servers:
            return []
        path = os.path.join(WORKDIR, "notch_apps.json")       # stays in data/ (not in git)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"mcpServers": servers}, f, indent=1)
        return ["--mcp-config", path, "--allowedTools", *[f"mcp__{n}" for n in servers]]
    except Exception as e:
        print(f"claude jobs: couldn't pass Notch's apps along ({e})")
        return []


def _job_env() -> dict:
    """Claude Code uses ANTHROPIC_API_KEY if it can see one, and then bills the API instead of your
    Claude subscription. Notch's .env has that key (for Haiku), so hide it from jobs unless asked."""
    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)        # never bill jobs to the API: subscription login only
    return env


async def run_job(task: str, on_done, context: str = "") -> int:
    """Start Claude Code in the background. on_done(job_id, task, ok, output) is awaited at the end."""
    import config
    if not config.CLAUDE_JOBS:
        raise RuntimeError("Claude jobs are switched off (CLAUDE_JOBS=0)")
    job_id = next(_ids)
    jobs[job_id] = {"task": task, "status": "running", "result": ""}
    print(f"[claude job {job_id}] started: {task}")
    import activity
    activity.log("claude", f"job #{job_id} started: {activity.short(task, 300)}")

    async def _run():
        started = datetime.now()
        # resolve "claude" to its full path (on Windows this finds claude.cmd / claude.exe)
        exe = shutil.which(CLAUDE_CMD) or CLAUDE_CMD
        try:
            # run in a worker thread: works on Windows, macOS and Linux event loops alike
            res = await asyncio.to_thread(
                subprocess.run, [exe, "-p", PREAMBLE + task + context, *CLAUDE_ARGS, *[a for d in CLAUDE_DIRS for a in ("--add-dir", d)], *_app_args()],
                cwd=WORKDIR, capture_output=True, timeout=CLAUDE_TIMEOUT, env=_job_env(),
            )
            ok = res.returncode == 0
            output = (res.stdout.decode(errors="replace").strip()
                      or res.stderr.decode(errors="replace").strip()
                      or "(no output)")
        except FileNotFoundError:
            ok, output = False, f"Claude Code CLI not found ('{CLAUDE_CMD}'). Install it or set CLAUDE_CMD."
        except subprocess.TimeoutExpired:
            ok, output = False, f"Timed out after {CLAUDE_TIMEOUT / 60:.0f} minutes."
        secs = (datetime.now() - started).total_seconds()
        jobs[job_id].update(status="done" if ok else "failed", result=output)
        print(f"[claude job {job_id}] {'done' if ok else 'FAILED'} in {secs:.0f}s:\n{output}\n")
        import activity
        activity.log("claude" if ok else "error", f"job #{job_id} {'finished' if ok else 'FAILED'} after {secs:.0f}s: "
                     f"{activity.short(output, 500)}  (full report: click the job at the top)")
        import alerts
        alerts.add("job", f"Claude {'finished' if ok else 'failed'}: {activity.short(task, 80)}", activity.short(output, 300))
        with open(os.path.join(WORKDIR, f"job_{job_id}.log"), "w", encoding="utf-8") as f:
            f.write(f"TASK: {task}\nOK: {ok}\nSECONDS: {secs:.0f}\n\n{output}\n")
        await on_done(job_id, task, ok, output)

    asyncio.create_task(_run())
    return job_id
