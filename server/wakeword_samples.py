"""
Collects your own "Hey Notch" clips through Notch's mic, for training the wake word.

Positive session: say the wake word, pause ~1 second, say it again... The server finds each one
automatically and saves it as its own clip. Stops by itself at WAKE_TARGET clips.
Negative session: just let normal life happen (talking, TV, typing, music). Saved as 3-second chunks.

Clips are saved exactly as the device hears them (the wake word will run on that same audio):
    wakeword/positive/hey_notch_0001.wav ...
    wakeword/negative/neg_0001.wav ...
"""

import array
import glob
import json
import math
import os
import re
import wave
from collections import deque

SAMPLE_RATE = 16000
FRAME = 480                       # 30 ms
PRE_ROLL = 7                      # frames kept before speech starts (~200 ms)
END_SILENCE = 14                  # frames of quiet that end a clip (~420 ms)
MIN_SEC, MAX_SEC = 0.35, 2.5      # anything outside this is not a wake word
NEG_CHUNK_SEC = 3.0
ROOT = "wakeword"


def _save(path, pcm: bytes):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)


REVIEW = os.path.join(ROOT, "review")     # false wakes saved automatically, waiting for him to listen to them
_REVIEW_NAME = re.compile(r"^false_wake_\d{8}_\d{6}(_\d+)?$")
REVIEW_TO = {"noise": os.path.join(ROOT, "negative"), "positive": os.path.join(ROOT, "positive"),
             "remove": os.path.join(REVIEW, "removed")}


def save_false_wake(pcm: bytes, heard: str = "", score=None, seconds: float = 2.0) -> str:
    """Notch woke up but it wasn't him (voice ID said no): the start of that clip, where the wake fired, goes to
    wakeword/review/false_wake_<date>_<time>.wav (as the device heard it) with a .json beside it (what was heard,
    the voice score). He reviews them on the website (Wake tab): sometimes it was him saying "Hey Notch" and not
    following through, which must not become noise. Whatever is still in review is exported as noise."""
    import time
    os.makedirs(REVIEW, exist_ok=True)
    base = time.strftime("false_wake_%Y%m%d_%H%M%S")
    name, n = base, 2
    while os.path.exists(os.path.join(REVIEW, name + ".wav")):
        name, n = f"{base}_{n}", n + 1
    clip = pcm[: int(SAMPLE_RATE * seconds) * 2]
    path = os.path.join(REVIEW, name + ".wav")
    _save(path, clip)
    with open(os.path.join(REVIEW, name + ".json"), "w", encoding="utf-8") as f:
        json.dump({"t": time.time(), "heard": str(heard or "")[:300], "score": None if score is None else round(float(score), 3),
                   "seconds": round(len(clip) / (SAMPLE_RATE * 2), 2)}, f, ensure_ascii=False)
    return path


def review_path(name: str) -> str | None:
    """The review clip with this name (just the name, no folders: nothing else can be reached)."""
    if not isinstance(name, str) or not _REVIEW_NAME.match(name):
        return None
    p = os.path.join(REVIEW, name + ".wav")
    return p if os.path.isfile(p) else None


def review_items() -> list:
    """The clips waiting for review, newest first."""
    out = []
    for p in sorted(glob.glob(os.path.join(REVIEW, "*.wav")), reverse=True):
        name = os.path.basename(p)[:-4]
        if not _REVIEW_NAME.match(name):
            continue
        meta = {}
        try:
            with open(p[:-4] + ".json", encoding="utf-8") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            pass
        out.append({"name": name, "t": meta.get("t") or os.path.getmtime(p), "heard": meta.get("heard", ""),
                    "score": meta.get("score"), "seconds": meta.get("seconds") or round(max(0, os.path.getsize(p) - 44) / (SAMPLE_RATE * 2), 2)})
    return out


