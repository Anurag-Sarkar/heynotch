"""
Notch's memory.

memory/remember_list.txt everything you explicitly asked Notch to remember ("remember this..."), one per line.
memory/notch_memory.md   life memory: facts Notch picked up on its own while you talk, grouped by section.
memory/history.json      the recent conversation, so Notch keeps context across restarts.
memory/changes.log       every add / update / forget, with time and reason, so you can see what it learned.

How it fills up:
  1. You ask: "remember that ..."  -> added to remember_list.txt straight away.
     "What did I ask you to remember?" -> Notch reads that list back.
  2. In the background, after every exchange (and every finished Claude job), Haiku reviews what was said
     and files anything durable it learned: people, projects, deadlines, preferences, which device does what.
     Chit-chat and one-off commands are ignored.
  3. When the file gets long, it is tidied: duplicates merged, stale lines dropped.
"""

import json
import os
import re
from datetime import datetime

DIR = "memory"
MEM_PATH = os.path.join(DIR, "notch_memory.md")
LOG_PATH = os.path.join(DIR, "changes.log")
HIST_PATH = os.path.join(DIR, "history.json")
LIST_PATH = os.path.join(DIR, "remember_list.txt")
os.makedirs(DIR, exist_ok=True)

SECTIONS = ["About Anurag", "People", "Projects & work", "Preferences",
            "Devices & where jobs run", "Other"]
MAX_LINES = int(os.getenv("MEMORY_MAX_LINES", "150"))   # tidy up beyond this
HISTORY_MESSAGES = int(os.getenv("HISTORY_MESSAGES", "40"))  # 20 exchanges


# ---------- file handling ----------

def load() -> dict:
    mem = {s: [] for s in SECTIONS}
    if not os.path.exists(MEM_PATH):
        return mem
    section = "Other"
    with open(MEM_PATH, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip()
            if line.startswith("## "):
                section = line[3:].strip()
                mem.setdefault(section, [])
            elif line.startswith("- "):
                mem.setdefault(section, []).append(line[2:].strip())
    return mem


def save(mem: dict):
    with open(MEM_PATH, "w", encoding="utf-8") as f:
        f.write("# Notch memory\n\n")
        for section, facts in mem.items():
            if facts:
                f.write(f"## {section}\n")
                f.writelines(f"- {x}\n" for x in facts)
                f.write("\n")


def render() -> str:
    mem = load()
    parts = [f"{s}:\n" + "\n".join(f"- {x}" for x in facts) for s, facts in mem.items() if facts]
    return "\n\n".join(parts) if parts else "(nothing saved yet)"


def count() -> int:
    return sum(len(v) for v in load().values())


def _log(action: str, text: str, why: str):
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M}  {action:<7} {text}   ({why})\n")


def _norm(s: str) -> str:
    return re.sub(r"\W+", " ", s.lower()).strip()


# ---------- the three operations ----------

def add(fact: str, section: str = "Other", why: str = "asked") -> str:
    fact = fact.strip()
    if not fact:
        return "nothing to save"
    mem = load()
    if section not in mem:
        section = "Other"
    if any(_norm(fact) == _norm(x) for facts in mem.values() for x in facts):
        return "already remembered"
    mem[section].append(fact)
    save(mem)
    _log("ADD", f"[{section}] {fact}", why)
    return f"saved under {section}"


def update(match: str, fact: str, why: str = "asked") -> str:
    mem = load()
    for section, facts in mem.items():
        for i, x in enumerate(facts):
            if _norm(match) in _norm(x):
                facts[i] = fact.strip()
                save(mem)
                _log("UPDATE", f"[{section}] {x}  ->  {fact}", why)
                return f"updated: {fact}"
    return add(fact, "Other", why)


