"""
Voice activity detection for hands-free mode: finds where you start and stop talking.

Uses the Silero VAD model (small, runs on CPU in ~1 ms per 32 ms of audio) through onnxruntime.
The model file is downloaded once into data/models/. If that's not possible, a simple
loudness-based detector is used instead (works, but is fooled more easily by noise).
"""

import array
import math
import os
from collections import deque

SAMPLE_RATE = 16000
FRAME = 512                      # samples per check (32 ms) - what Silero expects at 16 kHz
MODEL_URL = "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx"
MODEL_PATH = os.path.join("models", "silero_vad.onnx")


class SileroVAD:
    def __init__(self):
        import numpy as np
        import onnxruntime as ort

        if not os.path.exists(MODEL_PATH):
            import httpx
            os.makedirs("models", exist_ok=True)
            print("vad: downloading Silero model (~2 MB)...")
            r = httpx.get(MODEL_URL, follow_redirects=True, timeout=60)
            r.raise_for_status()
            with open(MODEL_PATH, "wb") as f:
                f.write(r.content)
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = opts.intra_op_num_threads = 1
        self.np = np
        self.session = ort.InferenceSession(MODEL_PATH, sess_options=opts, providers=["CPUExecutionProvider"])
        self.reset()

    def reset(self):
        np = self.np
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros((1, 64), dtype=np.float32)

    def prob(self, frame: bytes) -> float:
        np = self.np
        x = np.frombuffer(frame, dtype=np.int16).astype(np.float32)[None, :] / 32768.0
        x = np.concatenate([self.context, x], axis=1)
        out, self.state = self.session.run(None, {"input": x, "state": self.state,
                                                  "sr": np.array(SAMPLE_RATE, dtype=np.int64)})
        self.context = x[:, -64:]
        return float(out[0][0])


