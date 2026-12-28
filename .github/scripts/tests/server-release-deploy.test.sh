#!/usr/bin/env bash
#
# Does a server-only release recreate ONLY the third-party services whose pin changed, prove its own base and diff,
# refuse everything else before touching docker, dump the database first, refuse a major upgrade, restart the
# dependents of a datastore, hold the stable's post-checks, and roll back to the old digests on any failure?
# A real git repository (production's compose file at the base, the target's at the target) and a `docker` stub that
# records every call, REFUSES a compose call missing -p, --project-directory or --env-file, resolves a minimal
# `config --format json` from the compose text it is given, and models pull/up/ps/exec/restart/inspect.
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2012,SC2015,SC2016
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/server-release-deploy.sh"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export CALLS="$TMP/calls" STATE="$TMP/state" EXPECT_DIR="$TMP/repo/infrastructure" EXPECT_ENV="$TMP/repo/infrastructure/.env"
mkdir -p "$STATE"

cat >"$TMP/docker" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
if [ "$1" = compose ]; then
  # THE IDENTITY IS NEVER IMPLIED: -p, --project-directory and --env-file are asserted on every compose call.
  case "$*" in *" -p canari "*) ;; *) echo "STUB: compose call without -p canari" >&2; exit 99 ;; esac
  case "$*" in *"--project-directory $EXPECT_DIR "*) ;; *) echo "STUB: compose call without --project-directory" >&2; exit 99 ;; esac
  case "$*" in *"--env-file $EXPECT_ENV"*) ;; *) echo "STUB: compose call without --env-file" >&2; exit 99 ;; esac
  svc="${*: -1}"
  text="$(cat)"
  case "$*" in
    *" config --format json"*)
      n=$(($(cat "$STATE/cfgcount" 2>/dev/null || echo 0) + 1)); echo "$n" >"$STATE/cfgcount"
      awk '
        function emit() { if (svc != "") printf "%s\t%s\t%s\t%s\t%s\n", svc, img, built, deps, raw }
        /^services:/ { ins = 1; next }
        ins && /^[^ #]/ { emit(); svc = ""; ins = 0 }
        ins && /^  [A-Za-z0-9_.-]+:[ ]*$/ { emit(); svc = $1; sub(/:$/, "", svc); img = ""; built = 0; deps = ""; raw = ""; indep = 0; next }
        ins && /^    image:/ { img = $0; sub(/^    image:[ ]*/, "", img); indep = 0; next }
        ins && /^    build:/ { built = 1; indep = 0; next }
        ins && /^    depends_on:/ { indep = 1; next }
        ins && indep && /^      [A-Za-z0-9_.-]+:/ { d = $1; sub(/:$/, "", d); deps = deps (deps == "" ? "" : ",") d; next }
        ins && indep && /^        / { next }
        ins && /^    [a-z]/ { indep = 0; raw = raw $0 "|"; next }
        END { emit() }' <<<"$text" |
        jq -R -s --arg n "$n" --arg drift "${STUB_CFG_DRIFT:-}" '
          { name: "canari", services: (split("\n") | map(select(length > 0) | split("\t")) | map({ key: .[0], value: ({ image: .[1], raw: .[4] }
              + (if .[2] == "1" then { build: {} } else {} end)
              + (if .[3] != "" then { depends_on: (.[3] | split(",") | map({ key: ., value: {} }) | from_entries) } else {} end)
              + (if $drift == .[0] then { environment: { API_KEY: ("S3NTINEL-" + $n) } } else {} end)) }) | from_entries) }'
      exit 0 ;;
    *" ps -q "*) echo "cid-$svc" ;;
    *" ps --status running --services"*) cat "$STATE/running" 2>/dev/null ;;
    *" ps --all"*)
      while read -r s; do
        [ -n "$s" ] || continue
        if [ "${STUB_RESTARTING:-}" = "$s" ]; then echo "canari-$s-1 $s Restarting (1) 3 seconds ago"; else echo "canari-$s-1 $s Up 3 seconds"; fi
      done <"$STATE/running" ;;
    *" exec -T postgres pg_isready"*)
      n=$(($(cat "$STATE/pgtries" 2>/dev/null || echo 0) + 1)); echo "$n" >"$STATE/pgtries"
      if [ "$n" -gt "${STUB_PG_NOTREADY:-0}" ]; then exit 0; else exit 1; fi ;;
    *" exec -T postgres sh -c"*) echo "-- dump" ;;
    *" restart "*) ;;
    *" up "*)
      img="$(grep -A12 "^  $svc:\$" <<<"$text" | grep '^    image:' | sed -n 1p | sed 's/^    image:[ ]*//')"
      printf '%s' "$img" >"$STATE/$svc.img" ;;
    *" pull "*) ;;
  esac
  exit 0
