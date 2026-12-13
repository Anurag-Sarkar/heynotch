# Setting up Notch on this Windows PC (for Claude Code)

Paste everything below the line into Claude Code, started in the cloned `heynotch` folder with
`heynotch-private.zip` copied into it. (What the human does is in MOVING.md.)

---

You're setting up **Notch** on this Windows PC. Notch is my desk robot (an ESP32-S3 with a mic, speaker and eyes).
This PC becomes its server; until now everything ran on my Mac. The code is this repo; my private files are in
`heynotch-private.zip` in this folder. Read `README.md`, `MOVING.md` and `PROTOCOL.md` first (skim), then work
through the steps below. This is the first time the server runs on Windows: expect a few Windows-only problems and
fix them in the code (small, focused changes), but tell me what you changed and why.

## Rules
- **Private files:** `.env`, `data/`, `firmware/notch_voice/secrets.h` and anything in `for-windows/` hold my keys,
  tokens, voice and recordings. Never print or show their contents (only check they exist, or change the one line
  I ask for), never commit them (they're in `.gitignore`; keep it that way), never upload them anywhere.
- **Git:** you may commit code fixes on `main` with clear messages, but **never push** unless I say so.
- **Ask before** installing any software (list what and why, I approve once), changing firewall or startup settings,
  or anything that needs admin rights (Windows will show me an admin prompt; tell me when to expect it).
- **Never permanently delete** anything of mine: move to the Recycle Bin, or leave it.
- Don't run the Mac-only scripts (`setup_mac.sh`, `start_mac.sh`, `pack_for_windows.sh`,
  `desktop/scripts/build-native.sh`, `build-whatsapp.sh`).

## Facts you'll need
- Server: Python (FastAPI/uvicorn) in `server/`, started by `start_windows.bat`, port **8765**. It changes into
  `data/` at start (so relative paths there are inside `data/`). Log of everything it does: `data/activity.log`.
  Control website: http://localhost:8765/ (the phone/web app is served at `/app` from `mobile/dist`).
- The robot connects to the server over Wi-Fi at the address in `firmware/notch_voice/secrets.h` (`SERVER_IP`).
- Notch Desktop (`desktop/`, Electron) is the app that gives Notch hands on a computer. It dials out to the server
  (ws `/client`). Its settings live in `%APPDATA%\Notch Desktop\settings.json`. WhatsApp runs inside it
  (`desktop/src/tools/whatsapp.js` + `assets/bin/whatsapp-bridge.exe`), never on the server.
- The Mac stays as a second computer: its Notch Desktop will point at this PC's server. The Mac must not run the
  server any more.
- `.env` is copied from the Mac as is. Settings that only made sense on the Mac (paths) may need adjusting; tell me
  (by key name, not value) if you find any.

## Steps
1. **Check the tools:** `git --version`, `py -3 --version` (need 3.12 or 3.13, 64-bit), `node --version` (LTS),
   `npm --version`. Propose `winget` installs for anything missing (`Python.Python.3.12`, `OpenJS.NodeJS.LTS`)
   and wait for my OK.
2. **Unpack my private files** into this folder:
   `Expand-Archive .\heynotch-private.zip -DestinationPath . -Force`. Check that `.env`, `data\`,
   `firmware\notch_voice\secrets.h` and `for-windows\` now exist (names only).
3. **The server:**
   - Run `setup_windows.bat`. It makes `.venv` and installs `requirements.txt`. If the optional `pyrnnoise` can't
     install, it carries on without it.
   - Start the server in its own window: `Start-Process start_windows.bat`.
   - Wait until http://localhost:8765/ answers 200 (try `Invoke-WebRequest`).
   - Read the console output and the end of `data\activity.log` for errors, and fix any.
4. **Firewall:** ask me, then add an inbound rule so the robot and phone can reach it (admin):
   `New-NetFirewallRule -DisplayName "Notch server" -Direction Inbound -Protocol TCP -LocalPort 8765 -Action Allow -Profile Private`.
   Make sure the network is set to **Private** (Settings › Network › the Wi-Fi › Network profile).
5. **This PC's address:**
   - Find the LAN IPv4 (`Get-NetIPAddress -AddressFamily IPv4`, the Wi-Fi or Ethernet one, e.g. 192.168.1.x) and tell me.
   - Change only the `SERVER_IP` line in `firmware\notch_voice\secrets.h` to it, and show me just that one line.
   - Remind me to reserve this address in the router, and to flash the robot (see MOVING.md).
6. **The phone/web app:** `cd mobile; npm ci; npx expo export --platform web`. Then check
   http://localhost:8765/app answers.
7. **Notch Desktop:**
   - If `for-windows\Notch Desktop Setup.exe` exists:
     - First copy `for-windows\notch-desktop-settings.json` to `%APPDATA%\Notch Desktop\settings.json` (make the
       folder). Do this before the app's first start, so it keeps my routines, folders and tool choices.
     - Then start the installer. SmartScreen will warn (unsigned): I click More info › Run anyway.
   - If there's no installer: `cd desktop; npm ci; npx electron-builder --win`, then run the .exe it makes in
     `desktop\dist\`.
   - When it's running, check that `data\activity.log` shows "computer connected: Windows PC".
8. **Optional check of the desktop tools on Windows:** `cd desktop; npm ci; $env:NOTCH_SELFTEST=1; npx electron .`.
   It runs file, convert and image tools on a throwaway folder and prints a pass/fail report. It never connects to
   the real server unless `NOTCH_SERVER` is set, so don't set it. Fix real failures; Mac-only checks may be skipped
   on Windows.
9. **WhatsApp on this PC.** The Windows WhatsApp program (`desktop\assets\bin\whatsapp-bridge.exe`) wasn't built
   on the Mac. Ask me which way:
   - **(a) Build it here:**
     - install Go (`winget install GoLang.Go`) and MSYS2 (`winget install MSYS2.MSYS2`);
     - `C:\msys64\usr\bin\bash -lc "pacman -S --noconfirm mingw-w64-ucrt-x86_64-gcc"`, and add `C:\msys64\ucrt64\bin`
       to PATH for the build;
     - `cd integrations\whatsapp\whatsapp-bridge; $env:CGO_ENABLED=1; go build -o ..\..\..\desktop\assets\bin\whatsapp-bridge.exe .`;
     - rebuild and reinstall Notch Desktop as in step 7 (the Windows build includes `whatsapp-bridge.exe`).
   - **(b) Leave WhatsApp on the Mac for now:** the Mac's Notch Desktop keeps holding it.
   - After (a), I link it myself in Notch Desktop › Settings › WhatsApp (QR code).
10. **Start with Windows:** ask me, then put a shortcut to `start_windows.bat` in `shell:startup`. Notch Desktop
    already starts at login.
11. **Report back:**
    - this PC's address;
    - what's running and what you checked;
    - any code you changed;
    - what's left for me: router reservation, flashing the robot, WhatsApp, pairing the phone, pointing the Mac's
      Notch Desktop at `http://<this PC>:8765`, deleting the zip.