class EnergyVAD:
    """Fallback: 'speech' = clearly louder than the room's background level.
    The background level is learned from the quietest moments only (it drops fast, rises very slowly),
    so loud speech at the start - like "Hey Notch" sent along with the question - can't fool it into
    thinking the room is loud and then cutting you off mid-sentence."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.noise = None

    def prob(self, frame: bytes) -> float:
        a = array.array("h", frame)
        rms = math.sqrt(sum(v * v for v in a) / len(a)) if a else 0.0
        if rms < 2.0:
            # digital silence: the device sends zeros while Notch talks. Don't learn the "room level"
            # from that, or normal room noise afterwards would look like someone talking.
            return 0.0
        if self.noise is None:
            self.noise = min(max(rms, 80.0), 500.0)      # never start from a loud frame
        if rms < self.noise:
            self.noise = 0.8 * self.noise + 0.2 * rms    # quieter: follow it down quickly
        else:
            self.noise = 0.99 * self.noise + 0.01 * rms    # louder: creep up (a fan that starts is learned in ~3 s)
        floor = max(self.noise, 120.0)
        # 0 at 1.5x the room level, 0.5 at 2.5x, 1 at 3.5x: soft edges let quieter syllables
        # inside a sentence keep it going (Turns needs 0.5 to start but only 0.35 to continue)
        return min(1.0, max(0.0, (rms / floor - 1.5) / 2.0))


def make_vad():
    try:
        vad = SileroVAD()
        print("vad: Silero ready")
        return vad
    except Exception as e:
        print(f"vad: Silero unavailable ({e}); using the simple loudness detector")
        return EnergyVAD()


class Turns:
    """Turns a continuous mic stream into separate utterances (one per thing you say)."""

    def __init__(self, vad, end_ms: int = 600, start_prob: float = 0.5, end_prob: float = 0.35,
                 min_speech_ms: int = 250, max_seconds: float = 30):
        self.vad = vad
        # Silero can give low scores to quiet or far-away (echoey) speech and end your turn mid-sentence.
        # A loudness check runs alongside it and keeps the turn going while you're clearly still talking.
        self.energy = EnergyVAD() if not isinstance(vad, EnergyVAD) else None
        frame_ms = FRAME * 1000 / SAMPLE_RATE
        self.end_frames = max(1, int(end_ms / frame_ms))
        self.min_frames = max(1, int(min_speech_ms / frame_ms))
        self.max_frames = int(max_seconds * 1000 / frame_ms)
        self.novoice_frames = int(1500 / frame_ms)
        self.start_prob, self.end_prob = start_prob, end_prob
        self.buf = b""
        self.pre = deque(maxlen=19)          # ~600 ms kept from before speech starts (soft first syllables)
        self.reset()

    def reset(self):
        """Forget anything half-heard (e.g. while Notch itself was talking)."""
        self.vad.reset()
        if self.energy:
            self.energy.reset()
        self.buf, self.clip, self.voiced, self.quiet, self.hot = b"", [], 0, 0, 0
        self.novoice, self.best = 0, 0.0
        self.draft = None
        self.pre.clear()

    def set_end_ms(self, end_ms: int):
        """How much silence ends a sentence (live speech-to-text decides itself, this is then only a safety net)."""
        self.end_frames = max(1, int(end_ms / (FRAME * 1000 / SAMPLE_RATE)))

    def cut(self, keep_frames: int) -> bytes | None:
        """End the current sentence now, keeping only its first keep_frames (voice ID: the rest isn't you).
        Returns the kept audio, or None if less than a second is left."""
        clip = self.clip[:max(0, keep_frames)]
        self.clip, self.voiced, self.quiet, self.hot, self.novoice = [], 0, 0, 0, 0
        self.draft = None
        self.pre.clear()
        return b"".join(clip) if len(clip) * FRAME / SAMPLE_RATE >= 1.0 else None

    @property
    def in_speech(self) -> bool:
        return bool(self.clip)

    def feed(self, pcm: bytes) -> list:
        """Returns a list of finished utterances (raw PCM) - usually empty."""
        self.buf += pcm
        done = []
        step = FRAME * 2
        while len(self.buf) >= step:
            frame, self.buf = self.buf[:step], self.buf[step:]
            ps = self.vad.prob(frame)                        # the voice model's opinion
            p = ps
            if self.energy is not None:
                pe = self.energy.prob(frame)
                if self.clip:
                    # inside a sentence, loudness can keep it going (quiet / echoey syllables)...
                    p = max(ps, 0.8 * pe)
                    # ...but not forever: 1.5 s with loudness and no voice at all = it's just noise
                    self.novoice = self.novoice + 1 if ps < 0.2 else 0
                    if self.novoice >= self.novoice_frames:
                        p = 0.0
            if not self.clip:
                # only the voice model can START a sentence (a fan or a door can't)
                self.hot = self.hot + 1 if ps >= self.start_prob else 0
                self.pre.append(frame)
                if self.hot >= 2:                                 # 2 frames in a row: someone's talking
                    self.clip = list(self.pre)
                    self.voiced, self.quiet, self.novoice, self.best = self.hot, 0, 0, ps
                continue
            self.clip.append(frame)
            self.best = max(self.best, ps)
            if p >= self.end_prob:
                self.voiced += 1
                self.quiet = 0
            else:
                self.quiet += 1
                if self.quiet == 5 and self.voiced >= self.min_frames:
                    # if you don't speak again, exactly this becomes the finished sentence: clean it now
                    self.draft = b"".join(self.clip)
            if self.quiet >= self.end_frames or len(self.clip) >= self.max_frames:
                if self.voiced >= self.min_frames and (self.energy is None or self.best >= 0.6):
                    keep = len(self.clip) - self.quiet + 5      # drop most of the trailing silence
                    done.append(b"".join(self.clip[:keep]))
                self.clip, self.voiced, self.quiet, self.hot, self.novoice = [], 0, 0, 0, 0
                self.pre.clear()
        return done
