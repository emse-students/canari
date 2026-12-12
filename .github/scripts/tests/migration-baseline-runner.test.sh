#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2015,SC2034,SC2181,SC2317
# Does the runner treat a migration baseline the way docs/wiki/infrastructure/migration-baseline.md says?
#
#   past     every replaced file recorded  -> the baseline is RECORDED, never run; replaced files never re-run
#   fresh    nothing recorded, no table    -> the baseline runs once, atomically with its ledger row; newer files follow
#   partial  some recorded                 -> REFUSED (BASELINE_PARTIAL_LEDGER), NOTHING applied
#   unused   nothing recorded, tables exist-> the replaced files run as they always did
#   plus: a fresh production database is refused, a failed baseline records nothing, a headerless one is refused.
#
# THE STUB IS A SMALL STATEFUL DATABASE: a ledger file, a table count and a log of what psql was fed on stdin,
# and like `docker compose exec -T` it DRAINS stdin on every call, so a loop that forgot fd 3 fails here
# as it would on the deploy host. The real `infrastructure/lib/migrations.sh` is sourced, not copied.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# One service, three files; the baseline replaces the first two, the third is "newer".
make_tree() {
  local root="$1"
  mkdir -p "$root/apps/core-service/src/migrations" "$root/apps/core-service/src/baseline"
  printf 'SELECT 1;\n' >"$root/apps/core-service/src/migrations/001_a.sql"
  printf 'SELECT 2;\n' >"$root/apps/core-service/src/migrations/002_b.sql"
  printf 'SELECT 3;\n' >"$root/apps/core-service/src/migrations/003_new.sql"
  {
    printf -- '-- canari:baseline core-service\n'
    printf -- '-- canari:replaces apps/core-service/src/migrations/001_a.sql\n'
    printf -- '-- canari:replaces apps/core-service/src/migrations/002_b.sql\n'
    printf "SELECT pg_catalog.set_config('search_path', '', false);\n"
    printf 'CREATE TABLE public.dm_group_members (id int);\n'
  } >"$root/apps/core-service/src/baseline/baseline.sql"
}

# run_case <name> <ledger lines, \n separated> <table count> <environment> [extra env assignment]
# Leaves $TMP/<name>/{out,ledger,stdin.log,status}.
run_case() {
  local name="$1" ledger="$2" tables="$3" env="$4" extra="${5:-}" sums="${6:-}"
  local dir="$TMP/$name"
  make_tree "$dir"
  : >"$dir/ledger"
  [ -z "$ledger" ] || printf '%s\n' "$ledger" >"$dir/ledger"
  printf '%s\n' "$tables" >"$dir/tables"
  [ -z "$sums" ] || printf '%s\n' "$sums" >"$dir/checksums"
  : >"$dir/stdin.log"
  (
    cd "$dir" || exit 1
    # shellcheck disable=SC2034 # read by the sourced library
    ENVIRONMENT="$env"
    [ -n "$extra" ] && export "${extra?}"
    # shellcheck disable=SC2317,SC2329 # called by the sourced library
    psql() {
      local args="$*" input
      input="$(cat 2>/dev/null || true)"
      case "$args" in
      *"CREATE TABLE IF NOT EXISTS"*) ;;
      *"SELECT filename FROM"*) cat ledger ;;
      *to_regclass*) printf 't\n' ;;
      *"FROM pg_tables"*) cat tables ;;
      *"SELECT checksum || "*) cat checksums 2>/dev/null || true ;;
      *"SELECT checksum FROM"*)
        local f
        f="$(printf '%s' "$args" | sed "s/.*filename = '\\([^']*\\)'.*/\\1/")"
        if grep -qxF "$f" ledger; then sha256sum "$f" | cut -d' ' -f1; fi
        ;;
      *"INSERT INTO schema_migrations"*)
        printf '%s\n' "$args" | sed "s/.*VALUES ('\\([^']*\\)'.*/\\1/" >>ledger
        ;;
      *"UPDATE schema_migrations"*) ;;
      *)
        # a file fed on stdin: a migration, or a baseline wrapped in BEGIN/COMMIT with its ledger INSERT
        printf '%s\n--END--\n' "$input" >>stdin.log
        if [ -n "${FAIL_STDIN_MATCH:-}" ] && grep -q "$FAIL_STDIN_MATCH" <<<"$input"; then return 3; fi
        if grep -q '^BEGIN;' <<<"$input"; then
          # like the real server: the baseline's preamble empties search_path, so an UNQUALIFIED ledger table
          # is 42P01 and the whole transaction rolls back (the defect of the first version of this runner)
          if grep -q "set_config('search_path'" <<<"$input" && grep -q '^INSERT INTO schema_migrations' <<<"$input"; then return 3; fi
          sed -n "s/^INSERT INTO public.schema_migrations (filename, checksum) VALUES ('\\([^']*\\)'.*/\\1/p" <<<"$input" >>ledger
        fi
        ;;
      esac
      return 0
    }
    # shellcheck source=../../../infrastructure/lib/migrations.sh
    . "$REPO/infrastructure/lib/migrations.sh"
    apply_migrations </dev/null
  ) >"$dir/out" 2>&1
  printf '%s\n' "$?" >"$dir/status"
}

