#!/usr/bin/env bash
# =================================================================================================
# THE WEEKLY SCAN'S FOLLOW-UP: A DIGEST BUMP ALREADY ON `main` GOES TO PRODUCTION WITHOUT THE STORES
# (owner, 2026-11-19, decision 16; design of the lead, 2026-12-27: docs/wiki/cicd.md "Server-only releases").
#
# WHY NOT AN ALPHA. Every alpha descends from the alpha-landing and changelog-landing commits on `main`,
# so a diff against what production serves is never image pins alone. A server release is therefore BUILT
# ON ITS OWN BRANCH `server/vX.Y.Z-server.N`: it starts at `prod-released` (the commit production serves,
# at the latest stable X.Y.Z) and receives, by `git cherry-pick -x`, ONLY the commits of `main` since that
# are each, on their own, an image-pin bump (`classify_pin_only_diff`). The diff production..branch is then
# pin-only by construction, and production keeps reporting X.Y.Z.
#
# Input is the finding file `image-scan.sh` wrote for the tree `prod-released` names (the first TSV column
# carries the vulnerable `@sha256:` digest). Per digest:
#   still pinned on `main`           -> the bump is not merged (Dependabot owns it): nothing
#   gone from `main`                 -> DUE if the pin commits alone remove it from production's tree
#   gone from `main` but the pin commits cannot remove it (a conflict, or a pin bundled with other code)
#                                    -> an issue saying so; a bundled change is a stable
#
# ONLY COMPOSE IMAGE PINS (the images production pulls as-is, byte-identical to what dev ran) and only commits
# `dev-deployed` already contains are picked: a Dockerfile FROM bump rebuilds production's old source on a base
# dev never ran, so it is a stable (an issue), and an unserved pin waits for the alpha that carries it.
#
# WHAT DUE DOES. It pushes the branch (so the command works) and, with SERVER_RELEASE_AUTO=true,
# DISPATCHES `release.yml` (version + target): a dispatch runs main's workflow files, which a release event
# on a production-based commit would not, and needs only the workflow token. It never publishes while any
# release run is queued or in progress (a queued stable must not be cancelled by it: the release group
# serialises, it does not cancel, but a server release must not jump the line either). Otherwise, or when
# the dispatch is refused, ONE issue names the exact command. Done is `prod-released` containing the
# picks: the next run then finds every pick already applied (empty) and has nothing to do. No clock.
#
# SERVER_RELEASE_DRY_RUN=1 prints every decision and writes nothing. Needs REPO_DIR (a full checkout with its
# tags, MAIN_REF and the `origin/server/*` branches fetched), REPO and GH_TOKEN (or `GH` pointing at a stub).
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
REMOTE="${REMOTE:-origin}"
FINDINGS="${IMAGE_SCAN_FINDINGS_FILE:-}"
AUTO="${SERVER_RELEASE_AUTO:-false}"
DRY="${SERVER_RELEASE_DRY_RUN:-0}"
readonly PREFIX='Server-only release due: '
# Where an image pin lives for the auto path: production's compose file ONLY (a Dockerfile base, another compose file or a workflow pin is a stable).
PINS=('infrastructure/docker-compose.prod.yml')
# Where a digest may be pinned at all (a finding on one of these is DUE once main dropped it); only PINS above is picked.
SCOPE=('*Dockerfile*' '*compose*.yml' '*compose*.yaml')  # the DEV compose file is excluded where it is read: it is not what production pins
G=(git -C "$REPO_DIR" -c diff.noprefix=false -c diff.mnemonicPrefix=false)

die() {
  echo "::error::server-release-trigger: $1"
  exit 1
}

echo "server-release-trigger: findings $FINDINGS, main $MAIN_REF, production $PROD_REF, auto $AUTO, dry run $DRY"
[ -r "$FINDINGS" ] || die "no findings file at '$FINDINGS' - the scan did not run, so nothing was judged."
"${G[@]}" rev-parse -q --verify "$MAIN_REF^{commit}" >/dev/null || die "$MAIN_REF is not a commit of $REPO_DIR."
"${G[@]}" rev-parse -q --verify "$PROD_REF^{commit}" >/dev/null || die "the $PROD_REF tag is not in $REPO_DIR (fetch tags): nothing says what production serves."

