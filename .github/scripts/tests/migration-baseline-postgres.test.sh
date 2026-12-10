#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2015,SC2034,SC2317
# THE BASELINE ON A REAL POSTGRES: the committed baselines, the real `apply_migrations`, the real `psql`.
#
# migration-baseline-runner.test.sh proves the runner's DECISIONS against a stub, and tools/migration-baseline
# proves the schema in PGlite; neither can prove that the SQL the runner sends is accepted by the server
# production runs. The first version of the fresh path wrapped each baseline in `BEGIN; <baseline>; INSERT INTO
# schema_migrations ...; COMMIT;`, the baseline's preamble empties `search_path`, and the unqualified INSERT failed
# 42P01 on EVERY real fresh install - invisible to the stub. So this runs, against the CI `postgres:18` service
# (production's major, by digest) on an EMPTY database:
#
#   1. a first deploy: every baseline applies, the ledger holds each baseline and each newer file
#   2. a SECOND deploy, as PRODUCTION (tables exist, no replaced file is in the ledger): nothing is applied,
#      nothing is refused, the ledger does not change - the database the baseline built is "past"
#
# THIS TOUCHES ONLY A THROWAWAY DATABASE: it refuses any target that is not the local `migration_baseline_probe`,
# and refuses a probe that already holds a table. Needs MIGRATION_TEST_DATABASE_URL (the CI job exports it).
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$REPO" || exit 1
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

URL="${MIGRATION_TEST_DATABASE_URL:-}"
if [ -z "$URL" ]; then
  # A workstation has no server: say so loudly and stand aside. CI starts one, so there an unset URL is a
  # broken job, never a skip (a skipped gate reads exactly like a passed one).
  if [ -n "${CI:-}" ]; then
    printf '::error::MIGRATION_TEST_DATABASE_URL is not set in CI: the postgres service of the job is missing.\n' >&2
    exit 2
  fi
  printf 'SKIPPED: MIGRATION_TEST_DATABASE_URL is not set (no throwaway Postgres here); CI runs this test.\n'
  exit 0
fi
case "$URL" in
*@localhost:*/migration_baseline_probe | *@127.0.0.1:*/migration_baseline_probe) ;;
*)
  printf 'refusing: the target must be the local throwaway database migration_baseline_probe, nothing else.\n' >&2
  exit 2
  ;;
esac

# The caller's own route to ITS database, as migrations.sh documents: here, a direct psql, stop on first error.
psql() { command psql "$URL" -v ON_ERROR_STOP=1 "$@"; }

tables="$(psql -At -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" || exit 2
if [ "$tables" != 0 ]; then
  printf 'refusing: the probe database already holds %s table(s); it must start empty.\n' "$tables" >&2
  exit 2
fi

# shellcheck source=../../../infrastructure/lib/migrations.sh
. "$REPO/infrastructure/lib/migrations.sh"

OUT1="$(mktemp)"
OUT2="$(mktemp)"
APPROVALS_BACKUP="$(mktemp)"
cp "$MIGRATION_APPROVALS_FILE" "$APPROVALS_BACKUP"
trap 'cp "$APPROVALS_BACKUP" "$MIGRATION_APPROVALS_FILE"; rm -f "$OUT1" "$OUT2" "$APPROVALS_BACKUP"' EXIT

# A HELD migration (a file carrying the owner-hold marker) is refused by a deploy until its approval line is
# merged, and this test deploys the WHOLE tree on a throwaway database: without this, one pending held file
# fails the first deploy before any baseline is checked. The probe therefore approves, in the working copy
# only and restored on exit, the CONTENT of every held file in the tree - the same `<path> <sha256>` line the
# owner merges, so the hold check still runs its real comparison. The hold itself is proven by
# deploy-migrations.test.sh.
while IFS= read -r held; do
  # A line already merged stays the owner's: a second one for the same path would be read as two answers.
  grep -q "^$held " "$MIGRATION_APPROVALS_FILE" && continue
  printf '%s %s\n' "$held" "$(sha256sum "$held" | cut -d' ' -f1)" >>"$MIGRATION_APPROVALS_FILE"
done < <(grep -lE "$MIGRATION_HOLD_MARKER_PATTERN" apps/*/src/migrations/*.sql 2>/dev/null)

# The caller's backup hook for an approved held file: a throwaway database has nothing to dump.
migration_backup() { printf 'probe: no backup of the throwaway database before %s\n' "$1"; }

printf '\nFIRST DEPLOY: an empty database is built by the baselines, then the newer files\n'
ENVIRONMENT=dev apply_migrations </dev/null >"$OUT1" 2>&1
status=$?
[ "$status" = 0 ] && ok "apply_migrations exit 0" || { fail "exit $status"; tail -30 "$OUT1"; }

baselines="$(find apps/*/src/baseline -name baseline.sql | sort)"
for b in $baselines; do
  [ "$(psql -At -c "SELECT count(*) FROM schema_migrations WHERE filename = '$b'")" = 1 ] && ok "ledger holds $b" || fail "ledger lacks $b"
done
[ "$(psql -At -c "SELECT to_regclass('public.dm_group_members') IS NOT NULL")" = t ] && ok "the schema exists (dm_group_members)" || fail "no schema"
n_tables="$(psql -At -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
[ "$n_tables" -gt 100 ] && ok "$n_tables tables" || fail "only $n_tables tables"
grep -q '^applying baseline ' "$OUT1" && ok "a baseline was applied" || fail "no baseline was applied"
ledger1="$(psql -At -c "SELECT filename FROM schema_migrations ORDER BY 1")"
# Every file no baseline replaces ran and is recorded; none the baselines replace is (that is the point of the baseline).
# shellcheck disable=SC2086 # a newline-separated list of paths without spaces
replaced="$(sed -n 's/^-- canari:replaces //p' $baselines)"
missing=0
for f in $(find apps/*/src/migrations -name '*.sql' | sort); do
  if grep -qxF "$f" <<<"$replaced"; then
    grep -qxF "$f" <<<"$ledger1" && { fail "a replaced file is in the ledger: $f"; missing=1; }
  else
    grep -qxF "$f" <<<"$ledger1" || { fail "a newer file is not recorded: $f"; missing=1; }
  fi
done
[ "$missing" = 0 ] && ok "the ledger holds the baselines and exactly the newer files"

printf '\nSECOND DEPLOY, AS PRODUCTION: the baseline-built database is past - nothing applied, nothing refused\n'
ENVIRONMENT=production apply_migrations </dev/null >"$OUT2" 2>&1
status=$?
[ "$status" = 0 ] && ok "apply_migrations exit 0" || { fail "exit $status"; tail -30 "$OUT2"; }
grep -q 'BASELINE_' "$OUT2" && fail "a baseline refusal: $(grep 'BASELINE_' "$OUT2" | sed -n 1p)" || ok "no baseline refusal"
grep -q '^applying ' "$OUT2" && fail "something was applied: $(grep '^applying ' "$OUT2" | sed -n 1,3p)" || ok "nothing was applied"
grep -q '^migrations: 0 applied' "$OUT2" && ok "migrations: 0 applied" || fail "unexpected summary: $(tail -1 "$OUT2")"
[ "$(psql -At -c "SELECT filename FROM schema_migrations ORDER BY 1")" = "$ledger1" ] && ok "the ledger did not change" || fail "the ledger changed"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
