"""
Turns your recorded wake-word clips into 1-second clips ready to upload to Edge Impulse.

    python server/wakeword_export.py

Reads   data/wakeword/positive/*.wav   ("Hey Notch", from mode w)
        data/wakeword/negative/*.wav   (background / other talk, from mode n)
        data/wakeword/review/*.wav     (false wakes saved automatically, not reviewed yet: counted as noise too;
                                        review/removed/ is left out)
Writes  data/wakeword/edge_impulse/hey_notch.0001.s0.wav ...   and   noise.0001.wav ...

Each "Hey Notch" clip is cut or padded to exactly 1 s, and saved 3 times at slightly different
positions and volumes (so the model doesn't only learn one timing). The padding uses real room sound
from your background clips, not silence. Background clips are cut into 1 s pieces.
In Edge Impulse: Data acquisition -> Upload data -> select all files in edge_impulse/ ->
"Infer from filename" for the label, automatic train/test split.
"""

import array
import glob
import os
import random
import sys
import wave

sys.path.insert(0, os.path.dirname(__file__))
import config  # noqa: E402  (moves into data/)

RATE = 16000
SEC = RATE                     # samples in one clip
COPIES = 3                     # versions of each "Hey Notch" clip
ROOT = "wakeword"
OUT = os.path.join(ROOT, "edge_impulse")


def read(path) -> array.array:
    with wave.open(path) as w:
        if w.getframerate() != RATE or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError(f"{path}: needs 16 kHz mono 16-bit")
        return array.array("h", w.readframes(w.getnframes()))


def write(path, a: array.array):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(a.tobytes())


def loudest_second(a: array.array) -> int:
    """Start of the 1 s window with the most energy (for clips longer than 1 s)."""
    step, best, best_at = 400, -1.0, 0
    for start in range(0, len(a) - SEC + 1, step):
        e = sum(x * x for x in a[start:start + SEC:4])
        if e > best:
            best, best_at = e, start
    return best_at


def scaled(a, gain: float) -> array.array:
    return array.array("h", (max(-32768, min(32767, int(x * gain))) for x in a))


def main():
    pos = sorted(glob.glob(os.path.join(ROOT, "positive", "*.wav")))
    neg = sorted(glob.glob(os.path.join(ROOT, "negative", "*.wav")))
    review = sorted(glob.glob(os.path.join(ROOT, "review", "*.wav")))      # top level only: not review/removed/
    if not pos:
        sys.exit("No clips in data/wakeword/positive - record them with mode w first.")
    if not neg and not review:
        sys.exit("No clips in data/wakeword/negative - record ~10 min with mode n first "
                 "(talk normally, say near-misses like 'hey', 'notch', 'not much', 'watch').")
    os.makedirs(OUT, exist_ok=True)
    for f in glob.glob(os.path.join(OUT, "*.wav")):
        os.remove(f)
    random.seed(7)

    # background: cut into 1 s pieces (these are also used to pad the wake clips)
    bg = []
    for p in neg:
        a = read(p)
        for i in range(0, len(a) - SEC + 1, SEC):
            bg.append(a[i:i + SEC])
    from_review = 0
    for p in review:                                    # false wakes (up to 2 s): what fooled the chip, as noise
        a = read(p)
        if 0 < len(a) < SEC and len(a) >= SEC * 0.3:
            a = a + array.array("h", [0] * (SEC - len(a)))
        for i in range(0, len(a) - SEC + 1, SEC):
            bg.append(a[i:i + SEC])
            from_review += 1
    quiet = sorted(bg, key=lambda b: sum(x * x for x in b[::8]))[:max(5, len(bg) // 3)]  # calmest third
    for i, b in enumerate(bg, 1):
        write(os.path.join(OUT, f"noise.{i:04d}.wav"), b)

    n_pos = 0
    for i, p in enumerate(pos, 1):
        a = read(p)
        if len(a) > SEC:
            a = a[loudest_second(a):][:SEC]
        for c in range(COPIES):
            pad = SEC - len(a)
            lead = random.randint(0, pad) if pad else 0       # where the word sits in the second
            room = random.choice(quiet)
            out = array.array("h", room)                       # room sound underneath
            gain = random.uniform(0.6, 1.4) if c else 1.0      # first copy keeps the original volume
            for j, x in enumerate(scaled(a, gain)):
                out[lead + j] = x
            write(os.path.join(OUT, f"hey_notch.{i:04d}.s{c}.wav"), out)
            n_pos += 1

    secs = len(bg)
    print(f"Wrote {n_pos} 'hey_notch' clips and {len(bg)} 'noise' clips ({secs // 60} min) to data/{OUT}/"
          + (f" ({from_review} noise clips from {len(review)} false wakes still in review)" if review else ""))
    if secs < 300:
        print("Tip: record more background (mode n) - 10+ minutes cuts false wake-ups a lot.")


if __name__ == "__main__":
    main()
