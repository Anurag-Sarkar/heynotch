"""
Audio clean-up for Notch's mic. Pure Python, no extra packages.

process() runs: remove offset -> high-pass -> (optional) low-pass -> (optional) noise gate -> volume boost.
Every knob is an argument, so tune.py and server.py share exactly the same chain.
"""

import array
import math

SAMPLE_RATE = 16000


def _biquad(x, b0, b1, b2, a1, a2):
    y = [0.0] * len(x)
    x1 = x2 = y1 = y2 = 0.0
    for i, xn in enumerate(x):
        yn = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1, y2, y1 = x1, xn, y1, yn
        y[i] = yn
    return y


def _butter_qs(order):
    # Q of each 2nd-order section for a Butterworth filter of this order
    return [1 / (2 * math.cos(math.pi * (2 * k + 1) / (2 * order))) for k in range(order // 2)]


def highpass(x, fs, fc, order=4):
    w = 2 * math.pi * fc / fs
    for q in _butter_qs(order):
        alpha = math.sin(w) / (2 * q)
        c = math.cos(w)
        a0 = 1 + alpha
        x = _biquad(x, (1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0,
                    -2 * c / a0, (1 - alpha) / a0)
    return x


def lowpass(x, fs, fc, order=4):
    w = 2 * math.pi * fc / fs
    for q in _butter_qs(order):
        alpha = math.sin(w) / (2 * q)
        c = math.cos(w)
        a0 = 1 + alpha
        x = _biquad(x, (1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0,
                    -2 * c / a0, (1 - alpha) / a0)
    return x


def process(pcm: bytes, fs: int = SAMPLE_RATE, hpf_hz: float = 120, lpf_hz: float = 0,
            gate: float = 0.0, target_peak: float = 0.8, max_gain: float = 40) -> bytes:
    """
    hpf_hz      cut rumble/thumps below this (80-200). Higher = thinner but clearer. 0 = off.
    lpf_hz      cut hiss above this (e.g. 6000). 0 = off.
    gate        silence anything quieter than this fraction of the loudest part (0-0.2). 0 = off.
    target_peak how loud the loudest part ends up (0-1 of full scale).
    max_gain    never boost more than this many times.
    """
    x = [float(s) for s in array.array("h", pcm)]
    if not x:
        return pcm
    mean = sum(x) / len(x)
    x = [s - mean for s in x]

    if hpf_hz > 0:
        x = highpass(x, fs, hpf_hz)
    if lpf_hz > 0:
        x = lowpass(x, fs, lpf_hz)

    peak = max(abs(s) for s in x) or 1.0

    if gate > 0:
        # simple gate on 20 ms blocks
        blk = fs // 50
        thr = gate * peak
        for i in range(0, len(x), blk):
            seg = x[i:i + blk]
            if max(abs(s) for s in seg) < thr:
                x[i:i + blk] = [0.0] * len(seg)

    gain = min(target_peak * 32767 / peak, max_gain)
    return array.array("h", (max(-32768, min(32767, int(s * gain))) for s in x)).tobytes()


def pcm_to_wav(pcm: bytes, fs: int = SAMPLE_RATE) -> bytes:
    """Wrap raw 16-bit mono PCM in a WAV header."""
    import io
    import wave

    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(fs)
        w.writeframes(pcm)
    return buf.getvalue()


KNEE, ROOM = 23000.0, 32767.0 - 23000.0


class SpeakerShaper:
    """Prepares Notch's voice for a small speaker, chunk by chunk (keeps filter state between chunks):
    cuts bass the speaker can't play (it only causes distortion), applies the volume and an optional boost,
    and gently rounds off peaks above about 70% instead of clipping them (louder without crackle)."""

    def __init__(self, fs: int, hpf_hz: float = 180, volume: float = 1.0, order: int = 2, gain_db: float = 0.0):
        self.volume = volume * (10 ** (gain_db / 20))
        self.sections = []
        if hpf_hz > 0:
            w = 2 * math.pi * hpf_hz / fs
            for q in _butter_qs(order):
                alpha, c = math.sin(w) / (2 * q), math.cos(w)
                a0 = 1 + alpha
                coeffs = ((1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - alpha) / a0)
                self.sections.append([coeffs, 0.0, 0.0, 0.0, 0.0])   # coeffs, x1, x2, y1, y2

    def process(self, pcm: bytes) -> bytes:
        x = array.array("h", pcm)
        out = array.array("h", bytes(len(pcm)))
        v = self.volume
        secs = self.sections
        for i, s in enumerate(x):
            y = float(s)
            for sec in secs:
                (b0, b1, b2, a1, a2), x1, x2, y1, y2 = sec
                yn = b0 * y + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
                sec[1], sec[2], sec[3], sec[4] = y, x1, yn, y1
                y = yn
            y *= v
            a = y if y >= 0 else -y
            if a > KNEE:                                   # soft limiter: smooth curve up to full scale
                a = KNEE + ROOM * math.tanh((a - KNEE) / ROOM)
                y = a if y >= 0 else -a
            out[i] = int(y)
        return out.tobytes()


def resample(pcm: bytes, src: int, dst: int) -> bytes:
    """Simple linear resampling of 16-bit mono PCM (used if a voice service returns another rate)."""
    if src == dst or not pcm:
        return pcm
    x = array.array("h", pcm)
    n = int(len(x) * dst / src)
    out = array.array("h", bytes(2 * n))
    step = src / dst
    last = len(x) - 1
    for i in range(n):
        p = i * step
        j = int(p)
        f = p - j
        a = x[j]
        b = x[j + 1] if j < last else a
        out[i] = int(a + (b - a) * f)
    return out.tobytes()
