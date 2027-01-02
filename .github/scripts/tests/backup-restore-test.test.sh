#!/usr/bin/env bash
# =================================================================================================
# THE NIGHTLY RESTORE TEST'S VERDICT, AGAINST A STUB `docker` WHOSE POSTGRES ANSWERS FROM A SCRIPT.
#
# WHY. `restore-test.sh` exists so a backup is believed because it restored. A restore test that
# has never been seen to FAIL goes green on exactly the nights a restore would break, so every case
# below is a way an archive is bad: a dump that does not load, rows the restore did not give back,
# a missing sentinel table, an empty users table, a media member that does not decompress, no
# archive at all. The stub docker never starts PostgreSQL: it answers the handful of statements the
# script sends, from environment variables, and records what it was asked to do.
#
# Run by `make test-ci-scripts`.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
SCRIPT="$ROOT/infrastructure/backup/restore-test.sh"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

[ -r "$SCRIPT" ] || { printf 'cannot read %s\n' "$SCRIPT"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
REAL_RM="$(command -v rm)"
export REAL_RM

# --- the stub docker: `run` and `rm` are recorded, `exec ... psql` answers from the environment ---
mkdir -p "$TMP/bin"
cat >"$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >>"$STUB_LOG"
case "$1" in
  run)
    case "$*" in *"--entrypoint rm"*)
      [ -z "${STUB_RMC_RC:-}" ] || exit "$STUB_RMC_RC"
      for a in "$@"; do case "$a" in *:/scratch) "$REAL_RM" -rf "${a%:/scratch}/pgdata" ;; esac; done
      exit 0 ;;
    esac
    exit "${STUB_RUN_RC:-0}" ;;
  rm) exit "${STUB_CRM_RC:-0}" ;;
  image) exit "${STUB_IMAGE_RC:-0}" ;;
  ps)
    case "$*" in
      *" -a "*name=*) [ -z "${STUB_EXISTS:-}" ] || echo abc123 ;;
      *" -a "*) [ -z "${STUB_PS_A_RC:-}" ] || exit "$STUB_PS_A_RC"
        for n in ${STUB_STALE:-}; do echo "$n"; done ;;
      *) [ -n "${STUB_DEAD:-}" ] || echo abc123 ;;
    esac
    exit 0 ;;
  exec)
    shift
    while [ "$1" != psql ] && [ "$1" != pg_isready ]; do shift; done
    if [ "$1" = pg_isready ]; then exit 0; fi
    sql=""
    prev=""
    for a in "$@"; do [ "$prev" = -c ] && sql="$a"; prev="$a"; done
    if [ -z "$sql" ]; then
      cat >/dev/null
      [ -z "${STUB_HANG:-}" ] || exec sleep "$STUB_HANG"
      if [ -n "${STUB_BAD_RESTORE:-}" ]; then echo 'ERROR: syntax error at or near "xyz"' >&2; exit 3; fi
      if [ -n "${STUB_PII_RESTORE:-}" ]; then
        printf '%s\n' 'ERROR:  23505: duplicate key value violates unique constraint "users_email_key"' \
          'DETAIL:  Key (email)=(jane.doe@example.invalid) already exists.' \
          'CONTEXT:  COPY users, line 3: "u3	jane.doe@example.invalid	Jane Doe"' >&2
        exit 3
      fi
      if [ -n "${STUB_FULL_DISK:-}" ]; then echo 'ERROR:  could not extend file: No space left on device' >&2; exit 3; fi
      exit 0
    fi
    case "$sql" in
      "CREATE ROLE"*|"CREATE DATABASE"*) exit 0 ;;
      *"information_schema.tables"*) echo "${STUB_TABLES:-3}" ;;
      *to_regclass*)
        for m in ${STUB_MISSING:-}; do case "$sql" in *"public.$m'"*) echo f; exit 0 ;; esac; done
        echo t ;;
      "SELECT count(*) FROM "*)
        t="${sql#SELECT count(*) FROM }"; t="${t#public.}"
        v="STUB_COUNT_$t"; echo "${!v:-0}" ;;
      *) echo "stub: unexpected sql: $sql" >&2; exit 9 ;;
    esac ;;
esac
STUB
chmod +x "$TMP/bin/docker"
# A `rm` that, on demand, cannot delete a pgdata (or a directory still holding one): the files belong
# to the database image's user. Only the stub removal container gets past it.
cat >"$TMP/bin/rm" <<'STUB'
#!/usr/bin/env bash
if [ -n "${STUB_RM_FOREIGN:-}" ]; then
  for a in "$@"; do
    case "$a" in
      -*) ;;
      */pgdata) [ ! -e "$a" ] || exit 1 ;;
      *) [ ! -e "$a/pgdata" ] || exit 1 ;;
    esac
  done
