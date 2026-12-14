# Wake-word factory

Thousands of synthetic "Hey Notch" clips in hundreds of voices (men, women, Indian accents, Hindi voices),
plus thousands of things that must NOT wake Notch ("hey scotch", "top notch", Hinglish chatter, TV-like talk),
all made to sound like real rooms: faster/slower, higher/lower, echo, cheap-mic sound, your own room noise.

They train two things:
1. **The chip's model** (Edge Impulse) - so "Hey Notch" works for anyone, and wakes by itself less.
2. **The server's double-check** - a bigger model that listens again to the 1.5 s before every wake and
   throws away false ones, like Alexa's cloud check.

## Run it (Mac, from the Notch folder)

```
source .venv/bin/activate
pip install -r wakeword_factory/requirements.txt
python wakeword_factory/factory.py voices       # free TTS voices from Hugging Face, ~1-2 GB, once
python wakeword_factory/factory.py generate     # ~13,000 clean clips, 20-60 min
python wakeword_factory/train_check.py          # server double-check, 20-40 min
python wakeword_factory/factory.py edge         # 16,000 one-second clips for Edge Impulse
```

Everything goes to `data/wakeword/factory/`. More clips: `generate --pos 8000 --near 8000 --speech 10000`.

## Turn on the double-check
Settings -> Wake word: **"Also keep what you said before the beep"** ON (that 1.5 s is what it checks) and
**"Double-check the wake word"** ON. Strictness 0 = the trainer's pick. The terminal shows
`wake check: ok (0.97)` or `wake check: not "Hey Notch" (0.12)`. Rejected wakes go to the Wake tab's
review list - if one really was "Hey Notch", move it out, so it doesn't become "noise" next time.

## Retrain the chip
Edge Impulse -> your hey_notch project -> Data acquisition -> Upload data -> select
`data/wakeword/factory/edge_impulse/` -> "Infer from filename" -> automatic split. Keep your own recorded
clips in the project too. Retrain, deploy as Arduino library, replace it in Arduino, flash. If Edge Impulse
says the project is too big for the free plan, export fewer: `factory.py edge --ei-pos 2000 --ei-neg 6000`.

## Make it better over time
- Drop any extra background recordings (TV, kitchen, podcasts; .wav) into `data/wakeword/factory/noise_extra/`.
- Rejected and false wakes collect in `data/wakeword/review/` - review them on the Wake tab now and then.
- Every week or two: `train_check.py` again (and the Edge Impulse upload when false wakes pile up).

## Faster training on the Windows PC
The trainer uses an NVIDIA card automatically if PyTorch with CUDA is installed. Copy `data/wakeword/` and
`wakeword_factory/` over, run `train_check.py`, then copy `data/models/wakecheck.pt` + `wakecheck.json` back.
