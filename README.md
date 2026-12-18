# Notch

A desk buddy: ESP32-S3 with a mic, speaker and (soon) eyes and a moving head.
It streams your voice to a server on your computer, which transcribes it, thinks with Claude, and talks back.

## Folders

```
Notch/
├── README.md             this file
├── .env                  your keys and settings (never share this)
├── .env.example          every setting, explained
├── requirements.txt      Python packages
│
├── firmware/             code that runs on the ESP32-S3 (open in Arduino IDE)
│   ├── notch_voice/      the main sketch: mic, speaker, Wi-Fi, modes
│   └── mic_test/         checks the mic is wired right
│
├── desktop/              Notch Desktop: the app that lets Notch use your computer (see desktop/README.md)
├── mobile/               the iPhone app (Expo) and, built for web, the web app at /app
├── PROTOCOL.md           how the apps talk to the server (pairing, chat, tools)
├── DESIGN.md             the shared look: colours, type, screens
├── server/               code that runs on your computer
│   ├── server.py         start here: talks to the device
│   ├── config.py         every setting (read from .env)
│   ├── brain.py          Claude Haiku: personality and tools
│   ├── memory.py         "remember this" list + life memory
│   ├── claude_jobs.py    hands big jobs to Claude Code
│   ├── meeting.py        meeting transcripts with speaker labels
│   ├── hub.py            pushes messages and Notch's voice to the device
│   ├── audio_dsp.py      mic clean-up
│   ├── wakeword_samples.py  collects "Hey Notch" clips for training
│   ├── mcp_store.py      connected apps (MCP servers) Haiku can use
│   ├── tool_picker.py    which app tools Haiku sees in full vs. loads on demand
│   ├── web_admin.py      the "Connected apps" page
│   ├── desktop_bridge.py the apps connect here (/client): pairing, chat, voice; computers lend their tools
│   ├── brief.py          morning brief, welcome back, evening recap
│   ├── tune.py           try mic clean-up settings on a recording
│   ├── stt/              speech-to-text services (soniox, fish)
│   └── tts/              text-to-speech (Fish Audio)
│
├── data/                 everything Notch records or learns (created automatically)
│   ├── memory/           remember_list.txt, notch_memory.md, changes.log, history.json
│   ├── meetings/         meeting recordings and transcripts
│   ├── wakeword/         your "Hey Notch" and background clips
│   ├── claude_jobs/      a log of every job handed to Claude
│   └── debug/            last thing heard / said, for checking audio
│
└── archive/              old versions and test files, safe to delete
```

## Not in git (the private zip)

GitHub only has the code. Your private files travel separately in **`heynotch-private.zip`**: unzip it into this
folder after cloning and they land in the right places:

| File | What |
|---|---|
| `.env` | your API keys and settings (template: `.env.example`) |
| `data/` | memory, reminders, alerts, settings, paired devices, recordings, meetings, wake-word clips, voice profile, models |
| `firmware/notch_voice/secrets.h` | the robot's Wi-Fi name, password and the server's address (template: `secrets.example.h`) |

Also not in git, because each computer makes them: `.venv/` (`setup_mac.sh` / `setup_windows.bat`),
`node_modules/` (`npm install` in `desktop/` and `mobile/`), the phone/web build `mobile/dist/`
(`npx expo export --platform web` in `mobile/`, served at `/app`), the desktop helpers `desktop/assets/bin/`
(`desktop/scripts/build-native.sh` and `build-whatsapp.sh`, on a Mac), and firmware `build/` folders.

## Run

From the Notch folder:

```bash
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt  # first time only
python server/server.py
```

Other tools:

```bash
python server/tune.py --hpf 150             # try mic clean-up on the last recording
python server/meeting.py data/meetings/<file>.wav --provider fish   # re-transcribe a meeting
```

## Control website

Open **http://localhost:8765/** while the server runs (from your phone too, if you set `ADMIN_PIN` in `.env`):
Overview (device, apps and their tools, cost today, recent errors, "make Notch say something"), Conversation
history, live Activity, Apps (add, check, reload to pick up new tools), Settings (voice, loudness, speed, reply
language, speech-to-text service, words it mishears, timings - applied instantly, saved in `data/settings.json`)
and Memory.

## What is Notch doing? (debug)

Open **http://localhost:8765/activity** while the server runs. It shows, live: what Notch heard, every app
tool it called (with the inputs and what came back), errors, Claude jobs (click one for its full report),
and what it said. At the top: device connected?, each app online/offline, which voice detector is in use.
Everything is also written to `data/activity.log`.

