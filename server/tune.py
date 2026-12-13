"""
Tune the mic clean-up without re-recording.

  python server/tune.py                       # clean data/debug/raw_utterance.wav with default settings and play it
  python server/tune.py --hpf 200             # cut more rumble
  python server/tune.py --hpf 150 --lpf 6000  # also cut hiss
  python server/tune.py --gate 0.05           # silence the gaps between words
  python server/tune.py --raw                 # play the untouched recording for comparison
  python server/tune.py --file some.wav       # use another recording

Writes data/debug/tuned.wav. When you like a setting, put the same numbers in .env:
  HPF_HZ=150
  LPF_HZ=6000
  GATE=0.05
"""

import argparse
import subprocess
import sys
import time
import wave

import config  # moves file output into data/
from audio_dsp import process

p = argparse.ArgumentParser()
p.add_argument("--file", default="debug/raw_utterance.wav")
p.add_argument("--hpf", type=float, default=120)
p.add_argument("--lpf", type=float, default=0)
p.add_argument("--gate", type=float, default=0)
p.add_argument("--peak", type=float, default=0.8)
p.add_argument("--maxgain", type=float, default=40)
p.add_argument("--raw", action="store_true", help="play the input as-is")
p.add_argument("--noplay", action="store_true")
a = p.parse_args()

if a.file != "debug/raw_utterance.wav":
    a.file = config.user_path(a.file)
with wave.open(a.file) as w:
    fs = w.getframerate()
    pcm = w.readframes(w.getnframes())

if a.raw:
    out_file = a.file
else:
    t = time.perf_counter()
    out = process(pcm, fs, a.hpf, a.lpf, a.gate, a.peak, a.maxgain)
    print(f"processed {len(pcm) / 2 / fs:.1f}s of audio in {(time.perf_counter() - t) * 1000:.0f} ms")
    out_file = "debug/tuned.wav"
    with wave.open(out_file, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(fs)
        w.writeframes(out)
    print(f"saved {out_file}  (hpf={a.hpf} lpf={a.lpf} gate={a.gate})")

if not a.noplay:
    if sys.platform == "win32":
        import winsound
        winsound.PlaySound(out_file, winsound.SND_FILENAME)
    else:
        subprocess.run(["afplay" if sys.platform == "darwin" else "aplay", out_file])
