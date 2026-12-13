"""
What every speech-to-text provider must provide. To add a new service:
  1. copy stt/fish.py to stt/<name>.py and fill in the two methods
  2. add it to PROVIDERS in stt/__init__.py
  3. set STT_PROVIDER=<name> (and/or MEETING_PROVIDER=<name>) in .env
Nothing else in the code base needs to change.
"""

from dataclasses import dataclass, field


@dataclass
class Turn:
    speaker: int          # 0, 1, 2 ...
    start: float          # seconds
    end: float
    text: str


@dataclass
class Transcript:
    text: str                                  # whole transcript as one string
    turns: list[Turn] = field(default_factory=list)   # speaker-labelled pieces (may be empty)
    provider: str = ""
    raw: dict = field(default_factory=dict)    # the provider's original response, for debugging


class STTProvider:
    name = "base"
    max_seconds = 30.0          # longest clip transcribe() accepts
    modes = ("transcribe",)     # output styles this provider supports

    async def transcribe(self, wav: bytes, mode: str, language: str) -> str:
        """Short voice command: WAV bytes in, text out. Must be fast."""
        raise NotImplementedError

    def transcribe_meeting(self, path: str, speakers: int, mode: str, language: str) -> Transcript:
        """Long recording on disk -> transcript with speaker turns. May take minutes (runs in a thread)."""
        raise NotImplementedError

    def check_mode(self, mode: str) -> str:
        if mode not in self.modes:
            print(f"[{self.name}] mode '{mode}' not supported, using '{self.modes[0]}'")
            return self.modes[0]
        return mode
