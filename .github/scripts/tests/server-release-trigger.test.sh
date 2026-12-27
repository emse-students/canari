#!/usr/bin/env bash
#
# Does the weekly scan's follow-up cut the server-only release exactly when it is due - and never
# otherwise? A throwaway git repository holds the history, a `gh` stub records what it is asked.
#
#  - a digest still pinned on main: nothing (Dependabot's bump is not merged);
#  - gone from main but still pinned by the latest pre-release: wait (a server-only release ships a
#    pre-release's commit, which dev served);
#  - gone from both AND the diff since production is image pins only: DUE, as `vX.Y.Z-server.N` targeted
#    on that pre-release's commit;
#  - a LARGER diff (owner decision 16): ONE issue saying it is a stable, never a publication;
#  - an abandoned version (below the latest stable) or a commit that does not descend from what production
#    was built from: nothing (it would put old code on a migrated database);
#  - automatic: it publishes the release (an empty RELEASE_TOKEN is a failure); off: ONE issue naming the
#    command, refreshed and never doubled;
#  - DONE is `prod-released` containing the commit, not a tag's existence;
#  - a dry run writes nothing; a missing findings file or prod-released tag is exit 1.
#
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2015,SC2016,SC2012
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/server-release-trigger.sh"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export CALLS="$TMP/calls"
export DB="$TMP/db"

