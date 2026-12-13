"""Connected Notch devices: push messages and Notch's voice to them from anywhere in the code."""

import array
import asyncio
import re
import time

import config
import tts
from audio_dsp import SpeakerShaper, pcm_to_wav

clients: set = set()   # open device connections
pending: list = []     # messages waiting for a device to reconnect
AUDIO_CHUNK = 4096     # bytes per WebSocket frame (~128 ms at 16 kHz)
_voice_lock = asyncio.Lock()   # one sentence at a time, so an ack and a reply never overlap
_cache: dict = {}              # short phrases (acks) already turned into audio: played instantly

# ---- what the speaker is doing (hands-free mode must not "hear" Notch's own voice) ----
_gen = 0                       # bumped on interrupt: speech queued before that is dropped
_busy_until = 0.0              # perf_counter time when the device will have finished playing
_play_start = 0.0
_play_secs = 0.0


def busy() -> bool:
    """True while Notch's voice is (probably) still coming out of the speaker."""
    return time.perf_counter() < _busy_until


def interrupt():
    """Stop talking now (you started speaking, or tapped the button)."""
    global _gen, _busy_until
    _gen += 1
    _busy_until = time.perf_counter() + 0.3


class _Stopped(Exception):
    pass


def sentences(text: str) -> list:
    """Split a reply so the first sentence can start playing while the rest is generated."""
    parts = [p.strip() for p in re.split(r"(?<=[.!?\u0964])\s+", text) if p.strip()]
    return parts or [text]


async def prepare(phrases: list):
    """Turn short phrases into audio ahead of time (called at startup for the acks)."""
    for p in phrases:
        if p not in _phrases:
            _phrases.append(p)
    voice = tts.get(config.TTS_PROVIDER)
    if voice is None:
        return
    for p in phrases:
        if p not in _cache:
            try:
                _cache[p] = _shaper().process(await voice.synthesize(p, config.TTS_SAMPLE_RATE))
            except Exception as e:
                print("voice warm-up failed:", repr(e))
                return
    print(f"voice: {len(_cache)} quick phrases ready")


def _shaper() -> SpeakerShaper:
    """Bass cut + volume for one stretch of speech (keeps its filter state between chunks)."""
    return SpeakerShaper(config.TTS_SAMPLE_RATE, config.TTS_HPF_HZ, config.TTS_VOLUME, gain_db=config.TTS_GAIN_DB)


_phrases: list = []


def forget_quick_phrases():
    """Voice or volume changed: remake the ready-made phrases in the background."""
    _cache.clear()
    if _phrases:
        asyncio.create_task(prepare(list(_phrases)))


async def speak(text: str, targets=None):
    """Say text out loud on Notch's speaker (does nothing if TTS_PROVIDER=none).
    The first sentence is streamed so it starts fast; later sentences are generated in parallel
    meanwhile, so there are no gaps between them."""
    targets = list(targets if targets is not None else clients)
    voice = tts.get(config.TTS_PROVIDER)
    if voice is None or not text or not targets:
        return
    gen = _gen
    async with _voice_lock:
        if gen != _gen:                                      # interrupted while waiting: skip
            return None
        if text in _cache:                                   # pre-made: no waiting for the voice service
            await _start(targets)
            await _send(targets, _cache[text])
            await _end(targets)
            return time.perf_counter()
        return await _speak(voice, sentences(text), targets, gen)


