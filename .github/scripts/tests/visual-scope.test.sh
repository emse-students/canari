#!/usr/bin/env bash
#
# Does the visual-diff job run when something the interface DRAWS changed, and only then?
#
# Drives the REAL `ci-scopes.sh` against a throwaway git repository: one commit per case, the script
# asked about that commit alone. A docs-only, a test-only and a backend-only change must say
# `visual=false` (the job is skipped); a style token, a component, a message, a static asset and the
# shooter itself must say `visual=true`.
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
  got="$(CI_WORKFLOW=.github/workflows/ci.yml bash .github/scripts/ci-scopes.sh HEAD~1 HEAD 2>/dev/null | sed -n 's/^visual=//p')"
  [ "$got" = "$want" ] && ok "visual=$want for $path" || bad "visual=$got for $path, expected $want"
}

echo "the visual diff runs on what the interface draws:"
case_ true frontend/src/app.css
case_ true frontend/src/lib/components/ui/Button.svelte
case_ true frontend/messages/fr.json
case_ true frontend/static/logo.svg
case_ true frontend/src/lib/demo/fixtures/posts.ts
case_ true tools/demo-screenshots/screens.mjs
echo "and not on what it does not:"
case_ false docs/wiki/frontend/demo-mode.md
case_ false changelog.d/some-change.md
case_ false frontend/src/lib/utils/format.test.ts
case_ false apps/core-service/src/main.ts

echo
if [ "$FAIL" -gt 0 ]; then echo "FAILED: $FAIL case(s)"; exit 1; fi
echo "OK: the visual scope fires on what is drawn and on nothing else ($PASS cases)."
