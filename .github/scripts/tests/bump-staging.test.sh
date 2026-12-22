#!/usr/bin/env bash
# =================================================================================================
# DOES THE BUMP COMMIT EVERYTHING THE BUMP WROTE?
#
# WHY THIS EXISTS. Publishing a release is the only thing that deploys anything here, and
# `bump-version.yml` is the first link: it runs `bump-app-version.sh`, commits, pushes to `main`, and
# CD plus the two store workflows start from its COMPLETION and read the files it wrote. A file the
# script bumps but the commit leaves behind does not fail anything - it ships a release whose
# components disagree with each other, and the disagreement surfaces at a store upload or in a crate
# version nobody looks at.
#
# That step used to stage an ELEVEN-LINE ENUMERATION of paths, which was a second and silent
# statement of which files carry a version: the script wrote them, the list had to remember them, and
# nothing compared the two. It now stages `git add -u`, which asks git instead of a human. These
# assertions are what makes that safe rather than merely shorter:
#
#   * `-u` covers every TRACKED file the script modifies (otherwise the commit is still partial).
#   * The script creates NO new file (or `-u`, which ignores untracked paths, would miss it).
#   * A bump leaves NO tracked manifest carrying the previous version - the completeness check, and
#     the one that catches a script that stopped half-way. It really can: piping its output into
#     `head` killed it after six lines on 2026-09-03 (SIGPIPE under `set -o pipefail`), leaving the
#     package.json files bumped and every Cargo.toml behind. The workflow does not pipe it, so that
#     exact arm cannot fire there - but "the script exited early" must be a caught state, not a
#     trusted impossibility.
#
# HOW. A detached `git worktree` at HEAD, so the real tree is never touched and the run cannot leave
# a dirty checkout behind if an assertion fails.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
WORKFLOW="$REPO/.github/workflows/release.yml"
SCRIPT="$REPO/scripts/bump-app-version.sh"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

[ -r "$WORKFLOW" ] || { printf 'cannot read %s\n' "$WORKFLOW"; exit 1; }
[ -r "$SCRIPT" ]   || { printf 'cannot read %s\n' "$SCRIPT"; exit 1; }

# A version no manifest can already hold, so "still carries the old value" is unambiguous.
TARGET="9.87.65"

WT="$(mktemp -d)"
cleanup() {
  git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1
  rm -rf "$WT" >/dev/null 2>&1
}
trap cleanup EXIT

printf '\nthe step stages what the script wrote, rather than a list of paths\n'
# ═════════════════════════════════════════════════════════════════════════════
# Read the intent off the workflow, so this cannot pass against a step that quietly went back to an
# enumeration. `-A` is called out separately: it would also stage untracked artefacts, which is a
# behaviour change rather than a simplification.
if grep -qE '^\s*git add -u\s*$' "$WORKFLOW"; then
  pass "bump-version.yml stages with 'git add -u'"
else
  fail "bump-version.yml no longer stages with 'git add -u' - a path list drifts from the script"
fi

if grep -qE '^\s*git add -A' "$WORKFLOW"; then
  fail "'git add -A' would stage untracked artefacts - frontend/mls-core/Cargo.lock is gitignored on purpose"
else
  pass "'git add -A' is not used, so an untracked artefact cannot ride along"
fi

printf '\nwhat the script really does to a clean tree\n'
# ═════════════════════════════════════════════════════════════════════════════
if ! git -C "$REPO" worktree add -q --detach "$WT" HEAD 2>/dev/null; then
  printf '  cannot create a worktree at HEAD - skipping the behavioural half\n'
  printf '\n%s of %s assertions passed (behavioural half skipped)\n' "$PASS" "$((PASS + FAIL))"
  [ "$FAIL" -eq 0 ] || exit 1
  exit 0
fi

PREV="$(grep -m1 '"version"' "$WT/frontend/package.json" | sed 's/.*"version"[^"]*"\([^"]*\)".*/\1/')"

# THE WORKING TREE'S SCRIPT, COPIED IN OVER THE COMMITTED ONE. A worktree at HEAD carries the script
# as it was last committed, so running it in place measured the previous version of the very thing
# under review: a change to the bump could not be tested until after it had shipped. It is copied in
# rather than run from `$REPO` because the script derives its ROOT from `dirname $0` - invoked from
# the real checkout it would bump the REAL tree, the one outcome this suite must never have.
cp "$SCRIPT" "$WT/scripts/bump-app-version.sh"