class Utterance:
    """Speaks a reply sentence by sentence while it's still being written.
    say() each sentence as soon as it's complete; finish() when the reply is done.
    The first sentence is streamed for the fastest start; later ones start generating the moment
    they arrive, so they're ready by the time the previous one has played."""

    def __init__(self, targets: list, gate=None):
        self.targets = targets
        self.gate = gate               # async () -> None: wait before taking the speaker (e.g. he's mid-sentence)
        self.voice = tts.get(config.TTS_PROVIDER)
        self.queue: asyncio.Queue = asyncio.Queue()
        self.count = 0
        self.said: list = []           # sentences so far (context so later ones keep the same flow)
        self.first = None
        self.tts_ms = None            # how long the voice service took to send the first audio
        self.gen = _gen
        self.shape = _shaper()
        self.runner = asyncio.create_task(self._run()) if self.voice and targets else None

    def say(self, sentence: str):
        sentence = sentence.strip()
        if not self.runner or not sentence:
            return
        if self.count == 0 and config.TTS_STREAM:
            self.queue.put_nowait(("stream", sentence))
        else:
            kw = {"context": list(self.said)} if getattr(self.voice, "supports_context", False) and self.said else {}
            self.queue.put_nowait(("ready", asyncio.create_task(
                self.voice.synthesize(sentence, config.TTS_SAMPLE_RATE, **kw))))
        self.said.append(sentence)
        self.count += 1

    async def finish(self):
        """Wait until everything has been sent. Returns when the first audio went out (or None)."""
        if not self.runner:
            return None
        self.queue.put_nowait(None)
        await self.runner
        return self.first

    async def _run(self):
        item = await self.queue.get()          # take the voice only once there's something to say
        if item is None:
            return
        if self.gate is not None:
            try:
                await self.gate()
            except Exception as e:
                print("voice gate:", repr(e))
        async with _voice_lock:
            t0, spoken, pending = time.perf_counter(), bytearray(), []
            try:
                if self.gen != _gen:
                    raise _Stopped()
                while item is not None:
                    kind, x = item
                    if kind == "ready":
                        pending.append(x)
                    chunks = (_prebuffer(self.voice.stream(x, config.TTS_SAMPLE_RATE),
                                         getattr(self.voice, "prebuffer_ms", 0)) if kind == "stream" else _one(x))
                    async for pcm in chunks:
                        if self.first is None:
                            self.first = time.perf_counter()
                            self.tts_ms = round((self.first - t0) * 1000)
                            await _start(self.targets)
                        pcm = self.shape.process(pcm)
                        await _send(self.targets, pcm, self.gen)
                        spoken += pcm
                    item = await self.queue.get()
            except _Stopped:
                print("voice: interrupted")
            except Exception as e:
                print("voice error:", repr(e))
            finally:
                while not self.queue.empty():           # drop anything left after an error
                    left = self.queue.get_nowait()
                    if left and left[0] == "ready":
                        left[1].cancel()
                if self.first is not None:
                    await _end(self.targets)
                    with open("debug/last_reply.wav", "wb") as f:
                        f.write(pcm_to_wav(bytes(spoken), config.TTS_SAMPLE_RATE))
                    print(f"voice: first audio {round((self.first - t0) * 1000)} ms after the first sentence, "
                          f"{len(spoken) / 2 / config.TTS_SAMPLE_RATE:.1f}s spoken ({self.count} sentences)")


async def _prebuffer(chunks, ms: int):
    """Hold back the first ~ms of streamed audio before playing. A voice service that sometimes sends audio slower
    than it plays (Fish) would otherwise run the speaker dry mid-word and the voice breaks up."""
    if ms <= 0:
        async for c in chunks:
            yield c
        return
    need = int(config.TTS_SAMPLE_RATE * 2 * ms / 1000)
    held = bytearray()
    async for c in chunks:
        if held is not None:
            held += c
            if len(held) >= need:
                yield bytes(held)
                held = None
        else:
            yield c
    if held:
        yield bytes(held)


async def _one(task):
    yield await task


class SentenceSplitter:
    """Collects streamed words and hands out complete sentences."""
    END = re.compile(r"[.!?\u0964](?=\s)|[\u3002\uff01\uff1f]|\n")   # also Japanese / Chinese 。！？

    FIRST = re.compile(r"[,;:\u2014](?=\s)")

    def __init__(self, on_sentence):
        self.buf, self.on_sentence, self.first = "", on_sentence, True

    def feed(self, text: str):
        self.buf += text
        while True:
            m = self.END.search(self.buf)
            if not m and self.first:
                # first words of the reply: start speaking at the first comma (3+ words), don't wait for the full stop
                c = self.FIRST.search(self.buf)
                if c and len(self.buf[:c.end()].split()) >= 3:
                    self.first = False
                    self.on_sentence(self.buf[:c.end()])
                    self.buf = self.buf[c.end():]
                    continue
            if not m:
                # very long sentence with no full stop yet: break at a comma so speech can start
                if len(self.buf) > 160 and "," in self.buf[60:]:
                    cut = self.buf.index(",", 60) + 1
                    self.on_sentence(self.buf[:cut])
                    self.buf = self.buf[cut:]
                    continue
                return
            self.first = False
            self.on_sentence(self.buf[:m.end()])
            self.buf = self.buf[m.end():]

    def flush(self):
        if self.buf.strip():
            self.on_sentence(self.buf)
        self.buf = ""


