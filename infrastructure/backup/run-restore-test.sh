#!/bin/bash
# shellcheck source-path=SCRIPTDIR
# =================================================================================================
# THE SCHEDULED RESTORE TEST: what the `backups` job of scheduled.yml runs, on the production runner,
# just before the report that reads its verdict. It replaces a crontab line nobody had installed:
# scheduled from the repository, nothing is installed or changed on the shared host.
#
# Two things restore-test.sh does not do by itself, both needed outside a crontab:
#   1. it runs with the variables the backup.sh crontab line runs with (`load_backup_env`, shared
#      with the report), so it restores the archives that line writes;
#   2. its output goes to a host-local file, NEVER to the job log: this repository is public, and
#      psql's stderr may quote restored rows. The file holds the last run only (overwritten), mode
#      600. The public half is the verdict file, which the report prints.
# `--cleanup` only removes what an interrupted run left (the job's `always()` step).
# =================================================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Functions only: the report's `main` is guarded against being sourced.
# shellcheck source=backup-report.sh
. "$SCRIPT_DIR/backup-report.sh"

log() { printf '[run-restore-test] %s\n' "$*"; }

run_main() {
  log "start: reading the backup variables from this account's crontab"
  local tab
  if ! tab="$(crontab -l 2>/dev/null)"; then
    log "decision: no readable crontab - the directory the archives are written to is unknown"
    return 1
  fi
  load_backup_env "$tab"
  export BACKUP_DIR
  if [ "${1-}" = --cleanup ]; then
    # Its output names containers and directories, never paths or data.
    bash "$SCRIPT_DIR/restore-test.sh" --cleanup
    return
  fi

  local out="$BACKUP_DIR/restore-test.log" rc=0
  # Removed first: `umask` does not tighten a file that already exists (an older, world-readable one).
  rm -f "$out"
  if ! (umask 077 && : >"$out"); then
    log "ERROR: cannot create restore-test.log in the backup directory - not running, its output has nowhere private to go"
    return 1
  fi
  log "running restore-test.sh; its output stays on the host, in restore-test.log beside the archives"
  bash "$SCRIPT_DIR/restore-test.sh" >>"$out" 2>&1 || rc=$?
  if [ "$rc" -eq 0 ]; then
    log "done: the newest archive restored (the report below prints the verdict)"
  else
    log "FAILED: exit $rc - the verdict is in the report below, the full output in restore-test.log on the host"
  fi
  return "$rc"
}

run_main "$@"
