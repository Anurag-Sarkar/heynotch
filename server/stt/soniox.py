"""Soniox. Hindi, English and Hinglish in one model, with speaker labels.

Short clips (a sentence): the real-time WebSocket, fed the whole clip at once (no upload/poll round trips).
Meetings: the async file API (upload, transcribe with speaker labels, fetch, delete).
Live hands-free chats stream through stt_stream.py instead (the same socket, fed as you talk).

Docs: https://soniox.com/docs/stt  (models: stt-rt-v6 / stt-async-v6)
"""

import asyncio
import json
import os
import re
import time

import httpx

import config
import translit
from stt.base import STTProvider, Transcript, Turn

RT_URL = os.getenv("SONIOX_RT_URL", "wss://stt-rt.soniox.com/transcribe-websocket")   # (a test stand-in can be put here)
API = "https://api.soniox.com/v1"


def languages() -> list:
    return [x.strip() for x in str(config.STT_LANGS).split(",") if x.strip()] or ["en", "hi"]


def terms() -> list:
    """Names and words it should know (from VOCAB: "Notch (nach, not); Kokoon (cocoon)" -> Notch, Kokoon)."""
    out = []
    for part in re.split(r"[;\n]", config.VOCAB or ""):
        w = re.sub(r"\(.*?\)", "", part).strip(" ,")
        if w and len(w) <= 60:
            out.append(w)
    return out[:100]


def start_message(audio_format: str = "pcm_s16le", diarize: bool = False, endpoints: bool = False) -> dict:
    m = {"model": config.SONIOX_RT_MODEL, "audio_format": audio_format, "language_hints": languages()}
    if audio_format.startswith("pcm"):
        m.update(sample_rate=config.SAMPLE_RATE, num_channels=1)
    if diarize:
        m["enable_speaker_diarization"] = True
    if endpoints:
        m.update(enable_endpoint_detection=True, max_endpoint_delay_ms=int(config.STT_END_DELAY_MS),
                 endpoint_sensitivity=float(config.STT_END_SENSITIVITY))
    t = terms()
    if t:
        m["context"] = {"terms": t}
    return m


def text_of(tokens: list, mode: str = "") -> str:
    """Tokens -> text (Soniox puts the spaces inside the tokens). Hindi in Latin letters unless mode is "transcribe"."""
    s = "".join(t.get("text", "") for t in tokens if t.get("text") not in ("<end>", "<fin>"))
    s = re.sub(r"\s+", " ", s).strip()
    return s if (mode or config.STT_MODE) == "transcribe" else translit.latin(s)


def headers() -> dict:
    if not config.SONIOX_API_KEY:
        raise RuntimeError("SONIOX_API_KEY is missing in .env")
    return {"Authorization": f"Bearer {config.SONIOX_API_KEY}"}


async def connect():
    from websockets.asyncio.client import connect as ws_connect
    return await ws_connect(RT_URL, additional_headers=headers(), max_size=None, open_timeout=6,
                            ping_interval=None)


def error_of(msg: dict) -> str:
    if msg.get("error_code") or msg.get("error_type"):
        return f"{msg.get('error_type') or msg.get('error_code')}: {msg.get('error_message', '')}"
    return ""


class SonioxSTT(STTProvider):
    name = "soniox"
    max_seconds = 60.0
    modes = ("translit", "transcribe")

    def __init__(self):
        headers()                                            # no key: say so now
        self.http = httpx.AsyncClient(timeout=30, limits=httpx.Limits(keepalive_expiry=300))

    async def warm(self):
        try:
            await self.http.head("https://stt-rt.soniox.com/", timeout=3)
        except Exception:
            pass

    async def transcribe(self, wav: bytes, mode: str, language: str) -> str:
        mode = self.check_mode(mode)
        ws = await connect()
        try:
            await ws.send(json.dumps(start_message("auto")))
            for i in range(0, len(wav), 32000):
                await ws.send(wav[i:i + 32000])
            await ws.send("")                                 # that's all the audio
            final = []
            async with asyncio.timeout(30):
                async for raw in ws:
                    msg = json.loads(raw)
                    err = error_of(msg)
                    if err:
                        raise RuntimeError(f"Soniox: {err}")
                    final += [t for t in msg.get("tokens", []) if t.get("is_final")]
                    if msg.get("finished"):
                        break
            return text_of(final, mode)
        finally:
            await ws.close()

    # ---------------- meetings (async file API) ----------------

    def transcribe_meeting(self, path: str, speakers: int, mode: str, language: str) -> Transcript:
        mode = self.check_mode(mode)
        h = headers()
        with httpx.Client(timeout=120, headers=h) as c:
            with open(path, "rb") as f:
                r = c.post(f"{API}/files", files={"file": (path.replace("\\", "/").split("/")[-1], f)})
            r.raise_for_status()
            file_id = r.json()["id"]
            tid = None
            try:
                body = {"model": config.SONIOX_ASYNC_MODEL, "file_id": file_id, "language_hints": languages(),
                        "enable_speaker_diarization": True}
                t = terms()
                if t:
                    body["context"] = {"terms": t}
                r = c.post(f"{API}/transcriptions", json=body)
                r.raise_for_status()
                tid = r.json()["id"]
                t0 = time.time()
                while True:
                    s = c.get(f"{API}/transcriptions/{tid}").json()
                    if s.get("status") == "completed":
                        break
                    if s.get("status") == "error":
                        raise RuntimeError(f"Soniox: {s.get('error_type')}: {s.get('error_message')}")
                    if time.time() - t0 > 1800:
                        raise RuntimeError("Soniox took over 30 minutes")
                    time.sleep(3)
                data = c.get(f"{API}/transcriptions/{tid}/transcript").json()
            finally:
                for url in ([f"{API}/transcriptions/{tid}"] if tid else []) + [f"{API}/files/{file_id}"]:
                    try:
                        c.delete(url)                         # don't leave his audio on their servers
                    except Exception:
                        pass
        tokens = data.get("tokens") or []
        return Transcript(text=text_of(tokens, mode), turns=turns_of(tokens, mode), provider=self.name, raw=data)


def turns_of(tokens: list, mode: str = "") -> list:
    """Tokens -> speaker turns: a new turn whenever the speaker label changes."""
    turns, cur, label = [], [], None
    ids: dict = {}
    for t in tokens:
        if t.get("text") in ("<end>", "<fin>"):
            continue
        sp = t.get("speaker")
        if cur and sp != label:
            turns.append(_turn(cur, label, ids, mode))
            cur = []
        label = sp
        cur.append(t)
    if cur:
        turns.append(_turn(cur, label, ids, mode))
    return [x for x in turns if x.text]


def _turn(tokens, label, ids, mode) -> Turn:
    n = ids.setdefault(label, len(ids))
    return Turn(n, (tokens[0].get("start_ms") or 0) / 1000, (tokens[-1].get("end_ms") or 0) / 1000,
                text_of(tokens, mode))