pinned_at() { "${G[@]}" grep -qF -- "$2" "$1" -- "${SCOPE[@]}" ':(exclude)infrastructure/docker-compose.dev.yml'; }

digests="$(cut -f1 "$FINDINGS" | grep -oE 'sha256:[0-9a-f]{64}' | sort -u)"
if [ -z "$digests" ]; then
  echo 'server-release-trigger: no pinned image has a finding - nothing to release.'
  exit 0
fi

due=''
for d in $digests; do
  if pinned_at "$MAIN_REF" "$d"; then
    echo "pending: $d is still pinned on main - the bump is not merged, Dependabot owns it"
  elif ! pinned_at "$PROD_REF" "$d"; then
    echo "skip: $d is not pinned by $PROD_REF itself (a finding on something else than a pin) - nothing a pin bump fixes"
  else
    echo "gone from main: $d"
    due="$due $d"
  fi
done
[ -n "$due" ] || { echo 'server-release-trigger: nothing is due this week.'; exit 0; }

# A QUEUED OR RUNNING RELEASE IS NEVER JUMPED OR DISTURBED (the release group serialises, it must not be fed).
# Asked as late as possible - just before the dispatch - because a stable can be queued while this script
# builds the branch. Prints the busy status, or nothing; an unreadable list counts as busy (never dispatch blind).
release_busy() {
  local status busy
  for status in queued in_progress waiting requested pending; do
    busy="$("$GH" run list --repo "$REPO" --workflow release.yml --status "$status" --json databaseId --jq length 2>&1)" || { printf "the release runs could not be read (%s): %s" "$status" "$busy"; return 0; }
    if [ "${busy:-0}" -gt 0 ]; then
      printf '%s release run(s) %s' "$busy" "$status"
      return 0
    fi
  done
  return 0
}
# The version production reports is the latest stable; production must be on it.
taglist="$("${G[@]}" tag --list 'v[0-9]*')"
latest_stable="$(grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' <<<"$taglist" | sort -V | tail -1)"
[ -n "$latest_stable" ] || die 'no stable tag: nothing says which version production reports.'
core="${latest_stable#v}"
if ! "${G[@]}" merge-base --is-ancestor "$latest_stable" "$PROD_REF"; then
  echo "skip: $PROD_REF does not descend from $latest_stable - production is not on the latest stable, a human looks."
  exit 0
fi

# What a server-only release may carry: the commits of main since production that are, each on its own, a pin bump.
picks=()
bundled=()
while IFS= read -r c; do
  [ -n "$c" ] || continue
  if [ -z "$("${G[@]}" diff --name-only "$c^" "$c" -- "${SCOPE[@]}" ':(exclude)infrastructure/docker-compose.dev.yml')" ]; then continue; fi
  verdict="$("${G[@]}" diff -U0 --no-color "$c^" "$c" | classify_pin_only_diff)"
  case "$verdict" in
    pin-only*) picks+=("$c") ;;
    *) bundled+=("$c"); echo "bundled: ${c:0:8} touches a pin file but is not a pin bump alone ($verdict)" ;;
  esac
done < <("${G[@]}" rev-list --reverse --no-merges "$PROD_REF..$MAIN_REF")
echo "pin commits since production: ${#picks[@]} (and ${#bundled[@]} bundled with other changes)"

# ONLY WHAT DEV HAS SERVED IS PICKED: a pin commit not yet contained in `dev-deployed` has never run on dev, and
# the preflight would refuse it. It is skipped and reported, and waits for the next alpha that carries it.
DEV_REF="${DEV_REF:-dev-deployed}"
if ! "${G[@]}" rev-parse -q --verify "$DEV_REF^{commit}" >/dev/null; then
  echo "skip: no $DEV_REF marker in $REPO_DIR (fetch tags): nothing says dev served any pin."
  exit 0
