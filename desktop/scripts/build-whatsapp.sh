#!/bin/bash
# Builds the WhatsApp bridge (integrations/whatsapp/whatsapp-bridge, Go) into assets/bin for the desktop app.
#   bash scripts/build-whatsapp.sh
# Mac: a universal binary (Apple silicon + Intel) at assets/bin/whatsapp-bridge, ad-hoc signed
#      (electron-builder re-signs it when packaging). Needs Go and the Command Line Tools (clang, lipo).
# Windows: assets/bin/whatsapp-bridge.exe, cross-compiled from the Mac. The bridge uses mattn/go-sqlite3 (C code,
#      CGO), so this needs a Windows C compiler: mingw-w64 (x86_64-w64-mingw32-gcc) or zig. If neither is
#      installed the Windows build is skipped (nothing is installed for you).
# package.json already unpacks assets/bin/** from the asar and keeps each platform's binary out of the other's build.
set -euo pipefail
cd "$(dirname "$0")/.."
DESKTOP="$PWD"
SRC="$(cd "$DESKTOP/../integrations/whatsapp/whatsapp-bridge" && pwd)"
OUT="$DESKTOP/assets/bin"
MACOS_MIN="13.0"   # Go 1.27's runtime is built for macOS 13+, so the bridge can't run on macOS 12 anyway
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

command -v go >/dev/null || { echo "go not found: install Go (https://go.dev/dl/ or brew install go)"; exit 1; }
echo "Go: $(go version)   source: $SRC"

# Common flags: no local paths in the binary, smaller binary (no symbol table / DWARF).
GOFLAGS_BUILD=(-trimpath -ldflags "-s -w")

# ---- macOS: arm64 + amd64 -> universal -----------------------------------------------------------------------
if [ "$(uname)" = "Darwin" ]; then
  command -v clang >/dev/null || { echo "clang not found: install the Command Line Tools (xcode-select --install)"; exit 1; }
  for arch in arm64 amd64; do
    carch="$arch"; [ "$arch" = "amd64" ] && carch="x86_64"
    echo "Building darwin/$arch ..."
    ( cd "$SRC" && \
      CGO_ENABLED=1 GOOS=darwin GOARCH="$arch" \
      CC="clang -arch $carch -mmacosx-version-min=$MACOS_MIN" \
      CGO_CFLAGS="-O2 -mmacosx-version-min=$MACOS_MIN" \
      CGO_LDFLAGS="-mmacosx-version-min=$MACOS_MIN" \
      MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN" \
      go build "${GOFLAGS_BUILD[@]}" -o "$TMP/whatsapp-bridge-$arch" . )
  done
  lipo -create "$TMP/whatsapp-bridge-arm64" "$TMP/whatsapp-bridge-amd64" -output "$TMP/whatsapp-bridge"
  codesign -s - -f "$TMP/whatsapp-bridge"
  chmod +x "$TMP/whatsapp-bridge"
  mv -f "$TMP/whatsapp-bridge" "$OUT/whatsapp-bridge"   # replace (not overwrite in place) in case one is running
  echo "Built $OUT/whatsapp-bridge ($(lipo -archs "$OUT/whatsapp-bridge"), macOS $MACOS_MIN+, $(du -h "$OUT/whatsapp-bridge" | cut -f1))"
else
  echo "Not on a Mac: skipping the macOS build."
fi

# ---- Windows: amd64 (needs a Windows C compiler for go-sqlite3) -------------------------------------------------
WINCC=""
if command -v x86_64-w64-mingw32-gcc >/dev/null; then
  WINCC="x86_64-w64-mingw32-gcc"
elif command -v zig >/dev/null; then
  WINCC="zig cc -target x86_64-windows-gnu"
fi
if [ -z "$WINCC" ]; then
  echo
  echo "Skipping the Windows build (assets/bin/whatsapp-bridge.exe):"
  echo "  missing a Windows C compiler. mattn/go-sqlite3 is C code (CGO), so GOOS=windows needs one of:"
  echo "    x86_64-w64-mingw32-gcc  (mingw-w64:  brew install mingw-w64)"
  echo "    zig                     (brew install zig)"
  echo "  Install one and run this script again, or build on Windows (Go + MSYS2 mingw-w64 gcc)."
  exit 0
fi
echo "Building windows/amd64 with: $WINCC ..."
( cd "$SRC" && \
  CGO_ENABLED=1 GOOS=windows GOARCH=amd64 CC="$WINCC" \
  go build "${GOFLAGS_BUILD[@]}" -o "$TMP/whatsapp-bridge.exe" . )
mv -f "$TMP/whatsapp-bridge.exe" "$OUT/whatsapp-bridge.exe"
echo "Built $OUT/whatsapp-bridge.exe ($(du -h "$OUT/whatsapp-bridge.exe" | cut -f1))"
