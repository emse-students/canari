#!/usr/bin/env bash
# Does the LOCAL stack replay the migration files, in the right order, refusing what it must - and is
# that the ONLY thing that ever relaxes the owner's hold?
#
# WHY THIS TEST EXISTS. The local schema comes from TypeORM `synchronize`, and nothing ran
# `apps/*/src/migrations/*.sql` there: on 2026-10-22 every salon send failed locally on a table only
# migration 090 creates. `infrastructure/local/apply-local-migrations.sh` now replays the files on
# every `make run-services` / `reload-services` / `reset-services`. This asserts the OUTCOME against a
# `psql` stub that records what it is sent, over a tree shaped like the repository's, and then asserts
# the wiring that makes it run (the Makefile, the healthchecks that say the schema is built) and the
# guard that keeps the production hold intact.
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
LIST="$REPO/infrastructure/local/migrations-replayed-leniently.txt"
[ -f "$SCRIPT" ] || {
  printf '::error::%s not found\n' "$SCRIPT" >&2
  exit 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# A tree shaped like the repository's: the script, the library it sources, the lenient list, and three
# services' migrations - one of them a listed file.
mkdir -p "$TMP/infrastructure/local" "$TMP/infrastructure/lib"
cp "$SCRIPT" "$TMP/infrastructure/local/"
cp "$REPO"/infrastructure/lib/migrations.sh "$REPO"/infrastructure/lib/migration-hold.sh "$TMP/infrastructure/lib/"
cp "$REPO/infrastructure/migration-approvals.txt" "$TMP/infrastructure/" 2>/dev/null || true
printf 'apps/social-service/src/migrations/002_dropped.sql reads a column since dropped\n' \
  >"$TMP/infrastructure/local/migrations-replayed-leniently.txt"
for svc in core-service social-service chat-delivery-service; do
  mkdir -p "$TMP/apps/$svc/src/migrations"
  printf 'SELECT 1; -- %s 001\n' "$svc" >"$TMP/apps/$svc/src/migrations/001_a.sql"
done
printf 'SELECT 2; -- dropped column\n' >"$TMP/apps/social-service/src/migrations/002_dropped.sql"
# A DROP: held by the owner's hold on every deploy. Locally it must be replayed all the same.
printf 'DROP TABLE IF EXISTS gone;\n' >"$TMP/apps/core-service/src/migrations/002_drop.sql"

# The stub: `to_regclass` answers per SENTINEL; anything else is the replay, whose stdin is recorded.
cat >"$TMP/psql-stub.sh" <<'STUB'
#!/usr/bin/env bash
args="$*"
case "$args" in
*to_regclass*)
  printf '%s\n' "${STUB_SENTINEL:-t}"
  ;;
*)
  cat >"$STUB_RECORD"
  if [ -n "${STUB_FAIL_IN:-}" ]; then
    # What psql does under ON_ERROR_STOP: the marker of the file in progress, then the error.
    printf 'canari-migration: %s\n' "$STUB_FAIL_IN"
    printf 'ERROR:  column "x" does not exist\n'
    exit 3
  fi
  ;;
esac
STUB
chmod +x "$TMP/psql-stub.sh"


printf '\nthe replay sends every file, in order, in ONE session\n'
out="$(
  cd "$TMP" && LOCAL_PSQL="bash $TMP/psql-stub.sh" STUB_RECORD="$TMP/record" bash infrastructure/local/apply-local-migrations.sh 2>&1
)"
rc=$?
if [ "$rc" -eq 0 ]; then ok "the replay succeeds (exit 0)"; else
  fail "the replay failed ($rc): $out"
fi
sent="$(sed -n 's/^\\echo canari-migration: //p' "$TMP/record")"
expected="$(cd "$TMP" && find apps/*/src/migrations -name '*.sql' | sort)"
if [ "$sent" = "$expected" ]; then
  ok "all $(printf '%s\n' "$expected" | wc -l | tr -d ' ') files are in the stream, in the deploy's own order (list_migration_files)"
else
  fail "the stream names [$sent], expected [$expected]"
fi
if grep -q '^DROP TABLE IF EXISTS gone;' "$TMP/record"; then
  ok "a file the owner's hold would refuse on a deploy (a DROP) is replayed locally - a local database holds nothing to protect"
else
  fail "a held file was not replayed locally"
fi
if grep -qF 'ON_ERROR_STOP' "$TMP/record" && [ "$(grep -c '^\\set ON_ERROR_STOP' "$TMP/record")" = "2" ]; then
  ok "stop-on-error is lifted for the listed file ONLY: one off, one back on"
else
  fail "the lenient list does not lift ON_ERROR_STOP exactly once around its file"
fi
if awk '/^\\set ON_ERROR_STOP off/{o=1;next} /^\\set ON_ERROR_STOP on/{o=0;next} o&&/-- dropped column/{f=1} END{exit f?0:1}' "$TMP/record"; then
  ok "the lifted stretch holds the listed file and nothing else"