status_of() { cat "$TMP/$1/status"; }
ledger_has() { grep -qxF "$2" "$TMP/$1/ledger"; }
stdin_has() { grep -q "$2" "$TMP/$1/stdin.log"; }
BASE='apps/core-service/src/baseline/baseline.sql'
A='apps/core-service/src/migrations/001_a.sql'
B='apps/core-service/src/migrations/002_b.sql'
N='apps/core-service/src/migrations/003_new.sql'

printf '\nPAST: a database that has every replaced file never runs the baseline\n'
run_case past "$(printf '%s\n%s\n' "$A" "$B")" 99 production
[ "$(status_of past)" = 0 ] && ok "exit 0" || fail "exit $(status_of past): $(cat "$TMP/past/out")"
ledger_has past "$BASE" && ok "the baseline is recorded in the ledger" || fail "baseline not recorded"
stdin_has past 'CREATE TABLE' && fail "the baseline SQL was run on a past database" || ok "the baseline SQL was never run"
stdin_has past 'SELECT 1' && fail "a replaced file re-ran" || ok "replaced files do not re-run"
stdin_has past 'SELECT 3' && ok "the newer file ran as a delta" || fail "the newer file did not run"

printf '\nPAST AND ALREADY RECORDED: a second deploy writes nothing\n'
run_case past2 "$(printf '%s\n%s\n%s\n%s\n' "$A" "$B" "$BASE" "$N")" 99 production
[ "$(status_of past2)" = 0 ] && ok "exit 0" || fail "exit $(status_of past2)"
[ "$(grep -c . "$TMP/past2/stdin.log")" = 0 ] && ok "nothing was fed to psql" || fail "psql was fed: $(cat "$TMP/past2/stdin.log")"

printf '\nFRESH: an empty database runs the baseline once, then the newer files\n'
run_case fresh "" 0 dev
[ "$(status_of fresh)" = 0 ] && ok "exit 0" || fail "exit $(status_of fresh): $(cat "$TMP/fresh/out")"
[ "$(grep -c 'CREATE TABLE public.dm_group_members' "$TMP/fresh/stdin.log")" = 1 ] && ok "the baseline ran exactly once" || fail "baseline ran $(grep -c 'CREATE TABLE' "$TMP/fresh/stdin.log") times"
stdin_has fresh '^BEGIN;' && stdin_has fresh '^COMMIT;' && ok "in one transaction" || fail "not wrapped in BEGIN/COMMIT"
ledger_has fresh "$BASE" && ok "its ledger row committed with it" || fail "baseline not recorded"
stdin_has fresh 'SELECT 1;' && fail "a replaced file ran on a fresh database" || ok "replaced files did not run"
stdin_has fresh 'SELECT 3' && ledger_has fresh "$N" && ok "the newer file ran and is recorded" || fail "the newer file did not run"

printf '\nPARTIAL: some replaced files recorded is REFUSED, and NOTHING is applied\n'
run_case partial "$A"$'\n' 5 production
[ "$(status_of partial)" != 0 ] && ok "non-zero exit" || fail "a half-recorded database was accepted"
grep -q 'BASELINE_PARTIAL_LEDGER' "$TMP/partial/out" && ok "typed BASELINE_PARTIAL_LEDGER" || fail "no typed error: $(cat "$TMP/partial/out")"
[ "$(grep -c . "$TMP/partial/stdin.log")" = 0 ] && [ "$(grep -c . "$TMP/partial/ledger")" = 1 ] && ok "nothing applied, nothing recorded" || fail "state changed"

printf '\nUNUSED: tables exist, nothing recorded -> the replaced files run as they always did\n'
run_case unused "" 7 dev
[ "$(status_of unused)" = 0 ] && ok "exit 0" || fail "exit $(status_of unused): $(cat "$TMP/unused/out")"
stdin_has unused 'CREATE TABLE' && fail "the baseline ran on a database that has tables" || ok "the baseline did not run"
stdin_has unused 'SELECT 1;' && stdin_has unused 'SELECT 2;' && stdin_has unused 'SELECT 3;' && ok "all three files ran as migrations" || fail "a file was skipped"

