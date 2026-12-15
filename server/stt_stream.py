"""
Live speech-to-text for hands-free chats (Soniox real-time).

One WebSocket per chat: it opens when the chat starts, gets every bit of audio the robot sends, and is closed when the
chat ends - whichever way it ends (Soniox bills each second of audio, so it is never left open: close() is called
from the chat loop's finally, and a watchdog closes it if no audio came for 10 s).

    LiveStream  - the socket: feed() audio in, tokens come back (text, start/end ms, speaker label, final or not).
    Segmenter   - turns the tokens into your sentences:
                  * a sentence ends on Soniox's "<end>" (it heard you finish - a pause mid-thought isn't one), or when
                    only other people have talked for STT_OTHERS_END_MS after your last word;
                  * the owner is whoever spoke first after "Hey Notch"; other speakers' words are dropped (and logged);
                    a sentence with only other labels in it is "ambiguous": voice ID decides, nothing is dropped unsure.
"""

import asyncio
import json
import time
from dataclasses import dataclass, field

import config

BYTES_PER_MS = config.SAMPLE_RATE * 2 // 1000          # 16-bit mono


@dataclass
class Segment:
    text: str                       # your words (Latin letters for Hindi, see translit.py)
    tokens: list                    # your tokens
    t0: int                         # ms into the stream: your first word starts
    t1: int                         # ... your last word ends
    reason: str                     # "end" (Soniox heard you finish) | "others" (only others talking since)
    ready_at: float                 # perf_counter when we knew the sentence was over
    dropped: str = ""               # other speakers' words, dropped
    ambiguous: bool = False         # only other speaker labels: voice ID must say whether it's you
    labels: list = field(default_factory=list)


