#!/usr/bin/env bash
# =================================================================================================
# THE DESKTOP SIGNING DECISION - `desktop-signing.sh`. Opt-in by secret, never a silent fallback:
# none = a warning naming each secret, partial = an error, complete = the leg signs. Each case runs
# the real script with an isolated environment.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../desktop-signing.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

MAC_ALL=(MACOS_DEVID_CERTIFICATE_BASE64=Y2VydA== MACOS_DEVID_CERTIFICATE_PASSWORD=pw MACOS_DEVID_SIGNING_IDENTITY="Developer ID Application: X (ABCDE12345)"
  APP_STORE_CONNECT_KEY_ID=KEYID12345 APP_STORE_CONNECT_ISSUER_ID=issuer APP_STORE_CONNECT_API_KEY_P8=a2V5)

mkdir -p "$TMP/bin"
cat > "$TMP/bin/security" <<'STUB'
#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
case "$1" in
  import) [ -z "${STUB_IMPORT_FAIL:-}" ] || { echo "SecKeychainItemImport: The user name or passphrase you entered is not correct." >&2; exit 1; } ;;
  find-identity) echo "  1) ABCDEF \"${STUB_IDENTITY:-Developer ID Application: X (ABCDE12345)}\"" ;;
  list-keychains) echo "    \"/Users/r/login.keychain-db\"" ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/security"

run() { # <args...> ; env additions come from the array EXTRA
  : > "$TMP/env"; : > "$TMP/outputs"
  env -i PATH="$TMP/bin:$PATH" STUB_LOG="$TMP/stub.log" GITHUB_ENV="$TMP/env" GITHUB_OUTPUT="$TMP/outputs" RUNNER_TEMP="$TMP" "${EXTRA[@]}" \
    bash "$SCRIPT" "$@" >"$TMP/out" 2>&1
  RC=$?
}

EXTRA=()
run macos
if [ "$RC" = 0 ] && grep -q '::warning' "$TMP/out" && grep -q 'MACOS_DEVID_CERTIFICATE_BASE64' "$TMP/out" && [ ! -s "$TMP/env" ]; then
  pass 'macOS with no secret: a warning naming them, nothing exported, the build goes on'
else fail 'macOS with no secret was silent or exported something'; fi

EXTRA=("${MAC_ALL[@]}")
run macos
if [ "$RC" = 0 ] && ! grep -q '^APPLE_CERTIFICATE' "$TMP/env" && grep -q '^APPLE_SIGNING_IDENTITY=Developer ID' "$TMP/env" && grep -q '^APPLE_API_KEY=KEYID12345$' "$TMP/env" \
  && grep -q '^APPLE_API_ISSUER=issuer$' "$TMP/env" && [ "$(cat "$TMP/AuthKey_KEYID12345.p8")" = key ]; then
  pass 'macOS with every secret: identity exported (no APPLE_CERTIFICATE, Tauri imports nothing), notarization key decoded'
else fail 'macOS with every secret did not export the Tauri variables'; fi

EXTRA=("${MAC_ALL[@]:0:2}")
run macos
if [ "$RC" != 0 ] && grep -q '::error' "$TMP/out" && grep -q 'MACOS_DEVID_SIGNING_IDENTITY' "$TMP/out" && [ ! -s "$TMP/env" ]; then
  pass 'macOS half-wired certificate: an error naming the missing secret, nothing exported'
else fail 'a half-wired macOS certificate was accepted'; fi

EXTRA=("${MAC_ALL[@]:0:3}")
run macos
if [ "$RC" != 0 ] && grep -q 'APP_STORE_CONNECT' "$TMP/out" && [ ! -s "$TMP/env" ]; then
  pass 'macOS certificate without the notarization key: an error, nothing exported'
else fail 'a certificate without a notarization key was accepted'; fi

# THE iOS BUILD'S SECRETS ALREADY EXIST: alone they must not make macOS signing "half-wired" (the review's blocker).
EXTRA=("${MAC_ALL[@]:3:3}")
run macos
if [ "$RC" = 0 ] && grep -q '::warning' "$TMP/out" && [ ! -s "$TMP/env" ]; then
  pass 'only the App Store Connect secrets set: a warning, exit 0, nothing exported'