printf '\nPRODUCTION: an empty database is "the schema is gone", not a first install\n'
run_case prodempty "" 0 production
[ "$(status_of prodempty)" != 0 ] && grep -q 'BASELINE_FRESH_IN_PRODUCTION' "$TMP/prodempty/out" && ok "refused, typed" || fail "production was rebuilt empty: $(cat "$TMP/prodempty/out")"
[ "$(grep -c . "$TMP/prodempty/stdin.log")" = 0 ] && ok "nothing applied" || fail "something ran"
run_case prodallowed "" 0 production CANARI_ALLOW_FRESH_BASELINE=1
[ "$(status_of prodallowed)" = 0 ] && ledger_has prodallowed "$BASE" && ok "the explicit first-install flag lets it through" || fail "flag ignored: $(cat "$TMP/prodallowed/out")"

printf '\nFRESH, THEN DEPLOYED AGAIN: a database the baseline built is PAST, not "unused" (ledger = baseline + a newer file, tables exist)\n'
run_case second "$(printf '%s\n%s\n' "$BASE" "$N")" 99 production
[ "$(status_of second)" = 0 ] && ok "exit 0 (production, tables exist, no replaced file in the ledger)" || fail "exit $(status_of second): $(cat "$TMP/second/out")"
grep -q 'BASELINE_UNUSED_IN_PRODUCTION' "$TMP/second/out" && fail "a database the baseline built was read as lost-ledger" || ok "not read as a lost ledger"
[ "$(grep -c . "$TMP/second/stdin.log")" = 0 ] && ok "no replaced file was put back into pending, nothing ran" || fail "psql was fed: $(cat "$TMP/second/stdin.log")"
run_case second_new "$(printf '%s\n' "$BASE")" 99 dev
stdin_has second_new 'SELECT 3' && ok "a newer file still runs after the baseline row alone" || fail "the newer file was dropped"
stdin_has second_new 'SELECT 1;' && fail "a replaced file replayed on the second deploy" || ok "replaced files do not replay"

printf '\nUNUSED IN PRODUCTION: tables but no ledger is a lost ledger, REFUSED, nothing applied\n'
run_case produnused "" 7 production
[ "$(status_of produnused)" != 0 ] && grep -q 'BASELINE_UNUSED_IN_PRODUCTION' "$TMP/produnused/out" && ok "refused, typed" || fail "a lost ledger was replayed: $(cat "$TMP/produnused/out")"
[ "$(grep -c . "$TMP/produnused/stdin.log")" = 0 ] && ok "nothing applied" || fail "something ran"
run_case produnused_ok "" 7 production CANARI_ALLOW_UNUSED_BASELINE=1
[ "$(status_of produnused_ok)" = 0 ] && stdin_has produnused_ok 'SELECT 1;' && ok "the owner's override lets the replay through" || fail "override ignored: $(cat "$TMP/produnused_ok/out")"

printf '\nAN EDITED REPLACED FILE still warns (the loop never visits it)\n'
run_case edited "$(printf '%s\n%s\n%s\n' "$A" "$B" "$BASE")" 99 dev "" "$(printf '%s %s\n%s %s\n' deadbeef "$A" "$(printf 'SELECT 2;\n' | sha256sum | cut -d' ' -f1)" "$B")"
grep -q "warning::$A changed after it was applied" "$TMP/edited/out" && ok "the edited replaced file is named" || fail "no warning: $(cat "$TMP/edited/out")"
grep -q "warning::$B" "$TMP/edited/out" && fail "an unedited replaced file warned" || ok "an unedited one stays quiet"

printf '\nA FAILING BASELINE records nothing and stops the run\n'
FAIL_STDIN_MATCH='CREATE TABLE public.dm_group_members' run_case failing "" 0 dev
[ "$(status_of failing)" != 0 ] && ok "non-zero exit" || fail "a failed baseline exited 0"
ledger_has failing "$BASE" && fail "a failed baseline was recorded" || ok "no ledger row"
stdin_has failing 'SELECT 3' && fail "a newer file ran after a failed baseline" || ok "nothing ran after it"

printf '\nA HEADERLESS baseline is refused\n'
mkdir -p "$TMP/nohdr" && make_tree "$TMP/nohdr" && printf 'CREATE TABLE x (a int);\n' >"$TMP/nohdr/$BASE"
(
  cd "$TMP/nohdr" || exit 1
  ENVIRONMENT=dev
  psql() { cat >/dev/null 2>&1; return 0; }
  # shellcheck source=../../../infrastructure/lib/migrations.sh
  . "$REPO/infrastructure/lib/migrations.sh"
  apply_migrations </dev/null
) >"$TMP/nohdr/out" 2>&1
[ "$?" != 0 ] && grep -q 'BASELINE_NO_HEADER' "$TMP/nohdr/out" && ok "refused, typed" || fail "a baseline naming nothing was accepted"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
