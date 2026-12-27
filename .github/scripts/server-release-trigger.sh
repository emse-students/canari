#!/usr/bin/env bash
# =================================================================================================
# THE WEEKLY SCAN'S FOLLOW-UP: A DIGEST BUMP ALREADY ON `main` IS PUT INTO PRODUCTION WITHOUT THE STORES
# (owner, 2026-11-19; the release kind `vX.Y.Z-server.N`, docs/wiki/cicd.md "Server-only releases").
#
# Input is the finding file `image-scan.sh` wrote for the tree `prod-released` names: one TSV line per
# finding, the first column the image reference carrying the vulnerable digest. For each digest:
#
#   still pinned on `main`            -> the bump is not merged yet (Dependabot opens it): nothing to release
#   gone from `main`, still pinned in the latest pre-release's tree
#                                     -> wait: a server-only release ships a PRE-RELEASE's commit (dev must
#                                        have served it), and that pre-release predates the bump. Nothing to do
#   gone from `main` AND from the latest pre-release of the newest version ABOVE the latest stable
#                                     -> DUE: `vX.Y.Z-server.N`, N = the next free number
#
# A VERSION BELOW THE LATEST STABLE IS ABANDONED (its alphas were never shipped) and `prod-released`'s
# build commit must be an ancestor of the target: either failure would put OLD code on a database a newer
# release migrated forward, so nothing is due. Version and ancestry are asked of the repository, never of
# a tag's mere existence.
#
# WHAT "DUE" DOES, AND ONLY FOR A DIGEST BUMP (owner, 2026-11-19, decision 16: "anything larger opens an
# issue"). The diff from the commit production was built from to the target must be NOTHING BUT IMAGE PINS
# (`classify_pin_only_diff`). Then, with SERVER_RELEASE_AUTO=true (and a RELEASE_TOKEN: its absence is a
# failure, never a fallback to the token that publishes nothing), it publishes the release (pre-release
# flag, targeted on the pre-release's commit). Otherwise - the switch off, the publication refused, or a
# larger diff - ONE issue names what to do: the exact command for a bump, "that is a stable" for a larger
# change, which is never published from here.
# IDEMPOTENT FROM DURABLE STATE: it is done when `prod-released` already contains the commit (production
# SERVES it), NOT when a tag exists, so a refused or failed release reopens its issue; an open issue of
# the family is edited, never duplicated. No clock.
#
# PROD_REF (default `prod-released`) is the tag the production deploy moves last.
# SERVER_RELEASE_DRY_RUN=1 prints every decision and writes nothing. Needs REPO_DIR (a checkout with
# its tags and MAIN_REF fetched), REPO and GH_TOKEN (or `GH` pointing at a stub). RELEASE_TOKEN, when set, is
# the App token that publishes: a release made with `GITHUB_TOKEN` raises no `release` event, so it would
# publish and deploy nothing. GH_TOKEN stays the one that writes the issue.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/release-preconditions.sh
source "$HERE/lib/release-preconditions.sh"

GH="${GH:-gh}"
REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
REPO_DIR="${REPO_DIR:-.}"
MAIN_REF="${MAIN_REF:-origin/main}"
PROD_REF="${PROD_REF:-prod-released}"
FINDINGS="${IMAGE_SCAN_FINDINGS_FILE:-}"
AUTO="${SERVER_RELEASE_AUTO:-false}"
DRY="${SERVER_RELEASE_DRY_RUN:-0}"
readonly PREFIX='Server-only release due: '
# Where an image pin lives: a Dockerfile, a compose file, a workflow. Docs quoting a digest do not count.
# The same set `classify_pin_only_diff` allows.
PINS=('*Dockerfile*' '*compose*.yml' '*compose*.yaml' '.github/workflows/*')

die() {
  echo "::error::server-release-trigger: $1"
  exit 1
}

echo "server-release-trigger: findings $FINDINGS, main $MAIN_REF, auto $AUTO, dry run $DRY"
[ -r "$FINDINGS" ] || die "no findings file at '$FINDINGS' - the scan did not run, so nothing was judged."
git -C "$REPO_DIR" rev-parse -q --verify "$MAIN_REF^{commit}" >/dev/null || die "$MAIN_REF is not a commit of $REPO_DIR."

# pinned_at <ref> <digest>: is the digest still named by a pin file of that tree?
pinned_at() {
  git -C "$REPO_DIR" grep -qF -- "$2" "$1" -- "${PINS[@]}"
}

digests="$(cut -f1 "$FINDINGS" | grep -oE 'sha256:[0-9a-f]{64}' | sort -u)"
if [ -z "$digests" ]; then
  echo 'server-release-trigger: no pinned image has a finding - nothing to release.'
  exit 0
fi

taglist="$(git -C "$REPO_DIR" tag --list 'v[0-9]*')"

# The newest version still on its way: the highest X.Y.Z with a pre-release that is ABOVE the latest stable.
# Not merely "without a stable": a version below it was abandoned, and its alphas are old code.
latest_stable="$(grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' <<<"$taglist" | sort -V | tail -1)"
core=''
while IFS= read -r c; do
  [ -n "$c" ] || continue
  grep -qxF "v$c" <<<"$taglist" && continue
  core="$c"
done < <(grep -oE '^v[0-9]+\.[0-9]+\.[0-9]+-alpha\.[0-9]+$' <<<"$taglist" | sed -E 's/^v//; s/-alpha.*//' | sort -uV)
if [ -n "$core" ] && [ -n "$latest_stable" ] && [ "$(printf 'v%s\n%s\n' "$core" "$latest_stable" | sort -V | tail -1)" = "$latest_stable" ]; then
  echo "server-release-trigger: the newest unshipped version v$core is not above the latest stable $latest_stable - it was abandoned, nothing to ship."
  exit 0