fi
served=()
unserved_list=()
# What dev RUNS is its own compose file, not production's: a pin is served when dev's file names that image at
# that exact digest (`server_pin_dev_verdict`). An image dev does not run (prod-only) is a human's.
devtext="$("${G[@]}" show "$DEV_REF:$(server_dev_file_for "${PINS[0]}")" 2>/dev/null)" || devtext=''
for c in "${picks[@]}"; do
  if ! "${G[@]}" merge-base --is-ancestor "$c" "$DEV_REF"; then
    unserved_list+=("$c")
    echo "unserved: ${c:0:8} is a pin bump dev has not served yet - skipped, picked once an alpha carries it"
    continue
  fi
  added="$("${G[@]}" diff -U0 --no-color "$c^" "$c" -- "${PINS[@]}" | grep '^+[^+]' | sed 's/^+//')"
  dv="$(printf '%s\n' "$added" | server_pin_dev_verdict "$devtext")"
  case "$dv" in
    served) served+=("$c") ;;
    mismatch*)
      unserved_list+=("$c")
      echo "unserved: ${c:0:8} dev runs this image at another digest (${dv#mismatch }) - skipped until dev runs this one"
      ;;
    *)
      bundled+=("$c")
      echo "bundled: ${c:0:8} pins an image dev does not run (${dv#prod-only }): only a human judges it, so it is a stable"
      ;;
  esac
done
picks=("${served[@]}")
echo "pin commits dev has served: ${#picks[@]}"

work="$(mktemp -d)"
trap '"${G[@]}" worktree remove --force "$work" >/dev/null 2>&1; rm -rf "$work"' EXIT
"${G[@]}" worktree add -q --detach "$work" "$PROD_REF" || die "could not make a worktree at $PROD_REF."
W=(git -C "$work" -c user.name='canari server release' -c user.email='server-release@users.noreply.github.com')
conflicts=()
for c in "${picks[@]}"; do
  if "${W[@]}" cherry-pick -x "$c" >/dev/null 2>&1; then
    echo "picked ${c:0:8}"
  elif [ -f "$("${W[@]}" rev-parse --git-path CHERRY_PICK_HEAD)" ] && [ -z "$("${W[@]}" status --porcelain --untracked-files=no)" ]; then
    "${W[@]}" cherry-pick --skip >/dev/null 2>&1 || "${W[@]}" cherry-pick --abort >/dev/null 2>&1
    echo "already applied: ${c:0:8} adds nothing to production"
  else
    "${W[@]}" cherry-pick --abort >/dev/null 2>&1
    conflicts+=("$c")
    echo "conflict: ${c:0:8} does not apply on production"
  fi
done
tip="$("${W[@]}" rev-parse HEAD)"

# What is left: a digest still in the branch means the pin commits do not fix it.
unfixed=''
for d in $due; do
  if "${G[@]}" grep -qF -- "$d" "$tip" -- "${SCOPE[@]}" ':(exclude)infrastructure/docker-compose.dev.yml'; then unfixed="$unfixed $d"; fi
done

act() {
  local what="$1"
  shift
  if [ "$DRY" = 1 ]; then
    echo "dry-run: would $what"
    return 0
  fi
  "$@" >/dev/null
}