# THE NEWS GATE RUNS BEFORE THE BUMP WRITES (.github/scripts/news-gate.mjs), and TARGET is a new base
# version no what's-new names: the fixture renames the news guide to it, as a real release's pull request would, and
# the working tree's gate is copied in for the same reason as the script above. The refusal itself is
# asserted by news-gate.test.mjs.
cp "$REPO/.github/scripts/news-gate.mjs" "$WT/.github/scripts/news-gate.mjs"
cp "$REPO/frontend/src/lib/guidance/newsDeclaration.ts" "$WT/frontend/src/lib/guidance/newsDeclaration.ts"
sed -i -E "s/id: 'whats-new-[0-9-]+'/id: 'whats-new-9-87-65'/" "$WT/frontend/src/lib/guidance/guides/whatsNew1122.ts"
sed -i -E "1s/.*/version: $TARGET/" "$WT/store/whats-new.txt"

# A CHANGELOG OF THIS SUITE'S OWN MAKING, and not the repository's. The promotion's behaviour
# depends on whether `changelog.d/` holds entries, and the repository's answer to that changes with
# every release: v0.15.0 promoted its section and left nothing behind, at which point three
# assertions below started failing against a mechanism that was behaving exactly as designed. A
# fixture makes both arms testable and neither dependent on when the suite happens to run.
FRAGMENTS="$WT/changelog.d"
clear_fragments() {
  find "$FRAGMENTS" -maxdepth 1 -name '*.md' ! -name README.md -delete
}
clear_fragments
cat > "$WT/CHANGELOG.md" <<'FIXTURE'
# Changelog

## [Unreleased]

## [0.14.0] - 2026-08-17

- an older section the promotion must not touch
FIXTURE
cat > "$FRAGMENTS/fixture-a.md" <<'FIXTURE'
### Fixed - a line that must survive the promotion and end up under the new version heading
FIXTURE
cat > "$FRAGMENTS/fixture-b.md" <<'FIXTURE'
### Fixed - a second one, so "the prose moved" is a count and not a coincidence
FIXTURE

# NOT piped anywhere: this suite exists partly because a pipe killed this script once.
( cd "$WT" && bash scripts/bump-app-version.sh "$TARGET" ) > "$WT/.bump.log" 2>&1
RC=$?

if [ "$RC" -eq 0 ]; then
  pass "the script exits 0 on a clean tree (bumping $PREV -> $TARGET)"
else
  fail "the script exited $RC - the rest of this file measures a half-finished bump"
fi

# Untracked additions: `-u` would silently miss any, so there must be none that matter.
UNTRACKED="$(cd "$WT" && git status --porcelain --untracked-files=normal | awk '$1 == "??" {print $2}')"
if [ -z "$UNTRACKED" ]; then
  pass "the script creates no untracked file, so 'git add -u' cannot miss one"
else
  fail "the script created untracked paths that 'git add -u' would drop: $UNTRACKED"
fi

# The script itself is EXCLUDED: it was copied in above, so git sees it modified and it would
# inflate a count this assertion reports out loud. Every other path here was written by the bump.
MODIFIED="$(cd "$WT" && git diff --name-only -- . ':!scripts/bump-app-version.sh')"
COUNT="$(printf '%s\n' "$MODIFIED" | grep -c . )"
if [ "$COUNT" -ge 10 ]; then
  pass "it modifies $COUNT tracked files, and every one of them is staged by '-u'"
else
  fail "only $COUNT tracked files changed - the script bumped almost nothing, or stopped early"
fi

printf '\nno tracked manifest is left carrying the previous version\n'
# ═════════════════════════════════════════════════════════════════════════════
# THE COMPLETENESS ASSERTION. Checked on the version-bearing line of each manifest rather than by
# grepping whole files: a Cargo.lock legitimately names other crates' versions, and one of them
# equalling the previous app version would make a whole-file grep cry wolf.
STALE=""
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in
    */package.json|package.json)
      line="$(grep -m1 '"version"' "$WT/$f" 2>/dev/null)" ;;
    */Cargo.toml)
      line="$(grep -m1 '^version' "$WT/$f" 2>/dev/null)" ;;
    *)
      continue ;;
  esac
  case "$line" in
    *"\"$PREV\""*|*"= \"$PREV\""*) STALE="$STALE $f" ;;
  esac
