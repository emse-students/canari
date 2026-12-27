#!/usr/bin/env bash
#
# THE LIFECYCLE OF THE "Server-only release due" ISSUE, kept in durable state and not in anyone's head.
#
# `server-release-trigger.sh` opens (or refreshes) ONE issue titled "Server-only release due: vX.Y.Z-server.N"
# when it cannot dispatch by itself. This script runs at the end of every server-only release:
#   success: every open issue of that title prefix is CLOSED (the release reached production; nothing is due);
#   failure: the issue of THIS tag is REOPENED, or opened when the automatic path never made one, so a failed
#            release is a visible, open item that the next weekly scan refreshes - never a log line.
#
# Usage:  server-release-issue.sh <success|failure> <tag>      (tag as `vX.Y.Z-server.N`)
# Env:    GH (the gh binary, default `gh`), REPO, RUN_URL (optional link to the run), GH_TOKEN.
set -uo pipefail

GH="${GH:-gh}"
REPO="${REPO:?REPO is not set}"
OUTCOME="${1:-}"
TAG="${2:-}"
PREFIX='Server-only release due: '
RUN_URL="${RUN_URL:-}"

die() { echo "::error::server-release-issue: $*" >&2; exit 1; }
echo "server-release-issue: outcome '$OUTCOME' for '$TAG' in $REPO"
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+-server\.[0-9]+$ ]] || die "'$TAG' is not a server-only tag."

# list <state>: issue numbers whose title starts with the prefix (or, with a tag, equals prefix+tag).
list() {
  local state="$1" out
  out="$("$GH" issue list --repo "$REPO" --state "$state" --search 'in:title "Server-only release due"' --limit 100 --json number,title \
    --jq ".[] | select(.title | startswith(\"$PREFIX\")) | \"\(.number)\t\(.title)\"" 2>&1)" || die "could not read the $state issue list: $out"
  printf '%s\n' "$out"
}

case "$OUTCOME" in
  success)
    closed=0
    while IFS=$'\t' read -r n _; do
      [ -n "$n" ] || continue
      echo "closing #$n: $TAG reached production"
      "$GH" issue close "$n" --repo "$REPO" --comment "$TAG reached production${RUN_URL:+ ($RUN_URL)}. Nothing is due." >/dev/null || die "could not close #$n."
      closed=$((closed + 1))
    done < <(list open)
    echo "server-release-issue: $closed issue(s) closed"
    ;;
  failure)
    body="The server-only release $TAG did not reach production${RUN_URL:+: $RUN_URL}. Read the failed step, fix the cause, and dispatch it again (or ship the change as a stable). This issue closes by itself when a server-only release succeeds."
    found=''
    while IFS=$'\t' read -r n title; do
      [ "$title" = "$PREFIX$TAG" ] && { found="$n"; break; }
    done < <(list all)
    if [ -n "$found" ]; then
      echo "reopening #$found"
      "$GH" issue reopen "$found" --repo "$REPO" >/dev/null || die "could not reopen #$found."
      "$GH" issue comment "$found" --repo "$REPO" --body "$body" >/dev/null || die "could not comment on #$found."
    else
      echo "opening an issue: the automatic path never made one"
      "$GH" issue create --repo "$REPO" --title "$PREFIX$TAG" --body "$body" >/dev/null || die "could not open the issue."
    fi
    ;;
  *) die "outcome must be 'success' or 'failure', not '$OUTCOME'." ;;
esac
