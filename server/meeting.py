"""
Meeting transcription with speaker labels, using whichever provider is set in .env (MEETING_PROVIDER).

    python server/meeting.py data/meetings/meeting_20261210_190000.wav
    python server/meeting.py call.mp3 --speakers 3 --provider fish        # try another service
    python server/meeting.py call.mp3 --mode codemix --clean               # clean the audio first

Writes next to the audio:
    <name>.<provider>.txt    readable: [00:03] Speaker 1: ...
    <name>.<provider>.json   provider's raw output
"""

import argparse
import json
import os
import time
import wave

import config
import stt
from audio_dsp import pcm_to_wav, process


def _fmt(t: float) -> str:
    return f"{int(t // 60):02d}:{int(t % 60):02d}"


def clean(path: str, hpf_hz: float = None) -> str:
    """High-pass + level the recording (WAV only). Returns the cleaned file's path."""
    with wave.open(path) as w:
        fs, pcm = w.getframerate(), w.readframes(w.getnframes())
    out = process(pcm, fs, config.MEETING_HPF_HZ if hpf_hz is None else hpf_hz, config.LPF_HZ, 0)
    clean_path = path[:-4] + "_clean.wav"
    with open(clean_path, "wb") as f:
        f.write(pcm_to_wav(out, fs))
    return clean_path


def transcribe(path: str, provider: str = None, speakers: int = None, mode: str = None,
               language: str = None) -> str:
    """Run a meeting through a provider and save .txt + .json. Returns the .txt path."""
    engine = stt.get(provider or config.MEETING_PROVIDER)
    t0 = time.time()
    result = engine.transcribe_meeting(
        path,
        speakers or config.MEETING_SPEAKERS,
        mode or config.MEETING_MODE,
        language or config.LANGUAGE,
    )
    base = os.path.splitext(path)[0].removesuffix("_clean") + f".{engine.name}"

    with open(base + ".json", "w", encoding="utf-8") as f:
        json.dump(result.raw, f, ensure_ascii=False, indent=2)

    if result.turns:
        lines = [f"[{_fmt(t.start)}] Speaker {t.speaker + 1}: {t.text}" for t in result.turns]
    else:
        lines = [result.text]
    with open(base + ".txt", "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    print(f"{engine.name}: transcribed {os.path.basename(path)} in {time.time() - t0:.0f}s -> {base}.txt")
    return base + ".txt"


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("file")
    p.add_argument("--provider", help=f"one of: {', '.join(stt.PROVIDERS)} (default from .env)")
    p.add_argument("--speakers", type=int)
    p.add_argument("--mode", help="transcribe | codemix | translit | translate")
    p.add_argument("--language", help="hi-IN, en-IN, or unknown")
    p.add_argument("--clean", action="store_true", help="clean the audio first (WAV files only)")
    a = p.parse_args()
    a.file = config.user_path(a.file)
    src = clean(a.file) if a.clean else a.file
    txt = transcribe(src, a.provider, a.speakers, a.mode, a.language)
    print()
    print(open(txt, encoding="utf-8").read())
