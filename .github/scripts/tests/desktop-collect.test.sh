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
touch_in appimage/Canari_1.2.3_amd64.AppImage.sig
touch_in appimage/tools/linuxdeploy-plugin-appimage.AppImage
touch_in appimage/Canari.AppDir/usr/bin/canari
touch_in deb/Canari_1.2.3_amd64.deb
run linux
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_linux.AppImage" ] \
  && [ -e "$TMP/o/Canari_1.2.3-alpha.1_linux.deb" ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_linux.AppImage.sig" ] && [ "$(find "$TMP/o" -type f | wc -l)" = 3 ]; then
  pass 'a tools/ AppImage helper is not an installer: one AppImage with its signature, and one deb'
else fail 'the tools/ AppImage helper was collected or the real installers were not'; fi

fresh
touch_in nsis/Canari_1.2.3_x64-setup.exe
touch_in nsis/Canari_1.2.3_x64-setup.exe.sig
run windows
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_windows.setup.exe" ] \
  && [ -e "$TMP/o/Canari_1.2.3-alpha.1_windows.setup.exe.sig" ]; then pass 'a Windows NSIS installer is named for its platform, with its signature'
else fail 'the NSIS installer or its signature was not collected'; fi

fresh
touch_in nsis/Canari_1.2.3_x64-setup.exe
run windows
if [ "$RC" != 0 ] && grep -q 'no signature file' "$TMP/out"; then pass 'an updater file without its .sig fails the leg (a build that signed nothing)'
else fail 'an unsigned updater file was accepted'; fi

fresh
touch_in macos/Canari.app.tar.gz
touch_in macos/Canari.app.tar.gz.sig
touch_in dmg/Canari_1.2.3_universal.dmg
run macos
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_macos.app.tar.gz.sig" ] \
  && [ -e "$TMP/o/Canari_1.2.3-alpha.1_macos.dmg" ]; then pass 'the macOS updater archive travels with its signature, beside the dmg'
else fail 'the macOS updater archive was not collected'; fi

fresh
touch_in dmg/Canari_1.2.3_universal.dmg
run macos
if [ "$RC" = 0 ] && [ -e "$TMP/o/Canari_1.2.3-alpha.1_macos.dmg" ]; then pass 'a macOS dmg is collected'
else fail 'the dmg was not collected'; fi

fresh
touch_in appimage/A.AppImage
touch_in appimage/A.AppImage.sig
touch_in appimage/B.AppImage
touch_in appimage/B.AppImage.sig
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
