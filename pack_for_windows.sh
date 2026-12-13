#!/bin/bash
# Packs everything the Windows PC needs into ~/Desktop/Notch-for-Windows.zip (see MOVING.md).
# Leaves out what only works on this Mac (.venv, node_modules, the Mac WhatsApp bridge build) and build/cache folders.
# The zip holds your keys, WhatsApp login and device tokens: keep it private and delete it after the move.
set -euo pipefail
cd "$(dirname "$0")"
OUT="$HOME/Desktop/Notch-for-Windows.zip"
STAGE="$(mktemp -d)/for-windows"
mkdir -p "$STAGE"

if lsof -nP -iTCP:8765 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Notch's server is still running on this Mac. Stop it first (so data/ is complete), then run this again."
  exit 1
fi

# the desktop app's settings, set up for the PC (same server on localhost, a new name)
SETTINGS="$HOME/Library/Application Support/Notch Desktop/settings.json"
if [ -f "$SETTINGS" ]; then
  python3 - "$SETTINGS" "$STAGE/notch-desktop-settings.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
d["serverUrl"] = "http://localhost:8765"
d["label"] = "Windows PC"
d["device"] = "pc"                               # its own tool prefix (the Mac keeps "desktop")
d["token"] = ""                                  # the Mac's pairing stays the Mac's; on the same machine none is needed
d["openAtLogin"] = True
for k in ("ffmpegPath", "pandocPath"):
    d[k] = ""                                    # Mac paths: the PC finds its own
d.setdefault("upscaler", {})["realesrganPath"] = ""
json.dump(d, open(sys.argv[2], "w"), indent=1)
PY
fi

# the Windows installer of Notch Desktop
EXE="$(ls -t desktop/dist/*.exe 2>/dev/null | head -1 || true)"
if [ -n "$EXE" ]; then cp "$EXE" "$STAGE/Notch Desktop Setup.exe"; else echo "(no Windows installer found in desktop/dist: run 'npm run dist:win' in desktop/ to include it)"; fi

rm -f "$OUT"
NAME="$(basename "$PWD")"
cd ..
zip -qr "$OUT" "$NAME" \
  -x "$NAME/.venv/*" "$NAME/*/node_modules/*" "$NAME/archive/*" "*/__pycache__/*" "*.pyc" "*/.DS_Store" \
     "$NAME/desktop/dist/*" "$NAME/mobile/.expo/*" "$NAME/data/debug/*" \
     "$NAME/integrations/whatsapp/whatsapp-bridge/whatsapp-bridge" "$NAME/integrations/whatsapp/whatsapp-bridge/main.go.orig"
cd "$(dirname "$STAGE")"
zip -qr "$OUT" "for-windows"
rm -rf "$(dirname "$STAGE")"
echo "Made $OUT ($(du -h "$OUT" | cut -f1)). Copy it to the PC and follow MOVING.md."
