#!/bin/bash
# shellcheck source-path=SCRIPTDIR
# =================================================================================================
# THE NIGHTLY RESTORE TEST: restores the newest archive into a THROWAWAY PostgreSQL and checks it,
# so a backup is believed because it restored, not because it was written
# (docs/wiki/testing-methodology.md; the design is the owner's decision of 2026-12-03).
#
# WHAT IT DOES, in a scratch container that has NO network, no volume and no published port, and
# that is removed on every exit path:
#   1. restores postgres_auth_db.sql.gz and (when the archive has one) authentik_db.sql.gz, each
#      into its own database, stopping at the first SQL error (ON_ERROR_STOP);
#   2. compares, table by table, the rows the dump CARRIES (its COPY blocks, counted from the
#      archive itself) with the rows the restored database HOLDS: a dump cut mid-table, or a COPY
#      that loaded fewer rows, fails here and nowhere else;
#   3. reads the SENTINEL: the tables a restore is useless without exist, and `users` is not empty;
#   4. checks media_meta.tar.gz decompresses and holds at least one file.
#
# WHAT IT NEVER TOUCHES: the production database, its containers, its volumes. It only reads the
# archive. `restore.sh` is the destructive one; this is its harmless twin.
#
# THE RESULT is a file beside the archives, `restore-test.result` (key=value), written on success
# AND on failure, atomically: `backup-report.sh` reads it and says when the last archive restored.
# A script that dies before writing leaves the previous result to age, which the report then names.
#
# SCHEDULING is the host's (a crontab line after the 03:30 archive, a host action, never this file).
# Variables: BACKUP_DIR (the archives), RESTORE_TEST_ARCHIVE (one named archive, else the newest),
# RESTORE_TEST_PG_IMAGE, RESTORE_TEST_REQUIRED_TABLES, MICONNECT_PG_CONTAINER (empty = no Authentik
# member expected), the same as the other backup scripts.
# =================================================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=backup-config.sh
. "$SCRIPT_DIR/backup-config.sh"

RESTORE_TEST_PG_IMAGE="${RESTORE_TEST_PG_IMAGE:-postgres:18-alpine}"
RESTORE_TEST_REQUIRED_TABLES="${RESTORE_TEST_REQUIRED_TABLES:-users queued_message account_erasure_jobs}"
RESULT_FILE="$BACKUP_DIR/restore-test.result"

