#!/usr/bin/env bash
# =================================================================================================
# WHAT TO DO WITH A READING OF THE DEPLOYED IMAGES: OPEN ONE ISSUE PER IMAGE AND FINDING, UPDATE IT,
# CLOSE IT WHEN THE FINDING IS GONE.
#
# Input is what `image-scan.sh` wrote when it ran in deployed mode (`IMAGE_SCAN_ROOT` = the tree the
# release tag `prod-released` names), through two files:
#
#   IMAGE_SCAN_SCANNED_FILE   one target per line: every image Trivy ANSWERED about, clean or not
#   IMAGE_SCAN_FINDINGS_FILE  one TSV line per finding outside the allowlist:
#                             target, advisory id, package, installed version, fixed version
#
# THE STATE MACHINE, per (image, advisory), every state durable on GitHub - no clock, no cache:
#
#   finding, no issue open  -> open "Deployed image <image> carries <id>"
#   finding, issue open     -> EDIT its body (the fixed version moves), never open a second one
#   no finding, issue open, the image was scanned -> comment and close
#   no finding, issue open, the image was NOT scanned -> nothing: an outage proves no recovery
#
# WHY AN ISSUE AND NOT A RED RUN: the run reports THIS reporter broken (a gh refusal, a missing file);
# the issue reports the estate, once, for everyone watching, and says since when. The same split as
# `upstream-issues.sh`. A refused issue list is an error, never "no issue": without it a duplicate
# would be opened every week.
#
# The follow-up the owner decided on 2026-11-19 (a digest bump already merged on `main` triggers the
# server-only release) is NOT here: it needs the release kind that does not exist yet
# (docs/wiki/backlog.d/infrastructure-images-pins-and-dated-drift.md). Until then the issue is what a human acts on.
#
# DEPLOYED_IMAGE_DRY_RUN=1 prints every decision and writes nothing. Needs REPO and GH_TOKEN (or `GH`
# pointing at a stub).
# =================================================================================================
set -uo pipefail

GH="${GH:-gh}"
REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
SCANNED="${IMAGE_SCAN_SCANNED_FILE:-}"
FINDINGS="${IMAGE_SCAN_FINDINGS_FILE:-}"
DRY="${DEPLOYED_IMAGE_DRY_RUN:-0}"
NOW="${NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
readonly PREFIX='Deployed image '

die() {
  echo "::error::deployed-image-issues: $1"
  exit 1
}

echo "deployed-image-issues: reading $SCANNED and $FINDINGS at $NOW (dry run: $DRY)"
[ -n "$REPO" ] || die 'REPO is unset - this reporter does not know which repository to file against.'
[ -r "$SCANNED" ] || die "no scanned file at '$SCANNED' - the scan did not run, so nothing was judged."
[ -r "$FINDINGS" ] || die "no findings file at '$FINDINGS' - the scan did not run, so nothing was judged."

# short <target>: a title-sized name that stays unique - a digest cut to 12 hex digits.
short() {
  printf '%s' "$1" | sed -E 's/@sha256:([0-9a-f]{12})[0-9a-f]*/@sha256:\1/'
}

# act <description> <command...>: runs it, or only says it in a dry run.
act() {
  local what="$1"
  shift
  if [ "$DRY" = 1 ]; then
    echo "dry-run: would $what"
    return 0
  fi
  "$@" >/dev/null || die "could not $what."
}

# The open issues of this family, `<number><TAB><title>`. A refusal is not "none".
# No `--search`: its index lags and ranks, and a miss would open a duplicate. The title filter is ours.
if ! open_issues="$("$GH" issue list --repo "$REPO" --state open --limit 1000 --json number,title --jq ".[] | select(.title | startswith(\"$PREFIX\")) | \"\(.number)\t\(.title)\"" 2>&1)"; then
  printf '%s\n' "$open_issues" | tail -5
  die 'could not read the issue list. A refusal is not an answer: without it this run cannot tell an open report from none.'
fi
open_no() { awk -F'\t' -v t="$1" '$2 == t { print $1; exit }' <<<"$open_issues"; }

desired=''
while IFS=$'\t' read -r target id pkg installed fixed; do
  [ -n "$target" ] || continue
  title="${PREFIX}$(short "$target") carries $id"
  # One advisory on two packages is ONE issue: the title is the identity.
  if grep -qxF -- "$title" <<<"$desired"; then
    echo "skip: $id on $(short "$target") is already handled this run (another package)"
    continue
  fi
  desired="${desired}${title}"$'\n'
  body="The image \`$target\` is what the release tag \`prod-released\` names for production, and the weekly scan of it found a HIGH or CRITICAL advisory with a published fix, outside \`.github/image-scan-allowlist.yaml\`.

- advisory: $id
- package: \`$pkg\` $installed
- fixed in: \`$fixed\`
- last read: $NOW

The fix is a digest bump of that pin (Dependabot opens it) and a release that deploys it. This issue is updated by \`deployed-image-issues.sh\` and closes itself when a weekly scan no longer reports the finding."
  n="$(open_no "$title")"
  if [ -n "$n" ]; then
    echo "update: #$n already records $id on $(short "$target"); body refreshed"
    act "refresh the body of #$n" "$GH" issue edit "$n" --repo "$REPO" --body "$body"
  else
    echo "open: $id on $(short "$target")"
    act "open '$title'" "$GH" issue create --repo "$REPO" --title "$title" --body "$body"
  fi
done <"$FINDINGS"

# What closes: an open issue of the family whose image WAS scanned and whose finding is gone.
scanned_short="$(while IFS= read -r t; do [ -z "$t" ] || short "$t"; echo; done <"$SCANNED")"
while IFS=$'\t' read -r n title; do
  [ -n "$n" ] || continue
  image="${title#"$PREFIX"}"
  image="${image% carries *}"
  if grep -qxF -- "$title" <<<"$desired"; then
    continue
  fi
  if grep -qxF -- "$image" <<<"$scanned_short"; then
    echo "close: #$n - the weekly scan no longer reports it on $image"
    # $0..$3 below are the bash -c positional parameters, expanded by the inner shell.
    # shellcheck disable=SC2016
    act "close #$n" bash -c '"$0" issue comment "$1" --repo "$2" --body "$3" && "$0" issue close "$1" --repo "$2"' \
      "$GH" "$n" "$REPO" "The weekly scan of the deployed images at $NOW no longer reports this finding on $image. Closing; a new finding opens a new issue."
  else
    echo "keep: #$n - $image was not read this week, and an unread image proves no recovery"
  fi
done <<<"$open_issues"
echo 'deployed-image-issues: done'
