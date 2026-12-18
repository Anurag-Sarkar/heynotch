"""Fish Audio TTS (fish.audio). Very natural voices, a big community voice library, voice cloning.
Notch's voice: TTS_PROVIDER=fish (the default; none = Notch doesn't speak). Pick the voice in the apps or on the
admin page's Voice page.
FISH_API_KEY      from fish.audio -> API keys (the same key also works for Fish speech-to-text)
FISH_TTS_MODEL    s2.1-pro-free (free, fair use) | s3-pro | s2.1-pro | drama-3 (paid: need API credit)
FISH_VOICE        a voice id: open a voice on fish.audio, the id is the long code in its web address
"""

import re

import httpx

import config
from audio_dsp import resample
from tts.base import TTSProvider

URL = "https://api.fish.audio/v1/tts"
RATES = (8000, 16000, 24000, 32000, 44100)      # PCM sample rates Fish can send


class FishTTS(TTSProvider):
    name = "fish"
    max_chars = 2000
    @property
    def prebuffer_ms(self) -> int:              # smooth playback (Fish can stream unevenly); set on the website
        return int(getattr(config, "FISH_PREBUFFER_MS", 400))

    def __init__(self):
        if not config.FISH_API_KEY:
            raise RuntimeError("FISH_API_KEY is missing in .env (get one at fish.audio -> API keys)")
        self.http = httpx.AsyncClient(timeout=30, limits=httpx.Limits(keepalive_expiry=300))

    @staticmethod
    def model() -> str:
        return (config.FISH_MODEL_CUSTOM or "").strip() or config.FISH_TTS_MODEL

    @staticmethod
    def voice_id(v: str | None) -> str:
        """Accepts the ID or the whole link (https://fish.audio/m/<id>/...): keeps just the 32-character ID."""
        v = (v or "").strip()
        m = re.search(r"[0-9a-fA-F]{32}", v)
        return m.group(0).lower() if m else v

    def _req(self, text: str, rate: int, voice: str | None):
        headers = {"Authorization": f"Bearer {config.FISH_API_KEY}", "Content-Type": "application/json",
                   "model": self.model()}
        if self.model() == "s1":                     # the old model wants (happy), not [happy]
            text = re.sub(r"\[([^\]]{1,30})\]", r"(\1)", text)
        import activity
        activity.tts_chars("fish", self.model(), text[:self.max_chars])
        body = {"text": text[:self.max_chars], "format": "pcm", "sample_rate": rate,
                "latency": config.FISH_LATENCY, "normalize": True,
                "prosody": {"speed": max(0.5, min(2.0, config.TTS_SPEED)), "volume": 0}}
        vid = self.voice_id(voice or config.FISH_VOICE)
        if vid:
            body["reference_id"] = vid
        return headers, body

    @staticmethod
    def _rate(sample_rate: int) -> int:
        return sample_rate if sample_rate in RATES else 24000

    async def warm(self):
        try:
            await self.http.head("https://api.fish.audio/", timeout=3)
        except Exception:
            pass

    async def synthesize(self, text: str, sample_rate: int, voice: str | None = None, **_) -> bytes:
        rate = self._rate(sample_rate)
        headers, body = self._req(text, rate, voice)
        r = await self.http.post(URL, headers=headers, json=body)
        if r.status_code == 400 and body.get("latency") == "low":      # this model doesn't do "low": try again
            body["latency"] = "balanced"
            r = await self.http.post(URL, headers=headers, json=body)
        if r.status_code >= 400:
            raise RuntimeError(f"Fish TTS {r.status_code}: {r.text[:300]}")
        pcm = r.content[:len(r.content) // 2 * 2]
        return pcm if rate == sample_rate else resample(pcm, rate, sample_rate)

    async def stream_body(self, headers, body, rate, sample_rate):
        async with self.http.stream("POST", URL, headers=headers, json=body) as r:
            if r.status_code >= 400:
                raise RuntimeError(f"Fish TTS {r.status_code}: {(await r.aread())[:300]!r}")
            left = b""
            async for chunk in r.aiter_bytes():
                chunk = left + chunk
                cut = len(chunk) // 2 * 2
                left = chunk[cut:]
                if cut:
                    pcm = chunk[:cut]
                    yield pcm if rate == sample_rate else resample(pcm, rate, sample_rate)

    async def stream(self, text: str, sample_rate: int):
        """Raw 16-bit PCM arrives as it's generated; hand it on in whole samples."""
        rate = self._rate(sample_rate)
        headers, body = self._req(text, rate, None)
        async with self.http.stream("POST", URL, headers=headers, json=body) as r:
            if r.status_code == 400 and body.get("latency") == "low":
                await r.aread()
                body["latency"] = "balanced"
                async for c in self.stream_body(headers, body, rate, sample_rate):
                    yield c
                return
            if r.status_code >= 400:
                raise RuntimeError(f"Fish TTS {r.status_code}: {(await r.aread())[:300]!r}")
            left = b""
            async for chunk in r.aiter_bytes():
                chunk = left + chunk
                cut = len(chunk) // 2 * 2
                left = chunk[cut:]
                if cut:
                    pcm = chunk[:cut]
                    yield pcm if rate == sample_rate else resample(pcm, rate, sample_rate)
