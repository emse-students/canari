#!/usr/bin/env bash
# =================================================================================================
# THE DESKTOP BUILD BAKES ITS ESTATE IN - `native-frontend-env.sh`. A downloaded binary cannot be
# re-pointed, so the assertion that an alpha reads dev and a stable reads production is the one place
# a mistake ships to users. Each case runs the real script and reads what it wrote.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../native-frontend-env.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

# run <prerelease> <app url> <idp url> <client>  -> sets RC and leaves the file in $TMP/env
run() {
  rm -f "$TMP/env"
  IS_PRERELEASE="$1" APP_URL="$2" IDP_URL="$3" IDP_CLIENT="$4" bash "$SCRIPT" "$TMP/env" >"$TMP/out" 2>&1
  RC=$?
}

run true https://dev.canari-emse.fr https://idp.example.org client1
if [ "$RC" = 0 ] && grep -q '^VITE_GATEWAY_URL=https://dev.canari-emse.fr$' "$TMP/env" \
  && grep -q '^VITE_DEPLOY_ENVIRONMENT=development$' "$TMP/env" \
  && grep -q '^VITE_APP_LINK_VERIFIED_BUILD=true$' "$TMP/env"; then
  pass 'an alpha on the dev origin is written, with the dev banner'
else fail 'an alpha on the dev origin was refused or mis-written'; fi

run false https://canari.emse.fr https://idp.example.org client1
if [ "$RC" = 0 ] && ! grep -q 'VITE_DEPLOY_ENVIRONMENT\|VITE_APP_LINK_VERIFIED_BUILD' "$TMP/env" \
  && grep -q '^VITE_AUTHENTIK_CLIENT_ID=client1$' "$TMP/env"; then
  pass 'a stable on the production origin is written, with no dev banner'
else fail 'a stable on the production origin was refused or mis-written'; fi

run false https://canari-emse.fr https://idp.example.org client1
if [ "$RC" = 0 ]; then pass 'the legacy production apex still classifies as production'
else fail 'the legacy production apex was refused for a stable'; fi

run true https://canari.emse.fr https://idp.example.org client1
if [ "$RC" != 0 ] && [ ! -e "$TMP/env" ]; then
  pass 'an alpha pointing at production is refused and writes nothing'
else fail 'an alpha pointing at production was accepted'; fi

run false https://dev.canari-emse.fr https://idp.example.org client1
if [ "$RC" != 0 ] && [ ! -e "$TMP/env" ]; then
  pass 'a stable pointing at dev is refused and writes nothing'
else fail 'a stable pointing at dev was accepted'; fi

run false https://example.com https://idp.example.org client1
if [ "$RC" != 0 ]; then pass 'an unknown origin is refused'; else fail 'an unknown origin was accepted'; fi

for empty in app idp client; do
  case "$empty" in
    app) run false "" https://idp.example.org client1 ;;
    idp) run false https://canari.emse.fr "" client1 ;;
    client) run false https://canari.emse.fr https://idp.example.org "" ;;
  esac
  if [ "$RC" != 0 ] && grep -q 'is empty' "$TMP/out"; then pass "an empty $empty value is named and refused"
  else fail "an empty $empty value was not refused"; fi
done

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