class LiveStream:
    def __init__(self, diarize: bool | None = None, endpoints: bool = True):
        self.diarize = config.SPEAKER_FILTER if diarize is None else diarize
        self.endpoints = endpoints
        self.ws = None
        self.failed = ""                 # why it stopped working ("" = fine)
        self.closed = False
        self.final: list = []            # every final token so far (except "<end>")
        self.nonfinal: list = []         # the latest guess for what comes after them (replaced on every message)
        self.ends: list = []             # (index into final, perf_counter) for each "<end>"
        self.sent = 0                    # bytes of audio fed
        self.proc_ms = 0                 # audio Soniox has processed (ms)
        self.audio = bytearray()         # the chat's audio (the last few minutes) for voice ID and recordings
        self.base = 0                    # byte position of audio[0]
        self.fed: list = []              # (byte position, perf_counter) every ~100 ms: when each bit of audio came
        self.opened_at = time.perf_counter()
        self.last_feed = time.perf_counter()
        self.q: asyncio.Queue = asyncio.Queue()
        self.fin = asyncio.Event()                           # Soniox's "<fin>": a finalize was done
        self.tasks: list = []
        self.connect_ms = None

    # ---------------- the socket ----------------

    async def open(self):
        from stt import soniox
        t0 = time.perf_counter()
        try:
            self.ws = await soniox.connect()
            await self.ws.send(json.dumps(soniox.start_message(
                "pcm_s16le", diarize=self.diarize, endpoints=self.endpoints)))
        except Exception as e:
            self.failed = f"couldn't connect: {e!r}"[:200]
            return
        self.connect_ms = round((time.perf_counter() - t0) * 1000)
        if self.closed:                                 # the chat ended while we were connecting
            await self._shut()
            return
        self.tasks = [asyncio.create_task(self._writer()), asyncio.create_task(self._reader())]

    def feed(self, pcm: bytes):
        if self.closed or self.failed:
            return
        now = time.perf_counter()
        self.last_feed = now
        if not self.fed or self.sent - self.fed[-1][0] >= 100 * BYTES_PER_MS:
            self.fed.append((self.sent, now))
        self.sent += len(pcm)
        self.audio += pcm
        extra = len(self.audio) - 300 * 1000 * BYTES_PER_MS          # keep the last 5 minutes
        if extra > 0:
            del self.audio[:extra]
            self.base += extra
            self.fed = [f for f in self.fed if f[0] >= self.base] or self.fed[-1:]
        self.q.put_nowait(pcm)

    async def _writer(self):
        try:
            while not self.closed:
                try:
                    pcm = await asyncio.wait_for(self.q.get(), 5)
                    if pcm is None:                          # finish(): that's all the audio - the last words now
                        await self.ws.send(json.dumps({"type": "finalize"}))
                        continue
                    await self.ws.send(pcm)
                except asyncio.TimeoutError:
                    if time.perf_counter() - self.last_feed > 10:    # no audio for 10 s: the chat is over
                        print("live stt: no audio for 10 s - closing it")
                        asyncio.create_task(self.close())
                        return
                    await self.ws.send(json.dumps({"type": "keepalive"}))
        except Exception as e:
            if not self.closed:
                self.failed = f"sending failed: {e!r}"[:200]

    async def _reader(self):
        try:
            async for raw in self.ws:
                if isinstance(raw, bytes):
                    continue
                msg = json.loads(raw)
                from stt.soniox import error_of
                err = error_of(msg)
                if err:
                    self.failed = err[:200]
                    return
                nonfinal = []
                for t in msg.get("tokens", []):
                    if t.get("is_final"):
                        if t.get("text") == "<end>":
                            self.ends.append((len(self.final), time.perf_counter()))
                        elif t.get("text") == "<fin>":
                            self.fin.set()                       # everything sent so far is final now
                        else:
                            self.final.append(t)
                    else:
                        nonfinal.append(t)
                self.nonfinal = nonfinal
                self.proc_ms = msg.get("total_audio_proc_ms", self.proc_ms)
                if msg.get("finished"):
                    return
            if not self.closed:
                self.failed = "Soniox closed the connection"
        except Exception as e:
            if not self.closed:
                self.failed = f"receiving failed: {e!r}"[:200]

    async def finish(self, timeout: float = 8.0) -> str | None:
        """No more audio (a voice message ended): wait for the last words, return the text (None = it failed)."""
        from stt.soniox import text_of
        t0 = time.perf_counter()
        while self.ws is None and not self.failed and time.perf_counter() - t0 < 4:
            await asyncio.sleep(0.05)                        # still connecting
        if self.failed or self.ws is None or len(self.tasks) < 2:
            await self.close()
            return None
        self.q.put_nowait(None)
        try:
            await asyncio.wait_for(self.fin.wait(), timeout)
        except asyncio.TimeoutError:
            self.failed = self.failed or "no final text in time"
        ok = not self.failed
        asyncio.create_task(self.close())                    # hanging up can take a moment: don't wait for it
        return text_of(self.final) if ok else None

    async def close(self):
        """End of the chat: stop sending (and paying), close the socket."""
        if self.closed:
            return
        self.closed = True
        secs = self.sent / (BYTES_PER_MS * 1000)
        print(f"live stt: closed after {secs:.0f} s of audio (~${secs / 3600 * 0.12:.4f})")
        await self._shut()

    async def _shut(self):
        for t in self.tasks:
            t.cancel()
        if self.ws is not None:
            try:
                await asyncio.wait_for(self.ws.send(""), 1)        # end of audio
            except Exception:
                pass
            try:
                await asyncio.wait_for(self.ws.close(), 2)
            except Exception:
                pass

    # ---------------- state ----------------

    def sent_ms(self) -> int:
        return self.sent // BYTES_PER_MS

    def lag_ms(self) -> int:
        """How far the text is behind the audio (only once the socket is up and a few seconds were sent)."""
        if self.ws is None or self.sent_ms() < 3000:
            return 0
        return self.sent_ms() - int(self.proc_ms)

    def trouble(self) -> str:
        """Why live text can't be trusted right now ("" = it's fine)."""
        if self.failed:
            return self.failed
        if self.ws is None and time.perf_counter() - self.opened_at > 4:
            return "still not connected after 4 s"
        lag = self.lag_ms()
        if lag > config.STT_STREAM_LAG_MS:
            return f"text {lag} ms behind the audio"
        return ""

    def audio_between(self, t0_ms: int, t1_ms: int) -> bytes:
        a = max(self.base, int(t0_ms) * BYTES_PER_MS) - self.base
        b = max(a, min(self.sent, int(t1_ms) * BYTES_PER_MS) - self.base)
        a -= a % 2
        b -= b % 2
        return bytes(self.audio[a:b])

    def wall_at(self, ms: int) -> float:
        """perf_counter when the audio at `ms` arrived from the robot."""
        pos = int(ms) * BYTES_PER_MS
        best = self.fed[0] if self.fed else (0, self.opened_at)
        for f in self.fed:
            if f[0] > pos:
                break
            best = f
        return best[1] + (pos - best[0]) / (BYTES_PER_MS * 1000)


