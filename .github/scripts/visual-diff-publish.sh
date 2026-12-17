#!/usr/bin/env bash
# Publishes the pictures of a pull request's visual diff and writes THE comment (updated in place).
#
# Runs in `visual-comment` of ci.yml, which holds a write token and so runs ONLY code of the base
# commit. Everything under `art/` was produced by the pull request's code: it is data. A picture is
# copied only when its name passes `isShotName` (a screen this checkout knows), is a regular file
# and is under 2 MiB; the comment text is rendered by this checkout's `comment.mjs`.
#
# WHERE THE PICTURES LIVE: on the branch `ci-screenshots` of this repository, one directory per pull
# request and run (`pr-<n>/<run>/{before,after}/`), served by raw.githubusercontent.com. The branch
# holds ONE commit, amended on every publish, so it never grows a history; a pull request's directory
# is replaced by each run, and every directory of a pull request that is no longer open is removed by
# the next run of ANY pull request (no `closed` trigger: it would run the whole suite on a close).
#
# Inputs (environment): GH_TOKEN REPO PR RUN_ID RUN_URL SHOOT_RESULT.
set -euo pipefail
log() { echo "[visual-diff] $*"; }

BRANCH="ci-screenshots"
TOOLS="trusted/tools/demo-screenshots"
API="repos/$REPO"

body="body.md"
status="none"
if [[ "$SHOOT_RESULT" != "success" ]]; then
  log "the shoot job ended '$SHOOT_RESULT': commenting that the tool failed"
  bun "$TOOLS/comment.mjs" --crashed --run-url "$RUN_URL" > "$body"
else
  status="$(tr -d '[:space:]' < art/status.txt)"
  [[ "$status" =~ ^(ok|no-base-demo)$ ]] || { log "unknown status, refusing"; exit 1; }
  # The artifact names its own pull request: it must be THIS one.
  [[ "$(tr -d '[:space:]' < art/pr.txt)" == "$PR" ]] || { log "the artifact is for another pull request, refusing"; exit 1; }
fi

if [[ "$status" == "no-base-demo" ]]; then
  log "the base has no demo yet: nothing to compare"
  bun "$TOOLS/comment.mjs" --no-base --run-url "$RUN_URL" > "$body"
elif [[ "$status" == "ok" ]]; then
  names="$(bun "$TOOLS/comment.mjs" --names art/report.json)"
  if [[ -n "$names" ]]; then
    log "publishing $(wc -l <<<"$names") differing picture(s)"
    git init -q pages
    cd pages
    git remote add origin "https://x-access-token:${GH_TOKEN}@github.com/${REPO}.git"
    if git fetch -q --depth 1 origin "$BRANCH" 2>/dev/null; then
      git checkout -q -B "$BRANCH" FETCH_HEAD
    else
      log "no $BRANCH branch yet: creating it"
      git checkout -q --orphan "$BRANCH"
    fi
    # Directories of pull requests that are no longer open.
    for dir in pr-*; do
      [[ -d "$dir" ]] || continue
      n="${dir#pr-}"
      [[ "$n" =~ ^[0-9]+$ ]] || { git rm -rq --ignore-unmatch "$dir"; continue; }
      state="$(gh pr view "$n" --repo "$REPO" --json state --jq .state 2>/dev/null || echo UNKNOWN)"
      if [[ "$state" != "OPEN" && "$n" != "$PR" ]]; then
        log "removing the pictures of pull request $n ($state)"
        git rm -rq --ignore-unmatch "$dir"
      fi
    done
    git rm -rq --ignore-unmatch "pr-$PR"
    rm -rf "pr-$PR"
    dest="pr-$PR/$RUN_ID"
    mkdir -p "$dest/before" "$dest/after"
    while IFS= read -r name; do
      for side in before after; do
        src="../art/$side/$name"
        if [[ -f "$src" && ! -L "$src" && "$(stat -c %s "$src")" -le 2097152 ]]; then
          cp "$src" "$dest/$side/$name"
        else
          log "no usable $side picture for $name"
        fi
      done
    done <<<"$names"
    git add -A
    git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
      commit -q --amend --allow-empty -m "Pictures of the open pull requests (generated, amended on every run)"
    git push -q --force origin "HEAD:refs/heads/$BRANCH"
    cd ..
  else
    log "nothing differs: no picture to publish"
  fi
  base_url="https://raw.githubusercontent.com/${REPO}/${BRANCH}/pr-${PR}/${RUN_ID}"
  bun "$TOOLS/comment.mjs" --report art/report.json --images-base "$base_url" --run-url "$RUN_URL" > "$body"
fi

# One comment, found by its hidden marker and updated in place.
id="$(gh api "$API/issues/$PR/comments" --paginate --jq '.[] | select(.body | startswith("<!-- canari-visual-diff -->")) | .id' | sed -n 1p)"
if [[ -n "$id" ]]; then
  log "updating comment $id"
  gh api -X PATCH "$API/issues/comments/$id" -F body=@"$body" > /dev/null
else
  log "creating the comment"
  gh api -X POST "$API/issues/$PR/comments" -F body=@"$body" > /dev/null
fi