fi
exec "$REAL_RM" "$@"
STUB
chmod +x "$TMP/bin/rm"

# --- an archive fixture: auth_db with two users, one queued message; authentik; media_meta ---
make_archive() {
  local dir="$1" members="${2:-all}" stage="$TMP/stage"
  rm -rf "$stage"
  mkdir -p "$stage" "$dir"
  {
    printf 'CREATE TABLE public.users (id text);\nCREATE TABLE public.queued_message (id text);\n'
    printf 'CREATE TABLE public.account_erasure_jobs (id text);\n'
    printf 'ALTER TABLE public.users OWNER TO canari_user;\n'
    if [ -n "${NO_COPY:-}" ]; then
      :
    elif [ -n "${USERS_EMPTY:-}" ]; then
      printf 'COPY public.users (id) FROM stdin;\n\\.\n'
    else
      printf 'COPY public.users (id) FROM stdin;\na\nb\n\\.\n'
    fi
    [ -n "${NO_COPY:-}" ] || printf 'COPY public.queued_message (id) FROM stdin;\nm1\n\\.\n'
    printf '\n-- PostgreSQL database dump complete\n'
  } | gzip >"$stage/postgres_auth_db.sql.gz"
  {
    printf 'CREATE TABLE public.authentik_core_user (id text);\n'
    printf 'COPY public.authentik_core_user (id) FROM stdin;\nu1\n\\.\n'
  } | gzip >"$stage/authentik_db.sql.gz"
  mkdir -p "$stage/m"
  echo meta >"$stage/m/file"
  tar -czf "$stage/media_meta.tar.gz" -C "$stage/m" file
  echo manifest >"$stage/MANIFEST.txt"
  [ "$members" = all ] || rm -f "$stage/$members"
  tar -czf "$dir/canari-backup-20261225-033000.tar.gz" -C "$stage" .
}

# `run_case NAME ENV...` runs the real script in a fresh BACKUP_DIR; prints rc, leaves the result file.
run_case() {
  local name="$1"
  shift
  CASE="$TMP/case-$name"
  rm -rf "$CASE"
  mkdir -p "$CASE"
  [ -n "${NO_ARCHIVE:-}" ] || make_archive "$CASE" "${DROP:-all}"
  : >"$CASE/docker.log"
  env PATH="$TMP/bin:$PATH" STUB_LOG="$CASE/docker.log" HOME="$CASE" BACKUP_DIR="$CASE" \
    BACKUP_SSH_HOST="" MICONNECT_PG_CONTAINER="${MICONNECT_PG_CONTAINER-authentik-db}" \
    RESTORE_TEST_DATA_GB=0 STUB_COUNT_users=2 STUB_COUNT_queued_message=1 STUB_COUNT_authentik_core_user=1 \
    "$@" bash "$SCRIPT" >"$CASE/out.log" 2>&1
  RC=$?
}
result() { sed -n "s/^$1=//p" "$CASE/restore-test.result" 2>/dev/null; }

# `must_fail NAME PATTERN` - the case must exit non-zero, record `failed`, and name PATTERN.
must_fail() {
  local name="$1" pattern="$2"
  if [ "$RC" -ne 0 ] && [ "$(result status)" = failed ] && [[ "$(result detail)" == *"$pattern"* ]]; then
    pass "$name"
  else
    fail "$name (rc=$RC status=$(result status) detail=$(result detail))"
  fi
}

printf '\na healthy archive restores, or nothing below means anything\n'
run_case healthy
if [ "$RC" -eq 0 ] && [ "$(result status)" = ok ] && [ "$(result archive)" = canari-backup-20261225-033000.tar.gz ]; then
  pass "an intact archive: exit 0, status ok, the archive named, the time recorded"
else
  fail "a healthy archive was not accepted (rc=$RC, $(cat "$CASE/restore-test.result" 2>/dev/null))"
fi
if [ -n "$(result epoch)" ]; then pass "the result carries the time of the test"; else fail "no epoch in the result"; fi
if grep -q -- '--network none' "$CASE/docker.log" && grep -q 'docker rm -f' "$CASE/docker.log"; then
  pass "the scratch container has no network and is removed on exit"
else
  fail "the scratch container was not isolated and removed: $(cat "$CASE/docker.log")"
