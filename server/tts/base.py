"""
What every text-to-speech provider must provide. To add a new service:
  1. copy tts/inworld.py to tts/<name>.py and fill in synthesize()
  2. add it to PROVIDERS in tts/__init__.py
  3. set TTS_PROVIDER=<name> in .env
"""


class TTSProvider:
    name = "base"
    max_chars = 2000

    async def synthesize(self, text: str, sample_rate: int) -> bytes:
        """Text in -> raw 16-bit mono PCM at sample_rate out (no WAV header)."""
        raise NotImplementedError

    async def stream(self, text: str, sample_rate: int):
        """Yield raw PCM chunks as soon as they're ready. Providers that can stream override this;
        the default just yields the whole clip at once."""
        yield await self.synthesize(text, sample_rate)
