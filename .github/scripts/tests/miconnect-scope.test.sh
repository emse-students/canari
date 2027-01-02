#!/usr/bin/env bash
#
# Does the MiConnect job run when something it boots or runs changed, and only then?
#
# Drives the REAL `ci-scopes.sh` against a throwaway git repository: one commit per case, the script
# asked about that commit alone. The compose file, the sign-in pages' override, the layout check and
# the Chrome driver it launches must say `miconnect=true`; a docs or an application change must not.
#
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2015
set -uo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
bad() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work" || exit 1
git init -q .
git config user.email test@example.org
git config user.name test
git config commit.gpgsign false
git config core.autocrlf false
mkdir -p .github/scripts
cp "$repo_root/.github/scripts/ci-scopes.sh" .github/scripts/
mkdir -p .github/workflows && echo "name: CI" > .github/workflows/ci.yml
echo base > base.txt
git add -A && git commit -q -m base

# case <expected> <path>: commits a change to <path> and reads the script's verdict for that commit.
case_() {
  local want="$1" path="$2" got
  mkdir -p "$(dirname "$path")"
  echo "$RANDOM" >> "$path"
  git add -A && git commit -q -m "touch $path"
  got="$(CI_WORKFLOW=.github/workflows/ci.yml bash .github/scripts/ci-scopes.sh HEAD~1 HEAD 2>/dev/null | sed -n 's/^miconnect=//p')"
  [ "$got" = "$want" ] && ok "miconnect=$want for $path" || bad "miconnect=$got for $path, expected $want"
}

echo "the MiConnect job runs on what it boots and runs:"
case_ true infrastructure/authentik/compose.yml
case_ true infrastructure/authentik/custom-templates/if/error.html
case_ true tools/miconnect-layout/check.mjs
case_ true tools/headless-chrome/chrome.mjs
echo "and not on what it does not:"
case_ false docs/wiki/infrastructure/authentik.md
case_ false apps/core-service/src/main.ts

echo
if [ "$FAIL" -gt 0 ]; then echo "FAILED: $FAIL case(s)"; exit 1; fi
echo "OK: the MiConnect scope fires on what the job reads and on nothing else ($PASS cases)."