issue() { # <title> <body>
  local title="$1" body="$2" open n
  if ! open="$("$GH" issue list --repo "$REPO" --state open --search 'in:title "Server-only release due"' --limit 100 --json number,title --jq ".[] | select(.title | startswith(\"$PREFIX\")) | \"\(.number)\"" 2>&1)"; then
    die "could not read the issue list: $open"
  fi
  n="$(head -1 <<<"$open")"
  if [ -n "$n" ]; then
    echo "update: #$n refreshed ($title)"
    act "refresh #$n" "$GH" issue edit "$n" --repo "$REPO" --title "$title" --body "$body" || die "could not refresh #$n."
  else
    echo "open: $title"
    act "open '$title'" "$GH" issue create --repo "$REPO" --title "$title" --body "$body" || die "could not open the issue."
  fi
}

# A digest an UNSERVED pin bump would remove waits for the next alpha that carries it (no issue: nothing is
# wrong); one that nothing picked or waiting can remove is a stable.
if [ -n "$unfixed" ] && [ "${#unserved_list[@]}" -gt 0 ]; then
  waiting=''
  stable_unfixed=''
  for d in $unfixed; do
    hit=''
    for c in "${unserved_list[@]}"; do
      shown="$("${G[@]}" show -U0 --no-color "$c")"
      if grep -qF -- "$d" <<<"$shown"; then hit=1; break; fi
    done
    if [ -n "$hit" ]; then waiting="$waiting $d"; else stable_unfixed="$stable_unfixed $d"; fi
  done
  if [ -n "$waiting" ]; then echo "waiting:$waiting is removed by a pin bump dev has not served yet - picked once an alpha carries it."; fi
  unfixed="$stable_unfixed"
  if [ -z "$unfixed" ]; then echo 'server-release-trigger: nothing is built this week.'; exit 0; fi
fi
if [ -n "$unfixed" ]; then
  issue "${PREFIX}a stable (the fix is not a pin bump alone)" "A digest bump merged on \`main\` fixes an image production still runs (\`${unfixed# }\`), but it cannot be shipped as a server-only release: ${#bundled[@]} commit(s) bundle the pin with other changes, ${#conflicts[@]} pin commit(s) do not apply on production, ${#picks[@]} pin commit(s) were picked and the digest remains. Owner decision 16 (2026-11-19): the scan releases a digest bump by itself and \"anything larger\" is a human's. A larger change ships as a STABLE: nothing is published from here.

This issue is edited by \`server-release-trigger.sh\` and closes by hand once production runs the fix."
  exit 0
fi

# The branch: reuse last week's when it is the same tree on the same base, else take the next number.
known_tags="$(printf '%s\n%s\n' "$taglist" "$("${G[@]}" for-each-ref --format='%(refname:strip=4)' "refs/remotes/$REMOTE/server/")" | sed '/^$/d')"
reuse=''
last="$(printf '%s\n' "$known_tags" | grep -E "^v${core//./\\.}-server\\.[0-9]+$" | sort -V | tail -1)"
if [ -n "$last" ] && "${G[@]}" rev-parse -q --verify "refs/remotes/$REMOTE/server/$last" >/dev/null; then
  lb="refs/remotes/$REMOTE/server/$last"
  if "${G[@]}" merge-base --is-ancestor "$PROD_REF" "$lb" &&
    [ "$("${G[@]}" rev-parse "$lb^{tree}")" = "$("${W[@]}" rev-parse 'HEAD^{tree}')" ]; then
    reuse="$last"
  fi
fi
if [ -n "$reuse" ]; then
  new_tag="$reuse"
  tip="$("${G[@]}" rev-parse "refs/remotes/$REMOTE/server/$reuse")"
  echo "reuse: server/$new_tag already holds this tree on this base"
else
  new_tag="$(printf '%s\n' "$known_tags" | next_server_tag "$core")"
  [ "$(printf '%s\n%s\n' "$known_tags" "$new_tag" | classify_server_release "$new_tag")" = current ] || die "$new_tag is not a number classify_server_release accepts."
fi
version="${new_tag#v}"

if [ -z "$reuse" ]; then
  # The branch is pushed so the command in the issue works; the push is not a release.
  act "push server/$new_tag at ${tip:0:8}" "${G[@]}" push "$REMOTE" "$tip:refs/heads/server/$new_tag" || die "could not push server/$new_tag."
fi

cmd="gh workflow run release.yml --ref main -f version=$version -f target=$tip"
if [ "$AUTO" = 'true' ]; then
  if busy="$(release_busy)" && [ -n "$busy" ]; then
    echo "busy: $busy - not dispatching now (a queued stable is never jumped); the issue names the command."
  else
    echo "dispatching $version on ${tip:0:8}"
    if act "dispatch $version" "$GH" workflow run release.yml --repo "$REPO" --ref main -f "version=$version" -f "target=$tip"; then
      exit 0
    fi
    echo "::warning::server-release-trigger: the dispatch of $version was refused; leaving the issue that names the command."
  fi
fi

issue "${PREFIX}$new_tag" "A digest bump merged on \`main\` fixes an image production still runs. \`server/$new_tag\` is production's commit plus ${#picks[@]} pin commit(s) cherry-picked from \`main\` (each one image pins alone, checked), so what differs from production is image pins and nothing else. Dispatch the server-only release, which deploys production's servers with no store build and no version bump:

\`\`\`
$cmd
\`\`\`

The preflight asks again: the number, the descent from \`prod-released\`, the pin-only diff, and for each pick that its source is on \`main\`, \`CI passed\` there, and dev serves it. Automatic dispatch is the repository variable \`SERVER_RELEASE_AUTO_TRIGGER\` (off, or the dispatch was refused). This issue is edited by \`server-release-trigger.sh\` and closes by hand once production serves the branch."
echo 'server-release-trigger: done'
