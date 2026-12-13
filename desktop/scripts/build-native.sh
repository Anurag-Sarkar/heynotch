#!/bin/bash
# Builds the small native helpers in src/native into assets/bin (Mac only; the Command Line Tools are enough, no Xcode).
#   bash scripts/build-native.sh
# notch-cutout (remove_background): a universal binary (Apple silicon + Intel) that runs on macOS 12+ and
# cuts out subjects on macOS 14+. Packaged apps need "assets/bin/**" in package.json build.asarUnpack so it can run.
# notch-record (meeting recorder) needs macOS 13+ (ScreenCaptureKit audio); on macOS 12 it won't launch at all.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname)" != "Darwin" ]; then echo "Native helpers are Mac-only; nothing to build here."; exit 0; fi
command -v swiftc >/dev/null || { echo "swiftc not found: install the Command Line Tools (xcode-select --install)"; exit 1; }

OUT="assets/bin"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

# build <name> <oldest macOS>: src/native/<name>.swift -> assets/bin/notch-<name>, universal, ad-hoc signed
build() {
  local name="$1" macos="$2"
  for arch in arm64 x86_64; do
    swiftc -O -swift-version 5 -target "$arch-apple-macos$macos" "src/native/$name.swift" -o "$TMP/notch-$name-$arch"
  done
  lipo -create "$TMP/notch-$name-arm64" "$TMP/notch-$name-x86_64" -output "$OUT/notch-$name"
  codesign --force --sign - "$OUT/notch-$name" 2>/dev/null || true   # ad-hoc; electron-builder re-signs when packaging
  chmod +x "$OUT/notch-$name"
  echo "Built $OUT/notch-$name ($(lipo -archs "$OUT/notch-$name"), macOS $macos+)"
}

build cutout 12.0   # remove_background
build clicks 12.0   # the notch pill closes when you click outside it
build record 13.0   # meeting recorder: system audio (ScreenCaptureKit) + microphone, mixed into a 16 kHz WAV