## Connected apps (MCP servers)

With the server running, open **http://localhost:8765/mcp** on the same computer.
Paste a server's name, address and token, press **Check connection**, untick any tools Notch shouldn't use,
and **Save**. It works from the next thing you say; no restart.
To open the page from your phone, set `ADMIN_PIN=1234` (your own number) in `.env`.

**Lots of apps:** past 30 app tools, Haiku only gets your most-used ones (plus any in `TOOLS_PINNED`) in full.
The rest are listed by name inside a small `load_tools` tool; when a question needs one, Haiku loads it and
carries on in the same reply. Usage is counted in `data/tool_usage.json`, so tools you start using often get
promoted automatically (checked once an hour, to keep replies fast). Settings are in `.env.example`.

## Apps: desktop, phone, web

All three talk to this server the same way (see [PROTOCOL.md](PROTOCOL.md)) and share one look ([DESIGN.md](DESIGN.md)):
they open straight into a chat with Notch (the same conversation the robot has), with activity, devices and
settings one click away.

- **Notch Desktop** (`desktop/`, Mac + Windows): `cd desktop && npm install && npm start`, or the installers in
  `desktop/dist/`. Gives Notch hands on the computer: apps, files, converting, reading files and the screen,
  pasting text into Gmail or any app, window layouts, snippets, watched folders, local apps like Fusion / KiCad, and a
  **second brain** (Claude Code on your Claude plan, or Codex on your ChatGPT plan) for big jobs. See
  [desktop/README.md](desktop/README.md).
- **iPhone app** (`mobile/`, Expo): built in Expo's cloud with your Apple Developer account. See
  [mobile/README.md](mobile/README.md).
- **Web app**: the iPhone app's web build, served by this server at `http://<server>:8765/app`.

**Pairing.** A new phone or computer only needs a 6-digit code. Say **"Hey Notch, pair a new device"** and the
robot reads one out (that's how the first device pairs), or use **Add a device** in Settings on a phone or computer
that's already connected (Notch Desktop also shows a QR code for the iPhone app). The apps redeem the code at
https://notch.heynotch.in unless you tap Change. The admin page `http://<server>:8765/devices` also makes codes and
lists (and unpairs) devices. Tokens are stored hashed in
`data/devices.json`. Once the server is on a website, set `PUBLIC_URL` in `.env` so QR codes point there.

**Notch speaks up on its own** (`server/brief.py`): a short morning brief the first time you talk to it after
`BRIEF_TIME`, a "welcome back" with anything important after `WELCOME_BACK_HOURS` away, and an evening recap at
`RECAP_TIME` if you were around. Typed messages from the phone don't count as being at the desk.

## Device modes (type in the Arduino Serial Monitor)

| Key | Mode | Button |
|-----|------|--------|
| `c` | commands | hold BOOT, talk, release |
| `m` | meeting | tap to start, tap to stop |
| `w` | wake-word clips | tap to start, say "Hey Notch" repeatedly |
| `n` | background clips | tap to start/stop |

## Wake word ("Hey Notch", on the device)

1. Record clips: `w` mode (~100 x "Hey Notch") and `n` mode (~10 min of normal talk, TV, typing, and
   near-misses like "hey", "notch", "not much" - never the wake word itself).
2. `python server/wakeword_export.py` -> 1-second clips in `data/wakeword/edge_impulse/`.
3. [Edge Impulse](https://studio.edgeimpulse.com) (free): new project named **hey_notch** ->
   Data acquisition -> Upload data -> all files in that folder, label "Infer from filename", auto split.
4. Create impulse: window 1000 ms, stride 250 ms, 16000 Hz -> **Audio (MFCC)** -> **Classification**.
   Generate features, train (default settings, int8). Check the test accuracy.
5. Deployment -> **Arduino library** -> Build. In Arduino IDE: Sketch -> Include Library -> Add .ZIP Library.
6. In `firmware/notch_voice/wake.h` set `WAKE_WORD 1`, upload. Say "Hey Notch".
   Serial `d` shows scores; tune `WAKE_THRESHOLD`. `k` turns it off/on.

## Switching services

Set in `.env`, no code changes: `STT_PROVIDER`, `MEETING_PROVIDER` (soniox | fish), `TTS_PROVIDER` (fish | none;
none turns speaking off). Notch's voice is Fish Audio: pick the voice in the apps or on the admin page's Voice page.
To add a service, copy a file in `server/stt/` or `server/tts/` and register it in that folder's `__init__.py`.