def forget(match: str, why: str = "asked") -> str:
    mem = load()
    removed = []
    for section, facts in mem.items():
        keep = [x for x in facts if _norm(match) not in _norm(x)]
        removed += [x for x in facts if x not in keep]
        mem[section] = keep
    if not removed:
        return "nothing matched"
    save(mem)
    for x in removed:
        _log("FORGET", x, why)
    return "forgot: " + "; ".join(removed)


# ---------- the explicit "remember this" list ----------

def _read_list() -> list:
    try:
        with open(LIST_PATH, encoding="utf-8") as f:
            return [l.rstrip("\n") for l in f if l.strip()]
    except FileNotFoundError:
        return []


def note(text: str) -> str:
    text = " ".join(text.split())
    if not text:
        return "nothing to save"
    items = _read_list()
    if any(_norm(text) == _norm(l.split(" — ", 1)[-1]) for l in items):
        return "already on the list"
    with open(LIST_PATH, "a", encoding="utf-8") as f:
        f.write(f"{datetime.now():%d %b %Y} — {text}\n")
    _log("NOTE", text, "asked")
    return f"added as item {len(items) + 1}"


def raw_notes() -> str:
    """The 'remember this' list as plain text, one item per line (for editing on the website)."""
    return "\n".join(_read_list())


