#!/usr/bin/env bash
# Publishes the pictures of a pull request's visual diff and writes THE comment (updated in place).
#
# Runs in `visual-comment` of ci.yml, which holds a write token and so runs ONLY code of the base
# commit. Everything under `art/` was produced by the pull request's code: it is data. A picture is
# copied only when its name passes `isShotName` (a screen this checkout knows), is a regular PNG and
# is under the size caps (visual-diff-pictures.sh); the comment text is rendered by this checkout's
# `comment.mjs`, which also refuses a malformed report.
#
# WHERE THE PICTURES LIVE: on the branch `ci-screenshots` of this repository, one directory per pull
# request and run (`pr-<n>/<run>/{before,after}/`), served by raw.githubusercontent.com. The branch
# holds ONE commit, amended on every publish, so it never grows a history; a pull request's directory
# is replaced by each run, and every directory of a MERGED or CLOSED pull request is removed by the
# next run of ANY pull request (no `closed` trigger: it would run the whole suite on a close).
# The publisher runs on EVERY successful shoot, a run with no difference included (its old pictures go).
#
# Inputs (environment): GH_TOKEN REPO PR RUN_ID RUN_URL SHOOT_RESULT.
set -euo pipefail
log() { echo "[visual-diff] $*"; }

BRANCH="ci-screenshots"
TOOLS="trusted/tools/demo-screenshots"
API="repos/$REPO"

body="body.md"
status="none"
case "$SHOOT_RESULT" in
  success)
    status="$(tr -d '[:space:]' < art/status.txt)"
    [[ "$status" =~ ^(ok|no-base-demo)$ ]] || { log "unknown status, refusing"; exit 1; }
    # The artifact names its own pull request: it must be THIS one.
    [[ "$(tr -d '[:space:]' < art/pr.txt)" == "$PR" ]] || { log "the artifact is for another pull request, refusing"; exit 1; }
    ;;
  failure)
    log "the shoot job failed: commenting that the tool failed"
    bun "$TOOLS/comment.mjs" --crashed --run-url "$RUN_URL" > "$body"
    ;;
  *)
    # cancelled (a newer push replaced the run) or skipped: nothing was measured, nothing to say.
    log "the shoot job ended '$SHOOT_RESULT': no comment"
    exit 0
    ;;
esac

if [[ "$status" == "no-base-demo" ]]; then
  log "the base has no demo yet: nothing to compare"
  bun "$TOOLS/comment.mjs" --no-base --run-url "$RUN_URL" > "$body"
elif [[ "$status" == "ok" ]]; then
  bun "$TOOLS/comment.mjs" --names art/report.json > names.txt
  # ALWAYS run the publisher, an empty names file included: a run with no difference must still
  # replace this pull request's older pictures (they would show a difference that no longer exists)
  # and prune the directories of closed pull requests.
  log "publishing $(wc -l < names.txt) differing picture(s)"
  NAMES=names.txt PUBLISHED=published.txt bash "$(dirname "$0")/visual-diff-pictures.sh"
  base_url="https://raw.githubusercontent.com/${REPO}/${BRANCH}/pr-${PR}/${RUN_ID}"
  published=()
  [[ -f published.txt ]] && published=(--published published.txt)
  bun "$TOOLS/comment.mjs" --report art/report.json --images-base "$base_url" --run-url "$RUN_URL" "${published[@]}" > "$body"
fi

# One comment, found by its hidden marker and updated in place.
id="$(gh api "$API/issues/$PR/comments" --paginate --jq '.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("<!-- canari-visual-diff -->"))) | .id' | sed -n 1p)"
if [[ -n "$id" ]]; then
  log "updating comment $id"
  gh api -X PATCH "$API/issues/comments/$id" -F body=@"$body" > /dev/null
else
  log "creating the comment"
  gh api -X POST "$API/issues/$PR/comments" -F body=@"$body" > /dev/null
fi
