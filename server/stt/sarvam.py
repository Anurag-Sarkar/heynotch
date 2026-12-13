"""Sarvam AI (saaras). Best for Hindi / Hinglish. Commands: REST (<=30 s). Meetings: batch job with diarization."""

import glob
import json
import os
import tempfile

import httpx

import config
from stt.base import STTProvider, Transcript, Turn


class SarvamSTT(STTProvider):
    name = "sarvam"
    max_seconds = 30.0
    modes = ("transcribe", "codemix", "translit", "translate", "verbatim")

    def __init__(self):
        if not config.SARVAM_API_KEY:
            raise RuntimeError("SARVAM_API_KEY is missing in .env")
        self.http = httpx.AsyncClient(timeout=30, limits=httpx.Limits(keepalive_expiry=300))

    async def warm(self):
        try:
            await self.http.head("https://api.sarvam.ai/", timeout=3)
        except Exception:
            pass

    async def transcribe(self, wav: bytes, mode: str, language: str) -> str:
        data = {"model": config.SARVAM_MODEL, "mode": self.check_mode(mode)}
        if language and language != "unknown":
            data["language_code"] = language
        r = await self.http.post(
            "https://api.sarvam.ai/speech-to-text",
            headers={"api-subscription-key": config.SARVAM_API_KEY},
            files={"file": ("audio.wav", wav, "audio/wav")},
            data=data,
        )
        r.raise_for_status()
        return r.json().get("transcript", "").strip()

    def transcribe_meeting(self, path: str, speakers: int, mode: str, language: str) -> Transcript:
        from sarvamai import SarvamAI  # only needed for meetings

        client = SarvamAI(api_subscription_key=config.SARVAM_API_KEY)
        job = client.speech_to_text_job.create_job(
            model=config.SARVAM_MODEL,
            mode=self.check_mode(mode),
            language_code=language,
            with_diarization=True,
            num_speakers=speakers,
        )
        job.upload_files(file_paths=[path])
        job.start()
        job.wait_until_complete(poll_interval=5, timeout=1800)

        results = job.get_file_results()
        for f in results.get("failed", []):
            raise RuntimeError(f"Sarvam failed on {f.get('file_name')}: {f.get('error_message')}")

        with tempfile.TemporaryDirectory() as out_dir:
            job.download_outputs(output_dir=out_dir)
            outputs = glob.glob(os.path.join(out_dir, "**", "*.json"), recursive=True)
            if not outputs:
                raise RuntimeError("Sarvam returned no output file")
            with open(outputs[0], encoding="utf-8") as f:
                data = json.load(f)

        entries = (data.get("diarized_transcript") or {}).get("entries") or []
        turns = [Turn(int(e.get("speaker_id", 0)), float(e["start_time_seconds"]),
                      float(e["end_time_seconds"]), e["transcript"].strip()) for e in entries]
        return Transcript(text=data.get("transcript", ""), turns=turns, provider=self.name, raw=data)
