#!/usr/bin/env bash
# =================================================================================================
# THE DESKTOP COLLECTION STEP - `desktop-collect.sh`. v1.12.4-alpha.5's Linux leg walked into the
# AppImage bundler's own `tools/` helper and refused a duplicate. Each case builds a fake bundle tree
# and runs the real script.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../desktop-collect.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

fresh() { rm -rf "$TMP/b" "$TMP/o"; mkdir -p "$TMP/b"; }
touch_in() { mkdir -p "$TMP/b/$(dirname "$1")"; : > "$TMP/b/$1"; }
run() { bash "$SCRIPT" "$TMP/b" "$TMP/o" 1.2.3-alpha.1 "$1" >"$TMP/out" 2>&1; RC=$?; }

fresh
touch_in appimage/Canari_1.2.3_amd64.AppImage
touch_in appimage/tools/linuxdeploy-plugin-appimage.AppImage
touch_in appimage/Canari.AppDir/usr/bin/canari
touch_in deb/Canari_1.2.3_amd64.deb
run linux
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_linux.AppImage" ] \
  && [ -e "$TMP/o/Canari_1.2.3-alpha.1_linux.deb" ] && [ "$(find "$TMP/o" -type f | wc -l)" = 2 ]; then
  pass 'a tools/ AppImage helper is not an installer: exactly one AppImage and one deb'
else fail 'the tools/ AppImage helper was collected or the real installers were not'; fi

fresh
touch_in nsis/Canari_1.2.3_x64-setup.exe
run windows
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_windows.setup.exe" ]; then pass 'a Windows NSIS installer is named for its platform'
else fail 'the NSIS installer was not collected'; fi

fresh
touch_in dmg/Canari_1.2.3_universal.dmg
run macos
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_macos.dmg" ]; then pass 'a macOS dmg is collected'
else fail 'the dmg was not collected'; fi

fresh
touch_in appimage/A.AppImage
touch_in appimage/B.AppImage
run linux
if [ "$RC" != 0 ] && grep -q 'two bundles map' "$TMP/out"; then pass 'two real installers for one name are still refused'
else fail 'a genuine duplicate was not refused'; fi

fresh
touch_in appimage/tools/linuxdeploy-plugin-appimage.AppImage
run linux
if [ "$RC" != 0 ] && grep -q 'no installer' "$TMP/out"; then pass 'a tree holding only the helper is "no installer", not a success'
else fail 'a helper-only tree was accepted'; fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
