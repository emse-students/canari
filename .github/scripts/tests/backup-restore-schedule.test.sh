#!/usr/bin/env bash
# =================================================================================================
# THE SCHEDULED RESTORE TEST (run-restore-test.sh and the `backups` job that runs it).
#
# WHY. The restore test waited for a crontab line nobody installed, so it never ran; and run from a
# workflow of a PUBLIC repository, its output (psql's stderr can quote rows) must never reach the job
# log. The wrapper runs against a fake crontab and a fake restore-test.sh that records what it was
# handed and prints a fake row.
#
# Run by `make test-ci-scripts`.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/scripts" "$TMP/bin" "$TMP/backups" "$TMP/checkout/infrastructure"
cp "$ROOT/infrastructure/backup/run-restore-test.sh" "$ROOT/infrastructure/backup/backup-report.sh" \
  "$ROOT/infrastructure/backup/backup-config.sh" "$TMP/scripts/"
cat >"$TMP/scripts/restore-test.sh" <<'FAKE'
#!/bin/bash
echo "BACKUP_DIR=$BACKUP_DIR MICONNECT=[${MICONNECT_PG_CONTAINER-unset}] FROM_ENV=${FROM_ENV-unset}" >"$SEEN"
echo 'DETAIL: Key (email)=(jane.doe@example.invalid)' >&2
echo 'a row of the restore'
[ "${1-}" != --cleanup ] || echo CLEANUP >>"$SEEN"
exit "${STUB_RC:-0}"
FAKE
cat >"$TMP/bin/crontab" <<'FAKE'
#!/bin/sh
[ -f "$FAKE_CRONTAB" ] || exit 1
cat "$FAKE_CRONTAB"
FAKE
chmod +x "$TMP/bin/crontab"
printf 'FROM_ENV=checkout\n' >"$TMP/checkout/infrastructure/.env"
cat >"$TMP/crontab" <<TAB
BACKUP_DIR=$TMP/backups
BACKUP_SSH_HOST=
MICONNECT_PG_CONTAINER=
30 3 * * * cd $TMP/checkout && ./infrastructure/backup/backup.sh
TAB

# `run_wrapper CRONTAB RC` runs the wrapper as the job does; sets OUT (the public log) and CODE.
run_wrapper() {
  rm -f "$TMP/seen"
  OUT="$(env -u BACKUP_DIR -u BACKUP_SSH_HOST -u MICONNECT_PG_CONTAINER -u FROM_ENV \
    PATH="$TMP/bin:$PATH" FAKE_CRONTAB="$1" SEEN="$TMP/seen" STUB_RC="$2" \
    bash "$TMP/scripts/run-restore-test.sh" "${@:3}" 2>&1)"
  CODE=$?
}

printf 'the scheduled restore test\n'
echo "an older run" >"$TMP/backups/restore-test.log"
chmod 644 "$TMP/backups/restore-test.log"
run_wrapper "$TMP/crontab" 0
SEEN_LINE="$(cat "$TMP/seen" 2>/dev/null)"
if [ "$CODE" -eq 0 ] && [ "$SEEN_LINE" = "BACKUP_DIR=$TMP/backups MICONNECT=[] FROM_ENV=checkout" ]; then
  pass "the restore test gets the backup line's variables: crontab-wide and its checkout's .env"
else
  fail "the restore test got '$SEEN_LINE' (exit $CODE): $OUT"
fi
case "$OUT" in
  *jane.doe* | *"a row of the restore"*) fail "the restore test's output reached the job log" ;;
  *) pass "nothing the restore test prints reaches the job log" ;;
esac
LOG="$(cat "$TMP/backups/restore-test.log" 2>/dev/null)"
case "$LOG" in
  *"an older run"*) fail "the host log grows run after run" ;;
  *jane.doe*"a row of the restore"*) pass "stdout and stderr stay on the host, the last run only" ;;
  *) fail "the host log does not hold the run: '$LOG'" ;;
esac
# Windows has no POSIX modes; CI does.
case "$(uname -s)" in
  Linux | Darwin)
    MODE="$(stat -c %a "$TMP/backups/restore-test.log" 2>/dev/null || stat -f %Lp "$TMP/backups/restore-test.log")"
    if [ "$MODE" = 600 ]; then pass "the host log is mode 600"; else fail "the host log is mode $MODE"; fi
    ;;
esac

run_wrapper "$TMP/crontab" 1
case "$CODE/$OUT" in
  1/*"FAILED: exit 1"*) pass "a failed restore fails the step and says so" ;;
  *) fail "a failed restore exited $CODE: $OUT" ;;
esac

run_wrapper "$TMP/crontab" 0 --cleanup
if [ "$CODE" -eq 0 ] && grep -q CLEANUP "$TMP/seen" && grep -q "BACKUP_DIR=$TMP/backups" "$TMP/seen"; then
  pass "--cleanup reaches the script with the same variables"
else
  fail "--cleanup exited $CODE: $OUT"
fi

run_wrapper "$TMP/no-such-crontab" 0
if [ "$CODE" -ne 0 ] && [ ! -f "$TMP/seen" ]; then
  pass "an unreadable crontab runs nothing and is red"
else
  fail "an unreadable crontab exited $CODE and ran the test"
fi

# THE SCHEDULE: the `backups` job runs the wrapper, then the report even when the restore failed.
JOB="$(awk '/^  backups:/ {on = 1; next} on && /^  [a-z]/ {exit} on' "$ROOT/.github/workflows/scheduled.yml")"
RUNS="$(printf '%s\n' "$JOB" | sed -n 's/^ *run: bash infrastructure\/backup\/\(.*\)$/\1/p' | paste -sd'|' -)"
if [ "$RUNS" = "run-restore-test.sh|run-restore-test.sh --cleanup|backup-report.sh" ]; then
  pass "the daily backups job restores, cleans up, then reports"
else
  fail "the backups job runs '$RUNS'"
fi
# `step_of SCRIPT_LINE` prints the one step that runs it, so a condition is asserted where it counts.
step_of() {
  printf '%s\n' "$JOB" | awk -v want="run: bash infrastructure/backup/$1" '
    function flush() { if (index(step "\n", want "\n")) printf "%s", step; step = "" }
    /^      - / { flush() }
    { step = step $0 "\n" }
    END { flush() }'
}
# shellcheck disable=SC2016  # the workflow expression, literally
if grep -qF 'if: ${{ !cancelled() }}' <<<"$(step_of backup-report.sh)"; then
  pass "the report step itself runs after a failed restore"
else
  fail "a failed restore would skip the report"
fi
if grep -q 'if: always()' <<<"$(step_of 'run-restore-test.sh --cleanup')"; then
  pass "the cleanup step runs even when the job is cancelled"
else
  fail "a cancel would skip the cleanup"
fi

printf '\n'
if [ "$FAIL" -ne 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
