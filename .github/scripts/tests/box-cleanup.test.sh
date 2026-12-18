#!/usr/bin/env bash
# box-cleanup.sh deletes only its allowlist, only on a self-hosted runner, and never a root it cannot trust.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 1
failures=0
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT

mk() {
  rm -rf "${t:?}/cache" "${t:?}/home"
  mkdir -p "$t/cache/node/24" "$t/cache/bun/1" "$t/cache/python/3" "$t/home/.bun" "$t/home/.npm" "$t/home/keep"
}
exists() { [ -e "$1" ]; }

mk
RUNNER_ENVIRONMENT=self-hosted RUNNER_TOOL_CACHE="$t/cache" HOME="$t/home" bash .github/scripts/box-cleanup.sh 2>/dev/null
if ! exists "$t/cache/node" && ! exists "$t/cache/bun" && ! exists "$t/home/.bun" && ! exists "$t/home/.npm" \
  && exists "$t/cache/python/3" && exists "$t/home/keep"; then
  echo "PASS a self-hosted runner loses node, bun, ~/.bun and ~/.npm and nothing else"
else
  echo "FAIL the allowlist was not honoured"; failures=$((failures + 1))
fi

mk
RUNNER_ENVIRONMENT=github-hosted RUNNER_TOOL_CACHE="$t/cache" HOME="$t/home" bash .github/scripts/box-cleanup.sh 2>/dev/null
if exists "$t/cache/node" && exists "$t/home/.bun"; then
  echo "PASS a hosted runner is left alone"
else
  echo "FAIL a hosted runner was cleaned"; failures=$((failures + 1))
fi

mk
if RUNNER_ENVIRONMENT=self-hosted RUNNER_TOOL_CACHE="" HOME="relative" bash .github/scripts/box-cleanup.sh 2>/dev/null && exists "$t/cache/node"; then
  echo "PASS an empty or relative root deletes nothing"
else
  echo "FAIL an untrusted root was used"; failures=$((failures + 1))
fi

[ "$failures" -eq 0 ] || { echo "$failures assertion(s) failed."; exit 1; }
echo "box-cleanup.sh: every assertion passed."
