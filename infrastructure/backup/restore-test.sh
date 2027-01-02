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
#   4. notes a legacy media_meta.tar.gz member (older archives) and ignores it; its absence is normal.
#
# WHAT IT NEVER TOUCHES: the production database, its containers, its volumes. It only reads the
# archive. `restore.sh` is the destructive one; this is its harmless twin.
#
# THE RESULT is a file beside the archives, `restore-test.result` (key=value), written on success
# AND on failure, atomically: `backup-report.sh` reads it and says when the last archive restored.
# A script that dies before writing leaves the previous result to age, which the report then names.
#
# SCHEDULING is the `backups` job of scheduled.yml, through run-restore-test.sh (daily, before the
# report), which also keeps this script's output on the host.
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
RESTORE_TEST_MEMORY="${RESTORE_TEST_MEMORY:-1g}"
RESTORE_TEST_CPUS="${RESTORE_TEST_CPUS:-1}"
RESTORE_TEST_TMPFS_SIZE="${RESTORE_TEST_TMPFS_SIZE:-2g}"
# The unpacked archive needs room: the free space of the scratch directory must be this many times
# the archive's size (the members are already gzip, so it is a small factor).
RESTORE_TEST_UNPACK_FACTOR="${RESTORE_TEST_UNPACK_FACTOR:-3}"
CONTAINER_PREFIX="canari-restore-test-"
RESULT_FILE="$BACKUP_DIR/restore-test.result"

log() { printf '%s [restore-test] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

ARCHIVE_NAME=""
WORK=""
CONTAINER="${CONTAINER_PREFIX}$$"

# `write_result STATUS DETAIL` records the verdict atomically; a failed write is itself loud and
# returns non-zero (the caller exits non-zero too: the cron mail is the only other witness).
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
    return 1
  fi
}

# `sweep_stale_containers` removes scratch containers a killed run left behind. The allowlist is the
# name prefix this script owns; nothing else on the shared host is listed, let alone removed.
sweep_stale_containers() {
  local name
  while read -r name; do
    case "$name" in
      "$CONTAINER_PREFIX"*)
        [ "$name" != "$CONTAINER" ] || continue
        log "sweep: removing the stale scratch container $name"
        docker rm -f "$name" >/dev/null 2>&1 || log "sweep: cannot remove $name (left for the next run)"
        ;;
    esac
  done < <(docker ps -a --filter "name=$CONTAINER_PREFIX" --format '{{.Names}}' 2>/dev/null)
}

# `classify_psql_error FILE` prints a REASON safe for a public log: the first ERROR line (it carries
# the SQLSTATE under VERBOSITY=verbose) with every quoted value removed and nothing from the DETAIL
# or CONTEXT lines, which quote rows and keys (personal data). The full stderr stays in the cron log.
classify_psql_error() {
  local line
  line="$(grep -m1 '^ERROR:' "$1" 2>/dev/null)"
  if [ -z "$line" ]; then
    printf 'no SQL error line (see the host cron log)'
    return 0
  fi
  printf '%s' "$line" | sed -e 's/"[^"]*"/"?"/g' -e "s/'[^']*'/'?'/g" | tr -s ' ' | cut -c1-120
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
  docker exec -i "$CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -U postgres -d "$db" "$@"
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
    psql_in postgres -c "CREATE ROLE \"$owner\" SUPERUSER" >/dev/null 2>&1 ||
      log "decision: the owner role $owner was not created (already there, or refused); the restore decides"
  fi
  psql_in postgres -c "CREATE DATABASE \"$db\"" >/dev/null || fail "cannot create the scratch database $db"
  if ! gzip -dc "$file" | psql_in "$db" >/dev/null 2>"$WORK/psql-$db.err"; then
    # The full stderr may quote rows (CONTEXT, DETAIL): host-local cron log only, never the result.
    log "psql stderr for $member (host-local, never in the result):"
    cat "$WORK/psql-$db.err" >&2
    if grep -qiE 'No space left|could not extend|out of memory' "$WORK/psql-$db.err"; then
      fail "$member: the scratch limits were exceeded (memory $RESTORE_TEST_MEMORY, data $RESTORE_TEST_TMPFS_SIZE)"
    fi
    if [ -z "$(docker ps -q --filter "name=^${CONTAINER}\$" 2>/dev/null)" ]; then
      fail "$member: the scratch container died during the restore (memory limit $RESTORE_TEST_MEMORY?)"
    fi
    fail "$member did not restore: $(classify_psql_error "$WORK/psql-$db.err")"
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
  [ "$checked" -ge 1 ] || fail "$member: no COPY block compared, the dump carries no table data to verify"
  log "$member: $tables_made tables, $checked row counts equal to the dump's"
}

