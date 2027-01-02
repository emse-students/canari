#!/usr/bin/env bash
# =================================================================================================
# A DESKTOP PRE-RELEASE ORDERS BELOW ITS STABLE - `desktop-version-conf.sh` and its one caller,
# `desktop.yml` (docs/wiki/desktop-app.md#updates). The ordering is read with Bun's semver, the same
# rule the updater plugin applies.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../desktop-version-conf.sh"
BASE="$HERE/../../../frontend/src-tauri/tauri.updater.conf.json"
WORKFLOW="$HERE/../../workflows/desktop.yml"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

run() { rm -f "$TMP/out.json"; bash "$SCRIPT" "$BASE" "$1" "$TMP/out.json" >"$TMP/log" 2>&1; RC=$?; }
version() { jq -r '.version' "$TMP/out.json" | tr -d '\r'; }
order() { bun -e 'console.log(Bun.semver.order(process.argv[1], process.argv[2]))' "$1" "$2" | tr -d '\r'; }

run 1.12.5-alpha.3
if [ "$RC" = 0 ] && [ "$(version)" = 1.12.5-alpha.3 ] && [ "$(order "$(version)" 1.12.5)" = -1 ]; then
  pass 'an alpha keeps its suffix and orders below its stable'
else fail 'an alpha does not order below its stable: the stable would never replace it'; fi

if [ "$(jq -r '.bundle.createUpdaterArtifacts' "$TMP/out.json" | tr -d '\r')" = true ]; then
  pass 'the updater artefacts of the base configuration are kept'
else fail 'the base configuration was lost'; fi

run 1.12.5
if [ "$RC" = 0 ] && [ "$(version)" = 1.12.5 ]; then pass 'a stable keeps its version'
else fail 'a stable version was changed'; fi

run 'not-a-version'
if [ "$RC" != 0 ] && [ ! -e "$TMP/out.json" ]; then pass 'a version that is not semver is refused'
else fail 'a version that is not semver was accepted'; fi

if grep -q 'desktop-version-conf.sh' "$WORKFLOW" && grep -q -- '--config src-tauri/tauri.desktop-build.conf.json' "$WORKFLOW"; then
  pass 'desktop.yml builds with the written configuration'
else fail 'desktop.yml does not build with the written configuration'; fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
