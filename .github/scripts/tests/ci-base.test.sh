#!/usr/bin/env bash
# DOES A RED PARENT STAY RED WHEN ITS CHILD TOUCHES NOTHING BUT DOCUMENTATION?
#
# Replays 2026-12-18 in a throwaway repository: C1 green, C2 breaks the frontend and is RED, C3
# changes store text only. The real `ci-base.sh` picks the base and the real `ci-scopes.sh`
# turns it into the job outputs; `gh` is a stub that answers from a list of green commits.
# The child must still owe the frontend (else `CI passed` is green on a tree that does not
# compile), a healthy parent must keep the child fast, and an unanswerable question must widen.
#
# Usage: bash .github/scripts/tests/ci-base.test.sh   (no network)
# shellcheck disable=SC2015  # `ok` and `bad` only echo, so `A && ok || bad` is an if-then-else here
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail=0
ok()  { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fail=1; }

# gh stub: `gh api repos/R/actions/runs?head_sha=SHA...` prints workflow_runs JSON, which the REAL
# jq filter in ci-base.sh then reads. A SHA listed in $GREEN_FILE gets one ci.yml push success,
# any other none; $GH_STUB_RUNS_FILE (when set) is served verbatim instead; GH_STUB_FAIL=1 fails
# like an API outage.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
[[ "${GH_STUB_FAIL:-}" == "1" ]] && exit 1
if [[ -n "${GH_STUB_RUNS_FILE:-}" ]]; then cat "$GH_STUB_RUNS_FILE"; exit 0; fi
sha="$(sed -E 's/.*head_sha=([0-9a-f]+).*/\1/' <<<"$2")"
if grep -qx "$sha" "$GREEN_FILE"; then
  echo '{"workflow_runs":[{"path":".github/workflows/ci.yml","conclusion":"success","event":"push"}]}'
else
  echo '{"workflow_runs":[]}'
fi
STUB
chmod +x "$TMP/bin/gh"
export PATH="$TMP/bin:$PATH" GREEN_FILE="$TMP/green"

R="$TMP/repo"
git init -q "$R" && cd "$R"
git config core.autocrlf false && git config user.email t@example.invalid && git config user.name t
mkdir -p .github/workflows frontend/src store
echo "name: CI" > .github/workflows/ci.yml
echo "a" > frontend/src/a.ts; echo "v1" > store/whats-new.txt
git add -A && git commit -qm c1
C1="$(git rev-parse HEAD)"
echo "broken" > frontend/src/a.ts; git commit -qam c2
C2="$(git rev-parse HEAD)"
echo "v2" > store/whats-new.txt; git commit -qam c3
C3="$(git rev-parse HEAD)"
echo "v3" > store/whats-new.txt; git commit -qam c4
C4="$(git rev-parse HEAD)"

export REPO=o/r CI_WORKFLOW=.github/workflows/ci.yml EVENT_NAME=push
base_for() { PUSH_BEFORE_SHA="$1" bash "$ROOT/.github/scripts/ci-base.sh" 2>"$TMP/err"; }
frontend_for() { bash "$ROOT/.github/scripts/ci-scopes.sh" "$1" HEAD 2>/dev/null | grep '^frontend=' ; }

# 1. THE INCIDENT: C2 red, C3 docs-only. Old behaviour measured against C2 and skipped the frontend.
printf '%s\n' "$C1" > "$GREEN_FILE"
b="$(base_for "$C2")"
[[ "$b" == "$C1" ]] && ok "red parent: the base walks back to the last green commit" || bad "red parent: base is '$b', want $C1"
git checkout -q "$C3"
[[ "$(frontend_for "$b")" == "frontend=true" ]] && ok "red parent: the docs-only child still owes the frontend" || bad "red parent: the docs-only child skips the frontend"
[[ "$(frontend_for "$C2")" == "frontend=false" ]] && ok "control: measured against the parent (the old rule) the frontend WAS skipped" || bad "control: the old rule should skip the frontend"

# 2. HEALTHY MAIN: the parent is green, so the child stays as fast as before.
printf '%s\n%s\n' "$C1" "$C3" > "$GREEN_FILE"
git checkout -q "$C4"
b="$(base_for "$C3")"
[[ "$b" == "$C3" ]] && ok "green parent: the base is the parent" || bad "green parent: base is '$b', want $C3"
[[ "$(frontend_for "$b")" == "frontend=false" ]] && ok "green parent: a docs-only child skips the frontend" || bad "green parent: the child runs the frontend"

# 3. A parent whose CI is still pending counts as not green (no row in the list).
printf '%s\n' "$C1" > "$GREEN_FILE"
b="$(base_for "$C3")"
[[ "$b" == "$C1" ]] && ok "pending parents: the walk covers them" || bad "pending parents: base is '$b', want $C1"

# 4. NO ANSWER WIDENS: an API outage, or no green at all, means no base (run everything).
b="$(GH_STUB_FAIL=1 base_for "$C3")"
[[ -z "$b" ]] && ok "API outage: no base, everything runs" || bad "API outage: base is '$b'"
grep -q "could not read" "$TMP/err" && ok "API outage is logged" || bad "API outage is silent"
: > "$GREEN_FILE"
b="$(base_for "$C3")"
[[ -z "$b" ]] && ok "no green ancestor: no base, everything runs" || bad "no green ancestor: base is '$b'"

# 5. A pull request keeps its base branch; a first push (zero before) starts from HEAD~1.
b="$(EVENT_NAME=pull_request PR_BASE_SHA="$C1" bash "$ROOT/.github/scripts/ci-base.sh" 2>/dev/null)"
[[ "$b" == "$C1" ]] && ok "pull request: the base branch, no API read" || bad "pull request: base is '$b'"
printf '%s\n' "$C3" > "$GREEN_FILE"
b="$(base_for 0000000000000000000000000000000000000000)"
[[ "$b" == "$C3" ]] && ok "zero before: starts from HEAD~1" || bad "zero before: base is '$b'"

# 6. ci.yml feeds the script (a step that stopped calling it would silently restore the old rule).
if grep -q 'ci-base.sh' "$ROOT/.github/workflows/ci.yml" && grep -q 'github.event.before' "$ROOT/.github/workflows/ci.yml"; then
  ok "ci.yml's changes job calls ci-base.sh"
else
  bad "ci.yml no longer calls ci-base.sh"
fi

# 7. THE FILTER ITSELF, on canned runs: only a ci.yml PUSH success is green.
mkdir -p "$TMP/runs"
runs() { printf '{"workflow_runs":[%s]}\n' "$1" > "$TMP/runs/r.json"; }
run() { printf '{"path":"%s","conclusion":%s,"event":"%s"}' "$1" "$2" "$3"; }
CI=.github/workflows/ci.yml
runs "$(run $CI '"cancelled"' push),$(run .github/workflows/scheduled.yml '"success"' push),$(run $CI '"success"' pull_request),$(run $CI null push)"
b="$(GH_STUB_RUNS_FILE="$TMP/runs/r.json" base_for "$C3")"
[[ -z "$b" ]] && ok "filter: cancelled, other-workflow, pull_request and pending runs are not green" || bad "filter: a non-green run read as green (base '$b')"
runs "$(run $CI '"cancelled"' push),$(run $CI '"success"' push)"
b="$(GH_STUB_RUNS_FILE="$TMP/runs/r.json" base_for "$C3")"
[[ "$b" == "$C3" ]] && ok "filter: a ci.yml push success is green" || bad "filter: a ci.yml push success not read as green (base '$b')"

exit "$fail"
