#!/usr/bin/env bash
# =================================================================================================
# THE UPDATER MANIFEST AND THE KEY-PAIR PREFLIGHT - `desktop-update-manifest.sh`,
# `desktop-updater-preflight.sh` (docs/wiki/desktop-app.md#updates). Each case runs the real script.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST="$HERE/../desktop-update-manifest.sh"
PREFLIGHT="$HERE/../desktop-updater-preflight.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

fresh() { rm -rf "$TMP/d" "$TMP/latest.json"; mkdir -p "$TMP/d"; }
art() { printf 'bin' > "$TMP/d/$1"; printf 'SIG-%s\n' "$1" > "$TMP/d/$1.sig"; }
run() { bash "$MANIFEST" "$TMP/d" 1.2.3 acme/canari "$TMP/latest.json" >"$TMP/out" 2>&1; RC=$?; }

fresh
art Canari_1.2.3_windows.setup.exe
art Canari_1.2.3_linux.AppImage
art Canari_1.2.3_macos.app.tar.gz
run
if [ "$RC" = 0 ] \
  && [ "$(jq -r '.platforms["windows-x86_64"].url' "$TMP/latest.json")" = 'https://github.com/acme/canari/releases/download/v1.2.3/Canari_1.2.3_windows.setup.exe' ] \
  && [ "$(jq -r '.platforms["windows-x86_64"].signature' "$TMP/latest.json")" = 'SIG-Canari_1.2.3_windows.setup.exe' ] \
  && [ "$(jq -r '.version' "$TMP/latest.json")" = 1.2.3 ] \
  && [ "$(jq -r '.platforms | keys | join(",")' "$TMP/latest.json")" = 'darwin-aarch64,darwin-x86_64,linux-x86_64,windows-x86_64' ]; then
  pass 'a full set maps every platform to its asset URL and signature text'
else fail 'the manifest of a full set is wrong'; fi

fresh
art Canari_1.2.3_windows.setup.exe
art Canari_1.2.3_linux.AppImage
run
if [ "$RC" = 0 ] && [ "$(jq -r '.platforms | keys | join(",")' "$TMP/latest.json")" = 'linux-x86_64,windows-x86_64' ]; then
  pass 'macOS alone may be absent (its leg is optional)'
else fail 'a missing macOS leg broke the manifest'; fi

fresh
art Canari_1.2.3_linux.AppImage
run
if [ "$RC" != 0 ] && grep -q 'no signed Windows' "$TMP/out" && [ ! -e "$TMP/latest.json" ]; then
  pass 'a missing Windows installer refuses to write a manifest'
else fail 'a manifest was written without Windows'; fi

fresh
art Canari_1.2.3_windows.setup.exe
printf 'bin' > "$TMP/d/Canari_1.2.3_linux.AppImage"
run
if [ "$RC" != 0 ] && grep -q 'no signed Linux' "$TMP/out"; then pass 'an AppImage without its signature is refused'
else fail 'an unsigned AppImage was accepted'; fi

# --- the key-pair preflight ---------------------------------------------------------------------
PUB=$(printf 'untrusted comment: minisign public key: ABCD\nRWQabcdef\n' | base64 -w0 2>/dev/null || printf 'untrusted comment: minisign public key: ABCD\nRWQabcdef\n' | base64)
conf() { printf '{"plugins":{"updater":{"pubkey":"%s"}}}' "$1" > "$TMP/conf.json"; }
# Two stand-in signers: one refuses (wrong password), one signs. Every check below uses the signing one
# unless it says otherwise, since a preflight with no signer at all is itself a refusal.
printf '#!/usr/bin/env bash\necho "Wrong password for that key" >&2\nexit 1\n' > "$TMP/bad-signer"
# shellcheck disable=SC2016  # the signer script must expand $1 itself
printf '#!/usr/bin/env bash\ntouch "$1.sig"\n' > "$TMP/good-signer"
pre() { TAURI_SIGNING_PRIVATE_KEY="$1" SIGNER_CMD="${SIGNER_CMD-bash $TMP/good-signer}" bash "$PREFLIGHT" "$TMP/conf.json" >"$TMP/out" 2>&1; RC=$?; }

conf "$PUB"; pre 'secret'
if [ "$RC" = 0 ]; then pass 'a private key and a minisign public key pass'; else fail 'a complete pair was refused'; fi

conf "$PUB"; pre ''
if [ "$RC" != 0 ] && grep -q 'TAURI_SIGNING_PRIVATE_KEY is not set' "$TMP/out"; then pass 'a missing private key fails and names the secret'
else fail 'a missing private key was accepted'; fi

conf ''; pre 'secret'
if [ "$RC" != 0 ] && grep -q 'pubkey is empty' "$TMP/out"; then pass 'an empty public key fails and names the setting'
else fail 'an empty public key was accepted'; fi

conf 'bm90IGEga2V5'; pre 'secret'
if [ "$RC" != 0 ] && grep -q 'not a minisign public key' "$TMP/out"; then pass 'a public key that is not minisign is refused'
else fail 'garbage was accepted as the public key'; fi

# The key must DECRYPT: a signer that refuses (wrong password) fails the leg; one that signs passes.
conf "$PUB"
SIGNER_CMD="bash $TMP/bad-signer" pre 'secret'
if [ "$RC" != 0 ] && grep -q 'could not sign a test file' "$TMP/out" && grep -q 'Wrong password' "$TMP/out"; then pass 'a key that cannot sign (wrong password) fails before the build'
else fail 'a key that cannot sign was accepted'; fi
SIGNER_CMD="bash $TMP/good-signer" pre 'secret'
if [ "$RC" = 0 ] && grep -q 'updater key pair wired: ok' "$TMP/out"; then pass 'a key that signs passes'
else fail 'a key that signs was refused'; fi
SIGNER_CMD='' pre 'secret'
if [ "$RC" != 0 ] && grep -q 'SIGNER_CMD is unset' "$TMP/out"; then pass 'a preflight given no signer refuses instead of skipping the test-sign'
else fail 'a preflight with no signer passed without test-signing'; fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
