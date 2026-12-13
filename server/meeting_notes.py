"""Meeting notes from a computer: Notch Desktop records the call (the computer's sound + his microphone), uploads it
in pieces over its connection, and here it's transcribed (meeting.py, with speakers) and summarised by Haiku.
Files land in data/meetings/: <id>.wav, <id>.<provider>.txt (transcript), <id>.md (notes).
"""
import asyncio
import base64
import json
import os
import re
import time

import activity
import config

DIR = "meetings"               # inside data/
_open: dict = {}               # id -> {"path", "next", "format", "title", "started", "client"}


def _safe(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", str(s))[:40] or f"m{int(time.time())}"


async def chunk(client, msg: dict):
    """One piece of an upload. The last one starts the work."""
    mid = _safe(msg.get("id"))
    fmt = "m4a" if msg.get("format") == "m4a" else "wav"
    os.makedirs(DIR, exist_ok=True)
    st = _open.get(mid)
    if st is None:
        st = _open[mid] = {"path": os.path.join(DIR, f"{mid}.{fmt}"), "next": 0, "format": fmt,
                           "title": str(msg.get("title") or "")[:120], "started": msg.get("started") or time.time(),
                           "client": client}
        open(st["path"], "wb").close()
    seq = int(msg.get("seq") or 0)
    if seq != st["next"]:
        await client.send({"type": "meeting_status", "id": mid, "stage": "error",
                           "error": f"piece {seq} came instead of {st['next']}; upload it again"})
        _open.pop(mid, None)
        return
    data = base64.b64decode(msg.get("data") or "", validate=False)
    with open(st["path"], "ab") as f:
        f.write(data)
    st["next"] += 1
    if msg.get("last"):
        _open.pop(mid, None)
        await client.send({"type": "meeting_status", "id": mid, "stage": "received"})
        asyncio.get_running_loop().create_task(_work(mid, st))


async def _work(mid: str, st: dict):
    import alerts
    client = st["client"]

    async def tell(**m):
        try:
            await client.send({"type": "meeting_status", "id": mid, **m})
        except Exception:
            pass
    try:
        size = os.path.getsize(st["path"])
        activity.log("session", f"meeting from {client.label}: {size / 1e6:.1f} MB received, transcribing")
        await tell(stage="transcribing")
        import meeting
        txt = await asyncio.to_thread(meeting.transcribe, st["path"], None, None, None, None)
        with open(txt, encoding="utf-8") as f:
            transcript = f.read()
        await tell(stage="summarizing")
        title, summary = await _summarize(transcript, st["title"])
        when = time.strftime("%A %d %B %Y, %H:%M", time.localtime(st["started"]))
        notes = f"# {title}\n\n{when}\n\n{summary}\n\n---\n\n## Transcript\n\n{transcript}"
        with open(os.path.join(DIR, f"{mid}.md"), "w", encoding="utf-8") as f:
            f.write(notes)
        activity.log("session", f"meeting notes ready: {title}")
        # the alert: the summary's points as plain sentences (no markdown headings / bullets)
        plain = " ".join(l.strip().lstrip("-*• ").strip() for l in summary.splitlines()
                         if l.strip() and not l.lstrip().startswith("#"))
        alerts.add("job", f"Meeting notes ready: {title}", plain[:300], computer=client.label)
        await tell(stage="done", title=title, summary=summary, transcript=transcript[:400_000])
    except Exception as e:
        activity.log("error", f"meeting from {client.label} failed: {e!r}")
        alerts.add("failed", "Meeting notes failed", str(e)[:300])
        await tell(stage="error", error=str(e)[:300])


async def _summarize(transcript: str, title: str) -> tuple[str, str]:
    """(title, markdown notes). Falls back to the first lines if Haiku isn't available."""
    if not transcript.strip():
        return title or "Meeting", "Nothing was said (the recording was silent)."
    if not config.USE_HAIKU:
        return title or "Meeting", transcript[:600]
    import brain
    ask = ("These are the words of a meeting Anurag recorded on his computer (his voice and the others on the call). "
           "Write meeting notes in Markdown: a line 'TITLE: <3 to 7 words>', then '## Summary' (3 to 6 bullet points), "
           "'## Decisions' and '## Action items' (who does what, by when if said; '- none' if there are none). "
           "Plain and short. Don't invent anything that isn't in the words.\n\n" + transcript[:120_000])
    msg = await asyncio.wait_for(brain.claude.messages.create(
        model=config.HAIKU_MODEL, max_tokens=1200, messages=[{"role": "user", "content": ask}],
        extra_body={"output_config": {"effort": "low"}}), 120)
    activity.track_background(getattr(msg, "usage", None), "meeting notes")
    text = "".join(b.text for b in msg.content if b.type == "text").strip()
    m = re.search(r"^TITLE:\s*(.+)$", text, re.M)
    if m:
        title = title or m.group(1).strip().strip('"')
        text = (text[:m.start()] + text[m.end():]).strip()
    return title or "Meeting", text