fi
MOUNTS="$(grep -E ' -v [^ ]+:|--volume|--mount|--publish| -p [0-9]' "$CASE/docker.log" |
  grep -vE " -v $CASE/canari-restore-test-[A-Za-z0-9]+/pgdata:/var/lib/postgresql ")"
if [ -z "$MOUNTS" ]; then
  pass "it mounts only its own scratch directory and publishes no port: production is out of reach"
else
  fail "the scratch container mounts or publishes something: $(cat "$CASE/docker.log")"
fi
# Archives before 2026-12-26 hold media_meta.tar.gz (the legacy index): ignored, said. Newer ones do not.
if [ "$RC" -eq 0 ] && grep -q "media_meta.tar.gz is in this archive: ignored" "$CASE/out.log"; then
  pass "an OLD archive (with media_meta.tar.gz) restores, the member ignored with a log line"
else
  fail "an old archive with media_meta.tar.gz was not tolerated and logged: rc=$RC $(cat "$CASE/out.log")"
fi
DROP=media_meta.tar.gz run_case nomedia
if [ "$RC" -eq 0 ] && [ "$(result status)" = ok ] && grep -q "no media_meta.tar.gz in this archive: expected" "$CASE/out.log"; then
  pass "a NEW archive (no media_meta.tar.gz) restores, its absence expected and logged"
else
  fail "a new archive without media_meta.tar.gz was refused: rc=$RC $(cat "$CASE/out.log")"
fi
DROP=authentik_db.sql.gz run_case noauthentik MICONNECT_PG_CONTAINER=
if [ "$RC" -eq 0 ]; then pass "an archive without Authentik passes when MICONNECT_PG_CONTAINER is set empty"; else fail "excluded Authentik demanded"; fi

printf '\nthe ways an archive is bad\n'
run_case badsql STUB_BAD_RESTORE=1
must_fail "a dump that does not load (SQL error) fails and says so" "did not restore"
run_case fewrows STUB_COUNT_users=1
must_fail "rows the restore did not give back: users carries 2, holds 1" "table public.users carries 2 rows"
run_case fewauth STUB_COUNT_authentik_core_user=0
must_fail "the Authentik dump is held to the same row-count check" "table public.authentik_core_user carries 1 rows"
run_case fewtables STUB_TABLES=1
must_fail "fewer tables restored than the dump creates" "creates 3 tables"
run_case nosentinel STUB_MISSING=queued_message
must_fail "a sentinel table (queued_message) missing from the restore" "table queued_message is missing"
USERS_EMPTY=1 run_case emptyusers STUB_COUNT_users=0
must_fail "an empty users table, even when the dump agrees (0 = 0), is no restore" "users table is empty"
DROP=postgres_auth_db.sql.gz run_case nodump
must_fail "an archive with no auth_db dump" "no postgres_auth_db.sql.gz"
DROP=authentik_db.sql.gz run_case noauth
must_fail "an archive with no Authentik dump while one is expected" "no authentik_db.sql.gz"
NO_ARCHIVE=1 run_case noarchive
must_fail "no archive at all" "no readable canari-backup"
run_case norun STUB_RUN_RC=1
must_fail "a scratch PostgreSQL that cannot start" "cannot start the scratch PostgreSQL"
if ! grep -q 'psql' "$CASE/docker.log"; then pass "and nothing is restored when it did not start"; else fail "restore attempted without a database"; fi

run_case pii STUB_PII_RESTORE=1
must_fail "a failed restore keeps its SQLSTATE and message in the result" "23505"
if ! grep -rqE 'jane\.doe|Jane Doe|users_email_key|CONTEXT|DETAIL' "$CASE/restore-test.result"; then
  pass "no row, key or CONTEXT/DETAIL text reaches the result file (public Actions annotation)"
else
  fail "personal data reached the result: $(cat "$CASE/restore-test.result")"
fi
if grep -q 'jane.doe' "$CASE/out.log"; then pass "the full psql stderr stays in the host-local log"; else fail "the cron log lost psql's stderr"; fi
run_case fulldisk STUB_FULL_DISK=1
must_fail "a restore that exceeds the scratch size limit fails with a classified reason" "scratch limits were exceeded"
run_case died STUB_BAD_RESTORE=1 STUB_DEAD=1
must_fail "a scratch container that died (memory limit) is named as such" "died during the restore"
run_case noimage STUB_IMAGE_RC=1
must_fail "an absent image fails clearly and is never pulled" "is not on the host"
if ! grep -q 'docker run' "$CASE/docker.log"; then pass "and nothing is run when the image is absent"; else fail "docker run attempted without the image"; fi
run_case healthy2
if grep -q -- '--pull=never' "$CASE/docker.log" && grep -q -- '--memory' "$CASE/docker.log" &&
  grep -q -- '--cpus 1 ' "$CASE/docker.log" && grep -q -- '--memory 1g --memory-swap 1g ' "$CASE/docker.log" &&
  ! grep -q -- '--tmpfs' "$CASE/docker.log"; then
  pass "the scratch container is run with --pull=never, 1 CPU, memory with no swap, and no tmpfs"
