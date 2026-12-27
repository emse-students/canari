#!/usr/bin/env bash
#
# Does the weekly scan's follow-up build and ship the server-only release exactly when it is due - and never
# otherwise? A throwaway git repository with its REAL topology (the built commit, the stable's bump commit on a
# release branch, then on main the alpha landing, the changelog landing, pin bumps, a feature and a commit that
# bundles a pin with a new service) and a `gh` stub that records what it is asked.
#
#  - a digest still pinned on main: nothing (Dependabot's bump is not merged);
#  - gone from main: `server/vX.Y.Z-server.N` = production + ONLY the pin-only commits cherry-picked (-x);
#    the feature and the landings are not picked, the bundled commit is reported, never picked;
#  - automatic off: the branch is pushed and ONE issue names the dispatch command, refreshed, never doubled,
#    and a second week reuses the same branch;
#  - automatic on: `release.yml` is DISPATCHED with the version and the tip, no issue;
#  - a queued or running release run: nothing is published, the stable is never disturbed;
#  - a pin that conflicts or is bundled: an issue saying it is a stable, nothing pushed, nothing dispatched;
#  - once production serves the branch there is nothing left to pick; a dry run writes nothing.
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
"run list") echo "${STUB_BUSY:-0}" ;;
"issue list")
  for d in "$DB"/*/; do [ -f "$d/state" ] && printf '%s\n' "$(basename "$d")"; done
  exit 0 ;;
"issue create") n=$(($(ls "$DB" | wc -l) + 1)); mkdir -p "$DB/$n"; echo open >"$DB/$n/state"; printf '%s\n' "$*" >"$DB/$n/args" ;;
"issue edit") printf '%s\n' "$*" >"$DB/$3/args" ;;
"workflow run") [ -z "${REFUSE:-}" ] || exit 1 ;;
esac
STUB
chmod +x "$TMP/gh"

px() { printf 'sha256:%064d' "$1"; }
REMOTE="$TMP/remote.git"
R="$TMP/repo"
git init -q --bare -b main "$REMOTE"
git clone -q "$REMOTE" "$R" 2>/dev/null
for kv in user.email=t@example.invalid user.name=t tag.forceAnnotate=false tag.gpgSign=false commit.gpgSign=false core.autocrlf=false; do
  git -C "$R" config "${kv%%=*}" "${kv#*=}"
done
g() { git -C "$R" "$@"; }
mk() { mkdir -p "$R/$(dirname "$1")"; printf '%b' "$2" >"$R/$1"; g add -A; g commit -qm "$3"; }
# production's compose file (prod) and the one dev runs (dev: no adminer, its own digest moves)
prod() { # <redis n> <garage n> <pg n> <adminer n> [extra services]
  printf 'services:\n%b  cache:\n    image: redis:7@%s\n  store:\n    image: garage:2@%s\n  db:\n    image: pg:16@%s\n  adminer:\n    image: adminer:6@%s\n' "${5:-}" "$(px "$1")" "$(px "$2")" "$(px "$3")" "$(px "$4")"
}
dev() { printf 'services:\n  cache:\n    image: redis:7@%s\n  store:\n    image: garage:2@%s\n  db:\n    image: pg:16@%s\n' "$(px "$1")" "$(px "$2")" "$(px "$3")"; }
WEB='  web:\n    image: nginx@'"$(px 21)"'\n'
PF=infrastructure/docker-compose.prod.yml
DF=infrastructure/docker-compose.dev.yml
g checkout -q -b main 2>/dev/null
mk infrastructure/Dockerfile.x "FROM img:1@$(px 1)\n" built
mk $PF "$(prod 31 41 11 50)\n" compose
mk $DF "$(dev 31 41 11)\n" 'dev compose'
g checkout -q -b release/v1.2.2
mk VERSION '1.2.2\n' 'chore: bump version to 1.2.2'
g tag v1.2.2
g tag prod-released
PROD="$(g rev-parse HEAD)"
g checkout -q main
mk frontend/package.json '{"version":"1.2.3-alpha.1"}\n' 'land the alpha version'
mk CHANGELOG.md '# changes\n' 'land the changelog'
mk $PF "$(prod 32 41 11 50)\n" 'bump redis digest'
P1="$(g rev-parse HEAD)"
mk $DF "$(dev 32 41 11)\n" 'dev runs the new redis'
mk src/code.ts 'export const x = 1;\n' 'a feature'
mk infrastructure/Dockerfile.x "FROM img:1@$(px 2)\n" 'bump a Dockerfile base digest'
mk $PF "$(prod 32 41 12 50 "$WEB")\n" 'bump pg digest and add a service'
mk $PF "$(prod 32 41 13 50 "$WEB")\n" 'bump pg digest again'
mk $DF "$(dev 32 41 13)\n" 'dev runs the new pg'
mk $PF "$(prod 32 41 13 51 "$WEB")\n" 'bump adminer, which dev does not run'
mk $PF "$(prod 32 43 13 51 "$WEB")\n" 'bump garage, which dev runs at another digest'
g tag dev-deployed
mk $PF "$(prod 33 43 13 51 "$WEB")\n" 'bump redis after dev'
g push -q origin main release/v1.2.2 --tags 2>/dev/null
g fetch -q origin

run() { # <digest of the finding> [extra env as VAR=val ...]
  local d="$1"; shift
  printf 'img@%s\tCVE-1\tlibx\t1\t2\n' "$d" >"$TMP/findings"
  OUT="$(env GH="$TMP/gh" REPO=x/y REPO_DIR="$R" MAIN_REF=origin/main IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" "$@" bash "$SCRIPT" 2>&1)"
  RC=$?
}
reset() { rm -rf "$DB" "$CALLS"; mkdir -p "$DB"; : >"$CALLS"; }
remote_branches() { git -C "$REMOTE" for-each-ref --format='%(refname:short)' refs/heads/server/ | wc -l | tr -d ' '; }
# Everything runs with the finding on the REDIS digest 31 unless said otherwise: P1 bumps it, dev served P1.
reset
run "$(px 33)"
[ "$RC" = 0 ] && grep -q 'pending' <<<"$OUT" && [ "$(remote_branches)" = 0 ] && ok 'a digest still pinned on main releases nothing' || fail "pending: rc $RC $OUT"

run "$(px 31)"
TIP="$(git -C "$REMOTE" rev-parse refs/heads/server/v1.2.2-server.1 2>/dev/null)"
[ "$RC" = 0 ] && [ -n "$TIP" ] && ok 'gone from main: the branch server/v1.2.2-server.1 is pushed' || fail "due: rc $RC $OUT"
[ "$(git -C "$REMOTE" rev-parse "$TIP^")" = "$PROD" ] && ok 'it starts at prod-released (the commit production serves)' || fail 'the branch does not start at prod-released'
n="$(git -C "$REMOTE" rev-list --count "$PROD..$TIP")"
PICKLOG="$(git -C "$REMOTE" log --format=%B "$PROD..$TIP")"
grep -q "cherry picked from commit $P1" <<<"$PICKLOG" && [ "$n" = 1 ] && ok 'it carries ONE commit, the pin, picked with -x: landings, the feature and the unserved pin are not' || fail "picks: $n"
grep -q "not the production compose file" <<<"$OUT" && grep -q "not a pin line" <<<"$OUT" && ok "a Dockerfile base bump and a pin bundled with a new service are reported, never picked" || fail "no bundled report: $(grep bundled: <<<"$OUT")"
grep -q 'unserved:.*not served yet' <<<"$OUT" && grep -q 'unserved:.*another digest' <<<"$OUT" && ok 'a pin bump dev has not served, or runs at another digest, is skipped and reported' || fail "no unserved report: $OUT"
grep -q 'conflict:' <<<"$OUT" && ok 'a pin that does not apply on production is aborted and counted, the rest goes on' || fail "no conflict report: $OUT"
grep -q 'issue create' "$CALLS" && grep -q "target=$TIP" "$DB/1/args" && grep -q 'workflow run release.yml' "$DB/1/args" && ok 'automatic off: ONE issue naming the dispatch command with the tip' || fail "issue: $(cat "$CALLS")"
! grep -q '^workflow run' "$CALLS" && ok 'and nothing was dispatched' || fail 'dispatched with the switch off'

reset
run "$(px 31)"
[ "$(remote_branches)" = 1 ] && grep -q 'reuse:' <<<"$OUT" && ok 'a second week reuses the same branch: same tree on the same base' || fail "no reuse: $OUT $(remote_branches)"

reset
run "$(px 31)" SERVER_RELEASE_AUTO=true
grep -q "workflow run release.yml --repo x/y --ref main -f version=1.2.2-server.1 -f target=$TIP" "$CALLS" && ! grep -q '^issue' "$CALLS" && ok 'automatic: DISPATCHES release.yml with the version and the tip, no issue' || fail "auto: $(cat "$CALLS")"
LAST_RUNLIST="$(grep -n '^run list' "$CALLS" | tail -n 1 | cut -d: -f1)"
DISPATCH_LINE="$(grep -n '^workflow run' "$CALLS" | sed -n 1p | cut -d: -f1)"
[ -n "$LAST_RUNLIST" ] && [ "$LAST_RUNLIST" -lt "$DISPATCH_LINE" ] && ok 'the busy check is asked right before the dispatch' || fail 'the busy check is not just before the dispatch'

reset
run "$(px 31)" SERVER_RELEASE_AUTO=true STUB_BUSY=1
grep -q 'busy:' <<<"$OUT" && ! grep -q '^workflow run' "$CALLS" && grep -q '^issue create' "$CALLS" && ok 'a queued or running release run: nothing is dispatched (a queued stable is never jumped), the issue names the command' || fail "busy: $OUT $(cat "$CALLS")"

reset
run "$(px 31)" SERVER_RELEASE_AUTO=true REFUSE=1
grep -q 'issue create' "$CALLS" && ok 'a refused dispatch falls back to the issue naming the command' || fail "refused: $(cat "$CALLS")"

reset
run "$(px 1)"
if grep -q 'issue create' "$CALLS" && grep -q 'a stable' "$DB/1/args" && ! grep -q '^workflow run' "$CALLS"; then ok 'a Dockerfile base digest is a stable: the "a stable" issue, nothing pushed or dispatched'; else fail "dockerfile: $OUT $(cat "$CALLS")"; fi

reset
run "$(px 11)"
if grep -q 'issue create' "$CALLS" && grep -q 'a stable' "$DB/1/args" && ! grep -q '^workflow run' "$CALLS"; then ok 'a pin whose commit conflicts on production is a stable too: the "a stable" issue'; else fail "unfixable: $OUT $(cat "$CALLS")"; fi

reset
run "$(px 50)"
if grep -q 'issue create' "$CALLS" && grep -q 'a stable' "$DB/1/args" && grep -q 'pins an image dev does not run' <<<"$OUT" && ! grep -q '^workflow run' "$CALLS"; then ok 'an image dev does not run (adminer, prod-only) is a stable: only a human judges it'; else fail "prod-only: $OUT $(cat "$CALLS")"; fi

reset
run "$(px 41)" SERVER_RELEASE_AUTO=true
grep -q 'waiting:' <<<"$OUT" && ! grep -qE '^(workflow run|issue create)' "$CALLS" && ok 'a pin only an unserved bump fixes waits for the next alpha: no issue, no dispatch' || fail "waiting: $OUT"

# a dry run on a fresh number writes nothing
git -C "$REMOTE" branch -D server/v1.2.2-server.1 >/dev/null 2>&1
g fetch -q --prune origin
reset
run "$(px 31)" SERVER_RELEASE_DRY_RUN=1 SERVER_RELEASE_AUTO=true
[ "$RC" = 0 ] && [ "$(remote_branches)" = 0 ] && ! grep -qE '^(issue (create|edit)|workflow run)' "$CALLS" && ok 'a dry run pushes, dispatches and opens nothing' || fail "dry: $OUT $(cat "$CALLS")"

# done: production serves the branch (prod-released moved to its tip): nothing is due
reset
run "$(px 31)"
TIP="$(git -C "$REMOTE" rev-parse refs/heads/server/v1.2.2-server.1)"
git -C "$REMOTE" update-ref refs/tags/prod-released "$TIP"
g fetch -q -f --tags origin
reset
run "$(px 31)"
grep -q 'not pinned by prod-released' <<<"$OUT" && ! grep -q '^workflow run' "$CALLS" && ok 'production serving the branch leaves nothing due' || fail "done: $OUT"
git -C "$REMOTE" update-ref refs/tags/prod-released "$PROD"
g fetch -q -f --tags origin

# production not on the latest stable: a human looks
git -C "$REMOTE" update-ref refs/tags/v1.2.3 "$P1"
g fetch -q --tags origin
reset
run "$(px 31)"
grep -q 'does not descend from v1.2.3' <<<"$OUT" && ! grep -q '^workflow run' "$CALLS" && ok 'production not on the latest stable: nothing is built' || fail "not latest: $OUT"
git -C "$REMOTE" update-ref -d refs/tags/v1.2.3
g tag -d v1.2.3 >/dev/null

g tag -d prod-released >/dev/null
reset
run "$(px 31)"
[ "$RC" = 1 ] && ok 'no prod-released tag is exit 1: nothing says what production serves' || fail "no marker: rc $RC"

OUT="$(GH="$TMP/gh" REPO=x/y REPO_DIR="$R" MAIN_REF=origin/main IMAGE_SCAN_FINDINGS_FILE="$TMP/none" bash "$SCRIPT" 2>&1)"
[ "$?" = 1 ] && ok 'a missing findings file is exit 1: nothing was judged' || fail 'missing file passed'

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
