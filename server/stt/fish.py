"""
Fish Audio ASR. Cheaper; outputs text as spoken (no codemix / translit / translate modes).
Model goes in the 'model' header. If the name is wrong, Fish silently falls back to its basic model,
so check FISH_STT_MODEL against their pricing page (e.g. transcribe-2-pro, transcribe-1-pro).
"""

import httpx

import config
from stt.base import STTProvider, Transcript, Turn

URL = "https://api.fish.audio/v1/asr"


def _lang(language: str) -> str | None:
    # Fish wants ISO 639-1 ("hi"), we store "hi-IN"; "unknown" = let it detect
    if not language or language == "unknown":
        return None
    return language.split("-")[0]


def _speaker(s) -> int:
    # Fish labels speakers as "speaker:0"
    try:
        return int(str(s).split(":")[-1])
    except ValueError:
        return 0


class FishSTT(STTProvider):
    name = "fish"
    max_seconds = 30.0
    modes = ("transcribe",)

    def __init__(self):
        if not config.FISH_API_KEY:
            raise RuntimeError("FISH_API_KEY is missing in .env")
        self.headers = {"Authorization": f"Bearer {config.FISH_API_KEY}", "model": config.FISH_STT_MODEL}
        self.http = httpx.AsyncClient(timeout=30)

    def _form(self, language: str, **extra) -> dict:
        data = {"tag_audio_events": "false", **extra}
        lang = _lang(language)
        if lang:
            data["language"] = lang
        return data

    async def transcribe(self, wav: bytes, mode: str, language: str) -> str:
        self.check_mode(mode)
        r = await self.http.post(URL, headers=self.headers,
                                 files={"audio": ("audio.wav", wav, "audio/wav")},
                                 data=self._form(language, diarize="false"))
        r.raise_for_status()
        return r.json().get("text", "").strip()

    def transcribe_meeting(self, path: str, speakers: int, mode: str, language: str) -> Transcript:
        self.check_mode(mode)
        with open(path, "rb") as f:
            r = httpx.post(URL, headers=self.headers, timeout=1800,
                           files={"audio": (path.rsplit("/", 1)[-1], f, "audio/wav")},
                           data=self._form(language, ignore_timestamps="false", diarize="true",
                                           num_speakers=str(speakers)))
        r.raise_for_status()
        data = r.json()
        turns = [Turn(_speaker(t.get("speaker")), float(t.get("start", 0)), float(t.get("end", 0)),
                      str(t.get("text", "")).strip()) for t in data.get("speaker_turns") or []]
        text = " ".join(t.text for t in turns) if turns else data.get("text", "")
        return Transcript(text=text, turns=turns, provider=self.name, raw=data)