else
  fail "the listed file is not the one inside the lifted stretch"
fi
if grep -q 'leniently' <<<"$out"; then ok "the summary says how many files were replayed leniently"; else fail "no lenient count in the summary"; fi

printf '\nthe precondition is the deploy'"'"'s own, with a LOCAL remedy\n'
out="$(
  cd "$TMP" && STUB_SENTINEL=f LOCAL_PSQL="bash $TMP/psql-stub.sh" STUB_RECORD="$TMP/record2" bash infrastructure/local/apply-local-migrations.sh 2>&1
)"
rc=$?
if [ "$rc" -ne 0 ] && [ ! -s "$TMP/record2" ]; then ok "a database with no schema is refused, and nothing is sent"; else fail "a schemaless database was replayed (rc $rc)"; fi
if grep -q 'make run-services' <<<"$out" && ! grep -qi 'restore a backup\|dev-reset' <<<"$out"; then
  ok "its remedy says to start the services, and never points at a backup restore or the dev reset"
else
  fail "the local refusal carries another estate's remedy: $out"
fi

printf '\na failing file stops the replay and is NAMED\n'
out="$(
  cd "$TMP" && STUB_FAIL_IN=apps/core-service/src/migrations/002_drop.sql LOCAL_PSQL="bash $TMP/psql-stub.sh" STUB_RECORD="$TMP/record3" bash infrastructure/local/apply-local-migrations.sh 2>&1
)"
rc=$?
if [ "$rc" -ne 0 ] && grep -q 'stopped in apps/core-service/src/migrations/002_drop.sql' <<<"$out"; then
  ok "the error names the file the session stopped in"
else
  fail "a failing replay did not name its file (rc $rc): $out"
fi

printf '\nthe lenient list cannot rot\n'
listed=0
while IFS= read -r line; do
  case "$line" in '' | '#'*) continue ;; esac
  listed=$((listed + 1))
  path="${line%% *}"
  reason="${line#* }"
  if [ -f "$REPO/$path" ]; then ok "$path exists"; else fail "$path is listed and does not exist - delete the line"; fi
  if [ "$reason" != "$line" ] && [ -n "$reason" ]; then ok "$path carries its reason"; else fail "$path carries no reason"; fi
done <"$LIST"
if [ "$listed" -gt 0 ]; then
  ok "the list names $listed file(s)"
else
  fail "the list is empty - the replay would stop on the first file that reads a dropped column"
fi

printf '\nthe wiring: every way of bringing the local stack up replays the files\n'
mk="$REPO/Makefile"
for target in run-services reload-services reset-services; do
  body="$(awk -v t="$target:" '$0==t{f=1;next} f&&/^$/{exit} f' "$mk")"
  if grep -q 'local-stack-up' <<<"$body" && ! grep -q 'up -d' <<<"$body"; then
    ok "$target comes up through local-stack-up"
  else
    fail "$target starts containers by itself and would skip the replay"
  fi
done
stack="$(sed -n '/^local-stack-up:/,/^$/p' "$mk")"
if grep -q -- '--wait' <<<"$stack" && grep -q 'apply-local-migrations' <<<"$stack"; then
  ok "local-stack-up waits for healthy services, THEN replays"
else
  fail "local-stack-up does not wait for health before the replay"
fi
compose="$REPO/infrastructure/local/docker-compose.yml"
for svc in core-service social-service chat-delivery-service; do
  block="$(awk -v s="  $svc:" '$0==s{f=1;next} f&&/^  [a-z-]+:$/{f=0} f' "$compose")"
  if grep -q 'healthcheck:' <<<"$block" && grep -q '/api/health' <<<"$block"; then
    ok "$svc has a healthcheck on /api/health (green = its schema is built)"
  else
    fail "$svc has no healthcheck, so --wait cannot say its schema is built"
  fi
done

printf '\nthe production hold is untouched: only this script is the local estate\n'
for f in infrastructure/deploy/deploy-environment.sh infrastructure/dev/reset-dev-to-seed.sh; do
  if grep -qE 'ENVIRONMENT=.?local|apply-local-migrations' "$REPO/$f"; then
    fail "$f reaches the local estate's relaxed replay"
  else
    ok "$f never names the local estate"
  fi
done
if grep -q 'require_owner_approvals' "$REPO/infrastructure/lib/migrations.sh" && ! grep -q 'ENVIRONMENT.*local.*require_owner_approvals' "$REPO/infrastructure/lib/migrations.sh"; then
  ok "apply_migrations still gates every unrecorded file through the owner's hold, whatever the estate"
else
  fail "apply_migrations no longer calls the hold unconditionally"
fi

printf '\n'
if [ "$FAIL" -gt 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