async def _start(targets):
    global _play_start, _play_secs
    _play_start, _play_secs = time.perf_counter(), 0.0
    for ws in targets:
        await ws.send_json({"type": "audio_start", "sample_rate": config.TTS_SAMPLE_RATE})


async def _send(targets, pcm: bytes, gen: int = None):
    global _play_secs, _busy_until
    if gen is not None and gen != _gen:
        raise _Stopped()
    _play_secs += len(pcm) / 2 / config.TTS_SAMPLE_RATE
    _busy_until = max(_busy_until, _play_start + _play_secs + 0.5)   # + a little for the room to go quiet
    for ws in targets:
        for i in range(0, len(pcm), AUDIO_CHUNK):
            await ws.send_bytes(pcm[i:i + AUDIO_CHUNK])


async def _end(targets):
    for ws in targets:
        try:
            await ws.send_json({"type": "audio_end"})
        except Exception:
            pass


async def _speak(voice, parts: list, targets: list, gen: int):
    t0 = time.perf_counter()
    first = None
    spoken = bytearray()
    shape = _shaper()
    # start generating sentences 2, 3, ... right now, in parallel
    later = [asyncio.create_task(voice.synthesize(p, config.TTS_SAMPLE_RATE)) for p in parts[1:]]
    try:
        head = voice.stream(parts[0], config.TTS_SAMPLE_RATE) if config.TTS_STREAM else _whole(voice, parts[0])
        async for pcm in head:
            if first is None:
                first = time.perf_counter()
                await _start(targets)
            pcm = shape.process(pcm)
            await _send(targets, pcm, gen)
            spoken += pcm
        for task in later:
            pcm = shape.process(await task)
            if first is None:
                first = time.perf_counter()
                await _start(targets)
            await _send(targets, pcm, gen)
            spoken += pcm
    except _Stopped:
        print("voice: interrupted")
    except Exception as e:
        print("voice error:", repr(e))
    finally:
        for task in later:
            task.cancel()
        if first is not None:
            await _end(targets)
            with open("debug/last_reply.wav", "wb") as f:     # what Notch just said, for checking
                f.write(pcm_to_wav(bytes(spoken), config.TTS_SAMPLE_RATE))
            secs = len(spoken) / 2 / config.TTS_SAMPLE_RATE
            print(f"voice: {voice.name} first audio in {round((first - t0) * 1000)} ms, "
                  f"{secs:.1f}s of speech ({len(parts)} sentences) done in {round((time.perf_counter() - t0) * 1000)} ms")
    return first  # perf_counter time when the first audio went out (None if nothing was said)


async def _whole(voice, text):
    yield await voice.synthesize(text, config.TTS_SAMPLE_RATE)


async def notify(text: str, emotion: str = "happy", kind: str = "notify", urgent: bool = False, source: str = ""):
    """Send an unprompted message to Notch (and say it), or keep it until Notch reconnects.
    During quiet hours (alerts.quiet()) only urgent ones are said; the rest are only logged.
    source: where it came from ("printer", "app:kokoon_task", ...): not said if he turned speaking off for it."""
    event = {"type": kind, "text": text, "emotion": emotion}
    import activity
    import alerts
    import notify_rules
    if source and not notify_rules.speaks(source):
        print(f"notch (not said, speaking is off for {source}): {text}")
        activity.log("session", f"not said ({notify_rules.label(source)}: Notch doesn't say these): {activity.short(text, 200)}")
        return
    if alerts.quiet() and not urgent:
        print(f"notch (quiet hours, not said): {text}")
        activity.log("session", f"quiet hours, not said: {activity.short(text, 200)}")
        return
    print(f"notch says [{emotion}]: {text}")
    activity.log("notch", f"(on its own) [{emotion}] {text}")
    if not clients:
        pending.append(event)
        return
    for c in list(clients):
        try:
            await c.send_json(event)
        except Exception:
            clients.discard(c)
    await speak(text)


async def connected(ws):
    clients.add(ws)
    while pending:
        event = pending.pop(0)
        await ws.send_json(event)
        await speak(event["text"], [ws])


def disconnected(ws):
    clients.discard(ws)
