"""
Wake-word double-check (second stage), like Alexa's cloud check.

The chip's small model hears "Hey Notch" and sends the 1.5 s before it (the preroll). This bigger model,
trained by wakeword_factory/train_check.py on thousands of synthetic voices, listens to that clip again:
real "Hey Notch" -> carry on; not -> back to waiting, silently. ~10 ms on the Mac, works for anyone's voice.

Needs: data/models/wakecheck.pt (from the trainer) and "Also keep what you said before the beep" ON
(Settings -> Wake word), because that preroll is the audio it checks.
"""

import json
import os
import threading

import numpy as np

import config

MODEL_PATH = os.path.join("models", "wakecheck.pt")       # inside data/
META_PATH = os.path.join("models", "wakecheck.json")
RATE = 16000
CLIP_S = 1.5
CLIP_SAMPLES = int(RATE * CLIP_S)
CLIP_BYTES = CLIP_SAMPLES * 2
N_MELS = 40

_model = None
_lock = threading.Lock()
_status = "not loaded"


def features(x: np.ndarray):
    """1.5 s of audio (float, int16 scale) -> (1, frames, 40) log-mel, per-clip mean removed."""
    import torch
    from torchaudio.compliance import kaldi
    x = np.asarray(x, dtype=np.float32)
    if len(x) < CLIP_SAMPLES:
        x = np.concatenate([np.zeros(CLIP_SAMPLES - len(x), np.float32), x])
    x = x[-CLIP_SAMPLES:]
    f = kaldi.fbank(torch.from_numpy(x).unsqueeze(0), num_mel_bins=N_MELS, frame_length=25, frame_shift=10,
                    dither=0.0, sample_frequency=RATE, window_type="hamming", use_energy=False)
    f = f - f.mean(dim=0, keepdim=True)
    return f.unsqueeze(0)                                      # (1, T, 40)


def make_net():
    import torch.nn as nn

    class Net(nn.Module):
        def __init__(self):
            super().__init__()

            def blk(i, o):
                return nn.Sequential(nn.Conv2d(i, o, 3, padding=1), nn.BatchNorm2d(o), nn.ReLU(), nn.MaxPool2d(2))
            self.body = nn.Sequential(blk(1, 16), blk(16, 32), blk(32, 48),
                                      nn.Conv2d(48, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU())
            self.head = nn.Sequential(nn.Dropout(0.2), nn.Linear(128, 1))

        def forward(self, x):                                  # x: (B, 1, T, 40)
            import torch
            h = self.body(x)
            h = torch.cat([h.mean(dim=(2, 3)), h.amax(dim=(2, 3))], dim=1)
            return self.head(h).squeeze(1)                     # logits

    return Net()


def load() -> bool:
    global _model, _status
    if _model is not None:
        return True
    with _lock:
        if _model is not None:
            return True
        if not os.path.exists(MODEL_PATH):
            _status = "no model yet (run wakeword_factory/train_check.py)"
            return False
        try:
            import torch
            net = make_net()
            net.load_state_dict(torch.load(MODEL_PATH, map_location="cpu"))
            net.eval()
            _model = net
            _status = "ready"
            print("wake check: model ready")
            return True
        except Exception as e:
            _status = f"couldn't load: {e!r}"
            print("wake check:", _status)
            return False


def suggested_threshold() -> float:
    try:
        with open(META_PATH, encoding="utf-8") as f:
            return float(json.load(f).get("threshold", 0.5))
    except (OSError, ValueError):
        return 0.5


def ready() -> bool:
    return bool(config.WAKE_CHECK) and os.path.exists(MODEL_PATH)


def threshold() -> float:
    t = config.WAKE_CHECK_THRESHOLD
    return t if t > 0 else suggested_threshold()


def score(pcm_bytes: bytes) -> float | None:
    """How sure the double-check is that this 1.5 s holds "Hey Notch" (0..1). None = can't tell."""
    if not load():
        return None
    import torch
    x = np.frombuffer(pcm_bytes[-CLIP_BYTES:], dtype=np.int16).astype(np.float32)
    with torch.no_grad():
        return float(torch.sigmoid(_model(features(x).unsqueeze(0)))[0])
