#!/usr/bin/env bash
# The LOCAL replay of migration files: does it touch ONLY what it may, leave a developer's rows alone,
# refuse a target that is not the local estate - and does every way of starting the stack run it?
#
# WHY. The local schema comes from `synchronize`; what only a migration creates (090's tombstones
# table) never existed locally. `infrastructure/local/apply-local-migrations.sh` replays an ALLOWLIST of
# schema-only files (migration-class.mjs, migrations-local-replay.txt) - never the data files (social 042
# deletes every community, chat-delivery 015 every distribution group, 130 raises on partial data...).
# The classification of every real file is guarded by local-migrations.test.mjs; this file asserts the
# SCRIPT: a stub for its plumbing, and a real PostgreSQL for "seeded rows survive".
# shellcheck disable=SC2016,SC2181 # the stub body is literal text; each probe reads its own $?
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
PASS=0
FAIL=0
ok() {
  printf '  ok   %s\n' "$1"
  PASS=$((PASS + 1))
}
fail() {
  printf '  FAIL %s\n' "$1"
  FAIL=$((FAIL + 1))
}

SCRIPT="$REPO/infrastructure/local/apply-local-migrations.sh"
TMP="$(mktemp -d)"
CONTAINER=""
cleanup() {
  [ -z "$CONTAINER" ] || docker rm -f "$CONTAINER" >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT

# A tree shaped like the repository's: the script and a list over three tiny files.
M="apps/svc/src/migrations"
mkdir -p "$TMP/infrastructure/local" "$TMP/$M"
cp "$SCRIPT" "$TMP/infrastructure/local/"
printf 'SET lock_timeout = 1234;\nCREATE TABLE IF NOT EXISTS made_by_migration (id int);\n' >"$TMP/$M/001_schema.sql"
printf 'DELETE FROM seeded;\nUPDATE seeded SET v = 0;\n' >"$TMP/$M/002_data.sql"
# No trailing semicolon: the script must not let it swallow the reset that follows.
printf 'CREATE INDEX IF NOT EXISTS made_idx ON made_by_migration (id)' >"$TMP/$M/003_no_semicolon.sql"
LIST="$TMP/infrastructure/local/migrations-local-replay.txt"
{
  printf 'replay %s/001_schema.sql CREATE TABLE\n' "$M"
  printf 'skip %s/002_data.sql DELETE FROM seeded is not schema-only\n' "$M"
  printf 'replay %s/003_no_semicolon.sql CREATE INDEX\n' "$M"
} >"$LIST"

# The stub answers the sentinel probe and records the replay stream.
printf '%s\n' '#!/usr/bin/env bash' \
  'case "$*" in' \
  '*to_regclass*) printf "%s\n" "${STUB_SENTINEL:-t}" ;;' \
  '*) cat >"$STUB_RECORD" ;;' \
  'esac' >"$TMP/psql-stub.sh"

run_stub() {
  (cd "$TMP" && LOCAL_PSQL="bash $TMP/psql-stub.sh" STUB_RECORD="$1" bash infrastructure/local/apply-local-migrations.sh 2>&1)
}

printf 'the stream holds ONLY the allowlisted files, each followed by a reset\n'
out="$(run_stub "$TMP/record")"
rc=$?
if [ "$rc" -eq 0 ]; then ok "the replay succeeds"; else fail "the replay failed ($rc): $out"; fi
if grep -q 'DELETE FROM seeded' "$TMP/record"; then fail "a data file reached the stream"; else ok "the data file (DELETE/UPDATE) is NOT in the stream"; fi
if grep -q 'made_by_migration' "$TMP/record" && grep -q 'made_idx' "$TMP/record"; then ok "both schema files are"; else fail "a schema file is missing from the stream"; fi
if [ "$(grep -c '^RESET ALL;' "$TMP/record")" = "2" ]; then ok "RESET ALL follows each replayed file (a SET lock_timeout cannot leak)"; else fail "RESET ALL is not after each file"; fi
if awk '/CREATE INDEX IF NOT EXISTS made_idx/{f=1} f&&/^;$/{s=1} f&&s&&/^RESET ALL;/{ok=1} END{exit ok?0:1}' "$TMP/record"; then ok "a file with no final ';' gets its own terminator before the reset"; else fail "an unterminated file can swallow the reset"; fi
if grep -q '1 data/rewriting file(s) skipped' <<<"$out"; then ok "the skip is reported, with its count"; else fail "the skip is not reported: $out"; fi

printf '\nthe target and the precondition\n'
out="$(cd "$TMP" && STUB_SENTINEL=f LOCAL_PSQL="bash $TMP/psql-stub.sh" STUB_RECORD="$TMP/r2" bash infrastructure/local/apply-local-migrations.sh 2>&1)"
if [ $? -ne 0 ] && [ ! -s "$TMP/r2" ] && grep -q 'make run-services' <<<"$out"; then ok "no schema: refused, nothing sent, the remedy says to start the services"; else fail "a schemaless database was replayed: $out"; fi
out="$(cd "$TMP" && DOCKER_HOST=tcp://elsewhere:2375 LOCAL_COMPOSE="docker compose -p canari-local" LOCAL_PROJECT=canari-local bash infrastructure/local/apply-local-migrations.sh 2>&1)"
if [ $? -ne 0 ] && grep -q 'DOCKER_HOST' <<<"$out"; then ok "a DOCKER_HOST aims the replay at a non-local engine: refused"; else fail "DOCKER_HOST was not refused: $out"; fi
out="$(cd "$TMP" && LOCAL_COMPOSE="docker compose -p canari-local" LOCAL_PROJECT=other bash infrastructure/local/apply-local-migrations.sh 2>&1)"
if [ $? -ne 0 ] && grep -q 'canari-local' <<<"$out"; then ok "another compose project is refused"; else fail "another project was not refused: $out"; fi
printf 'replay %s/999_gone.sql CREATE TABLE\n' "$M" >>"$LIST"
out="$(run_stub "$TMP/r3")"
if [ $? -ne 0 ] && grep -q '999_gone.sql is listed' <<<"$out"; then ok "a listed file that does not exist stops the replay (it cannot vanish silently)"; else fail "a missing listed file passed: $out"; fi
sed -i '$d' "$LIST"

printf '\nseeded rows SURVIVE a replay, on a real PostgreSQL\n'
IMAGE="$(sed -n 's/^ *image: *\(postgres:18-alpine@sha256:[0-9a-f]*\).*/\1/p' "$REPO/infrastructure/local/docker-compose.yml" | sed -n 1p)"
if [ -z "$IMAGE" ]; then
  fail "no pinned postgres image in the local compose file - the survival of seeded rows cannot be proven"
elif ! docker info >/dev/null 2>&1; then
  if [ -n "${CI:-}" ]; then
    fail "no Docker engine in CI - the survival of seeded rows cannot be proven"
  else
    printf '  SKIP no Docker engine here - the survival of seeded rows was NOT proven (CI runs it; set CI=1 to make this fatal)\n'
  fi
elif [ -z "${CI:-}" ] && ! timeout 30 docker run --rm "$IMAGE" true >/dev/null 2>&1; then
  # `docker info` answers from the CLI's own socket even when the engine cannot start a container (a
  # half-started Docker Desktop on Windows: `docker run` then waits forever, with no output - the hang
  # this probe replaces). The probe IS the operation the test needs, so a skip names what is missing;
  # in CI the engine is a given and a hang there is bounded by the job, so CI never probes.
  printf '  SKIP the Docker engine answers but cannot start a container from the pinned postgres image here (not pulled, no network, or the engine is wedged) - the survival of seeded rows was NOT proven (CI runs it; set CI=1 to make this fatal)\n'
else
  CONTAINER="canari-local-migrations-test-$$"
  docker run -d --name "$CONTAINER" -e POSTGRES_PASSWORD=t "$IMAGE" >/dev/null
  psql_in() { docker exec -i "$CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
  ready=0
  # Ready = the FINAL server: the image first runs a temporary one on the unix socket only (no TCP), then restarts it, and anything created on that one is lost.
  for _ in $(seq 1 60); do
    if docker exec "$CONTAINER" psql -X -q -h 127.0.0.1 -U postgres -d postgres -c 'SELECT 1' >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 1
  done
  if [ "$ready" -ne 1 ]; then
    fail "the test database never became ready"
  else
    # The classifier and the script TOGETHER: a real destructive file (social 042 deletes every community)
    # joins the tree, and the list is generated by the real classifier, not written by hand.
    cp "$REPO/apps/social-service/src/migrations/042_the_cut_communities.sql" "$TMP/$M/042_the_cut_communities.sql"
    (cd "$REPO" && bun infrastructure/local/migration-class.mjs --root "$TMP" --write)
    if grep -q "^skip $M/042_the_cut_communities.sql" "$LIST"; then ok "the real 042 is classified skip by the generated list"; else fail "the real 042 is not skipped: $(grep 042 "$LIST")"; fi
    psql_in -c "CREATE TABLE channel_messages (id int); INSERT INTO channel_messages VALUES (5);" >/dev/null
    psql_in -c "CREATE TABLE dm_group_members (id int); CREATE TABLE seeded (k int, v int); INSERT INTO seeded VALUES (1, 11), (2, 22); INSERT INTO dm_group_members VALUES (7);" >/dev/null
    real="docker exec -i $CONTAINER psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres"
    out="$(cd "$TMP" && LOCAL_PSQL="$real" bash infrastructure/local/apply-local-migrations.sh 2>&1)"
    rc=$?
    if [ "$rc" -eq 0 ]; then ok "the replay runs on PostgreSQL"; else fail "the replay failed on PostgreSQL ($rc): $out"; fi
    got="$(psql_in -At -c "SELECT string_agg(k || ':' || v, ',' ORDER BY k) FROM seeded" 2>&1)"
    if [ "$got" = "1:11,2:22" ]; then ok "the developer's rows are untouched (1:11,2:22)"; else fail "seeded rows changed: $got"; fi
    kept="$(psql_in -At -c "SELECT count(*) FROM channel_messages" 2>&1)"
    if [ "$kept" = "1" ]; then ok "the row 042 would have deleted survives"; else fail "042 ran: channel_messages has $kept row(s)"; fi
    made="$(psql_in -At -c "SELECT to_regclass('made_by_migration') IS NOT NULL, to_regclass('made_idx') IS NOT NULL" 2>&1)"
    if [ "$made" = "t|t" ]; then ok "the schema the files add exists (table and index)"; else fail "the schema files did not apply: $made"; fi
    out2="$(cd "$TMP" && LOCAL_PSQL="$real" bash infrastructure/local/apply-local-migrations.sh 2>&1)"
    if [ $? -eq 0 ]; then ok "a second replay is a no-op (idempotent)"; else fail "a second replay failed: $out2"; fi
  fi
fi

printf '\nthe wiring: every way of bringing the local stack up replays\n'
mk="$REPO/Makefile"
for target in run-services reload-services reset-services; do
  body="$(awk -v t="$target:" '$0==t{f=1;next} f&&/^$/{exit} f' "$mk")"
  if grep -q 'local-stack-up' <<<"$body" && ! grep -q 'up -d' <<<"$body"; then ok "$target comes up through local-stack-up"; else fail "$target starts containers by itself and would skip the replay"; fi
done
stack="$(sed -n '/^local-stack-up:/,/^$/p' "$mk")"
if grep -q -- '--wait' <<<"$stack" && grep -q 'apply-local-migrations' <<<"$stack"; then ok "local-stack-up waits for healthy services, THEN replays"; else fail "local-stack-up does not wait for health before the replay"; fi
compose="$REPO/infrastructure/local/docker-compose.yml"
for svc in core-service social-service chat-delivery-service; do
  block="$(awk -v s="  $svc:" '$0==s{f=1;next} f&&/^  [a-z-]+:$/{f=0} f' "$compose")"
  if grep -q 'healthcheck:' <<<"$block" && grep -q '/api/health' <<<"$block"; then ok "$svc has a /api/health healthcheck"; else fail "$svc has no healthcheck, so --wait cannot say its schema is built"; fi
done

printf '\nno deploy path reaches the local replay\n'
for f in infrastructure/deploy/deploy-environment.sh infrastructure/dev/reset-dev-to-seed.sh infrastructure/lib/migrations.sh; do
  if grep -q 'apply-local-migrations\|migrations-local-replay' "$REPO/$f"; then fail "$f reaches the local replay"; else ok "$f never names it"; fi
done

printf '\n'
if [ "$FAIL" -gt 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
