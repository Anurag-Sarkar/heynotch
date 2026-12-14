"""
Make one clean clip sound like a real room: faster/slower and higher/lower voice, room echo, a cheap-mic
sound, background noise (your own room recordings first), louder/quieter, sometimes clipped.

Everything is 16 kHz mono float32 in [-1, 1].
"""

import glob
import os
import wave

import numpy as np
from scipy.signal import butter, fftconvolve, resample_poly, sosfilt

RATE = 16000


# ------------------------------------------------------------------ wav helpers
def read_wav(path: str) -> np.ndarray:
    """Any PCM wav -> 16 kHz mono float32."""
    with wave.open(path) as w:
        ch, sw, sr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    if sw == 2:
        x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
    elif sw == 4:
        x = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648
    elif sw == 1:
        x = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128) / 128
    else:
        raise ValueError(f"{path}: unsupported sample width {sw}")
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if sr != RATE:
        g = np.gcd(sr, RATE)
        x = resample_poly(x, RATE // g, sr // g).astype(np.float32)
    return x


def write_wav(path: str, x: np.ndarray):
    pcm = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())


def trim(x: np.ndarray, db: float = -40) -> np.ndarray:
    """Cut leading/trailing silence (TTS output and recordings)."""
    if not len(x):
        return x
    frame = 160
    n = len(x) // frame
    if n == 0:
        return x
    e = np.sqrt((x[:n * frame].reshape(n, frame) ** 2).mean(axis=1) + 1e-12)
    loud = np.where(20 * np.log10(e / (e.max() + 1e-12)) > db)[0]
    if not len(loud):
        return x
    return x[max(0, loud[0] - 2) * frame:min(n, loud[-1] + 3) * frame]


# ------------------------------------------------------------------ background noise
class NoiseBank:
    """Long arrays of real background sound to mix under clips."""

    def __init__(self, folders: list[str], rng: np.random.Generator, synthetic: bool = True):
        self.rng = rng
        self.parts: list[np.ndarray] = []
        for folder in folders:
            for p in sorted(glob.glob(os.path.join(folder, "**", "*.wav"), recursive=True)):
                try:
                    x = read_wav(p)
                except Exception:
                    continue
                if len(x) >= RATE // 2:
                    self.parts.append(x)
        self.real_seconds = sum(len(p) for p in self.parts) / RATE
        if synthetic or not self.parts:
            self.parts += [self._synthetic(kind) for kind in ("white", "pink", "brown", "hum", "fan") for _ in range(3)]

    def _synthetic(self, kind: str) -> np.ndarray:
        n = RATE * 20
        r = self.rng
        if kind == "white":
            x = r.standard_normal(n)
        elif kind in ("pink", "brown"):
            f = np.fft.rfftfreq(n, 1 / RATE)
            f[0] = 1
            spec = (r.standard_normal(len(f)) + 1j * r.standard_normal(len(f))) / (f ** (0.5 if kind == "pink" else 1.0))
            x = np.fft.irfft(spec, n)
        elif kind == "hum":            # mains hum, 50 Hz in India, with harmonics
            t = np.arange(n) / RATE
            x = sum(np.sin(2 * np.pi * 50 * k * t + r.uniform(0, 6)) / k for k in range(1, 8)) + 0.05 * r.standard_normal(n)
        else:                          # fan: low rumble with a slow wobble
            f = np.fft.rfftfreq(n, 1 / RATE)
            spec = (r.standard_normal(len(f)) + 1j * r.standard_normal(len(f))) * np.exp(-f / 600)
            t = np.arange(n) / RATE
            x = np.fft.irfft(spec, n) * (1 + 0.2 * np.sin(2 * np.pi * r.uniform(2, 8) * t))
        x = x / (np.abs(x).max() + 1e-9) * 0.3
        return x.astype(np.float32)

    def piece(self, n: int) -> np.ndarray:
        src = self.parts[self.rng.integers(len(self.parts))]
        if len(src) <= n:
            reps = n // len(src) + 1
            src = np.tile(src, reps)
        s = self.rng.integers(0, len(src) - n + 1)
        return src[s:s + n]


# ------------------------------------------------------------------ the effects
def _rms(x):
    return float(np.sqrt(np.mean(x ** 2) + 1e-12))


def change_speed(x: np.ndarray, rng, amount: float = 0.12) -> np.ndarray:
    """Tape-style: faster = higher voice, slower = deeper. +-12% (or `amount`)."""
    r = rng.uniform(1 - amount, 1 + amount)
    n = max(16, int(len(x) / r))
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def room_echo(x: np.ndarray, rng, longest: float = 0.9) -> np.ndarray:
    rt60 = rng.uniform(0.12, longest)                # small bedroom ... big hall
    n = int(RATE * rt60)
    t = np.arange(n) / RATE
    rir = rng.standard_normal(n) * np.exp(-6.9 * t / rt60)
    rir[0] = 1.0
    for _ in range(rng.integers(2, 6)):               # a few early reflections (walls, desk)
        k = rng.integers(int(RATE * 0.002), int(RATE * 0.03))
        if k < n:
            rir[k] += rng.uniform(0.2, 0.7)
    rir /= np.sqrt(np.sum(rir ** 2))
    wet = fftconvolve(x, rir)[:len(x)]
    mix = rng.uniform(0.3, 1.0)
    y = (1 - mix) * x + mix * wet
    return (y * (_rms(x) / (_rms(y) + 1e-9))).astype(np.float32)


