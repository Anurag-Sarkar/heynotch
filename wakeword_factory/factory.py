"""
Wake-word factory: thousands of synthetic "Hey Notch" clips (and things that must NOT wake Notch),
made to sound like real rooms, for the chip's Edge Impulse model and the server's double-check.

Run from the Notch folder, with the server's Python (source .venv/bin/activate):

    pip install -r wakeword_factory/requirements.txt
    python wakeword_factory/factory.py voices          # download free TTS voices (~1-2 GB, once)
    python wakeword_factory/factory.py generate        # make the clean clips (20-60 min)
    python wakeword_factory/factory.py edge            # 1-second clips for Edge Impulse
    python wakeword_factory/train_check.py             # train the server's double-check

Everything lands in data/wakeword/factory/.
"""

import argparse
import io
import json
import os
import random
import sys
import time
import urllib.request
import wave
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import augment as A  # noqa: E402
import phrases as P  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
WW = DATA / "wakeword"
FACTORY = WW / "factory"
VOICES = FACTORY / "voices"
RAW = FACTORY / "raw"            # clean TTS clips: pos/ near/ speech/
EDGE = FACTORY / "edge_impulse"

HF = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
VOICE_LIST = {                    # name: (path on Hugging Face, language)
    "en_US-libritts_r-medium": ("en/en_US/libritts_r/medium/", "en"),   # ~900 different speakers
    "en_GB-vctk-medium": ("en/en_GB/vctk/medium/", "en"),               # ~100 British/other accents
    "en_US-l2arctic-medium": ("en/en_US/l2arctic/medium/", "en"),       # non-native English, incl. Hindi speakers
    "en_GB-aru-medium": ("en/en_GB/aru/medium/", "en"),
    "en_US-lessac-medium": ("en/en_US/lessac/medium/", "en"),
    "hi_IN-pratham-medium": ("hi/hi_IN/pratham/medium/", "hi"),
    "hi_IN-priyamvada-medium": ("hi/hi_IN/priyamvada/medium/", "hi"),
    "hi_IN-rohan-medium": ("hi/hi_IN/rohan/medium/", "hi"),
}


# ------------------------------------------------------------------ 1. voices
def cmd_voices(_args):
    VOICES.mkdir(parents=True, exist_ok=True)
    for name, (path, _lang) in VOICE_LIST.items():
        for ext in (".onnx.json", ".onnx"):
            dest = VOICES / (name + ext)
            if dest.exists() and dest.stat().st_size > 0:
                continue
            url = HF + path + name + ext
            print(f"downloading {name}{ext} ...", flush=True)
            try:
                tmp = dest.with_suffix(dest.suffix + ".part")
                urllib.request.urlretrieve(url, tmp)
                tmp.rename(dest)
            except Exception as e:
                print(f"  skipped ({e}) - fine, the other voices still work")
                break
    have = [n for n in VOICE_LIST if (VOICES / f"{n}.onnx").exists()]
    print(f"\n{len(have)} voices ready: {', '.join(have)}")


def _installed_voices():
    out = []
    for name, (_p, lang) in VOICE_LIST.items():
        if (VOICES / f"{name}.onnx").exists() and (VOICES / f"{name}.onnx.json").exists():
            out.append((name, lang))
    return out


# ------------------------------------------------------------------ 2. generate clean clips
_voice_cache = {}


def _load(name):
    from piper import PiperVoice
    if name not in _voice_cache:
        _voice_cache[name] = PiperVoice.load(str(VOICES / f"{name}.onnx"))
    return _voice_cache[name]


def _speakers(name) -> int:
    with open(VOICES / f"{name}.onnx.json", encoding="utf-8") as f:
        return int(json.load(f).get("num_speakers", 1) or 1)