else fail 'the iOS secrets alone broke an unsigned macOS build'; fi

EXTRA=("MACOS_DEVID_CERTIFICATE_BASE64=Y2Vy
dA==" "${MAC_ALL[@]:1:5}")
run macos
if [ "$RC" = 0 ] && grep -q 'p12 decoded, 4 bytes' "$TMP/out"; then
  pass 'a line-wrapped base64 certificate is decoded whole'
else fail 'a wrapped certificate was not decoded'; fi

# THE ROOT OF THE 2026-12-31 FAILURE: a password secret saved with a trailing newline must reach `security import -P` clean.
EXTRA=("${MAC_ALL[@]:0:1}" "MACOS_DEVID_CERTIFICATE_PASSWORD=pw
" "${MAC_ALL[@]:2:4}")
: > "$TMP/stub.log"
run macos
if [ "$RC" = 0 ] && grep -q -- '-P pw -T' "$TMP/stub.log" && grep -q '::warning title=macOS certificate password had CR/LF' "$TMP/out"; then
  pass 'a password with a trailing newline is stripped and the import gets it clean (warning names it)'
else fail 'a newline in the password reached security import'; fi

# The import is explicit and the keychain is put on the search list, with the partition list set for codesign.
EXTRA=("${MAC_ALL[@]}")
: > "$TMP/stub.log"
run macos
if [ "$RC" = 0 ] && grep -q '^create-keychain' "$TMP/stub.log" && grep -q '^set-key-partition-list' "$TMP/stub.log" && grep -q '^list-keychains -d user -s ' "$TMP/stub.log"; then
  pass 'the p12 goes into a temporary keychain, partition list set, keychain on the search list'
else fail 'the keychain steps did not run'; fi

# A refused import accuses, exports nothing, fails the leg.
EXTRA=("${MAC_ALL[@]}" STUB_IMPORT_FAIL=1)
run macos
if [ "$RC" != 0 ] && grep -q '::error title=macOS certificate import FAILED' "$TMP/out" && ! grep -q pw "$TMP/out" && [ ! -s "$TMP/env" ]; then
  pass 'a refused import: an accusing error carrying the cause, no secret printed, nothing exported'
else fail 'a refused import was swallowed or leaked'; fi

# An imported p12 without the named identity fails too.
EXTRA=("${MAC_ALL[@]}" STUB_IDENTITY="Someone Else")
run macos
if [ "$RC" != 0 ] && grep -q 'identity not in the imported keychain' "$TMP/out"; then
  pass 'an identity missing from the keychain is an error'
else fail 'a missing identity was accepted'; fi

EXTRA=()
run windows false
if [ "$RC" = 0 ] && grep -q '::warning' "$TMP/out" && grep -q 'SIGNPATH_API_TOKEN' "$TMP/out" && grep -q 'enabled=false' "$TMP/outputs"; then
  pass 'a stable with no SignPath secret: a warning naming them, signing off'
else fail 'a stable without SignPath secrets was silent'; fi

EXTRA=(SIGNPATH_API_TOKEN=t SIGNPATH_ORGANIZATION_ID=o)
run windows false
if [ "$RC" = 0 ] && grep -q 'enabled=true' "$TMP/outputs"; then pass 'a stable with both SignPath secrets signs'
else fail 'a stable with both SignPath secrets did not sign'; fi

run windows true
if [ "$RC" = 0 ] && grep -q 'enabled=false' "$TMP/outputs"; then pass 'a pre-release is never sent to SignPath, secrets or not'
else fail 'a pre-release was sent to SignPath'; fi

EXTRA=(SIGNPATH_API_TOKEN=t)
run windows false
if [ "$RC" != 0 ] && grep -q '::error' "$TMP/out" && grep -q 'SIGNPATH_ORGANIZATION_ID' "$TMP/out"; then pass 'SignPath half-wired: an error naming the missing secret'
else fail 'a half-wired SignPath signing was accepted'; fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
