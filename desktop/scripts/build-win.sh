#!/bin/bash
# Builds the Windows installer (dist/Notch Desktop Setup <version>.exe) on a Mac.
#   npm run dist:win
# Why a separate copy: the Windows build needs the Windows build of sharp (the image library), and installing it
# here would replace the Mac one you develop with. electron-builder also mangles paths that contain long IDs, so
# the copy lives at a plain path. It downloads Electron for Windows and a small Wine (to stamp the .exe icon) once.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="$PWD"
WORK="/tmp/notch-winbuild"   # a plain path: no long random folder names
rm -rf "$WORK" && mkdir -p "$WORK"
cp -R package.json package-lock.json src assets "$WORK"/
cd "$WORK"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --os=win32 --cpu=x64 --ignore-scripts --no-audit --no-fund
npx electron-builder --win nsis --x64 -c.npmRebuild=false
mkdir -p "$SRC/dist"
cp dist/*.exe "$SRC/dist/"
echo "Windows installer: $(ls "$SRC"/dist/*.exe)"
