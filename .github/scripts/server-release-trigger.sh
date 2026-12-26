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
#   gone from `main` AND from the latest pre-release of the newest unshipped version
#                                     -> DUE: `vX.Y.Z-server.N`, N = the next free number
#
# WHAT "DUE" DOES. With SERVER_RELEASE_AUTO=true it publishes the release (pre-release flag, targeted on
# the pre-release's commit - `release.yml` refuses any other target). Otherwise, and also when the
# publication is refused, ONE issue names the exact command: the app token that may publish is minted
# only when the switch is on, and a switch that is off must leave a human the one line to run.
# IDEMPOTENT FROM DURABLE STATE: a server tag already on that commit means it is done; an open issue
# of the family is edited, never duplicated. No clock.
#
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
FINDINGS="${IMAGE_SCAN_FINDINGS_FILE:-}"
AUTO="${SERVER_RELEASE_AUTO:-false}"
DRY="${SERVER_RELEASE_DRY_RUN:-0}"
readonly PREFIX='Server-only release due: '
# Where an image pin lives: a Dockerfile, a compose file, a workflow. Docs quoting a digest do not count.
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

# The newest version still on its way: the highest X.Y.Z with a pre-release and no stable.
core=''
while IFS= read -r c; do
  [ -n "$c" ] || continue
  grep -qxF "v$c" <<<"$taglist" && continue
  core="$c"
done < <(grep -oE '^v[0-9]+\.[0-9]+\.[0-9]+-alpha\.[0-9]+$' <<<"$taglist" | sed -E 's/^v//; s/-alpha.*//' | sort -uV)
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

# Already published on this very commit? Then the release exists, whether or not it is still running.
while IFS= read -r st; do
  [ -n "$st" ] || continue
  if [ "$(git -C "$REPO_DIR" rev-list -n1 "$st" 2>/dev/null)" = "$alpha_sha" ]; then
    echo "server-release-trigger: $st is already cut on $alpha_tag's commit - nothing to do."
    exit 0
  fi
done < <(grep -E "^v${core//./\\.}-server\\.[0-9]+$" <<<"$taglist")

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

if [ "$AUTO" = 'true' ]; then
  echo "publishing $new_tag on $alpha_tag's commit ${alpha_sha:0:8}"
  if act "publish $new_tag" env "GH_TOKEN=${RELEASE_TOKEN:-${GH_TOKEN:-}}" "$GH" release create "$new_tag" --repo "$REPO" --prerelease --target "$alpha_sha" --generate-notes; then
    exit 0
  fi
  echo "::warning::server-release-trigger: publishing $new_tag was refused; leaving the issue that names the command."
fi

title="${PREFIX}$new_tag"
body="A digest bump merged on \`main\` fixes an image production still runs, and \`$alpha_tag\` (served by dev) carries it. Publish the server-only release, which deploys production's servers with no store build and no version bump:

\`\`\`
$cmd
\`\`\`

The target MUST be that commit: \`release.yml\` refuses any other. The preflight still asks CI, the held migrations, the advisories and MiConnect's pin. Automatic publication is the repository variable \`SERVER_RELEASE_AUTO_TRIGGER\` (currently off or refused). This issue is edited by \`server-release-trigger.sh\` and is closed by hand once the release ran."
if ! open="$("$GH" issue list --repo "$REPO" --state open --limit 200 --json number,title --jq ".[] | select(.title | startswith(\"$PREFIX\")) | \"\(.number)\"" 2>&1)"; then
  die "could not read the issue list: $open"
fi
n="$(head -1 <<<"$open")"
if [ -n "$n" ]; then
  echo "update: #$n already asks for a server-only release; refreshed for $new_tag"
  act "refresh #$n" "$GH" issue edit "$n" --repo "$REPO" --title "$title" --body "$body" || die "could not refresh #$n."
else
  echo "open: $title"
  act "open '$title'" "$GH" issue create --repo "$REPO" --title "$title" --body "$body" || die "could not open the issue."
fi
echo 'server-release-trigger: done'