def mic_sound(x: np.ndarray, rng) -> np.ndarray:
    """Small MEMS mic in a plastic box: weak bass, dull top end."""
    hp = butter(2, rng.uniform(80, 250), "highpass", fs=RATE, output="sos")
    lp = butter(4, rng.uniform(3500, 7600), "lowpass", fs=RATE, output="sos")
    return sosfilt(lp, sosfilt(hp, x)).astype(np.float32)


def add_noise(x: np.ndarray, noise: NoiseBank, rng, snr_lo: float, snr_hi: float) -> np.ndarray:
    nz = noise.piece(len(x))
    snr = rng.uniform(snr_lo, snr_hi)
    scale = _rms(x) / (_rms(nz) + 1e-9) / (10 ** (snr / 20))
    return (x + nz * scale).astype(np.float32)


def set_level(x: np.ndarray, rng, quietest: float = -42, clip_p: float = 0.05) -> np.ndarray:
    """Final loudness: whisper-far ... close and loud. Sometimes clips like a cheap mic would."""
    target_db = rng.uniform(quietest, -14)
    y = x * (10 ** (target_db / 20) / (_rms(x) + 1e-9))
    if rng.random() < clip_p:
        y = np.clip(y * rng.uniform(2, 5), -1, 1)
    return np.clip(y, -1, 1).astype(np.float32)


def voice_effects(x: np.ndarray, rng, mild: bool = False) -> np.ndarray:
    """Speed/pitch, echo and mic colour: applied to the spoken part only."""
    if rng.random() < 0.8:
        x = change_speed(x, rng, 0.08 if mild else 0.12)
    if rng.random() < (0.4 if mild else 0.6):
        x = room_echo(x, rng, 0.5 if mild else 0.9)
    if rng.random() < 0.8:
        x = mic_sound(x, rng)
    return x


def place(word: np.ndarray, length: int, end_lo: float, end_hi: float, bed: np.ndarray, rng) -> np.ndarray:
    """Put `word` inside `length` samples of `bed`, ending between end_lo..end_hi seconds before the end.
    Too long words are cut from the front (the end of "Hey Notch" matters most)."""
    out = bed[:length].copy()
    gap = int(rng.uniform(end_lo, end_hi) * RATE)
    end = max(len(word) if len(word) < length else length, length - gap)
    end = min(end, length)
    w = word[-end:] if len(word) > end else word
    start = end - len(w)
    out[start:end] += w
    return out


def fit(word: np.ndarray, most: int) -> np.ndarray:
    """Speed a too-long word up so ALL of it fits (a cut-off "Hey Notch" is just "Notch" - a negative!)."""
    if len(word) <= most:
        return word
    return np.interp(np.linspace(0, len(word) - 1, most), np.arange(len(word)), word).astype(np.float32)


def realistic(clip: np.ndarray, length: int, noise: NoiseBank, rng, positive: bool,
              end_lo: float = 0.02, end_hi: float = 0.35, before: np.ndarray | None = None,
              mild: bool = False) -> np.ndarray:
    """The full chain for one training example of `length` samples.
    mild = closer to real use (for the chip's small model): no near-silent or drowned-out wake words,
    less echo, smaller speed changes. The server's bigger model trains on the hard version."""
    word = voice_effects(trim(clip), rng, mild)
    if positive:
        word = fit(word, int(length * 0.95) - int(end_lo * RATE))
    word = word * (10 ** (rng.uniform(-6, 3) / 20))
    bed = np.zeros(length, dtype=np.float32)
    if before is not None and len(before):              # someone was already talking just before
        b = voice_effects(trim(before), rng)[-length:]
        bed[:len(b)] += b * 0.7
    if positive or rng.random() < 0.7:
        y = place(word, length, end_lo, end_hi, bed, rng)
    else:                                                # a random stretch of a longer sentence
        if len(word) > length:
            s = rng.integers(0, len(word) - length + 1)
            y = bed + word[s:s + length]
        else:
            y = place(word, length, 0.0, max(0.01, (length - len(word)) / RATE), bed, rng)
    if rng.random() < 0.9:
        y = add_noise(y, noise, rng, (10 if mild else 3) if positive else (0 if mild else -5), 30)
    return set_level(y, rng, -36 if mild else -42, 0.0 if mild else 0.05)


def background_only(noise: NoiseBank, length: int, rng) -> np.ndarray:
    return set_level(noise.piece(length).copy(), rng)
