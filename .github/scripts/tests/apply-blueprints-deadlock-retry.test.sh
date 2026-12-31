#!/usr/bin/env bash
# The blueprint apply's single typed deadlock retry: once succeeds, twice fails, a non-deadlock
# error is re-raised (see the .py beside this file). Run by `make test-ci-scripts`.
set -uo pipefail
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$REPO" || exit 1
PY=""
for candidate in python3 python; do
  if "$candidate" -c 'import sys' >/dev/null 2>&1; then PY="$candidate"; break; fi
done
[ -n "$PY" ] || { echo "apply-blueprints-deadlock-retry: no python, skipped"; exit 0; }
"$PY" -I .github/scripts/tests/apply-blueprints-deadlock-retry.test.py
