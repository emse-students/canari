#!/usr/bin/env bash
# Replays the SCHEMA-ONLY migration files over the LOCAL stack's database, so a table, an index or a
# function that ONLY a migration creates exists locally as it does in production.
#
# WHY. The local schema comes from TypeORM `synchronize` and nothing ran `apps/*/src/migrations/*.sql`
# there. On 2026-10-22 every salon send failed locally with `relation "channel_message_client_tombstones"
# does not exist` (migration 090).
#
# WHY AN ALLOWLIST, NOT "REPLAY EVERYTHING". The local database is a developer's own data. Most
# migration files are not schema: social 042 deletes every community, chat-delivery 015 every
# distribution group and its MLS rows, 130 raises on partial data, the permission backfills re-OR bits,
# 106 rewrites logos and audit rows. So ONLY files on `migrations-local-replay.txt` (`replay` lines) run:
# every statement of such a file is schema-only and idempotent (`migration-class.mjs`). Every other
# file is skipped and the skip is reported. The list is generated from the classifier and a test fails
# when a file is missing from it or classified differently.
#
# NOT `apply_migrations` (infrastructure/lib/migrations.sh): that is the guard of a database that matters
# (ledger, the owner's hold, a backup before an approved file); this path shares nothing with a deploy.
# No ledger either: `synchronize` runs again at each restart and drops what it does not know, so
# "applied" could outlive the object; replaying idempotent schema files every run is the cheap truth.
#
# ONE psql session, one awk pass over the replay files; `RESET ALL` after each file, because a plain
# `SET lock_timeout` (many files) would otherwise leak into the next file for the rest of the session.
#
# Usage (repository root, stack up): LOCAL_COMPOSE="docker compose -p canari-local ..." \
#   LOCAL_PROJECT=canari-local bash this. `make run-services` and `make apply-local-migrations` set both.
# `LOCAL_PSQL` replaces the whole route to the database, ON_ERROR_STOP included (the self-test).
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
LIST="infrastructure/local/migrations-local-replay.txt"
# The table the entities create and no migration does: if it is absent, `synchronize` has not run.
SENTINEL_TABLE='dm_group_members'

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

# THE TARGET MUST BE THE LOCAL ESTATE. A DOCKER_HOST or a remote context would aim this at a box that is
# not a throwaway database; the compose project must be the local one by name.
if [ -z "${LOCAL_PSQL:-}" ]; then
  [ -z "${DOCKER_HOST:-}" ] || fail "DOCKER_HOST is set ($DOCKER_HOST) - the local replay only runs against the local Docker engine"
  context="$(docker context show 2>/dev/null || true)"
  case "$context" in
  default | desktop-linux | desktop-windows | orbstack | colima) ;;
  *) fail "docker context '$context' is not a local engine - refusing to replay migrations" ;;
  esac
  [ "${LOCAL_PROJECT:-}" = "canari-local" ] || fail "LOCAL_PROJECT is '${LOCAL_PROJECT:-}', not canari-local - run through make"
  case "${LOCAL_COMPOSE:-}" in
  *"-p canari-local"*) ;;
  *) fail "LOCAL_COMPOSE does not name the canari-local project - run through make" ;;
  esac
fi

# The ONE write path: $@ goes to psql in the postgres container.
psql() {
  if [ -n "${LOCAL_PSQL:-}" ]; then
    $LOCAL_PSQL "$@"
  else
    # shellcheck disable=SC2086 # LOCAL_COMPOSE is a command line
    $LOCAL_COMPOSE exec -T postgres psql -X -v ON_ERROR_STOP=1 -U admin -d auth_db "$@"
  fi
}

present="$(psql -At -c "SELECT to_regclass('public.${SENTINEL_TABLE}') IS NOT NULL" </dev/null || true)"
[ "$present" = "t" ] || fail "the local database has no schema (${SENTINEL_TABLE} is absent): the services build it with TYPEORM_SYNCHRONIZE=1, so they must be up and healthy first - make run-services waits for that"

[ -f "$LIST" ] || fail "$LIST is missing"
replay="$(sed -n 's/^replay \(apps\/[^ ]*\.sql\) .*/\1/p' "$LIST")"
skipped="$(grep -c '^skip ' "$LIST" || true)"
[ -n "$replay" ] || fail "$LIST names no file to replay"

# Every file listed must exist: a renamed file would otherwise vanish from the replay silently.
while IFS= read -r file; do
  [ -f "$file" ] || fail "$file is listed in $LIST and does not exist"
done <<<"$replay"

# ONE PASS. A marker names each file (psql's own error names a line of stdin); `RESET ALL` follows each,
# and a `;` of its own so a file whose last statement lacks one cannot swallow the reset.
stream="$(mktemp)"
trap 'rm -f "$stream"' EXIT
# shellcheck disable=SC2046 # the file list is word-split on purpose: paths hold no space
awk 'FNR == 1 { if (NR > 1) print "\n;\nRESET ALL;"; print "\\echo canari-migration: " FILENAME }
     { print }
     END { print "\n;\nRESET ALL;" }' $(printf '%s\n' "$replay") >"$stream"
count="$(printf '%s\n' "$replay" | wc -l | tr -d ' ')"

if ! out="$(psql -q <"$stream" 2>&1)"; then
  culprit="$(printf '%s\n' "$out" | sed -n 's/^canari-migration: //p' | tail -1)"
  printf '%s\n' "$out" | grep -v '^canari-migration: ' >&2
  fail "the local replay stopped in ${culprit:-an unknown file}: a schema-only file must replay on a schema built from the entities - fix the file (IF NOT EXISTS) or, if it is not schema, it should not be classified replay (bun infrastructure/local/migration-class.mjs --write)"
fi
printf 'local migrations: %s schema-only file(s) replayed, %s data/rewriting file(s) skipped on purpose (%s)\n' "$count" "$skipped" "$LIST"
