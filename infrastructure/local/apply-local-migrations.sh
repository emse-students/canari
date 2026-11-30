#!/usr/bin/env bash
# Replays every migration file over the LOCAL stack's database, so a table, an index or a function that
# ONLY a migration creates exists locally as it does in production.
#
# WHY THIS EXISTS. The local schema comes from TypeORM `synchronize` and nothing ran
# `apps/*/src/migrations/*.sql` there. On 2026-10-22 every salon send failed locally with
# `relation "channel_message_client_tombstones" does not exist` (migration 090), and a rig read the
# absence as a defect; the file was applied by hand.
#
# WHY NOT `apply_migrations`. It is the guard of a database that matters: a ledger keyed by file, the
# owner's hold on every unrecorded file, a backup before an approved one. A local database has no
# ledger, so the hold read all of its files as unrecorded and refused (27 held, measured 2026-11-25) -
# correctly, for a production database; and a local one holds nothing the owner must protect, it is a
# `docker compose down -v` away. A LEDGER would be wrong here for a second reason: `synchronize` runs
# again at every service restart and drops what it does not know (an index a migration added to an
# entity's table), so "applied" would stay true after the object was gone. So this replays EVERY file,
# EVERY run, in ONE psql session - the files are idempotent by rule, and the replay is what proves it.
# It shares with the deploy the enumeration (`list_migration_files`) and the precondition
# (`require_orm_schema`, whose `local` remedy says to start the services first).
#
# The files `migrations-replayed-leniently.txt` names cannot fully replay on a schema built from the
# entities (they read a column since dropped): they are replayed with the stop-on-error off, so what
# they CAN do (their CREATEs) is done; each carries its reason. Any OTHER failing file
# stops the replay, names itself, and is a defect in that file.
#
# Usage (from the repository root, the stack up): LOCAL_COMPOSE="docker compose -p ..." bash this.
# `make run-services` and `make apply-local-migrations` set it. `LOCAL_PSQL` replaces the whole route
# to the database, ON_ERROR_STOP included (the self-test uses it).
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
# shellcheck source-path=SCRIPTDIR source=../lib/migrations.sh
. infrastructure/lib/migrations.sh

# The ONE write path: $@ goes to psql in the postgres container, ON_ERROR_STOP so the first failing
# statement ends the session instead of burying itself in 270 files of output.
psql() {
  if [ -n "${LOCAL_PSQL:-}" ]; then
    $LOCAL_PSQL "$@"
  else
    # shellcheck disable=SC2086 # LOCAL_COMPOSE is a command line
    ${LOCAL_COMPOSE:?LOCAL_COMPOSE is not set - run through make} exec -T postgres psql -X -v ON_ERROR_STOP=1 -U admin -d auth_db "$@"
  fi
}
# shellcheck disable=SC2034 # read by `require_orm_schema`, which picks the remedy per estate
ENVIRONMENT=local

LENIENT_LIST="infrastructure/local/migrations-replayed-leniently.txt"
lenient="$(sed -n 's/^\(apps\/[^ ]*\.sql\) .*/\1/p' "$LENIENT_LIST")"

require_orm_schema
status=$?
[ "$status" -eq 0 ] || exit 1

files="$(list_migration_files)"
if [ -z "$files" ]; then
  printf 'no migration files found\n'
  exit 0
fi

stream="$(mktemp)"
trap 'rm -f "$stream"' EXIT
replayed=0
leniently=0
while IFS= read -r file; do
  [ -z "$file" ] && continue
  # A marker before each file: psql's own error names a line of stdin, and this names the file.
  printf '%s %s\n' '\echo canari-migration:' "$file" >>"$stream"
  if grep -qxF "$file" <<<"$lenient"; then
    leniently=$((leniently + 1))
    {
      printf '%s\n' '\set ON_ERROR_STOP off'
      cat "$file"
      printf '\n%s\n' '\set ON_ERROR_STOP on'
    } >>"$stream"
  else
    cat "$file" >>"$stream"
    printf '\n' >>"$stream"
  fi
  replayed=$((replayed + 1))
done <<<"$files"

if ! out="$(psql -q <"$stream" 2>&1)"; then
  culprit="$(printf '%s\n' "$out" | sed -n 's/^canari-migration: //p' | tail -1)"
  printf '%s\n' "$out" | grep -v '^canari-migration: ' >&2
  printf '::error::the local replay stopped in %s - a migration must replay on a schema built from the entities. Fix the file (idempotent: IF [NOT] EXISTS, a guarded backfill); only a file that reads what a later migration dropped is listed in %s.\n' \
    "${culprit:-an unknown file}" "$LENIENT_LIST" >&2
  exit 1
fi
printf 'local migrations: %s replayed (%s leniently, see %s)\n' "$replayed" "$leniently" "$LENIENT_LIST"