def _synth(voice, text, speaker, length, noise, noise_w) -> tuple[bytes, int]:
    """Text -> 16-bit PCM. Works with piper-tts 1.3+ (SynthesisConfig) and the older 1.2 API."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        try:
            from piper import SynthesisConfig
            cfg = SynthesisConfig(speaker_id=speaker, length_scale=length, noise_scale=noise,
                                  noise_w_scale=noise_w, normalize_audio=True)
            voice.synthesize_wav(text, w, syn_config=cfg)
        except (ImportError, TypeError):
            voice.synthesize(text, w, speaker_id=speaker, length_scale=length, noise_scale=noise, noise_w=noise_w)
    buf.seek(0)
    with wave.open(buf) as r:
        return r.readframes(r.getnframes()), r.getframerate()


def _job(task):
    """One worker: a batch of (kind, index, voice, text, seed) -> wav files."""
    done = 0
    for kind, idx, name, text, seed in task:
        out = RAW / kind / f"{kind}_{idx:06d}.wav"
        if out.exists():
            continue
        rng = random.Random(seed)
        try:
            v = _load(name)
            n = _speakers(name)
            pcm, sr = _synth(v, text, rng.randrange(n) if n > 1 else None,
                             rng.uniform(0.75, 1.35), rng.uniform(0.4, 0.9), rng.uniform(0.5, 1.0))
            x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768
            if sr != A.RATE:
                from scipy.signal import resample_poly
                g = np.gcd(sr, A.RATE)
                x = resample_poly(x, A.RATE // g, sr // g)
            x = A.trim(x.astype(np.float32))
            if len(x) < A.RATE * 0.15:
                continue
            A.write_wav(str(out), x * 0.9 / (np.abs(x).max() + 1e-9))
            done += 1
        except Exception as e:
            print(f"  {name}: {e!r}", flush=True)
    return done


def cmd_generate(args):
    voices = _installed_voices()
    if not voices:
        sys.exit("No voices yet - run:  python wakeword_factory/factory.py voices")
    en = [v for v, lang in voices if lang == "en"]
    hi = [v for v, lang in voices if lang == "hi"]
    rng = random.Random(args.seed)
    tasks = []

    def pick(lang_hi_share):
        if hi and rng.random() < lang_hi_share:
            return rng.choice(hi), "hi"
        # libritts has by far the most speakers: use it about half the time
        if "en_US-libritts_r-medium" in en and rng.random() < 0.5:
            return "en_US-libritts_r-medium", "en"
        return rng.choice(en), "en"

    for i in range(args.pos):
        v, lang = pick(0.2)
        tasks.append(("pos", i, v, rng.choice(P.POSITIVE_HI if lang == "hi" else P.POSITIVE_EN), rng.random() * 1e9))
    for i in range(args.near):
        v, lang = pick(0.25)
        tasks.append(("near", i, v, rng.choice(P.NEAR_MISS_HI if lang == "hi" else P.NEAR_MISS_EN), rng.random() * 1e9))
    for i in range(args.speech):
        v, lang = pick(0.3)
        if lang == "hi":
            text = P.sentence_hi(rng)
        else:
            text = P.sentence_hinglish(rng) if rng.random() < 0.4 else P.sentence_en(rng)
        tasks.append(("speech", i, v, text, rng.random() * 1e9))

    for k in ("pos", "near", "speech"):
        (RAW / k).mkdir(parents=True, exist_ok=True)
    todo = [t for t in tasks if not (RAW / t[0] / f"{t[0]}_{t[1]:06d}.wav").exists()]
    print(f"{len(tasks)} clips planned ({args.pos} 'Hey Notch', {args.near} near-misses, {args.speech} sentences), "
          f"{len(todo)} still to make, with {len(voices)} voices on {args.jobs} cores...", flush=True)
    todo.sort(key=lambda t: t[2])              # group by voice: each worker loads few models
    chunk = 200
    batches = [todo[i:i + chunk] for i in range(0, len(todo), chunk)]
    t0, made = time.time(), 0
    with ProcessPoolExecutor(max_workers=args.jobs) as ex:
        for n in ex.map(_job, batches):
            made += n
            el = time.time() - t0
            print(f"  {made}/{len(todo)} made  ({el / 60:.1f} min)", flush=True)
    print(f"done: {made} new clips in {RAW}")


# ------------------------------------------------------------------ 3. Edge Impulse set
def noise_folders() -> list[str]:
    """Real background sound to mix in: your room first."""
    out = [WW / "negative", WW / "review", DATA / "meetings", FACTORY / "noise_extra"]
    return [str(p) for p in out if p.exists()]


def _list(folder: Path) -> list[Path]:
    return sorted(folder.glob("*.wav")) if folder.exists() else []


def cmd_edge(args):
    rng = np.random.default_rng(args.seed)
    noise = A.NoiseBank(noise_folders(), rng)
    print(f"background sound: {noise.real_seconds / 60:.0f} min of your real recordings + synthetic noise")
    pos = _list(RAW / "pos")
    real_pos = _list(WW / "positive")          # your own recorded "Hey Notch" clips
    near, speech = _list(RAW / "near"), _list(RAW / "speech")
    if not pos:
        sys.exit("No generated clips - run:  python wakeword_factory/factory.py generate")
    EDGE.mkdir(parents=True, exist_ok=True)
    for f in EDGE.glob("*.wav"):
        f.unlink()
    L = A.RATE                                    # Edge Impulse windows are 1 s

    def load(p):
        return A.read_wav(str(p))

    n = 0
    for i in range(args.ei_pos):
        src = real_pos[i % len(real_pos)] if real_pos and rng.random() < 0.15 else pos[rng.integers(len(pos))]
        y = A.realistic(load(src), L, noise, rng, positive=True, end_lo=0.05, end_hi=0.3, mild=not args.hard)
        A.write_wav(str(EDGE / f"hey_notch.syn{i:05d}.wav"), y)
        n += 1
    m = 0
    for i in range(args.ei_neg):
        r = rng.random()
        if r < 0.35 and near:
            y = A.realistic(load(near[rng.integers(len(near))]), L, noise, rng, positive=False, mild=not args.hard)
        elif r < 0.75 and speech:
            y = A.realistic(load(speech[rng.integers(len(speech))]), L, noise, rng, positive=False, mild=not args.hard)
        else:
            y = A.background_only(noise, L, rng)
        A.write_wav(str(EDGE / f"noise.syn{i:05d}.wav"), y)
        m += 1
        if i and i % 2000 == 0:
            print(f"  {i}/{args.ei_neg} background clips", flush=True)
    print(f"\nWrote {n} 'hey_notch' + {m} 'noise' clips (1 s each) to {EDGE}")
    print("Edge Impulse: Data acquisition -> Upload data -> choose this folder -> 'Infer from filename', "
          "automatic train/test split. Keep your real clips in the project too, then retrain and deploy.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("voices", help="download the free TTS voices")
    g = sub.add_parser("generate", help="make clean synthetic clips")
    g.add_argument("--pos", type=int, default=4000, help="'Hey Notch' clips")
    g.add_argument("--near", type=int, default=4000, help="near-misses ('hey scotch', 'top notch', ...)")
    g.add_argument("--speech", type=int, default=5000, help="ordinary sentences (English, Hinglish, Hindi)")
    g.add_argument("--jobs", type=int, default=max(1, min(4, (os.cpu_count() or 2) - 1)))
    g.add_argument("--seed", type=int, default=1)
    e = sub.add_parser("edge", help="1-second clips for Edge Impulse")
    e.add_argument("--ei-pos", type=int, default=4000)
    e.add_argument("--ei-neg", type=int, default=10000)
    e.add_argument("--hard", action="store_true", help="same tough mixes as the server model (default: realistic)")
    e.add_argument("--seed", type=int, default=2)
    a = ap.parse_args()
    {"voices": cmd_voices, "generate": cmd_generate, "edge": cmd_edge}[a.cmd](a)


if __name__ == "__main__":
    main()
