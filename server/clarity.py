"""
Makes speech from across a room sound closer before speech-to-text (numpy only, ~20-60 ms per sentence):

  dereverb  WPE (weighted prediction error): predicts the room's echo of what you said a moment ago from
            the recent past and subtracts it. Removes the "big empty room" smear between words.
  clarity   boosts 2-4 kHz, where consonants (t, k, s, p) live; distant/room speech loses these first.
  level     brings the result to a steady loudness.

Settings (.env or the website): DEREVERB=light | strong | off, CLARITY_DB=6 (0 = off).
Tested on simulated room echo: "light" cuts the echo between words by about 4 dB in ~0.1 s per sentence,
"strong" by about 6-9 dB in ~0.4-0.7 s (slower: adds that to every answer).
"""

import math

import numpy as np

N_FFT = 512                                  # 32 ms windows at 16 kHz
PRESETS = {"light": (15, 2, 256), "strong": (30, 2, 128)}   # echo-model length (frames), skip, step
TAPS, DELAY, HOP = PRESETS["light"]
ITERS = 3                                    # refinement passes


def _stft(x):
    win = np.hanning(N_FFT + 1)[:-1]
    pad = np.pad(x, (N_FFT, N_FFT))
    n = 1 + (len(pad) - N_FFT) // HOP
    frames = np.stack([pad[i * HOP:i * HOP + N_FFT] * win for i in range(n)])
    return np.fft.rfft(frames, axis=1), win, len(x)


def _istft(spec, win, length):
    frames = np.fft.irfft(spec, N_FFT, axis=1) * win
    n = len(frames)
    out = np.zeros((n - 1) * HOP + N_FFT)
    norm = np.zeros_like(out)
    for i, f in enumerate(frames):
        out[i * HOP:i * HOP + N_FFT] += f
        norm[i * HOP:i * HOP + N_FFT] += win ** 2
    out /= np.maximum(norm, 1e-8)
    return out[N_FFT:N_FFT + length]


def dereverb(x: np.ndarray) -> np.ndarray:
    Y, win, length = _stft(x)                       # (T, F)
    T, F = Y.shape
    Yf = Y.T                                         # (F, T)
    # delayed past frames for every frame: (F, T, K)
    past = np.zeros((F, T, TAPS), dtype=complex)
    for k in range(TAPS):
        s = DELAY + k
        if s < T:
            past[:, s:, k] = Yf[:, :T - s]
    X = Yf.copy()
    for _ in range(ITERS):
        power = np.abs(X) ** 2
        power = (power + np.roll(power, 1, axis=1) + np.roll(power, -1, axis=1)) / 3   # smooth a little
        inv = 1.0 / np.maximum(power, 1e-6 * power.max() + 1e-10)                       # (F, T)
        R = np.einsum("ftk,ft,ftl->fkl", past.conj(), inv, past)
        P = np.einsum("ftk,ft,ft->fk", past.conj(), inv, Yf)
        R += np.eye(TAPS)[None] * (1e-4 * np.trace(R, axis1=1, axis2=2)[:, None, None] / TAPS + 1e-10)
        G = np.linalg.solve(R, P[..., None])[..., 0]                                  # (F, K)
        X = Yf - np.einsum("ftk,fk->ft", past, G)
    return _istft(X.T, win, length)


def _peaking(x, fs, f0, gain_db, q=0.8):
    """RBJ peaking EQ."""
    a = 10 ** (gain_db / 40)
    w = 2 * math.pi * f0 / fs
    al = math.sin(w) / (2 * q)
    b0, b1, b2 = 1 + al * a, -2 * math.cos(w), 1 - al * a
    a0, a1, a2 = 1 + al / a, -2 * math.cos(w), 1 - al / a
    b = np.array([b0, b1, b2]) / a0
    aa = np.array([1, a1 / a0, a2 / a0])
    y = np.zeros_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i, s in enumerate(x):                                   # short clips: plain loop is fine
        v = b[0] * s + b[1] * x1 + b[2] * x2 - aa[1] * y1 - aa[2] * y2
        x2, x1, y2, y1 = x1, s, y1, v
        y[i] = v
    return y


def dereverb_preset(x: np.ndarray, preset: str) -> np.ndarray:
    global TAPS, DELAY, HOP
    if preset not in PRESETS or len(x) < N_FFT * 4:
        return x
    TAPS, DELAY, HOP = PRESETS[preset]
    return dereverb(x)


def finish(x: np.ndarray, fs: int, clarity_db: float = 6.0, target_db: float | None = None) -> np.ndarray:
    """Consonant boost + steady level. x: float samples (int16 scale); peak ends near -3 dBFS."""
    y = x
    if clarity_db:
        y = _peaking(y, fs, 3000, clarity_db, q=0.7)
    # Loudness by the SPEECH level, not the single loudest click: one sharp peak used to keep the whole sentence
    # quiet (speech around -20 dBFS). Now the loud parts of speech land near LEVEL_TARGET_DB, and a soft limiter
    # rounds off peaks instead of letting them clip.
    import config
    target = float(target_db if target_db is not None else getattr(config, "LEVEL_TARGET_DB", -14))
    n = max(1, fs // 50)                                        # 20 ms blocks
    k = len(y) // n
    if k >= 5:
        rms = np.sqrt(np.mean(y[:k * n].reshape(k, n) ** 2, axis=1)) + 1e-9
        speech = np.percentile(rms, 95)
        gain = min(10 ** ((target - 20 * np.log10(speech / 32768)) / 20), 10.0)   # at most +20 dB
    else:
        gain = 23000 / (np.max(np.abs(y)) or 1.0)
    y = y * gain
    lim = 26000.0                                                # soft knee from about -2 dBFS
    over = np.abs(y) > lim
    if np.any(over):
        y[over] = np.sign(y[over]) * (lim + (32000 - lim) * np.tanh((np.abs(y[over]) - lim) / (32000 - lim)))
    return y
