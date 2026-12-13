"""
Cleans what you said before speech-to-text:
  1. dereverb (clarity.py): removes the room echo / "big empty room" sound
  2. noise suppression: takes the fan, AC hum, keyboard and room noise out
  3. clarity boost + level (clarity.py): lifts consonants, steady loudness

NOISE_SUPPRESS in .env (or on the website, Settings):
  rnnoise     (default) small and very fast (a few ms per sentence).   pip install pyrnnoise
  deepfilter  stronger, slower on CPU (a few hundred ms per sentence). pip install deepfilternet torch torchaudio
  off
If the package isn't installed, Notch carries on without it and says so once in the log.

Both models work at 48 kHz, so the 16 kHz audio from the device is converted up and back down.
NOISE_KEEP mixes a little of the original back in (0.1 = 10%); it keeps quiet syllables that a
denoiser can swallow, which speech-to-text prefers over perfectly "clean" audio.
"""

import time

import config

_engines: dict = {}
_warned: set = set()


def _np():
    import numpy as np
    return np


def _resample(x, up: int, down: int):
    """Clean FFT resampling for short clips (16k <-> 48k), numpy only."""
    np = _np()
    n = len(x)
    m = n * up // down
    spec = np.fft.rfft(x)
    out = np.zeros(m // 2 + 1, dtype=complex)
    k = min(len(spec), len(out))
    out[:k] = spec[:k]
    return np.fft.irfft(out, m) * (m / n)


def _rnnoise(x48):
    np = _np()
    if "rnnoise" not in _engines:
        from pyrnnoise import RNNoise
        _engines["rnnoise"] = RNNoise
    den = _engines["rnnoise"](sample_rate=48000)          # fresh state per sentence
    pcm = np.clip(x48, -32768, 32767).astype(np.int16)[None, :]
    frames = []
    for _, frame in den.denoise_chunk(pcm, partial=True):
        f = np.asarray(frame)
        if f.ndim == 2:
            f = f[0]
        f = f.astype(np.float64)
        if f.size and np.max(np.abs(f)) <= 1.5:            # some versions return -1..1 floats
            f *= 32768.0
        frames.append(f)
    return np.concatenate(frames) if frames else x48


def _torchaudio_shim():
    """DeepFilterNet 0.5.6 imports torchaudio.backend.common (only for reading audio files, which Notch never does).
    Newer torchaudio removed that module, so give it a stand-in instead of downgrading torchaudio."""
    import sys
    import types
    if "torchaudio.backend.common" in sys.modules:
        return
    try:
        import torchaudio.backend.common  # noqa: F401  (older torchaudio: the real one exists)
        return
    except Exception:
        pass
    backend = sys.modules.get("torchaudio.backend") or types.ModuleType("torchaudio.backend")
    common = types.ModuleType("torchaudio.backend.common")

    class AudioMetaData:                      # only used as a type hint inside df.io
        def __init__(self, *a, **k):
            pass
    common.AudioMetaData = AudioMetaData
    backend.common = common
    sys.modules["torchaudio.backend"] = backend
    sys.modules["torchaudio.backend.common"] = common


def _deepfilter(x48):
    np = _np()
    if "deepfilter" not in _engines:
        _torchaudio_shim()
        from df.enhance import enhance, init_df
        model, state, _ = init_df()
        _engines["deepfilter"] = (enhance, model, state)
    import torch
    enhance, model, state = _engines["deepfilter"]
    audio = torch.from_numpy((x48 / 32768.0).astype(np.float32))[None, :]
    out = enhance(model, state, audio)
    return out[0].detach().cpu().numpy().astype(np.float64) * 32768.0


def _missing(mode: str, e: Exception):
    if mode in _warned:
        return
    _warned.add(mode)
    pkg = "pyrnnoise" if mode == "rnnoise" else "deepfilternet torch torchaudio"
    msg = f"noise suppression '{mode}' not installed ({e}); run: pip install {pkg}"
    print(msg)
    try:
        import activity
        activity.log("warn", msg)
    except Exception:
        pass


def clean(pcm: bytes, sample_rate: int = 16000, opts: dict | None = None) -> bytes:
    """Denoise one utterance (16-bit mono PCM). Returns the input unchanged if anything goes wrong.
    opts can override the settings (used by the website's Audio lab): NOISE_SUPPRESS, NOISE_KEEP, DEREVERB, CLARITY_DB."""
    opts = opts or {}

    def opt(key, default):
        return opts[key] if key in opts else getattr(config, key, default)
    mode = (opt("NOISE_SUPPRESS", "rnnoise") or "off").lower()
    if len(pcm) < 3200:                     # (the loudness step always runs, so nothing is "off" any more)
        return pcm
    try:
        np = _np()
        t0 = time.perf_counter()
        import clarity
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float64)
        x = clarity.dereverb_preset(x, opt("DEREVERB", "off"))
        y = x
        if mode != "off":
            x48 = _resample(x, 48000, sample_rate)
            try:
                y48 = _deepfilter(x48) if mode == "deepfilter" else _rnnoise(x48)
            except ImportError as e:
                _missing(mode, e)
                y48 = x48
            y = _resample(y48, sample_rate, 48000)
            y = np.pad(y, (0, max(0, len(x) - len(y))))[:len(x)]
            keep = float(opt("NOISE_KEEP", 0.1))
            y = (1 - keep) * y + keep * x
        y = clarity.finish(y, sample_rate, float(opt("CLARITY_DB", 6)), float(opt("LEVEL_TARGET_DB", -14)))
        out = np.clip(y, -32768, 32767).astype(np.int16).tobytes()
        print(f"voice clean-up (dereverb {opt('DEREVERB', 'off')}, noise {mode}): "
              f"{round((time.perf_counter() - t0) * 1000)} ms")
        return out
    except Exception as e:
        print(f"voice clean-up failed, using the original audio: {e!r}")
        return pcm