def save_raw(life_md: str | None = None, notes: str | None = None):
    """Website edits: replace the memory file and/or the remember list (old versions logged first)."""
    if life_md is not None:
        old = open(MEM_PATH, encoding="utf-8").read() if os.path.exists(MEM_PATH) else ""
        _log("EDIT", "memory edited on the website (old version:)\n" + old, "website")
        text = life_md.strip()
        if not text.startswith("# "):
            text = "# Notch memory\n\n" + text
        with open(MEM_PATH, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    if notes is not None:
        _log("EDIT", "remember list edited on the website (old:)\n" + "\n".join(_read_list()), "website")
        with open(LIST_PATH, "w", encoding="utf-8") as f:
            f.writelines(l.strip() + "\n" for l in notes.splitlines() if l.strip())


def list_notes() -> str:
    items = _read_list()
    if not items:
        return "The list is empty."
    return "\n".join(f"{i}. {l}" for i, l in enumerate(items, 1))


def remove_note(match: str) -> str:
    items = _read_list()
    if match.strip().isdigit() and 1 <= int(match) <= len(items):
        gone = [items.pop(int(match) - 1)]
    else:
        gone = [l for l in items if _norm(match) in _norm(l)]
        items = [l for l in items if l not in gone]
    if not gone:
        return "nothing matched"
    with open(LIST_PATH, "w", encoding="utf-8") as f:
        f.writelines(l + "\n" for l in items)
    for g in gone:
        _log("UNNOTE", g, "asked")
    return "removed: " + "; ".join(gone)


# ---------- conversation history ----------

def load_history() -> list:
    try:
        with open(HIST_PATH, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save_history(history: list):
    del history[:-HISTORY_MESSAGES]
    with open(HIST_PATH, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, indent=1)


# ---------- tools Haiku can call ----------

TOOLS = [
    {
        "name": "remember",
        "description": "Add something to Anurag's 'remember this' list. Use whenever he says remember this, "
                       "note this, don't let me forget, or similar. Write it as one clear sentence with all details "
                       "(names, dates, numbers) he gave.",
        "input_schema": {"type": "object", "properties": {"text": {"type": "string"}},
                         "required": ["text"]},
    },
    {
        "name": "list_remembered",
        "description": "Get the numbered 'remember this' list, e.g. when he asks what he told you to remember. "
                       "Read it back briefly; if it's long, summarise and offer the rest.",
        "input_schema": {"type": "object", "properties": {}},
    },
    {
        "name": "remove_remembered",
        "description": "Remove an item from the 'remember this' list (done or no longer needed). "
                       "'match' is the item number or a few words from it.",
        "input_schema": {"type": "object", "properties": {"match": {"type": "string"}},
                         "required": ["match"]},
    },
    {
        "name": "update_memory",
        "description": "Correct a fact in your life memory that changed. 'match' is a few words from the old fact.",
        "input_schema": {"type": "object", "properties": {
            "match": {"type": "string"}, "fact": {"type": "string"},
        }, "required": ["match", "fact"]},
    },
    {
        "name": "forget",
        "description": "When Anurag asks you to forget something: deletes matching items from both the "
                       "'remember this' list and your life memory.",
        "input_schema": {"type": "object", "properties": {"match": {"type": "string"}},
                         "required": ["match"]},
    },
]


def run_tool(name: str, args: dict) -> str | None:
    """Returns the tool result, or None if the tool isn't a memory tool."""
    if name == "remember":
        return note(args.get("text", ""))
    if name == "list_remembered":
        return list_notes()
    if name == "remove_remembered":
        return remove_note(args.get("match", ""))
    if name == "update_memory":
        return update(args.get("match", ""), args.get("fact", ""), "asked")
    if name == "forget":
        m = args.get("match", "")
        return f"list: {remove_note(m)} | life memory: {forget(m)}"
    return None


# ---------- background review and tidy-up ----------

REVIEW_PROMPT = """You maintain the long-term memory of Notch, Anurag's desk assistant.
Below is the current memory and one new exchange. Decide if the exchange contains anything DURABLE
worth remembering for future conversations: people and who they are, projects and their status,
deadlines, decisions, preferences, places, which device or app handles what, recurring routines.

Do NOT save: things he explicitly asked to "remember" (those go on a separate list), small talk, one-off commands that are already done, things only true for today,
your own suggestions, or anything already in memory. Most exchanges contain nothing to save.
If a saved fact is now outdated, update it.

Sections: {sections}

Reply with ONLY a JSON list (no prose). Each item is one of:
  {{"op": "add", "section": "...", "fact": "..."}}
  {{"op": "update", "match": "words from old fact", "fact": "new fact"}}
Reply [] when there is nothing to save.

CURRENT MEMORY:
{memory}

NEW EXCHANGE:
{exchange}"""

TIDY_PROMPT = """Here is an assistant's memory file. It has grown long. Rewrite it more compactly:
merge duplicates and overlapping facts, drop anything clearly stale or trivial, keep every fact that
still matters, keep the same sections. Reply with ONLY JSON: {{"Section name": ["fact", ...], ...}}

{memory}"""


def _json(text: str):
    m = re.search(r"(\[.*\]|\{.*\})", text, re.S)
    return json.loads(m.group(1)) if m else None


async def review(client, model: str, exchange: str):
    """Background pass: file anything durable from this exchange. Never blocks a reply."""
    try:
        msg = await client.messages.create(
            model=model, max_tokens=400,
            messages=[{"role": "user", "content": REVIEW_PROMPT.format(
                sections=", ".join(SECTIONS), memory=render(), exchange=exchange)}],
        )
        import activity
        activity.track_background(getattr(msg, "usage", None), "memory check")
        ops = _json("".join(b.text for b in msg.content if b.type == "text")) or []
        for op in ops if isinstance(ops, list) else []:
            if op.get("op") == "add":
                add(op.get("fact", ""), op.get("section", "Other"), "learned")
            elif op.get("op") == "update":
                update(op.get("match", ""), op.get("fact", ""), "learned")
        if count() > MAX_LINES:
            await tidy(client, model)
    except Exception as e:
        print("memory review error:", repr(e))


async def tidy(client, model: str):
    msg = await client.messages.create(
        model=model, max_tokens=4000,
        messages=[{"role": "user", "content": TIDY_PROMPT.format(memory=render())}],
    )
    import activity
    activity.track_background(getattr(msg, "usage", None), "memory tidy-up")
    new = _json("".join(b.text for b in msg.content if b.type == "text"))
    if isinstance(new, dict) and sum(len(v) for v in new.values()) > 0:
        before = count()
        save({k: [str(x) for x in v] for k, v in new.items()})
        _log("TIDY", f"{before} facts -> {count()} facts", "file too long")
