#!/usr/bin/env bash
# Puts the differing pictures of a pull request on the `ci-screenshots` branch (see
# visual-diff-publish.sh, the only caller, and docs/wiki/frontend/demo-mode.md).
#
# One commit, amended on every publish, so the branch never grows a history; one directory per pull
# request and run (`pr-<n>/<run>/{before,after}/`). Written to be TESTED against a local bare
# repository (`visual-diff-pictures.test.sh`): the remote and the `gh` binary are inputs.
#
# Rules this script keeps, each of them a defect once:
# - ABSENT is told from UNREACHABLE: `git ls-remote --exit-code` answers 2 for "no such branch" and
#   anything else is an error that stops the run. An unreachable remote must never read as "no
#   branch", or the next push would replace every pull request's pictures with an orphan.
# - A first publish COMMITS (there is nothing to amend yet); later ones amend.
# - A directory is pruned only when its pull request is MERGED or CLOSED. A state that could not be
#   read (gh failing, rate limit) keeps the directory and is logged.
# - The push is a compare-and-swap (`--force-with-lease` on the tip that was fetched): when another
#   pull request published meanwhile it is refused, and the whole publish is redone from a fresh fetch
#   (no timer, at most MAX_ATTEMPTS tries). ONLY a non-fast-forward or a stale lease is that race; any
#   other refusal (a hook, a permission, a protected branch) stops the run with its own message.
# - Only a real PNG (magic bytes), at most 2 MiB each and 20 MiB per pull request, is copied.
#
# Inputs (environment): REPO PR RUN_ID NAMES (a file of picture names, one per line, already
# validated by comment.mjs) and, for CI, GH_TOKEN. Optional: ART (default art), WORK (default pages),
# PAGES_REMOTE (default the repository over https), GH_BIN (default gh), PUBLISHED (default
# published.txt: where `side/name` of every picture really copied is written, so the comment embeds
# only those).
set -euo pipefail
log() { echo "[visual-diff] $*"; }

BRANCH="ci-screenshots"
GH="${GH_BIN:-gh}"
ART="${ART:-art}"
WORK="${WORK:-pages}"
REMOTE="${PAGES_REMOTE:-https://x-access-token:${GH_TOKEN:-}@github.com/${REPO}.git}"
MAX_FILE=2097152
MAX_PR=20971520
MAX_ATTEMPTS=3
PNG_MAGIC="89504e470d0a1a0a"
PUBLISHED="${PUBLISHED:-published.txt}"

g() { git -C "$WORK" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" "$@"; }

# What a refused push means, read from git's own words: prints 10 (lost the race, redo) for a
# non-fast-forward, a stale lease or "fetch first", and 3 (fatal) for anything else, after logging it.
push_refused() {
  if grep -qE '\((stale info|non-fast-forward|fetch first)\)' <<< "$1"; then
    log "the push lost the race: another publish got there first" >&2
    echo 10
  else
    log "ERROR the push was refused for another reason: $1" >&2
    echo 3
  fi
}

# One publish from a fresh fetch. 0 = pushed, 10 = lost the race (redo), anything else = fatal.
attempt() {
  rm -rf "$WORK"
  git init -q "$WORK"
  g remote add origin "$REMOTE"

  local rc=0 old=""
  g ls-remote --exit-code --heads origin "$BRANCH" > /dev/null || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    g fetch -q --depth 1 origin "$BRANCH" || { log "ERROR fetching $BRANCH failed"; return 3; }
    old="$(g rev-parse FETCH_HEAD)"
    g checkout -q -B "$BRANCH" FETCH_HEAD
  elif [[ "$rc" -eq 2 ]]; then
    log "no $BRANCH branch yet: creating it"
    g checkout -q --orphan "$BRANCH"
  else
    log "ERROR cannot tell whether $BRANCH exists (ls-remote exit $rc): not touching it"
    return 3
  fi

  # Directories of pull requests that are no longer open.
  local dir n state
  for dir in "$WORK"/pr-*; do
    [[ -d "$dir" ]] || continue
    n="${dir##*/pr-}"
    if [[ ! "$n" =~ ^[0-9]+$ ]]; then
      log "removing $dir (not a pull request directory)"
      g rm -rq --ignore-unmatch -- "${dir##*/}"
      rm -rf "$dir"
      continue
    fi
    [[ "$n" == "$PR" ]] && continue
    if ! state="$("$GH" pr view "$n" --repo "$REPO" --json state --jq .state)"; then
      log "WARNING could not read the state of pull request $n: keeping its pictures"
      continue
    fi
    if [[ "$state" == "MERGED" || "$state" == "CLOSED" ]]; then
      log "removing the pictures of pull request $n ($state)"
      g rm -rq --ignore-unmatch -- "pr-$n"
      rm -rf "$dir"
    else
      log "keeping the pictures of pull request $n ($state)"
    fi
  done

  g rm -rq --ignore-unmatch -- "pr-$PR"
  rm -rf "$WORK/pr-$PR"
  local dest="$WORK/pr-$PR/$RUN_ID" name side src size total=0
  : > "$PUBLISHED"
  mkdir -p "$dest/before" "$dest/after"
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    for side in before after; do
      src="$ART/$side/$name"
      if [[ ! -f "$src" || -L "$src" ]]; then
        log "no usable $side picture for $name (not a regular file)"
        continue
      fi
      size="$(stat -c %s "$src")"
      if [[ "$size" -gt "$MAX_FILE" || $((total + size)) -gt "$MAX_PR" ]]; then
        log "skipping $side/$name: $size bytes is over the cap ($total so far)"
        continue
      fi
      if [[ "$(od -An -tx1 -N8 "$src" | tr -d ' \n')" != "$PNG_MAGIC" ]]; then
        log "skipping $side/$name: not a PNG"
        continue
      fi
      cp "$src" "$dest/$side/$name"
      echo "$side/$name" >> "$PUBLISHED"
      total=$((total + size))
    done
  done < "$NAMES"

  g add -A
  local msg="Pictures of the open pull requests (generated, amended on every run)"
  local out
  if [[ -n "$old" ]]; then
    g commit -q --amend --allow-empty -m "$msg"
    out="$(g push -q --force-with-lease="refs/heads/$BRANCH:$old" origin "HEAD:refs/heads/$BRANCH" 2>&1)" || return "$(push_refused "$out")"
  else
    g commit -q --allow-empty -m "$msg"
    out="$(g push -q origin "HEAD:refs/heads/$BRANCH" 2>&1)" || return "$(push_refused "$out")"
  fi
  return 0
}

# `set -e` is switched off inside a function that is called as the operand of `||`, so each attempt
# runs as a child of this script (`--once`), where every failing command stops it.
if [[ "${1:-}" == "--once" ]]; then
  attempt
  exit 0
fi

for ((i = 1; i <= MAX_ATTEMPTS; i++)); do
  rc=0
  bash "$0" --once || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    log "pictures of pull request $PR published (attempt $i)"
    exit 0
  fi
  [[ "$rc" -eq 10 ]] || exit 1
  log "attempt $i of $MAX_ATTEMPTS lost the race, redoing from a fresh fetch"
done
log "ERROR gave up after $MAX_ATTEMPTS attempts"
exit 1