done <<< "$(cd "$WT" && git ls-files '*package.json' '*Cargo.toml')"

if [ -z "$STALE" ]; then
  pass "every tracked package.json and Cargo.toml moved off $PREV"
else
  fail "left at $PREV:$STALE - the release would ship components that disagree"
fi

# And the store numbers, which are the values a half-bump loses most expensively: a versionCode that
# did not move is refused by Play outright ("Version code N has already been used").
CODE_LINE="$(grep -o '"versionCode": [0-9]*' "$WT/frontend/src-tauri/tauri.conf.json" 2>/dev/null | sed -n 1p)"
PLIST_LINE="$(grep -A1 CFBundleVersion "$WT/frontend/src-tauri/gen/apple/canari_iOS/Info.plist" 2>/dev/null | grep -o '[0-9]\{4,\}' | sed -n 1p)"
# 9.87.65 -> (9*1e6 + 87*1e3 + 65) * 100 + 99, the band with a stable's rank.
EXPECTED_CODE=$(( (9 * 1000000 + 87 * 1000 + 65) * 100 + 99 ))

if [ "$CODE_LINE" = "\"versionCode\": $EXPECTED_CODE" ]; then
  pass "tauri.conf.json carries the banded versionCode $EXPECTED_CODE"
else
  fail "tauri.conf.json versionCode is '$CODE_LINE', expected $EXPECTED_CODE - Play refuses a code it has seen"
fi

if [ "$PLIST_LINE" = "$EXPECTED_CODE" ]; then
  pass "Info.plist carries the same CFBundleVersion $EXPECTED_CODE"
else
  fail "Info.plist CFBundleVersion is '$PLIST_LINE', expected $EXPECTED_CODE - TestFlight refuses a repeat"
fi

printf '\nthe release notes are promoted, and only for a stable\n'
# =================================================================================================
# `CHANGELOG.md` is the one release-bearing file no manifest check above would notice, because it
# carries no version NUMBER - it carries a HEADING, and a heading left at `[Unreleased]` is how
# fifteen shipped versions came to sit under one section with no way to say which release a user got
# a given fix in.
#
# EVERY ASSERTION HERE RUNS AGAINST THE FIXTURE WRITTEN ABOVE, never against the repository's own
# changelog, whose `[Unreleased]` is empty for most of a release cycle and full for the rest.
#
# THE DATE IS MATCHED AS A SHAPE, NEVER AGAINST TODAY. Asserting the wall clock would make this
# suite fail on the UTC midnight it happened to straddle, and it is the promotion under test, not
# `date`.
HEADS="$(grep -n '^## \[' "$WT/CHANGELOG.md" | sed -n 1,2p)"
FIRST="$(printf '%s\n' "$HEADS" | sed -n '1s/^[0-9]*://p')"
SECOND="$(printf '%s\n' "$HEADS" | sed -n '2s/^[0-9]*://p')"

if [ "$FIRST" = "## [Unreleased]" ]; then
  pass "an empty [Unreleased] stays on top for the next cycle"
else
  fail "the top heading is '$FIRST' - the next entry written has nowhere to go"
fi

case "$SECOND" in
  "## [$TARGET] - "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9])
    pass "the notes were promoted to '$SECOND'" ;;
  *)
    fail "expected '## [$TARGET] - <date>' under [Unreleased], found '$SECOND'" ;;
esac

# The promotion moves the HEADING and not the prose, so BOTH seeded lines must end up under the new
# version - and the older section must still be there, below, untouched.
PROMOTED="$(awk -v ver="$TARGET" '
  index($0, "## [" ver "]") == 1 { inside = 1; next }
  inside && /^## \[/ { exit }
  inside { print }
' "$WT/CHANGELOG.md")"
SEEDED="$(printf '%s\n' "$PROMOTED" | grep -c 'must survive the promotion\|so "the prose moved" is a count')"
if [ "$SEEDED" -eq 2 ]; then
  pass "both changelog.d/ entries were folded under [$TARGET]"
else
  fail "$SEEDED of 2 changelog.d/ entries are under [$TARGET] - the fragments were not folded in"
fi