fi
case "$1 $2" in
  "inspect -f")
    svc="${4#cid-}"
    case "$3" in
      *Config.Image*)
        if [ "${STUB_WRONG_REF:-}" = "$svc" ] && [ ! -e "$STATE/$svc.wrongdone" ]; then touch "$STATE/$svc.wrongdone"; echo 'other:1@sha256:bad'
        elif [ "${STUB_WRONG_REF_ALWAYS:-}" = "$svc" ]; then echo 'other:1@sha256:bad'
        else cat "$STATE/$svc.img"; fi ;;
      *) echo "id-of-$(cat "$STATE/$svc.img")" ;;
    esac ;;
  "image inspect")
    case "$4" in
      *Config.Env*)
        case "$5" in *garage*) [ -n "${STUB_NO_MAJOR:-}" ] && exit 0; echo GARAGE_MAJOR=2; exit 0 ;; esac
        case "$5" in *"${STUB_MAJOR_BUMP:-nomatch}"*) echo 'PG_MAJOR=19' ;; *) echo 'PG_MAJOR=18' ;; esac ;;
      *) echo "id-of-$5" ;;
    esac ;;
esac
STUB
chmod +x "$TMP/docker"
cat >"$TMP/curl" <<'STUB'
#!/usr/bin/env bash
echo "curl $*" >>"$CALLS"
n=$(( $(cat "$STATE/curlcount" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$STATE/curlcount"
if [ "$n" -le "${STUB_HTTP_FAILS:-0}" ]; then echo 502; else echo "${STUB_HTTP:-200}"; fi
STUB
chmod +x "$TMP/curl"
cat >"$TMP/backup.sh" <<'STUB'
pre_migration_backup() { echo "backup $*" >>"$CALLS"; [ -z "${STUB_BACKUP_FAIL:-}" ]; }
STUB

px() { printf 'sha256:%064d' "$1"; }
R="$TMP/repo"
git init -q "$R"
for kv in user.email=t@example.invalid user.name=t commit.gpgSign=false core.autocrlf=false tag.gpgSign=false tag.forceAnnotate=false; do git -C "$R" config "${kv%%=*}" "${kv#*=}"; done
mkdir -p "$R/infrastructure"
printf 'POSTGRES_USER=u\nFRONTEND_HOST_PORT=8081\n' >"$R/infrastructure/.env"
cmp() { # <postgres n> <redis n> <garage n> [extra service lines]
  printf 'name: canari\nservices:\n  postgres:\n    image: pg:18@%s\n  redis:\n    image: redis:8@%s\n  garage:\n    image: dxflrs/garage:2@%s\n  core:\n    image: ${REGISTRY}/core:${TAG}\n    build:\n      context: .\n    depends_on:\n      redis:\n        condition: service_healthy\n      postgres:\n        condition: service_started\n%b' "$(px "$1")" "$(px "$2")" "$(px "$3")" "${4:-}"
}
commit() { cmp "$@" >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add -A; git -C "$R" commit -qm c; git -C "$R" rev-parse HEAD; }
BASE="$(commit 1 2 3)"
git -C "$R" tag prod-released "$BASE"
T_GARAGE="$(commit 1 2 5)"          # one pin
T_TWO="$(commit 1 4 5)"             # redis and garage
T_PG="$(commit 7 2 3)"              # postgres
T_NONIMG="$(commit 1 2 5 '  extra:\n    command: x\n')"   # a larger diff
T_TAGCHG="$(cmp 1 2 5 | sed "s#redis:8@#redis:9@#" >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add -A; git -C "$R" commit -qm tag; git -C "$R" rev-parse HEAD)"
git -C "$R" checkout -q --orphan other; git -C "$R" rm -rfq --cached . >/dev/null; cmp 1 2 5 >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add infrastructure/docker-compose.prod.yml; git -C "$R" commit -qm orphan; T_ORPHAN="$(git -C "$R" rev-parse HEAD)"
git -C "$R" checkout -q -f "$T_GARAGE" 2>/dev/null
HEAD_BEFORE="$(git -C "$R" rev-parse HEAD)"

run() { # <base> <target> [env...]
  local b="$1" t="$2"; shift 2
  : >"$CALLS"; rm -rf "$STATE"; mkdir -p "$STATE"
  printf 'postgres\nredis\ngarage\ncore\n' >"$STATE/running"
  OUT="$(env DOCKER_CLI="$TMP/docker" CURL="$TMP/curl" SERVER_RELEASE_BACKUP_LIB="$TMP/backup.sh" SERVER_RELEASE_DELAY=0 SERVER_RELEASE_ATTEMPTS=3 "$@" bash "$SCRIPT" --path "$R" --base "$b" --target "$t" --tag v1.2.2 2>&1)"
  RC=$?
}
touched_docker() { grep -qE ' (up|pull|restart) ' "$CALLS"; }

run "$BASE" "$T_GARAGE"
if [ "$RC" = 0 ] && grep -q 'allowlist.*: garage$' <<<"$OUT" && grep -q 'service garage: verified' <<<"$OUT" && grep -q 'api/version answers 200' <<<"$OUT"; then ok 'one changed pin: only that service is recreated and verified, then the estate checks pass'; else fail "one pin: rc $RC $OUT"; fi
if ! grep -qE ' (up|pull) .*(core|redis|postgres)$' "$CALLS" && ! grep -q 'restart' "$CALLS"; then ok 'nothing else is touched, and a non-datastore recreate restarts nothing'; else fail "extra calls: $(cat "$CALLS")"; fi
[ "$(git -C "$R" rev-parse HEAD)" = "$HEAD_BEFORE" ] && [ -z "$(git -C "$R" status --porcelain)" ] && ok 'the deployment tree is neither moved nor written' || fail 'the tree changed'

run "$BASE" "$T_TWO"
if [ "$RC" = 0 ] && grep -q 'dependents restarted: core' <<<"$OUT" && grep -qE ' restart core$' "$CALLS"; then ok 'a recreated datastore (redis) restarts the services that depend on it, never the recreated ones'; else fail "dependents: rc $RC $OUT"; fi

run "$BASE" "$T_PG"
if [ "$RC" = 0 ] && grep -q 'backup server-release-' "$CALLS" && grep -qE 'pg_isready' "$CALLS" && [ "$(grep -n 'backup' "$CALLS" | sed -n 1p | cut -d: -f1)" -lt "$(grep -n ' up -d' "$CALLS" | sed -n 1p | cut -d: -f1)" ]; then ok 'postgres: the dump is taken BEFORE the recreate, and readiness is proved by pg_isready'; else fail "postgres: rc $RC $OUT"; fi
run "$BASE" "$T_PG" STUB_BACKUP_FAIL=1
if [ "$RC" = 1 ] && grep -q 'the dump failed' <<<"$OUT" && ! grep -q ' up -d' "$CALLS"; then ok 'a failed dump refuses: the database is not recreated'; else fail "dump fail: rc $RC $OUT"; fi
run "$BASE" "$T_PG" STUB_PG_NOTREADY=99
if [ "$RC" = 1 ] && grep -q 'did not accept a connection within 3 attempts' <<<"$OUT" && grep -q 'rolled back' <<<"$OUT"; then ok 'pg_isready is a BOUNDED loop of attempts, and its failure rolls back'; else fail "pg notready: rc $RC $OUT"; fi
run "$BASE" "$T_PG" STUB_MAJOR_BUMP="$(printf '0%.0s' $(seq 63))7"
if [ "$RC" = 1 ] && grep -q 'MAJOR version differs' <<<"$OUT" && ! grep -q ' up -d' "$CALLS"; then ok 'a major-version difference between the old and new image refuses before up'; else fail "major: rc $RC $OUT"; fi

run "$BASE" "$T_GARAGE" STUB_WRONG_REF=garage
if [ "$RC" = 1 ] && grep -q 'rolled back to dxflrs/garage:2@' <<<"$OUT" && [ "$(cat "$STATE/garage.img")" = "dxflrs/garage:2@$(px 3)" ] && ! grep -q 'previous container is the one compose kept' <<<"$OUT"; then ok 'a failed verification recreates the service from the BASE text (old digest) and fails loudly'; else fail "rollback: rc $RC $OUT"; fi
run "$BASE" "$T_GARAGE" STUB_WRONG_REF_ALWAYS=garage
if [ "$RC" = 1 ] && grep -q 'THE ROLLBACK FAILED' <<<"$OUT" && grep -q 'ROLLBACK ALSO FAILED' <<<"$OUT"; then ok 'a rollback that cannot be verified is said as loudly'; else fail "rollback fail: rc $RC $OUT"; fi
run "$BASE" "$T_TWO" STUB_WRONG_REF=redis
if [ "$RC" = 1 ] && [ "$(cat "$STATE/garage.img")" = "dxflrs/garage:2@$(px 3)" ] && [ "$(cat "$STATE/redis.img")" = "redis:8@$(px 2)" ]; then ok 'a failure rolls back every service touched so far, not only the failing one'; else fail "rollback all: rc $RC $OUT $(cat "$STATE"/*.img)"; fi

run "$BASE" "$T_GARAGE" STUB_RESTARTING=core
if [ "$RC" = 1 ] && grep -q 'restarting, exited, dead or unhealthy' <<<"$OUT" && grep -q 'rolled back' <<<"$OUT"; then ok 'a critical service Restarting is fatal and rolls back'; else fail "restarting: rc $RC $OUT"; fi
run "$BASE" "$T_GARAGE" STUB_HTTP=502
if [ "$RC" = 1 ] && grep -q '/api/version answered HTTP 502' <<<"$OUT" && grep -q 'rolled back' <<<"$OUT"; then ok 'an /api/version that does not answer 200 is fatal and rolls back'; else fail "api/version: rc $RC $OUT"; fi


# ROLLBACK OF A DATASTORE: the dependents restart AGAIN and the SAME post-checks run, and "as it was" is printed only when they pass.
run "$BASE" "$T_PG" STUB_HTTP=502
LASTUP="$(grep -n ' up -d.*postgres$' "$CALLS" | tail -1 | cut -d: -f1)"
LASTRESTART="$(grep -n ' restart core$' "$CALLS" | tail -1 | cut -d: -f1)"
LASTCURL="$(grep -n '^curl ' "$CALLS" | tail -1 | cut -d: -f1)"
FIRSTUP="$(grep -n ' up -d.*postgres$' "$CALLS" | sed -n 1p | cut -d: -f1)"
if [ "$RC" = 1 ] && [ "$LASTUP" != "$FIRSTUP" ] && [ "$LASTRESTART" -gt "$LASTUP" ] && [ "$LASTCURL" -gt "$LASTRESTART" ] && grep -q 'ROLLBACK DEGRADED' <<<"$OUT" && ! grep -q 'estate is as it was' <<<"$OUT"; then
  ok 'a datastore rollback restarts the dependents AGAIN, re-runs the post-checks, and says DEGRADED (never "as it was") when they fail'
else fail "pg rollback degraded: rc $RC last up $LASTUP restart $LASTRESTART curl $LASTCURL $OUT"; fi
run "$BASE" "$T_PG" STUB_HTTP_FAILS=3
if [ "$RC" = 1 ] && grep -q 'the estate is as it was' <<<"$OUT" && ! grep -q 'DEGRADED' <<<"$OUT" && [ "$(cat "$STATE/postgres.img")" = "pg:18@$(px 1)" ]; then ok 'when the post-checks pass after the rollback, and only then, the estate is said to be as it was'; else fail "pg rollback clean: rc $RC $OUT"; fi

# A DATASTORE IMAGE THAT NAMES NO MAJOR VARIABLE (garage) CANNOT BE PROVEN TO STAY ON ITS MAJOR: refused.
run "$BASE" "$T_GARAGE" STUB_NO_MAJOR=1
if [ "$RC" = 1 ] && grep -q 'must name its major version' <<<"$OUT" && ! grep -q ' up -d' "$CALLS"; then ok 'a datastore image with no major-version variable (garage) is refused before up'; else fail "no major: rc $RC $OUT"; fi

# THE REFUSAL OF A CONFIG DRIFT PRINTS PATHS, NEVER VALUES.
run "$BASE" "$T_GARAGE" STUB_CFG_DRIFT=garage
if grep -q 'services.garage.environment.API_KEY' <<<"$OUT" && ! grep -q 'S3NTINEL' <<<"$OUT"; then ok 'a resolved-config refusal names the differing path and never prints a value (a planted secret in the config never reaches the output)'; else fail "drift paths: $OUT"; fi

# A CANCELLED JOB ROLLS BACK: SIGTERM while a service is recreated.
cat >"$TMP/docker-slow" <<'STUB'
#!/usr/bin/env bash
case "$*" in *" up -d "*"garage"*) if [ ! -e "$STATE/slowdone" ]; then touch "$STATE/slowdone"; kill -TERM "$PPID_TARGET"; sleep 1; fi ;; esac
exec "$REAL_STUB" "$@"
STUB
chmod +x "$TMP/docker-slow"
: >"$CALLS"; rm -rf "$STATE"; mkdir -p "$STATE"; printf 'postgres\nredis\ngarage\ncore\n' >"$STATE/running"
( env DOCKER_CLI="$TMP/docker-slow" REAL_STUB="$TMP/docker" CURL="$TMP/curl" SERVER_RELEASE_BACKUP_LIB="$TMP/backup.sh" SERVER_RELEASE_DELAY=0 SERVER_RELEASE_ATTEMPTS=3 \
    bash -c 'export PPID_TARGET=$$; exec bash "$0" "$@"' "$SCRIPT" --path "$R" --base "$BASE" --target "$T_GARAGE" --tag v1.2.2 ) >"$TMP/sig.out" 2>&1
RC=$?
if [ "$RC" = 1 ] && grep -q 'the job was cancelled' "$TMP/sig.out" && grep -q 'ROLLING BACK garage' "$TMP/sig.out"; then ok 'a cancelled job (SIGTERM) rolls back what it touched'; else fail "signal: rc $RC $(cat "$TMP/sig.out")"; fi

# THE ROLLBACK'S CHILDREN MUST NOT INHERIT AN IGNORED TERM: a docker child that is sent TERM during the rollback dies
# (default disposition); under `trap '' TERM` it would survive and `survived` would exist.
cat >"$TMP/docker-term" <<'STUB'
#!/usr/bin/env bash
case "$*" in *" up -d "*garage*) if [ -e "$STATE/garage.wrongdone" ]; then kill -TERM $$; touch "$STATE/survived"; fi ;; esac
exec "$REAL_STUB" "$@"
STUB
chmod +x "$TMP/docker-term"
run "$BASE" "$T_GARAGE" STUB_WRONG_REF=garage DOCKER_CLI="$TMP/docker-term" REAL_STUB="$TMP/docker"
if [ "$RC" = 1 ] && grep -q 'ROLLBACK' <<<"$OUT" && [ ! -e "$STATE/survived" ]; then ok 'the rollback runs docker with TERM at its default (not inherited as ignored)'; else fail "term inheritance: rc $RC survived=$([ -e "$STATE/survived" ] && echo yes || echo no) $OUT"; fi


# THE REAL dump-auth-db.sh, with a stubbed crontab: the dc_old wiring and the retention of server-release dumps.
mkdir -p "$TMP/bin" "$TMP/bk/pre-migration"
printf '#!/usr/bin/env bash\necho "BACKUP_DIR=%s"\n' "$TMP/bk" >"$TMP/bin/crontab"; chmod +x "$TMP/bin/crontab"
for d in 2001 2002 2003 2004; do : >"$TMP/bk/pre-migration/canari-${d}0101T000000Z-server-release-aaaa000$((d - 2000)).sql.gz"; touch -d "${d}-01-01" "$TMP/bk/pre-migration/canari-${d}0101T000000Z-server-release-aaaa000$((d - 2000)).sql.gz"; done
: >"$TMP/bk/pre-migration/canari-20000101T000000Z-0042_held.sql.gz"; touch -d 2000-01-01 "$TMP/bk/pre-migration/canari-20000101T000000Z-0042_held.sql.gz"
run "$BASE" "$T_PG" PATH="$TMP/bin:$PATH" SERVER_RELEASE_BACKUP_LIB="$REPO_ROOT/infrastructure/backup/dump-auth-db.sh"
NEWDUMP="$(ls "$TMP/bk/pre-migration"/canari-*-server-release-"${T_PG:0:8}".sql.gz 2>/dev/null | sed -n 1p)"
KEPT="$(ls "$TMP/bk/pre-migration"/canari-*-server-release-*.sql.gz | wc -l | tr -d ' ')"
if [ "$RC" = 0 ] && [ -n "$NEWDUMP" ] && gzip -t "$NEWDUMP" && grep -q 'exec -T postgres sh -c' "$CALLS" && [ "$KEPT" = 3 ] && [ -e "$TMP/bk/pre-migration/canari-20000101T000000Z-0042_held.sql.gz" ]; then
  ok 'the REAL backup entry point dumps through the base compose, keeps the latest 3 server-release dumps, and never touches a migration dump'
else fail "real dump: rc $RC kept $KEPT new '$NEWDUMP' $OUT"; fi

# THE POST-CHECKS ARE THE STABLE'S, kept identical to deploy-environment.sh (owner file, not edited): the load-bearing tokens match.
LIB="$REPO_ROOT/.github/scripts/lib/estate-postchecks.sh"
DE="$REPO_ROOT/infrastructure/deploy/deploy-environment.sh"
same=1
for tok in 'NON_CRITICAL="adminer"' "grep -E 'Restarting|Exit|Dead|unhealthy'" '--status running --services' 'grep -qx' '/api/version'; do
  grep -qF -- "$tok" "$LIB" && grep -qF -- "$tok" "$DE" || { same=0; echo "  token missing in one copy: $tok"; }
done
[ "$same" = 1 ] && ok 'the estate post-checks and the stable'"'"'s keep the same exempt list, fatal states and probe' || fail 'the two post-check copies diverged'

git -C "$R" tag -f prod-released "$T_GARAGE" >/dev/null
run "$BASE" "$T_TWO"
if [ "$RC" = 1 ] && grep -q "is not the base the gate judged" <<<"$OUT" && ! touched_docker; then ok 'a host marker that is not the gate base refuses before docker'; else fail "marker mismatch: rc $RC $OUT"; fi
git -C "$R" tag -f prod-released "$BASE" >/dev/null

run "$BASE" "$T_ORPHAN"
if [ "$RC" = 1 ] && grep -q 'is not an ancestor of the target' <<<"$OUT" && ! touched_docker; then ok 'a base that is not an ancestor of the target refuses before docker'; else fail "orphan: rc $RC $OUT"; fi
run "$BASE" "$T_NONIMG"
if [ "$RC" = 1 ] && grep -q 'not image pins alone' <<<"$OUT" && ! touched_docker; then ok 'a diff that is more than image pins is refused (re-proved here, not trusted)'; else fail "nonimg: rc $RC $OUT"; fi
run "$BASE" "$T_TAGCHG"
if [ "$RC" = 1 ] && grep -q 'not image pins alone' <<<"$OUT" && ! touched_docker; then ok 'a TAG change (redis 8 to 9) is refused'; else fail "tag change: rc $RC $OUT"; fi
run "$BASE" "$T_GARAGE" STUB_CFG_DRIFT=garage
if [ "$RC" = 1 ] && grep -q 'differs in more than image pins' <<<"$OUT" && ! touched_docker; then ok 'a non-image key that differs in the RESOLVED configuration of a changed service is refused'; else fail "config drift: rc $RC $OUT"; fi
run "$BASE" "$BASE"
if [ "$RC" = 1 ] && grep -q 'not image pins alone\|nothing to deploy' <<<"$OUT" && ! touched_docker; then ok 'an empty diff deploys nothing and fails'; else fail "empty: rc $RC $OUT"; fi

mv "$R/infrastructure/.env" "$R/infrastructure/.env.off"
run "$BASE" "$T_GARAGE"
if [ "$RC" = 1 ] && grep -q 'does not render one' <<<"$OUT"; then ok 'no rendered environment is a failure: this deploy never renders one'; else fail "no env: rc $RC $OUT"; fi
mv "$R/infrastructure/.env.off" "$R/infrastructure/.env"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