else
  fail "limits missing: $(cat "$CASE/docker.log")"
fi

# THE IMAGE IS PRODUCTION'S, digest included: the host holds no other, and nothing is pulled.
WANT="$(sed -n 's/^[[:space:]]*image:[[:space:]]*\(postgres:[^[:space:]]*\).*/\1/p' "$ROOT/infrastructure/docker-compose.prod.yml")"
case "$WANT" in
  postgres:*@sha256:*)
    if grep -qF "image inspect $WANT" "$CASE/docker.log" && grep -qF " $WANT postgres " "$CASE/docker.log"; then
      pass "the default image is docker-compose.prod.yml's postgres, tag and digest"
    else
      fail "the image drifted from docker-compose.prod.yml ($WANT): $(cat "$CASE/docker.log")"
    fi
    ;;
  *) fail "docker-compose.prod.yml names no single digest-pinned postgres image: '$WANT'" ;;
esac
if [ -z "$(find "$CASE" -maxdepth 1 -name 'canari-restore-test-*')" ]; then
  pass "a finished run leaves no scratch directory"
else
  fail "a scratch directory stayed: $(ls "$CASE")"
fi

run_case slow STUB_HANG=20 RESTORE_TEST_RESTORE_TIMEOUT_S=2
must_fail "a restore past its time budget is stopped and says so" "exceeded its time budget"
run_case nodisk RESTORE_TEST_DATA_GB=1000000
must_fail "too little disk for the data is refused before anything runs" "not enough free disk"
NO_ARCHIVE=1 run_case nopath
if [[ "$(result detail)" != *"$CASE"* ]]; then pass "a failure detail names no host path"; else fail "path in the detail: $(result detail)"; fi

# The sweep removes what this script created, and nothing that only looks like it.
LEFT="$TMP/sweep"
mkdir -p "$LEFT/canari-restore-test-old/pgdata" "$LEFT/canari-restore-test-notours" "$LEFT/other"
: >"$LEFT/canari-restore-test-old/.canari-restore-test"
: >"$LEFT/docker.log"
RC=0
env PATH="$TMP/bin:$PATH" STUB_LOG="$LEFT/docker.log" HOME="$LEFT" BACKUP_DIR="$LEFT" BACKUP_SSH_HOST="" \
  STUB_STALE="canari-restore-test-9" bash "$SCRIPT" --cleanup >"$LEFT/out.log" 2>&1 || RC=$?
if [ "$RC" -eq 0 ] && [ ! -e "$LEFT/canari-restore-test-old" ] && [ -d "$LEFT/canari-restore-test-notours" ] &&
  [ -d "$LEFT/other" ] && grep -q 'docker rm -f canari-restore-test-9' "$LEFT/docker.log" &&
  grep -q 'label=canari.restore-test=1' "$LEFT/docker.log" && [ ! -e "$LEFT/restore-test.result" ]; then
  pass "--cleanup removes its leftover container and directory, by label and marker only"
else
  fail "--cleanup: $(cat "$LEFT/out.log") / $(cat "$LEFT/docker.log") / $(ls "$LEFT")"
fi
if grep -qF "$LEFT" "$LEFT/out.log"; then fail "--cleanup printed a host path"; else pass "--cleanup prints names, never paths"; fi

run_case stale STUB_STALE="canari-restore-test-111 canari-restore-test-222 other-container"
if grep -q 'docker rm -f canari-restore-test-111' "$CASE/docker.log" &&
  grep -q 'docker rm -f canari-restore-test-222' "$CASE/docker.log" &&
  ! grep -q 'docker rm -f other-container' "$CASE/docker.log"; then
  pass "stale scratch containers are swept by name-prefix allowlist, and nothing else is touched"
else
  fail "sweep scope wrong: $(cat "$CASE/docker.log")"
fi
printf '\nfiles of the database user, and removals that fail\n'
run_case foreign STUB_RM_FOREIGN=1
if [ "$RC" -eq 0 ] && grep -qE "docker run --rm --pull=never --network none --user 0 .* --entrypoint rm .* -rf /scratch/pgdata" "$CASE/docker.log" &&
  grep -q 'removed the scratch directory' "$CASE/out.log" && ! grep -q 'ERROR' "$CASE/out.log" &&
  [ -z "$(find "$CASE" -maxdepth 1 -name 'canari-restore-test-*')" ]; then
  pass "when rm cannot delete pgdata, the removal container does, and the directory goes"
