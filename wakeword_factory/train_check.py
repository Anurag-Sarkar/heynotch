"""
Train the server's wake-word double-check on the factory's clips (run `factory.py generate` first).

    python wakeword_factory/train_check.py              # ~20-40 min on a Mac
    python wakeword_factory/train_check.py --steps 2000 # quicker, a bit less accurate

Every training example is made fresh (new voice/speed/echo/noise mix each time), so over the run the model
hears a few lakh different examples. Your own recordings are used too: your "Hey Notch" clips (most of them
for training, some held back to test), your room's background clips and the false wakes Notch saved.

Writes data/models/wakecheck.pt (+ wakecheck.json with the threshold it picked). The server picks it up
by itself; turn it on in Settings -> Wake word ("Double-check the wake word").
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "server"))
import augment as A  # noqa: E402
import factory as F  # noqa: E402

L = int(A.RATE * 1.5)


def _load_all(folder: Path, limit: int | None = None) -> list[np.ndarray]:
    out = []
    for p in sorted(folder.glob("*.wav"))[:limit]:
        try:
            x = A.read_wav(str(p))
        except Exception:
            continue
        if len(x) >= A.RATE * 0.15:
            out.append((x * 32767).astype(np.int16))
    return out


def _f(x16: np.ndarray) -> np.ndarray:
    return x16.astype(np.float32) / 32768


class Maker:
    """Builds one training example at a time."""

    def __init__(self, pos, near, speech, noise, rng):
        self.pos, self.near, self.speech, self.noise, self.rng = pos, near, speech, noise, rng

    def positive(self) -> np.ndarray:
        r = self.rng
        before = _f(self.speech[r.integers(len(self.speech))]) if self.speech and r.random() < 0.3 else None
        return A.realistic(_f(self.pos[r.integers(len(self.pos))]), L, self.noise, r, positive=True,
                           end_lo=0.02, end_hi=0.45, before=before)

    def negative(self) -> np.ndarray:
        r = self.rng
        u = r.random()
        if u < 0.35 and self.near:
            before = _f(self.speech[r.integers(len(self.speech))]) if self.speech and r.random() < 0.3 else None
            return A.realistic(_f(self.near[r.integers(len(self.near))]), L, self.noise, r, positive=False,
                               end_lo=0.0, end_hi=0.6, before=before)
        if u < 0.75 and self.speech:
            return A.realistic(_f(self.speech[r.integers(len(self.speech))]), L, self.noise, r, positive=False)
        return A.background_only(self.noise, L, r)

    def batch(self, n: int, pos_share: float = 0.3):
        xs, ys = [], []
        for _ in range(n):
            if self.rng.random() < pos_share:
                xs.append(self.positive())
                ys.append(1.0)
            else:
                xs.append(self.negative())
                ys.append(0.0)
        return xs, np.array(ys, dtype=np.float32)


def real_windows(x: np.ndarray, hop: float = 0.5) -> list[np.ndarray]:
    """Slide 1.5 s windows over a longer real recording (to count false accepts)."""
    if len(x) <= L:
        return [np.concatenate([np.zeros(L - len(x), np.float32), x])]
    step = int(A.RATE * hop)
    return [x[s:s + L] for s in range(0, len(x) - L + 1, step)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=5000)
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--seed", type=int, default=3)
    ap.add_argument("--keep-real", type=float, default=0.2, help="share of your own 'Hey Notch' clips held back to test")
    args = ap.parse_args()

    import torch
    import wakecheck as W                      # (importing config moves the working folder into data/)
    torch.manual_seed(args.seed)
    torch.set_num_threads(max(1, (os.cpu_count() or 2) - 1))
    rng = np.random.default_rng(args.seed)

    print("loading clips...", flush=True)
    syn_pos = _load_all(F.RAW / "pos")
    near = _load_all(F.RAW / "near")
    speech = _load_all(F.RAW / "speech")
    real_pos = _load_all(F.WW / "positive")
    if not syn_pos:
        sys.exit("No generated clips - run factory.py voices, then factory.py generate.")
    order = rng.permutation(len(real_pos))
    n_test = int(len(real_pos) * args.keep_real) if len(real_pos) >= 10 else 0
    real_test = [real_pos[i] for i in order[:n_test]]
    real_train = [real_pos[i] for i in order[n_test:]]
    # your own voice is rare among thousands of synthetic ones: repeat it so it counts (~10% of positives)
    pos = syn_pos + real_train * max(1, int(0.1 * len(syn_pos) / max(1, len(real_train))))
    noise = A.NoiseBank(F.noise_folders(), rng)
    print(f"  {len(syn_pos)} synthetic 'Hey Notch', {len(real_pos)} of yours ({n_test} kept for testing), "
          f"{len(near)} near-misses, {len(speech)} sentences, {noise.real_seconds / 60:.0f} min of your room sound",
          flush=True)

    maker = Maker(pos, near, speech, noise, rng)

    dev = "cuda" if torch.cuda.is_available() else "cpu"      # an NVIDIA card (your PC) speeds this up
    print(f"  training on {dev}", flush=True)

    def feats(xs):
        return torch.cat([W.features(x * 32768) for x in xs]).unsqueeze(1).to(dev)   # (B, 1, T, 40)

    # fixed validation set (synthetic, never trained on exactly)
    vrng = np.random.default_rng(999)
    vmaker = Maker(syn_pos, near, speech, noise, vrng)
    vx_pos = [vmaker.positive() for _ in range(600)]
    vx_neg = [vmaker.negative() for _ in range(2400)]
    # real tests
    rt_pos = [np.concatenate([np.zeros(max(0, L - len(c)), np.float32), A.trim(_f(c))])[-L:] for c in real_test]
    real_neg_clips = [_f(c) for c in _load_all(F.WW / "negative", 300)] + [_f(c) for c in _load_all(F.WW / "review")]
    rt_neg = [w for c in real_neg_clips for w in real_windows(c)]

    net = W.make_net().to(dev)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=args.steps)
    lossf = torch.nn.BCEWithLogitsLoss()

    def probs(xs):
        net.eval()
        out = []
        with torch.no_grad():
            for i in range(0, len(xs), 128):
                out.append(torch.sigmoid(net(feats(xs[i:i + 128]))).cpu())
        net.train()
        return torch.cat(out).numpy() if out else np.zeros(0)

    t0 = time.time()
    run = 0.0
    for step in range(1, args.steps + 1):
        xs, ys = maker.batch(args.batch)
        logits = net(feats(xs))
        loss = lossf(logits, torch.from_numpy(ys).to(dev))
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
        run = 0.98 * run + 0.02 * float(loss) if step > 1 else float(loss)
        if step % 250 == 0 or step == args.steps:
            el = time.time() - t0
            print(f"  step {step}/{args.steps}  loss {run:.3f}  ({el / 60:.1f} min, "
                  f"~{el / step * (args.steps - step) / 60:.0f} min left)", flush=True)

    print("\ntesting...", flush=True)
    p_pos, p_neg = probs(vx_pos), probs(vx_neg)
    p_rpos = probs(rt_pos) if rt_pos else None
    p_rneg = probs(rt_neg) if rt_neg else None

    # threshold: as strict as possible while still letting through 97% of real wakes (yours if we have them)
    keep = p_rpos if p_rpos is not None and len(p_rpos) >= 10 else p_pos
    thr = 0.5
    for t in np.arange(0.95, 0.04, -0.05):
        if (keep >= t).mean() >= 0.97:
            thr = float(round(t, 2))
            break

    def rate(p, t):
        return f"{(p >= t).mean() * 100:.1f}%" if p is not None and len(p) else "n/a"

    print(f"\nchosen threshold {thr}")
    print(f"  synthetic 'Hey Notch' accepted:        {rate(p_pos, thr)}")
    print(f"  synthetic other talk/noise accepted:   {rate(p_neg, thr)}   (lower is better)")
    print(f"  YOUR held-back 'Hey Notch' accepted:   {rate(p_rpos, thr)}")
    print(f"  YOUR room / false wakes accepted:      {rate(p_rneg, thr)}   (lower is better)")

    os.makedirs("models", exist_ok=True)
    torch.save({k: v.cpu() for k, v in net.state_dict().items()}, W.MODEL_PATH)
    with open(W.META_PATH, "w", encoding="utf-8") as f:
        json.dump({"threshold": thr, "steps": args.steps, "trained": time.strftime("%Y-%m-%d %H:%M"),
                   "synthetic_pos_accept": float((p_pos >= thr).mean()),
                   "synthetic_neg_accept": float((p_neg >= thr).mean()),
                   "real_pos_accept": None if p_rpos is None else float((p_rpos >= thr).mean()),
                   "real_neg_accept": None if p_rneg is None else float((p_rneg >= thr).mean())}, f, indent=1)
    print(f"\nsaved data/{W.MODEL_PATH} - turn on Settings -> Wake word -> 'Double-check the wake word'")


if __name__ == "__main__":
    main()
