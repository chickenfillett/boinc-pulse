#!/bin/bash
# Portable dev-build helper for BOINC Pulse.
# Usage: bash scripts/build-dev.sh [--windows]
# Builds the Tauri app with an ancient build timestamp so the updater path can
# be exercised locally, then copies the artifact to ~/Downloads.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export BOINC_PULSE_BUILD_TIME="2000-01-01T00:00:00Z"
echo "Building BOINC Pulse dev release (build_time=$BOINC_PULSE_BUILD_TIME)…"
pnpm tauri build "$@"

DEST="$HOME/Downloads"
mkdir -p "$DEST"
case "$(uname -s)" in
  Darwin)
    cp -R src-tauri/target/release/bundle/macos/"BOINC Pulse.app" "$DEST/" 2>/dev/null || true
    cp src-tauri/target/release/bundle/dmg/*.dmg "$DEST/" 2>/dev/null || true
    ;;
  Linux)
    cp src-tauri/target/release/bundle/appimage/*.AppImage "$DEST/" 2>/dev/null || true
    ;;
  MINGW*|MSYS*|CYGWIN*)
    cp src-tauri/target/release/boinc-pulse.exe "$DEST/BOINC-Pulse-dev.exe"
    ;;
esac
echo "Done — artifacts copied to $DEST"