cat >"$TMP/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
case "$1 $2" in
"issue list")
  for d in "$DB"/*/; do [ -f "$d/state" ] && printf '%s\n' "$(basename "$d")"; done
  exit 0 ;;
"issue create") n=$(($(ls "$DB" | wc -l) + 1)); mkdir -p "$DB/$n"; echo open >"$DB/$n/state"; printf '%s\n' "$*" >"$DB/$n/args" ;;
"issue edit") printf '%s\n' "$*" >"$DB/$3/args" ;;
"release create") [ -z "${REFUSE:-}" ] || exit 1 ;;
esac
STUB
chmod +x "$TMP/gh"

D1='sha256:1111111111111111111111111111111111111111111111111111111111111111'
D2='sha256:2222222222222222222222222222222222222222222222222222222222222222'
R="$TMP/repo"
git init -q -b main "$R"
for kv in user.email=t@example.invalid user.name=t tag.forceAnnotate=false tag.gpgSign=false commit.gpgSign=false core.autocrlf=false; do
  git -C "$R" config "${kv%%=*}" "${kv#*=}"
done
mkdir -p "$R/infrastructure"
printf 'FROM img@%s\n' "$D1" >"$R/infrastructure/Dockerfile.x"
printf '# a doc that quotes %s is not a pin\n' "$D2" >"$R/NOTES.md"
git -C "$R" add -A && git -C "$R" commit -qm built
C1="$(git -C "$R" rev-parse HEAD)"
git -C "$R" tag v1.2.2-alpha.1
# the stable's bump commit sits on a side branch, on top of the commit it built; prod-released names it
git -C "$R" checkout -q -b release/v1.2.2
printf '1.2.2\n' >"$R/VERSION"
git -C "$R" add -A && git -C "$R" commit -qm bump
git -C "$R" tag v1.2.2 && git -C "$R" tag prod-released
git -C "$R" checkout -q main
# an abandoned version: an old alpha below the stable
git -C "$R" tag v1.1.0-alpha.1 "$C1"
git -C "$R" tag v1.2.3-alpha.1 "$C1"
printf 'FROM img@%s\n' "$D2" >"$R/infrastructure/Dockerfile.x"
git -C "$R" add -A && git -C "$R" commit -qm bumped
HEAD1="$(git -C "$R" rev-parse HEAD)"

reset() { rm -rf "$DB" "$CALLS"; mkdir -p "$DB"; : >"$CALLS"; }
run() { # <digest of the finding> [extra env as VAR=val ...]
  local d="$1"; shift
  printf 'img@%s\tCVE-1\tlibx\t1\t2\n' "$d" >"$TMP/findings"
  OUT="$(env GH="$TMP/gh" REPO=x/y REPO_DIR="$R" MAIN_REF=main IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" "$@" bash "$SCRIPT" 2>&1)"
  RC=$?
}

reset
run "$D2"
[ "$RC" = 0 ] && grep -q 'pending' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'a digest still pinned on main releases nothing' || fail "pending: rc $RC $OUT"

run "$D1"
[ "$RC" = 0 ] && grep -q 'wait:' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'gone from main but still in the latest pre-release: wait' || fail "wait: $OUT"

git -C "$R" tag v1.2.3-alpha.2 "$HEAD1"
run "$D1"
[ "$RC" = 0 ] && grep -q 'issue create' "$CALLS" && grep -q 'server.1' "$DB/1/args" && grep -q "$HEAD1" "$DB/1/args" && ok 'due (image pins only) and automatic off: ONE issue naming v1.2.3-server.1 and the pre-release commit' || fail "due: rc $RC $OUT"
run "$D1"
[ "$(ls "$DB" | wc -l)" = 1 ] && grep -q 'issue edit' "$CALLS" && ok 'a second run refreshes that issue and opens no second' || fail "duplicate: $(ls "$DB")"

reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q "release create v1.2.3-server.1 --repo x/y --prerelease --target $HEAD1" "$CALLS" && ! grep -q 'issue' "$CALLS" && ok 'automatic: publishes the pre-release-flagged release on that commit, no issue' || fail "auto: $(cat "$CALLS")"

reset
run "$D1" SERVER_RELEASE_AUTO=true
[ "$RC" = 1 ] && ! grep -q 'release create' "$CALLS" && ok 'automatic with an empty RELEASE_TOKEN fails loudly: no fallback to a token that deploys nothing' || fail "no token: rc $RC $(cat "$CALLS")"

reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x REFUSE=1
grep -q 'issue create' "$CALLS" && ok 'a refused publication falls back to the issue naming the command' || fail "refused: $(cat "$CALLS")"

reset
run "$D1" SERVER_RELEASE_DRY_RUN=1
[ "$RC" = 0 ] && [ "$(ls "$DB" | wc -l)" = 0 ] && ! grep -qE 'issue (create|edit)|release create' "$CALLS" && ok 'a dry run writes nothing' || fail "dry: $(cat "$CALLS")"

# a larger change than a digest bump is a stable: an issue, never a publication, even with the switch on
printf 'export const x = 1;\n' >"$R/code.ts"
git -C "$R" add -A && git -C "$R" commit -qm 'a feature'
git -C "$R" tag v1.2.3-alpha.3
reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q 'issue create' "$CALLS" && ! grep -q 'release create' "$CALLS" && grep -q 'stable' "$DB/1/args" && ok 'a larger diff than image pins opens the issue and publishes NOTHING, the switch on' || fail "larger: $(cat "$CALLS")"
git -C "$R" tag -d v1.2.3-alpha.3 >/dev/null

# done is "production serves it": prod-released contains the commit; a server tag alone is not done
git -C "$R" tag v1.2.3-server.1 "$HEAD1"
reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q 'issue create\|release create' "$CALLS" && ok 'a server tag that production never served does NOT count as done: the issue is reopened' || fail "tag-only done: $OUT"
git -C "$R" tag -d v1.2.3-server.1 >/dev/null
git -C "$R" tag -f prod-released "$HEAD1" >/dev/null
reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q 'production serves it' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'prod-released containing the commit is done' || fail "done: $OUT"
git -C "$R" tag -f prod-released v1.2.2 >/dev/null

# an abandoned version: only alphas BELOW the latest stable remain
git -C "$R" tag -d v1.2.3-alpha.1 v1.2.3-alpha.2 >/dev/null
reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q 'abandoned' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'an abandoned version (below the latest stable) is never shipped' || fail "abandoned: $OUT"
git -C "$R" tag v1.2.3-alpha.2 "$HEAD1"

# an alpha that does not descend from what production was built from would roll back
git -C "$R" checkout -q --orphan old
git -C "$R" rm -rfq --cached . && git -C "$R" clean -fdq
mkdir -p "$R/infrastructure"
printf 'FROM img@sha256:%s\n' "$(printf '3%.0s' $(seq 64))" >"$R/infrastructure/Dockerfile.x"
git -C "$R" add -A && git -C "$R" commit -qm old
git -C "$R" tag v1.2.4-alpha.1
git -C "$R" checkout -q main
git -C "$R" tag -f prod-released "$HEAD1" >/dev/null
git -C "$R" tag v1.2.3 "$HEAD1"
git -C "$R" tag -d v1.2.3-alpha.2 v1.2.3-alpha.1 >/dev/null 2>&1
reset
run "$D1" SERVER_RELEASE_AUTO=true RELEASE_TOKEN=x
grep -q 'rollback' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'a commit that does not descend from what production was built from is a rollback, never due' || fail "rollback: $OUT"

git -C "$R" tag -d v1.2.4-alpha.1 v1.2.3 >/dev/null
git -C "$R" tag v1.2.3-alpha.2 "$HEAD1"
git -C "$R" tag -d prod-released >/dev/null
reset
run "$D1"
[ "$RC" = 1 ] && ok 'no prod-released tag is exit 1: nothing says what production serves' || fail "no marker: rc $RC"

OUT="$(GH="$TMP/gh" REPO=x/y REPO_DIR="$R" MAIN_REF=main IMAGE_SCAN_FINDINGS_FILE="$TMP/none" bash "$SCRIPT" 2>&1)"
[ "$?" = 1 ] && ok 'a missing findings file is exit 1: nothing was judged' || fail 'missing file passed'

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
