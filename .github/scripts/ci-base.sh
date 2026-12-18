#!/usr/bin/env bash
# THE COMMIT A RUN'S CHANGE-SET IS MEASURED AGAINST, DECIDED ONCE - for `ci.yml`'s `changes` job.
# Moved out of that step on 2026-12-18, and changed in the same move.
#
# Usage: EVENT_NAME=... PR_BASE_SHA=... PUSH_BEFORE_SHA=... REPO=owner/name CI_WORKFLOW=<path>
#          ci-base.sh            (inside a full-history checkout)
#   prints ONE line on stdout: the base sha, or an empty line (= "no base, run everything").
#   Everything said for a human goes to stderr.
#
# WHY IT IS NOT "THE PARENT" ON A PUSH ANY MORE. `ci-scopes.sh` skips every job whose paths the
# change-set does not touch, and `CI passed` accepts `skipped`. Measured against the parent, a
# commit whose PARENT WAS RED inherits nothing: on 2026-12-18 `6341384` broke the frontend
# build, the next commit `34b7ac3` changed store text only, every frontend job was skipped, and
# `CI passed` went GREEN on a tree that did not compile - the verdict `release-preflight.sh`'s
# third gate reads. A green `CI passed` on `main` must mean "every job owed by everything since
# the last green was run", so on a push the base is the NEAREST FIRST-PARENT ANCESTOR (starting
# at the push's `before`) whose own `CI passed` concluded success. When main is healthy that is
# `before` itself, i.e. exactly the old behaviour and the same speed; when the parent is red,
# still running, or never ran, the change-set widens to cover it, and induction closes the gap:
# a green on main is only ever given by a run that covered the red below it.
#
# A pull request is unchanged: its base is the base branch, and the merge result is re-judged on
# the push. An unanswerable question (no API answer, no green ancestor in WALK_LIMIT commits)
# widens to "run everything", never narrows: a fallback here is a signal, so it logs loudly.
set -euo pipefail

EVENT="${EVENT_NAME:-}"
WALK_LIMIT="${CI_BASE_WALK_LIMIT:-50}"
log() { echo "ci-base: $*" >&2; }

# Did the CI workflow conclude success on this commit? Absent, pending, failed and an API error
# are all "no": only a recorded success lets the walk stop.
is_green() {
  local sha="$1" self="${CI_WORKFLOW:-.github/workflows/ci.yml}" n
  if ! n="$(gh api "repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100" \
      | jq --arg self "$self" '[.workflow_runs[] | select(.path == $self and .conclusion == "success" and .event != "pull_request")] | length')"; then
    log "WARNING: could not read the CI runs of ${sha:0:12}; treating it as not green (the change-set only widens)"
    return 1
  fi
  [[ "${n:-0}" -gt 0 ]]
}

if [[ "$EVENT" == "pull_request" ]]; then
  log "pull request: base is the base branch ${PR_BASE_SHA:-}"
  echo "${PR_BASE_SHA:-}"
  exit 0
fi

START=""
if [[ -n "${PUSH_BEFORE_SHA:-}" && "$PUSH_BEFORE_SHA" != "0000000000000000000000000000000000000000" ]] \
   && git rev-parse --verify "${PUSH_BEFORE_SHA}^{commit}" >/dev/null 2>&1; then
  START="$PUSH_BEFORE_SHA"
elif git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
  START="$(git rev-parse HEAD~1)"
fi
if [[ -z "$START" ]]; then
  log "no parent commit to start from: no base, everything runs"
  echo ""
  exit 0
fi

# Capture the list first, checked: a `< <(...)` loop would hide a rev-list failure from `set -e`
# and the "no green" warning below would then name the wrong cause.
if ! candidates="$(git rev-list --first-parent -n "$WALK_LIMIT" "$START")"; then
  log "WARNING: git rev-list failed from ${START:0:12} (shallow or broken checkout?); no base, everything runs"
  echo ""
  exit 0
fi

skipped=0
while read -r sha; do
  [[ -n "$sha" ]] || continue
  if is_green "$sha"; then
    if [[ "$skipped" -gt 0 ]]; then
      log "WARNING: ${skipped} commit(s) since the last green were never green (red, pending or unrun); measuring from ${sha:0:12} so none of them hides behind a skipped job"
    else
      log "the parent ${sha:0:12} is green: measuring from it"
    fi
    echo "$sha"
    exit 0
  fi
  skipped=$((skipped + 1))
done <<<"$candidates"

log "WARNING: no green CI in the last ${WALK_LIMIT} commits before ${START:0:12}; no base, everything runs"
echo ""