log() { printf '%s [restore-test] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

ARCHIVE_NAME=""
WORK=""
CONTAINER="canari-restore-test-$$"

# `write_result STATUS DETAIL` records the verdict atomically; a failed write is itself loud.
write_result() {
  local status="$1" detail="$2" tmp
  tmp="$RESULT_FILE.tmp.$$"
  if {
    printf 'epoch=%s\n' "$(date +%s)"
    printf 'archive=%s\n' "$ARCHIVE_NAME"
    printf 'status=%s\n' "$status"
    printf 'detail=%s\n' "$(printf '%s' "$detail" | tr '\n' ' ' | cut -c1-300)"
  } >"$tmp" && mv "$tmp" "$RESULT_FILE"; then
    log "result written: status=$status archive=${ARCHIVE_NAME:-none} ($detail)"
  else
    log "ERROR: cannot write $RESULT_FILE - the report will see a stale or missing result"
    rm -f "$tmp"
  fi
}

cleanup() {
  log "cleanup: removing the scratch container and directory"
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  [ -z "$WORK" ] || rm -rf "$WORK"
}
trap cleanup EXIT

# `fail DETAIL` records the failure and stops: the exit status is the cron mail's, the file is the report's.
fail() {
  log "FAILED: $1"
  write_result failed "$1"
  exit 1
}

# `psql_in DB ARGS...` runs psql in the scratch container, stopping at the first error.
psql_in() {
  local db="$1"
  shift
  docker exec -i "$CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}

# `carried_counts DUMP_GZ` prints "TABLE ROWS" for every COPY block of a plain pg_dump: the rows the
# dump itself carries, which is what a restore must give back.
carried_counts() {
  gzip -dc "$1" | awk '
    /^COPY / && / FROM stdin;$/ { t = $2; n = 0; inblock = 1; next }
    inblock && /^\\\.$/ { print t, n; inblock = 0; next }
    inblock { n++ }'
}

# `restore_member NAME DB` restores one dump into a fresh database and checks the rows against it.
restore_member() {
  local member="$1" db="$2" file="$WORK/$1" owner tables_carried tables_made t carried held
  log "restoring $member into scratch database $db"
  # The dump names its owner role (`ALTER ... OWNER TO x`): created first, or every ALTER fails.
  owner="$(gzip -dc "$file" | grep -o 'OWNER TO [^;]*' | sed -n '1s/OWNER TO //; 1s/"//g; 1p')"
  if [ -n "$owner" ]; then
    psql_in postgres -c "CREATE ROLE \"$owner\" SUPERUSER" >/dev/null 2>&1 || true
  fi
  psql_in postgres -c "CREATE DATABASE \"$db\"" >/dev/null || fail "cannot create the scratch database $db"
  if ! gzip -dc "$file" | psql_in "$db" >/dev/null 2>"$WORK/psql-$db.err"; then
    fail "$member did not restore: $(head -c 200 "$WORK/psql-$db.err")"
  fi
  tables_carried="$(gzip -dc "$file" | grep -c '^CREATE TABLE ')"
  tables_made="$(psql_in "$db" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')")"
  [ "${tables_made:-0}" -ge "$tables_carried" ] || fail "$member: the dump creates $tables_carried tables, the restore holds ${tables_made:-0}"
  local checked=0
  while read -r t carried; do
    [ -n "$t" ] || continue
    held="$(psql_in "$db" -At -c "SELECT count(*) FROM $t")" || fail "$member: cannot count $t"
    if [ "$held" != "$carried" ]; then
      fail "$member: table $t carries $carried rows in the dump and $held after the restore"
    fi
    checked=$((checked + 1))
  done < <(carried_counts "$file")
  log "$member: $tables_made tables, $checked row counts equal to the dump's"
}

main() {
  log "start: BACKUP_DIR=$BACKUP_DIR image=$RESTORE_TEST_PG_IMAGE"
  local archive
  archive="${RESTORE_TEST_ARCHIVE:-$(find "$BACKUP_DIR" -maxdepth 1 -name 'canari-backup-*.tar.gz' -type f 2>/dev/null | sort | tail -1)}"
  if [ -z "$archive" ] || [ ! -r "$archive" ]; then
    log "decision: no readable archive in $BACKUP_DIR"
    fail "no readable canari-backup-*.tar.gz in $BACKUP_DIR"
  fi
  ARCHIVE_NAME="$(basename "$archive")"
  log "decision: testing the newest archive $ARCHIVE_NAME"

  WORK="$(mktemp -d)" || fail "cannot create a scratch directory"
  tar -xzf "$archive" -C "$WORK" 2>"$WORK/tar.err" || fail "the archive does not unpack: $(head -c 200 "$WORK/tar.err")"
  [ -s "$WORK/postgres_auth_db.sql.gz" ] || fail "the archive has no postgres_auth_db.sql.gz"
  local want_authentik=no
  [ -n "$MICONNECT_PG_CONTAINER" ] && want_authentik=yes
  if [ "$want_authentik" = yes ] && [ ! -s "$WORK/authentik_db.sql.gz" ]; then
    fail "the archive has no authentik_db.sql.gz"
  fi

  log "starting the scratch PostgreSQL (no network, memory-backed data)"
  docker run -d --rm --name "$CONTAINER" --network none --tmpfs /var/lib/postgresql \
    -e POSTGRES_HOST_AUTH_METHOD=trust "$RESTORE_TEST_PG_IMAGE" >/dev/null 2>"$WORK/run.err" ||
    fail "cannot start the scratch PostgreSQL: $(head -c 200 "$WORK/run.err")"
  local ready=no
  for _ in $(seq 1 90); do
    if docker exec "$CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then ready=yes; break; fi
    sleep 1
  done
  [ "$ready" = yes ] || fail "the scratch PostgreSQL was not ready after 90 s"

  restore_member postgres_auth_db.sql.gz auth_db
  local t users
  for t in $RESTORE_TEST_REQUIRED_TABLES; do
    [ "$(psql_in auth_db -At -c "SELECT to_regclass('public.$t') IS NOT NULL")" = t ] ||
      fail "sentinel: table $t is missing from the restored auth_db"
  done
  users="$(psql_in auth_db -At -c 'SELECT count(*) FROM users')"
  [ "${users:-0}" -gt 0 ] || fail "sentinel: the restored users table is empty"
  log "sentinel: tables [$RESTORE_TEST_REQUIRED_TABLES] present, users=$users"

  [ "$want_authentik" = no ] || restore_member authentik_db.sql.gz authentik

  if [ -s "$WORK/media_meta.tar.gz" ]; then
    gzip -t "$WORK/media_meta.tar.gz" 2>/dev/null || fail "media_meta.tar.gz does not decompress"
    [ "$(tar -tzf "$WORK/media_meta.tar.gz" 2>/dev/null | grep -vc '/$')" -gt 0 ] ||
      fail "media_meta.tar.gz holds no file"
  else
    fail "the archive has no media_meta.tar.gz"
  fi

  write_result ok "auth_db restored (users=$users)$([ "$want_authentik" = yes ] && printf ', authentik restored')"
  log "done: $ARCHIVE_NAME restored and verified"
}

main "$@"
