"""Inworld TTS. inworld-tts-2-flash is the fastest; inworld-tts-2 sounds richer."""

import base64
import io
import json
import wave

import httpx

import config
from audio_dsp import resample
from tts.base import TTSProvider

URL = "https://api.inworld.ai/tts/v1/voice"


def _to_pcm(audio: bytes, sample_rate: int) -> bytes:
    """LINEAR16 may come back with a WAV header; strip it so we always return raw PCM."""
    if audio[:4] == b"RIFF":
        with wave.open(io.BytesIO(audio)) as w:
            if w.getnchannels() != 1 or w.getsampwidth() != 2:
                raise RuntimeError(f"Inworld returned {w.getnchannels()} ch, {8 * w.getsampwidth()}-bit; "
                                   "expected mono 16-bit")
            pcm = w.readframes(w.getnframes())
            # if the model's native rate is lower than asked, bring it to the rate the device plays
            return resample(pcm, w.getframerate(), sample_rate)
    return audio


class InworldTTS(TTSProvider):
    name = "inworld"
    supports_context = True     # earlier sentences of the same reply keep the intonation flowing
    max_chars = 4000   # streaming limit (non-streaming is 2000)

    def __init__(self):
        if not config.INWORLD_API_KEY:
            raise RuntimeError("INWORLD_API_KEY is missing in .env")
        # the Portal gives an already-Base64 credential: use it as-is
        self.headers = {"Authorization": f"Basic {config.INWORLD_API_KEY}", "Content-Type": "application/json"}
        self.http = httpx.AsyncClient(timeout=30, limits=httpx.Limits(keepalive_expiry=300))

    async def warm(self):
        """Open the connection while he's still talking, so the first word doesn't wait for the handshake."""
        try:
            await self.http.head("https://api.inworld.ai/", timeout=3)
        except Exception:
            pass

    def _body(self, text: str, sample_rate: int, voice: str | None = None, context: list | None = None) -> dict:
        import activity
        activity.tts_chars("inworld", config.INWORLD_MODEL, text[:2000])
        body = {
            "text": text[:2000],
            "voiceId": voice or config.INWORLD_VOICE,
            "modelId": config.INWORLD_MODEL,
            "audioConfig": {"audioEncoding": "LINEAR16", "sampleRateHertz": sample_rate,
                            "speakingRate": config.TTS_SPEED},
        }
        if config.INWORLD_MODEL == "inworld-tts-2":
            body["deliveryMode"] = config.TTS_DELIVERY            # STABLE | BALANCED | CREATIVE
        else:
            body["temperature"] = config.TTS_TEMPERATURE          # flash: higher = more varied, livelier
        if context:
            ctx, total = [], 0
            for t in reversed(context[-5:]):                      # up to 5 earlier sentences, 2000 chars
                if total + len(t) > 1900:
                    break
                ctx.insert(0, {"text": t})
                total += len(t)
            body["synthesisContext"] = {"previousRequests": ctx}
        return body

    async def synthesize(self, text: str, sample_rate: int, voice: str | None = None,
                         context: list | None = None) -> bytes:
        r = await self.http.post(URL, headers=self.headers, json=self._body(text, sample_rate, voice, context))
        if r.status_code == 400 and context:                  # model doesn't take context: just retry without
            r = await self.http.post(URL, headers=self.headers, json=self._body(text, sample_rate, voice))
        if r.status_code >= 400:
            raise RuntimeError(f"Inworld TTS {r.status_code}: {r.text[:300]}")
        return _to_pcm(base64.b64decode(r.json()["audioContent"]), sample_rate)

    async def stream(self, text: str, sample_rate: int):
        """Streaming endpoint: audio starts arriving after the first words are ready.
        Each line is one JSON object; with LINEAR16 every chunk carries its own WAV header."""
        async with self.http.stream("POST", URL + ":stream", headers=self.headers,
                                    json=self._body(text, sample_rate)) as r:
            if r.status_code >= 400:
                body = await r.aread()
                raise RuntimeError(f"Inworld TTS {r.status_code}: {body[:300]!r}")
            async for line in r.aiter_lines():
                if not line.strip():
                    continue
                msg = json.loads(line)
                if "error" in msg:
                    raise RuntimeError(f"Inworld TTS stream error: {msg['error']}")
                audio = (msg.get("result") or {}).get("audioContent")
                if audio:
                    yield _to_pcm(base64.b64decode(audio), sample_rate)
