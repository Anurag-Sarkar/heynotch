#!/bin/bash
# Moving to the Windows PC (see MOVING.md): the code comes from GitHub, everything else from the zip this makes,
# ~/Desktop/heynotch-private.zip. Unzip it INTO the cloned heynotch folder on the PC. It holds:
#   .env                              your keys
#   data/                             memory, reminders, settings, paired devices, recordings, meetings, wake-word clips,
#                                     voice profile, models (fresh: run this right before you move, with the server off)
#   firmware/notch_voice/secrets.h    the robot's Wi-Fi and the server's address
#   for-windows/Notch Desktop Setup.exe            the desktop app for the PC (built from this Mac)
#   for-windows/notch-desktop-settings.json        your desktop settings, set up for the PC
#   for-windows/PRIVATE-FILES.txt                  what all this is
# Keep the zip private and delete it once the PC is set up.
set -euo pipefail
cd "$(dirname "$0")"
OUT="$HOME/Desktop/heynotch-private.zip"
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/for-windows"

if lsof -nP -iTCP:8765 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Notch's server is still running on this Mac. Stop it first (so data/ is complete and nothing is mid-write),"
  echo "then run this again."
  exit 1
fi

# the desktop app's settings, set up for the PC: its own name, the server on the same machine, no Mac paths
SETTINGS="$HOME/Library/Application Support/Notch Desktop/settings.json"
if [ -f "$SETTINGS" ]; then
  python3 - "$SETTINGS" "$STAGE/for-windows/notch-desktop-settings.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d["serverUrl"] = "http://localhost:8765"
d["label"] = "Windows PC"
d["device"] = "pc"                               # its own name for Notch (the Mac keeps "desktop")
d["token"] = ""                                  # the Mac's pairing stays the Mac's; on the same machine none is needed
d["openAtLogin"] = True
d["whatsapp"] = {"enabled": False}               # link WhatsApp on the PC yourself (Settings > WhatsApp)
for k in ("ffmpegPath", "pandocPath"):
    d[k] = ""                                    # Mac paths: the PC finds its own
d.setdefault("upscaler", {})["realesrganPath"] = ""
json.dump(d, open(sys.argv[2], "w"), indent=1)
PY
fi

# the Windows installer of Notch Desktop (build it first with: cd desktop && npm run dist:win)
EXE="$(ls -t desktop/dist/*.exe 2>/dev/null | head -1 || true)"
if [ -n "$EXE" ]; then
  cp "$EXE" "$STAGE/for-windows/Notch Desktop Setup.exe"
else
  echo "(no Windows installer in desktop/dist: run 'npm run dist:win' in desktop/ to include it; Claude can also build it on the PC)"
fi

cat > "$STAGE/for-windows/PRIVATE-FILES.txt" <<'TXT'
heynotch: the private files that are NOT on GitHub
==================================================
Unzip this INTO the cloned heynotch folder (the one with server/, desktop/, mobile/). You get:

  .env                              your API keys and settings
  data/                             everything Notch has learned and recorded (memory, reminders, alerts, settings,
                                    paired devices, recordings, meetings, wake-word clips, voice profile, models)
  firmware/notch_voice/secrets.h    the robot's Wi-Fi name and password and the server's address
  for-windows/                      the desktop app installer and your desktop settings for the PC

Keep this zip private (keys, your voice, your recordings) and delete it after setting up the PC.
The old server-side WhatsApp link is not included: link WhatsApp in Notch Desktop on the PC (Settings > WhatsApp).
TXT

rm -f "$OUT"
zip -qr "$OUT" .env data firmware/notch_voice/secrets.h -x "*.DS_Store" "data/debug/*"
(cd "$STAGE" && zip -qr "$OUT" for-windows)
rm -rf "$STAGE"
echo "Made $OUT ($(du -h "$OUT" | cut -f1)). Copy it to the PC (USB stick or AirDrop to a phone, not a public place)."