main() {
  log "start: BACKUP_DIR=$BACKUP_DIR image=$RESTORE_TEST_PG_IMAGE"
  sweep_stale_containers
  local archive
  archive="${RESTORE_TEST_ARCHIVE:-$(find "$BACKUP_DIR" -maxdepth 1 -name 'canari-backup-*.tar.gz' -type f 2>/dev/null | sort | tail -1)}"
  if [ -z "$archive" ] || [ ! -r "$archive" ]; then
    log "decision: no readable archive in $BACKUP_DIR"
    fail "no readable canari-backup-*.tar.gz in $BACKUP_DIR"
  fi
  ARCHIVE_NAME="$(basename "$archive")"
  log "decision: testing the newest archive $ARCHIVE_NAME"

  WORK="$(mktemp -d)" || fail "cannot create a scratch directory"
  local need_kb free_kb
  need_kb=$(( ($(stat -c %s "$archive") / 1024 + 1) * RESTORE_TEST_UNPACK_FACTOR ))
  free_kb="$(df -Pk "$WORK" | awk 'NR==2 {print $4}')"
  log "decision: unpacking needs ${need_kb} KB, ${free_kb:-unknown} KB free in $WORK"
  [ "${free_kb:-0}" -ge "$need_kb" ] || fail "not enough free space to unpack the archive (${need_kb} KB needed, ${free_kb:-0} KB free)"
  tar -xzf "$archive" -C "$WORK" 2>"$WORK/tar.err" || fail "the archive does not unpack: $(head -c 200 "$WORK/tar.err")"
  [ -s "$WORK/postgres_auth_db.sql.gz" ] || fail "the archive has no postgres_auth_db.sql.gz"
  local want_authentik=no
  [ -n "$MICONNECT_PG_CONTAINER" ] && want_authentik=yes
  if [ "$want_authentik" = yes ] && [ ! -s "$WORK/authentik_db.sql.gz" ]; then
    fail "the archive has no authentik_db.sql.gz"
  fi

  log "starting the scratch PostgreSQL (no network, memory-backed data)"
  # The image must already be on the host: a pull on the shared host is an install, which needs the
  # IT department's agreement. `--pull=never` makes a floating tag unable to cause one.
  docker image inspect "$RESTORE_TEST_PG_IMAGE" >/dev/null 2>&1 ||
    fail "the scratch image $RESTORE_TEST_PG_IMAGE is not on the host (it is never pulled here)"
  docker run -d --rm --pull=never --name "$CONTAINER" --network none \
    --memory "$RESTORE_TEST_MEMORY" --cpus "$RESTORE_TEST_CPUS" \
    --tmpfs "/var/lib/postgresql:size=$RESTORE_TEST_TMPFS_SIZE" \
    -e POSTGRES_HOST_AUTH_METHOD=trust "$RESTORE_TEST_PG_IMAGE" >/dev/null 2>"$WORK/run.err" ||
    fail "cannot start the scratch PostgreSQL (docker said: $(head -c 120 "$WORK/run.err" | tr '\n' ' '))"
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

  # An archive from before 2026-12-26 still holds media_meta.tar.gz, the legacy media index already
  # imported into auth_db and no longer read: ignored, said, never a failure. A newer one has no such member.
  if [ -e "$WORK/media_meta.tar.gz" ]; then
    log "media_meta.tar.gz is in this archive: ignored (the media index lives in auth_db)"
  else
    log "no media_meta.tar.gz in this archive: expected since 2026-12-26 (the media index lives in auth_db)"
  fi

  write_result ok "auth_db restored (users=$users)$([ "$want_authentik" = yes ] && printf ', authentik restored')" ||
    exit 1
  log "done: $ARCHIVE_NAME restored and verified"
}

main "$@"