def _words(tokens: list) -> list:
    return [t for t in tokens if (t.get("text") or "").strip() and t.get("text") not in ("<end>", "<fin>")]


class Segmenter:
    def __init__(self, stream: LiveStream, speaker_filter: bool = True, others_end_ms: int = 800):
        self.s = stream
        self.filter = speaker_filter
        self.others_end_ms = others_end_ms
        self.cursor = 0                  # final tokens before this are used
        self.ends_used = 0
        self.owner: set = set()          # speaker labels that are you (Soniox sometimes relabels)

    def _is_owner(self, t: dict) -> bool:
        sp = t.get("speaker")
        return not self.filter or sp is None or not self.owner or sp in self.owner

    def poll(self) -> list:
        out = []
        while self.ends_used < len(self.s.ends):
            idx, at = self.s.ends[self.ends_used]
            self.ends_used += 1
            toks, self.cursor = self.s.final[self.cursor:idx], max(self.cursor, idx)
            seg = self._segment(toks, "end", at)
            if seg:
                out.append(seg)
        # you've stopped and only other people are talking: don't wait for them to finish
        if self.filter and self.owner:
            pend = _words(self.s.final[self.cursor:])
            mine = [i for i, t in enumerate(pend) if self._is_owner(t)]
            if mine:
                k = mine[-1] + 1
                after = pend[k:] + _words(self.s.nonfinal)
                last_mine = pend[mine[-1]].get("end_ms") or 0
                latest = max([t.get("end_ms") or 0 for t in after] or [0])
                if after and all(not self._is_owner(t) for t in after) and latest - last_mine >= self.others_end_ms:
                    cut = self.s.final.index(pend[k - 1], self.cursor) + 1
                    toks, self.cursor = self.s.final[self.cursor:cut], cut
                    seg = self._segment(toks, "others", time.perf_counter())
                    if seg:
                        out.append(seg)
        return out

    def _segment(self, toks: list, reason: str, at: float) -> Segment | None:
        from stt.soniox import text_of
        words = _words(toks)
        if not words:
            return None
        labels = sorted({t.get("speaker") for t in words if t.get("speaker") is not None})
        if self.filter and labels and not self.owner:
            self.owner = {words[0].get("speaker")}           # the first voice after "Hey Notch"
        mine = [t for t in words if self._is_owner(t)]
        others = [t for t in words if not self._is_owner(t)]
        ambiguous = False
        if not mine:                                         # only other labels: maybe him, relabelled
            mine, others, ambiguous = words, [], True
        return Segment(text=text_of(mine), tokens=mine, t0=int(mine[0].get("start_ms") or 0),
                       t1=int(mine[-1].get("end_ms") or 0), reason=reason, ready_at=at,
                       dropped=text_of(others) if others else "", ambiguous=ambiguous, labels=labels)

    def adopt(self, seg: Segment):
        """Voice ID says an "ambiguous" sentence was you: its labels are you too from now on."""
        self.owner |= {t.get("speaker") for t in seg.tokens if t.get("speaker") is not None}

    def talking_after(self, ms: int) -> bool:
        """Has the owner started saying something new after `ms` (final or still being guessed)?"""
        for t in _words(self.s.final[self.cursor:]) + _words(self.s.nonfinal):
            if (t.get("start_ms") or 0) > ms and self._is_owner(t):
                return True
        return False

    def pending(self) -> bool:
        """Words of yours heard but the sentence not over yet."""
        return any(self._is_owner(t) for t in _words(self.s.final[self.cursor:]) + _words(self.s.nonfinal))