fi
[ -n "$core" ] || { echo 'server-release-trigger: no version is on its way (every pre-release has its stable) - nothing to ship.'; exit 0; }
alpha_tag="$(latest_prerelease_tag "$core" <<<"$taglist")"
[ -n "$alpha_tag" ] || die "v$core has pre-release tags but none could be resolved."
alpha_sha="$(git -C "$REPO_DIR" rev-list -n1 "$alpha_tag")" || die "could not read the commit of $alpha_tag."

due=0
for d in $digests; do
  if pinned_at "$MAIN_REF" "$d"; then
    echo "pending: $d is still pinned on main - the bump is not merged, Dependabot owns it"
  elif pinned_at "$alpha_sha" "$d"; then
    echo "wait: $d is gone from main but $alpha_tag still pins it - the next pre-release carries the bump"
  else
    echo "due: $d is gone from main and from $alpha_tag"
    due=1
  fi
done
[ "$due" = 1 ] || { echo 'server-release-trigger: nothing is due this week.'; exit 0; }

# What production was built from: `prod-released` is the stable's bump commit (or a server release's), whose
# first parent is the commit it built. Without it nothing says what production serves - not permission.
git -C "$REPO_DIR" rev-parse -q --verify "$PROD_REF^{commit}" >/dev/null || die "the $PROD_REF tag is not in $REPO_DIR (fetch tags): nothing says what production serves."
prod_parent="$(git -C "$REPO_DIR" rev-parse -q --verify "$PROD_REF^" 2>/dev/null)" || prod_parent="$(git -C "$REPO_DIR" rev-parse "$PROD_REF")"

# DONE IS "PRODUCTION SERVES IT", read from the marker the deploy moves last - not "a tag exists": a
# server release that was refused or failed leaves the tag and nothing in production.
if git -C "$REPO_DIR" merge-base --is-ancestor "$alpha_sha" "$PROD_REF"; then
  echo "server-release-trigger: $PROD_REF already contains $alpha_tag's commit - production serves it, nothing to do."
  exit 0
fi
if ! git -C "$REPO_DIR" merge-base --is-ancestor "$prod_parent" "$alpha_sha"; then
  echo "rollback: $alpha_tag's commit does not descend from ${prod_parent:0:8}, which production was built from - nothing is due, shipping it would put older code back."
  exit 0
fi
pin_verdict="$(git -C "$REPO_DIR" diff -U0 "$prod_parent" "$alpha_sha" | classify_pin_only_diff)"
echo "diff since production: $pin_verdict"

new_tag="$(next_server_tag "$core" <<<"$taglist")"
cmd="gh release create $new_tag --prerelease --target $alpha_sha --generate-notes"

act() {
  local what="$1"
  shift
  if [ "$DRY" = 1 ]; then
    echo "dry-run: would $what"
    return 0
  fi
  "$@" >/dev/null
}

if [[ "$pin_verdict" == pin-only* ]] && [ "$AUTO" = 'true' ]; then
  [ -n "${RELEASE_TOKEN:-}" ] || die 'automatic publication is on but RELEASE_TOKEN is empty: a release made with the workflow token raises no release event, so it would publish and deploy nothing.'
  echo "publishing $new_tag on $alpha_tag's commit ${alpha_sha:0:8}"
  if act "publish $new_tag" env "GH_TOKEN=$RELEASE_TOKEN" "$GH" release create "$new_tag" --repo "$REPO" --prerelease --target "$alpha_sha" --generate-notes; then
    exit 0
  fi
  echo "::warning::server-release-trigger: publishing $new_tag was refused; leaving the issue that names the command."
fi

if [[ "$pin_verdict" == pin-only* ]]; then
  title="${PREFIX}$new_tag"
  body="A digest bump merged on \`main\` fixes an image production still runs, and \`$alpha_tag\` (served by dev) carries it. What differs from what production was built from is image pins and nothing else (checked: \`$pin_verdict\`). Publish the server-only release, which deploys production's servers with no store build and no version bump:

\`\`\`
$cmd
\`\`\`

The target MUST be that commit: \`release.yml\` refuses any other, and its preflight asks the same pin-only question again. Automatic publication is the repository variable \`SERVER_RELEASE_AUTO_TRIGGER\` (off, or the publication was refused). This issue is edited by \`server-release-trigger.sh\` and closes by hand once production serves the commit."
else
  title="${PREFIX}a stable (the change is larger than a digest bump)"
  body="A digest bump merged on \`main\` fixes an image production still runs, but \`$alpha_tag\` differs from what production was built from by MORE than image pins (\`$pin_verdict\`). Owner decision 16 (2026-11-19): the scan releases a digest bump by itself and \"anything larger\" is a human's. A larger change ships as a STABLE, with its stores and its readings: nothing is published from here.

This issue is edited by \`server-release-trigger.sh\` and closes by hand once production runs the fix."
fi
if ! open="$("$GH" issue list --repo "$REPO" --state open --limit 200 --json number,title --jq ".[] | select(.title | startswith(\"$PREFIX\")) | \"\(.number)\"" 2>&1)"; then
  die "could not read the issue list: $open"
fi
n="$(head -1 <<<"$open")"
if [ -n "$n" ]; then
  echo "update: #$n already asks for a release; refreshed ($title)"
  act "refresh #$n" "$GH" issue edit "$n" --repo "$REPO" --title "$title" --body "$body" || die "could not refresh #$n."
else
  echo "open: $title"
  act "open '$title'" "$GH" issue create --repo "$REPO" --title "$title" --body "$body" || die "could not open the issue."
fi
echo 'server-release-trigger: done'
