#!/usr/bin/env bash
# =================================================================================================
# THE STABLE'S VERSION-LESS ALIASES - `desktop-stable-aliases.sh`. The web app links the names
# `Canari_windows.setup.exe` etc. under `releases/latest/download/`; each case runs the real script.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../desktop-stable-aliases.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

fresh() { rm -rf "$TMP/d"; mkdir -p "$TMP/d"; }
put() { printf '%s' "$2" > "$TMP/d/$1"; }
run() { bash "$SCRIPT" "$TMP/d" 1.2.3 >"$TMP/out" 2>&1; RC=$?; }

fresh
put Canari_1.2.3_windows.setup.exe win
put Canari_1.2.3_windows.setup.exe.sig sig
put Canari_1.2.3_macos.dmg mac
put Canari_1.2.3_linux.AppImage app
put Canari_1.2.3_linux.deb deb
run
if [ "$RC" = 0 ] && [ "$(cat "$TMP/d/Canari_windows.setup.exe")" = win ] && [ "$(cat "$TMP/d/Canari_macos.dmg")" = mac ] \
  && [ "$(cat "$TMP/d/Canari_linux.AppImage")" = app ] && [ "$(cat "$TMP/d/Canari_linux.deb")" = deb ] \
  && [ ! -e "$TMP/d/Canari_windows.setup.exe.sig" ]; then
  pass 'every installer gets its alias (a copy), and the updater signature is not aliased'
else fail 'an alias is missing or wrong'; fi

fresh
put Canari_1.2.3_windows.setup.exe win
run
if [ "$RC" = 0 ] && [ -e "$TMP/d/Canari_windows.setup.exe" ] && [ ! -e "$TMP/d/Canari_macos.dmg" ]; then
  pass 'an absent optional leg (macOS) simply has no alias'
else fail 'an absent optional leg broke the aliases'; fi

fresh
put Canari_1.2.3_linux.AppImage app
run
if [ "$RC" != 0 ] && grep -q 'no Windows installer' "$TMP/out"; then pass 'no Windows installer fails: the web line would 404'
else fail 'a stable without a Windows installer was accepted'; fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