def review_move(name: str, to: str) -> str:
    """Sort a review clip: noise -> negative/, positive (it was him saying "Hey Notch") -> positive/,
    remove -> review/removed/ (out of training, never deleted). Returns where it went."""
    src = review_path(name)
    if not src:
        raise FileNotFoundError(name)
    if to not in REVIEW_TO:
        raise ValueError(to)
    d = REVIEW_TO[to]
    os.makedirs(d, exist_ok=True)
    dest, n = os.path.join(d, name + ".wav"), 2
    while os.path.exists(dest):
        dest, n = os.path.join(d, f"{name}_{n}.wav"), n + 1
    os.replace(src, dest)
    side = src[:-4] + ".json"
    if os.path.exists(side):
        os.replace(side, dest[:-4] + ".json")
    return dest


def _rms(frame: bytes) -> float:
    a = array.array("h", frame)
    return math.sqrt(sum(x * x for x in a) / len(a)) if a else 0.0


class SampleCollector:
    def __init__(self, label: str, target: int, phrase: str = "hey_notch"):
        self.label = label                      # "positive" or "negative"
        self.dir = os.path.join(ROOT, label)
        os.makedirs(self.dir, exist_ok=True)
        self.prefix = phrase if label == "positive" else "neg"
        self.target = target
        self.saved_now = 0
        self.buf = b""
        # voice detection state
        self.noise = None
        self.pre = deque(maxlen=PRE_ROLL)
        self.clip: list = []
        self.quiet = 0

    def total(self) -> int:
        return len([f for f in os.listdir(self.dir) if f.endswith(".wav")])

    def _next_path(self) -> str:
        n = self.total() + 1
        while os.path.exists(os.path.join(self.dir, f"{self.prefix}_{n:04d}.wav")):
            n += 1
        return os.path.join(self.dir, f"{self.prefix}_{n:04d}.wav")

    def done(self) -> bool:
        return self.saved_now >= self.target

    def feed(self, pcm: bytes) -> list[str]:
        """Feed device audio. Returns messages for anything that just happened."""
        self.buf += pcm
        msgs = []
        if self.label == "negative":
            size = int(NEG_CHUNK_SEC * SAMPLE_RATE) * 2
            while len(self.buf) >= size and not self.done():
                _save(self._next_path(), self.buf[:size])
                self.buf = self.buf[size:]
                self.saved_now += 1
                msgs.append(f"negative chunk {self.saved_now}/{self.target}")
            return msgs

        step = FRAME * 2
        while len(self.buf) >= step and not self.done():
            frame, self.buf = self.buf[:step], self.buf[step:]
            msg = self._frame(frame)
            if msg:
                msgs.append(msg)
        return msgs

    def _frame(self, frame: bytes) -> str | None:
        level = _rms(frame)
        if self.noise is None:
            self.noise = level
        threshold = max(self.noise * 3.0, 250.0)

        if not self.clip:
            if level > threshold:                 # speech starts
                self.clip = list(self.pre) + [frame]
                self.quiet = 0
            else:
                self.noise = 0.95 * self.noise + 0.05 * level   # learn the room's background
                self.pre.append(frame)
            return None

        self.clip.append(frame)
        self.quiet = self.quiet + 1 if level <= threshold else 0
        if self.quiet < END_SILENCE:
            return None

        # clip ended: keep ~200 ms of the trailing quiet, drop the rest
        pcm = b"".join(self.clip[: len(self.clip) - END_SILENCE + PRE_ROLL])
        self.clip, self.pre = [], deque(maxlen=PRE_ROLL)
        secs = len(pcm) / 2 / SAMPLE_RATE
        speech = secs - 2 * PRE_ROLL * FRAME / SAMPLE_RATE
        if speech < MIN_SEC:
            return f"skipped a {secs:.1f}s sound (too short to be the wake word)"
        if secs > MAX_SEC + 0.4:
            return f"skipped {secs:.1f}s of speech (too long; pause between each one)"
        _save(self._next_path(), pcm)
        self.saved_now += 1
        return f"clip {self.saved_now}/{self.target} saved ({secs:.1f}s)"
