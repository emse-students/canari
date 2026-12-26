#!/usr/bin/env bash
#
# Does the weekly scan's follow-up cut the server-only release exactly when it is due - and never
# otherwise? A throwaway git repository holds the history, a `gh` stub records what it is asked.
#
#  - a digest still pinned on main: nothing (Dependabot's bump is not merged);
#  - gone from main but still pinned by the latest pre-release: wait (a server-only release ships a
#    pre-release's commit, which dev served);
#  - gone from both: DUE, as `vX.Y.Z-server.N` targeted on that pre-release's commit;
#  - automatic: it publishes the release; off: ONE issue naming the command, refreshed and never doubled;
#  - a server tag already on that commit, or a version whose stable shipped: nothing;
#  - a dry run writes nothing; a missing findings file is exit 1.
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
git -C "$R" config user.email t@example.invalid
git -C "$R" config user.name t
git -C "$R" config tag.forceAnnotate false
git -C "$R" config tag.gpgSign false
git -C "$R" config commit.gpgSign false
git -C "$R" config core.autocrlf false
mkdir -p "$R/infrastructure"
printf 'FROM img@%s\n' "$D1" >"$R/infrastructure/Dockerfile.x"
git -C "$R" add -A && git -C "$R" commit -qm pinned
git -C "$R" tag v1.2.3-alpha.1
printf '# a doc that quotes %s is not a pin\n' "$D2" >"$R/NOTES.md"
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
[ "$RC" = 0 ] && grep -q 'issue create' "$CALLS" && grep -q 'server.1' "$DB/1/args" && grep -q "$HEAD1" "$DB/1/args" && ok 'due and automatic off: ONE issue naming v1.2.3-server.1 and the pre-release commit' || fail "due: rc $RC $OUT"
run "$D1"
[ "$(ls "$DB" | wc -l)" = 1 ] && grep -q 'issue edit' "$CALLS" && ok 'a second run refreshes that issue and opens no second' || fail "duplicate: $(ls "$DB")"

reset
run "$D1" SERVER_RELEASE_AUTO=true
grep -q "release create v1.2.3-server.1 --repo x/y --prerelease --target $HEAD1" "$CALLS" && ! grep -q 'issue' "$CALLS" && ok 'automatic: publishes the pre-release-flagged release on that commit, no issue' || fail "auto: $(cat "$CALLS")"

reset
run "$D1" SERVER_RELEASE_AUTO=true REFUSE=1
grep -q 'issue create' "$CALLS" && ok 'a refused publication falls back to the issue naming the command' || fail "refused: $(cat "$CALLS")"

reset
run "$D1" SERVER_RELEASE_DRY_RUN=1
[ "$RC" = 0 ] && [ "$(ls "$DB" | wc -l)" = 0 ] && ! grep -qE 'issue (create|edit)|release create' "$CALLS" && ok 'a dry run writes nothing' || fail "dry: $(cat "$CALLS")"

git -C "$R" tag v1.2.3-server.1 "$HEAD1"
reset
run "$D1" SERVER_RELEASE_AUTO=true
grep -q 'already cut' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'a server tag already on that commit: nothing to do' || fail "idempotence: $OUT"

git -C "$R" tag -d v1.2.3-server.1 >/dev/null
git -C "$R" tag v1.2.3 "$HEAD1"
reset
run "$D1" SERVER_RELEASE_AUTO=true
grep -q 'no version is on its way' <<<"$OUT" && [ ! -s "$CALLS" ] && ok 'every pre-release has its stable: nothing to ship' || fail "shipped: $OUT"

OUT="$(GH="$TMP/gh" REPO=x/y REPO_DIR="$R" MAIN_REF=main IMAGE_SCAN_FINDINGS_FILE="$TMP/none" bash "$SCRIPT" 2>&1)"
[ "$?" = 1 ] && ok 'a missing findings file is exit 1: nothing was judged' || fail 'missing file passed'

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