else
  fail "removal container path: rc=$RC $(cat "$CASE/out.log") / $(cat "$CASE/docker.log")"
fi

# `sweep_case NAME ENV...` runs --cleanup over one marked leftover that holds a pgdata.
sweep_case() {
  CASE="$TMP/case-$1"
  shift
  mkdir -p "$CASE/canari-restore-test-old/pgdata"
  : >"$CASE/canari-restore-test-old/.canari-restore-test"
  : >"$CASE/docker.log"
  RC=0
  env PATH="$TMP/bin:$PATH" STUB_LOG="$CASE/docker.log" HOME="$CASE" BACKUP_DIR="$CASE" BACKUP_SSH_HOST="" \
    "$@" bash "$SCRIPT" --cleanup >"$CASE/out.log" 2>&1 || RC=$?
}
sweep_case stuck STUB_RM_FOREIGN=1 STUB_RMC_RC=125
if [ "$RC" -ne 0 ] && [ -d "$CASE/canari-restore-test-old" ] &&
  grep -q 'ERROR: the removal container failed' "$CASE/out.log" && grep -q 'ERROR: cannot remove the scratch directory' "$CASE/out.log"; then
  pass "a leftover the removal container cannot delete (image not on the host) is an ERROR and non-zero"
else
  fail "a stuck leftover: rc=$RC $(cat "$CASE/out.log")"
fi
sweep_case nolist STUB_PS_A_RC=1
if [ "$RC" -ne 0 ] && grep -q 'ERROR: cannot list the containers' "$CASE/out.log" && [ ! -e "$CASE/canari-restore-test-old" ]; then
  pass "a failing docker ps is an ERROR and non-zero, and the directories are still swept"
else
  fail "a failing docker ps: rc=$RC $(cat "$CASE/out.log")"
fi
run_case stuckcontainer STUB_CRM_RC=1 STUB_EXISTS=1
if grep -q 'ERROR: cannot remove the scratch container canari-restore-test-' "$CASE/out.log"; then
  pass "a scratch container that cannot be removed on exit is logged as an ERROR"
else
  fail "a failed docker rm was swallowed: $(cat "$CASE/out.log")"
fi
run_case gonecontainer STUB_CRM_RC=1
if grep -q 'decision: no scratch container to remove' "$CASE/out.log" && ! grep -q 'ERROR' "$CASE/out.log"; then
  pass "a docker rm of a container already gone is not an ERROR"
else
  fail "an absent container: $(cat "$CASE/out.log")"
fi

run_case nofree RESTORE_TEST_UNPACK_FACTOR=1000000000
must_fail "too little free space to unpack fails with a classified reason" "not enough free disk"
NO_COPY=1 run_case nocopy
must_fail "a restore that compared no COPY block is no proof" "no COPY block compared"
# an unwritable result file is a non-zero exit (the cron mail is then the only witness)
mkdir -p "$TMP/ro"
if touch "$TMP/ro/probe" 2>/dev/null && ! { chmod 555 "$TMP/ro" && touch "$TMP/ro/probe2" 2>/dev/null; }; then
  make_archive "$TMP/ro" all
  chmod 555 "$TMP/ro"
  : >"$TMP/ro-docker.log"
  env PATH="$TMP/bin:$PATH" STUB_LOG="$TMP/ro-docker.log" HOME="$TMP" BACKUP_DIR="$TMP/ro" \
    BACKUP_SSH_HOST="" MICONNECT_PG_CONTAINER="authentik-db" \
    RESTORE_TEST_DATA_GB=0 STUB_COUNT_users=2 STUB_COUNT_queued_message=1 STUB_COUNT_authentik_core_user=1 \
    bash "$SCRIPT" >"$TMP/ro.out" 2>&1
  RO_RC=$?
  chmod 755 "$TMP/ro"
  if [ "$RO_RC" -ne 0 ] && grep -q 'cannot write' "$TMP/ro.out"; then
    pass "a result file that cannot be written exits non-zero and says so"
  else
    fail "unwritable result: rc=$RO_RC $(tail -3 "$TMP/ro.out")"
  fi
else
  chmod 755 "$TMP/ro" 2>/dev/null
  printf '  skip  unwritable-result case (directory permissions are not enforced here)\n'
fi

printf '\n'
if [ "$FAIL" -ne 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