# Folded AND deleted, in the same commit: a fragment left behind would be folded in AGAIN by the
# next stable, under a version that did not ship it.
if [ ! -e "$FRAGMENTS/fixture-a.md" ] && [ ! -e "$FRAGMENTS/fixture-b.md" ]; then
  pass "the folded fragments are deleted, so the next stable cannot fold them twice"
else
  fail "a folded fragment is still in changelog.d/ - the next stable would publish it again"
fi

if [ -f "$FRAGMENTS/README.md" ] && ! grep -qF 'one file per unreleased change' <<< "$PROMOTED"; then
  pass "changelog.d/README.md is neither folded in nor deleted"
else
  fail "changelog.d/README.md was folded into the notes or deleted"
fi

if grep -qF '## [0.14.0] - 2026-08-17' "$WT/CHANGELOG.md"; then
  pass "the older section below is untouched"
else
  fail "the promotion ate the section below it"
fi

# IDEMPOTENT, because a re-run is an ordinary event: the workflow is hand-dispatchable and a release
# can be re-published. A second run must not stack a second section for the same version.
( cd "$WT" && bash scripts/bump-app-version.sh "$TARGET" ) >> "$WT/.bump.log" 2>&1
DUPES="$(grep -cF "## [$TARGET]" "$WT/CHANGELOG.md")"
if [ "$DUPES" -eq 1 ]; then
  pass "a re-run leaves exactly one [$TARGET] section"
else
  fail "$DUPES sections for [$TARGET] after a re-run - the promotion is not idempotent"
fi

printf '\nand the two arms that must NOT rewrite it\n'
# =================================================================================================
# A PRE-RELEASE MUST NOT TOUCH IT AT ALL. Promoting on `-alpha.1` would close the section and leave
# the stable that follows days later publishing an empty one - the drift being fixed, inverted.
cat > "$WT/CHANGELOG.md" <<'FIX'
# Changelog

## [Unreleased]

## [0.14.0] - 2026-08-17
FIX
cat > "$FRAGMENTS/fixture-alpha.md" <<'FIX'
### Fixed - something worth releasing
FIX
BEFORE="$(cat "$WT/CHANGELOG.md")"
( cd "$WT" && bash scripts/bump-app-version.sh "${TARGET}-alpha.7" ) >> "$WT/.bump.log" 2>&1
if [ "$BEFORE" = "$(cat "$WT/CHANGELOG.md")" ]; then
  pass "a -alpha.N bump leaves CHANGELOG.md byte-for-byte unchanged"
else
  fail "a pre-release rewrote CHANGELOG.md - its notes belong to the stable that follows"
fi
if [ -f "$FRAGMENTS/fixture-alpha.md" ]; then
  pass "and it leaves the changelog.d/ entry for the stable to fold"
else
  fail "a pre-release deleted a changelog.d/ entry - the stable would publish without it"
fi
clear_fragments

# AND AN EMPTY RELEASE IS REFUSED, WITH A WARNING THAT REACHES THE RUN. This arm is reached in the
# ordinary course of things - every release leaves `changelog.d/` empty behind it - and promoting it
# would claim a release documented nothing. It must not FAIL the release either, so the check is
# that the file is untouched AND that a GitHub annotation was emitted.
cat > "$WT/CHANGELOG.md" <<'FIX'
# Changelog

## [Unreleased]

## [0.14.0] - 2026-08-17
FIX
BEFORE="$(cat "$WT/CHANGELOG.md")"
EMPTY_OUT="$(cd "$WT" && GITHUB_ACTIONS=true bash scripts/bump-app-version.sh "$TARGET" 2>&1)"
EMPTY_RC=$?
if [ "$BEFORE" = "$(cat "$WT/CHANGELOG.md")" ]; then
  pass "no changelog.d/ entry: [Unreleased] is not promoted to a version heading"
else
  fail "a release with no changelog.d/ entry was promoted - it would claim it documented nothing"
fi
if [ "$EMPTY_RC" -eq 0 ]; then
  pass "and it does not fail the release, which is what ships the fix"
else
  fail "the bump exited $EMPTY_RC on an empty section - a documentation gap must not block a release"
fi
case "$EMPTY_OUT" in
  *"::warning file=CHANGELOG.md::"*)
    pass "it emits a ::warning:: annotation, so the run says so rather than a log line nobody opens" ;;
  *)
    fail "no ::warning:: annotation - the refusal would only exist in stderr" ;;
esac

printf '\n'
if [ "$FAIL" -ne 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
