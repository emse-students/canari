#!/usr/bin/env bash
# =================================================================================================
# THE BACKUP REPORT'S VERDICT, AGAINST FABRICATED HOSTS.
#
# WHY. `backup-report.sh` exists because five nights of failed backups (2026-09-26 to 2026-09-30)
# reached nobody. A report whose verdict has never been seen to FAIL would go green on exactly those
# nights. Every case below is a shape production really had, or the one a restore is afraid of:
#
#   * 09-26 to 09-30: no archive at all, backup.sh dying on an SSH alias before its tar.
#   * 09-24 and 09-25: media snapshots of EMPTY volumes, the wrong compose project's.
#   * every snapshot ever: no Garage `node_key`, root-only and skipped.
#   * 09-26 to 09-30: snapshots taken and never mirrored, the run dying before its offsite step.
# =================================================================================================
set -uo pipefail

# shellcheck source-path=SCRIPTDIR
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPORT="$HERE/../../../infrastructure/backup/backup-report.sh"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

[ -r "$REPORT" ] || { printf 'cannot read %s\n' "$REPORT"; exit 1; }
# Outside `.github/`, so shellcheck cannot follow the `.`; the `[ -r ]` above is the runtime check.
# shellcheck disable=SC1090,SC1091
. "$REPORT"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

NOW="$(date +%s)"
DUE=$((NOW - 3600))
AFTER=$((DUE + 5))
DAYS_AGO=$((DUE - 5 * 86400))

# Writes a facts file for a healthy host, then applies the overrides given as `key=value` words.
facts_for() {
  local out="$TMP/facts"
  {
    printf 'host=%q\n' testbox
    printf 'now_epoch=%q\n' "$NOW"
    printf 'backup_dir=%q\n' /srv/canari-backups
    printf 'backup_cron=%q\n' '30 3'
    printf 'backup_daily=%q\n' yes
    printf 'backup_expected=%q\n' "$DUE"
    printf 'objects_cron=%q\n' '0 4'
    printf 'objects_daily=%q\n' yes
    printf 'objects_expected=%q\n' "$DUE"
    printf 'archive=%q\n' canari-backup-20260930-033002.tar.gz
    printf 'archive_epoch=%q\n' "$AFTER"
    printf 'archive_size=%q\n' 60389963
    printf 'members=%q\n' 'MANIFEST.txt authentik_db.sql.gz media_meta.tar.gz postgres_auth_db.sql.gz'
    printf 'incomplete=%q\n' ''
    printf 'authentik_expected=%q\n' yes
    printf 'offsite_archive_size=%q\n' 60389963
    printf 'password_readable=%q\n' yes
    printf 'snapshot_id=%q\n' df505d4a1234
    printf 'snapshot_epoch=%q\n' "$AFTER"
    printf 'node_key=%q\n' 1
    printf 'garage_files=%q\n' 1001
    printf 'offsite_snapshot=%q\n' present
    printf 'cercle_dir=%q\n' /srv/le-cercle-backups
    printf 'cercle_cron=%q\n' '15 4'
    printf 'cercle_daily=%q\n' yes
    printf 'cercle_expected=%q\n' "$DUE"
    printf 'cercle_archive=%q\n' cercle-backup-20261203-041501.tar.gz
    printf 'cercle_archive_epoch=%q\n' "$AFTER"
    printf 'cercle_archive_size=%q\n' 16690144
    printf 'cercle_members=%q\n' 'MANIFEST.txt le_cercle.db.gz'
    printf 'cercle_offsite_size=%q\n' 16690144
    printf 'rt_state=%q\n' ok
    printf 'rt_epoch=%q\n' "$AFTER"
    printf 'rt_archive=%q\n' canari-backup-20260930-033002.tar.gz
    printf 'rt_detail=%q\n' 'auth_db restored (users=2)'
    printf 'hv_state=%q\n' read
    printf 'hv_error=%q\n' ''
    printf 'hv_count=%q\n' 3
    printf 'hv_oldest=%q\n' $((NOW - 20 * 3600))
    printf 'hv_newest=%q\n' $((NOW - 3600))
  } >"$out"
  local kv
  for kv in "$@"; do
    local key="${kv%%=*}" val="${kv#*=}"
    grep -v "^${key}=" "$out" >"$out.new" && mv "$out.new" "$out"
    printf '%s=%q\n' "$key" "$val" >>"$out"
  done
  printf '%s' "$out"
}

verdict() { ( judge "$1" >/dev/null 2>&1 ); printf '%s' "$?"; }
text_of() { ( judge "$1" 2>&1 ) || true; }

# `expect NAME PATTERN OVERRIDES...` - the case must FAIL and its report must contain PATTERN.
expect() {
  local name="$1" pattern="$2" f
  shift 2
  f="$(facts_for "$@")"
  if [ "$(verdict "$f")" != "1" ]; then
    fail "$name - it PASSED"
    return
  fi
  case "$(text_of "$f")" in
    *"$pattern"*) pass "$name" ;;
    *) fail "$name - failed, but without naming '$pattern'" ;;
  esac
}

printf '\na healthy host passes, or nothing below means anything\n'
# ═════════════════════════════════════════════════════════════════════════════
if [ "$(verdict "$(facts_for)")" = "0" ]; then
  pass "an archive and a snapshot after their runs, whole, both offsite"
else
  fail "a healthy host was reported as a finding - every case below would be meaningless"
fi
if [ "$(verdict "$(facts_for 'authentik_expected=no' 'members=MANIFEST.txt media_meta.tar.gz postgres_auth_db.sql.gz')")" = "0" ]; then
  pass "an archive without Authentik passes when MICONNECT_PG_CONTAINER is set EMPTY, the one way to exclude it"
else
  fail "a deliberately excluded Authentik was reported missing"
fi
if [ "$(verdict "$(facts_for 'offsite_archive_size=60390500')")" = "0" ]; then
  pass "the encrypted offsite copy, a few bytes larger than the plain archive, is whole"
else
  fail "an encrypted offsite copy larger than the archive was reported as a finding"
fi
if [ "$(verdict "$(facts_for 'offsite_archive_size=1234')")" != "0" ]; then
  pass "an offsite copy smaller than the archive is a finding"
else
  fail "a cut offsite copy passed"
fi
if [ "$(verdict "$(facts_for 'offsite_archive_size=disabled' 'offsite_snapshot=disabled')")" = "0" ]; then
  pass "an empty BACKUP_SSH_HOST is a decision, not a finding"
else
  fail "a disabled offsite was reported as a failure"
fi

# THE ANNOTATIONS ARE PUBLIC: no `::error::` line may carry an absolute path, whatever the finding.
printf '\nno annotation carries a host path\n'
annotations() { text_of "$(facts_for "$@")" | grep '^::error::'; }
ANNOTATIONS="$(
  annotations 'archive=' 'cercle_archive='
  annotations "archive_epoch=$DAYS_AGO" "cercle_archive_epoch=$DAYS_AGO"
  annotations 'rt_state=failed' 'rt_detail=cannot write /srv/canari-backups/x: denied' 'hv_state=unreadable' \
    "hv_error=find: '/srv/mirror/dumps': Permission denied"
)"
if [ "$(printf '%s\n' "$ANNOTATIONS" | grep -c '^::error::')" -ge 6 ] &&
  ! grep -qE "(^|[ '\"(=:])/[A-Za-z0-9_.]" <<<"$ANNOTATIONS"; then
  pass "missing, stale, failed and unreadable findings name the backup, never a path"
else
  fail "an annotation carries a path (or none was raised): $ANNOTATIONS"
fi

printf '\nthe nightly restore test (restore-test.sh), as the report reads it\n'
# -----------------------------------------------------------------------------
expect "the newest archive FAILED its restore test" \
  "does not restore" "rt_state=failed" "rt_detail=table public.users carries 2 rows in the dump and 1 after the restore"
expect "a restore test that last passed over 36 h ago is not proof any more" \
  "over 36 h ago" "rt_epoch=$((NOW - 40 * 3600))"
expect "an unreadable restore-test result is a finding, not a silent pass" \
  "unreadable" "rt_state=unreadable"
if [ "$(verdict "$(facts_for 'rt_state=absent' 'rt_epoch=0' 'rt_archive=')")" = "0" ] &&
  [[ "$(text_of "$(facts_for 'rt_state=absent' 'rt_epoch=0' 'rt_archive=')")" == *"restore test has never run"* ]]; then
  pass "a restore test that never ran is a NOTICE (not red on a host whose job has not run it yet), and says so"
else
  fail "an absent restore test was a finding, or passed silently"
fi

printf '\nthe nights of 2026-09-26 to 2026-09-30, shape by shape\n'
# ═════════════════════════════════════════════════════════════════════════════
expect "no archive since the scheduled run (09-26: backup.sh died before its tar)" \
  "no archive since the run due" "archive=canari-backup-20260925-033002.tar.gz" "archive_epoch=$DAYS_AGO"
expect "a snapshot of empty volumes (09-24, 09-25: the wrong compose project)" \
  "backed up empty volumes" "garage_files=0"
expect "a snapshot without node_key (every snapshot until 2026-09-30)" \
  "different node" "node_key=0"
expect "a snapshot never mirrored (09-26: the run died before its offsite step)" \
  "not in the offsite mirror" "offsite_snapshot=absent"
expect "no media snapshot since the scheduled run" \
  "no media snapshot since the run due" "snapshot_epoch=$DAYS_AGO"

printf '\nthe absences no exit code reports\n'
# ═════════════════════════════════════════════════════════════════════════════
expect "no crontab line for backup.sh" "nothing schedules infrastructure/backup/backup.sh" "backup_cron="
expect "no crontab line for backup-objects.sh" "the media blobs have no backup" "objects_cron="
expect "a schedule that is not daily is not judged as one" "not daily" "backup_daily=no"
expect "no archive at all" "no canari-backup-*.tar.gz at all" "archive="
expect "an unreadable restic password is the report being blind, not a pass" \
  "cannot see the media backup" "password_readable=no"

printf '\nan archive a restore would find partial\n'
# ═════════════════════════════════════════════════════════════════════════════
expect "no Authentik dump while one is expected" "has no authentik_db.sql.gz" \
  "members=MANIFEST.txt postgres_auth_db.sql.gz"
expect "no Canari database dump" "has no postgres_auth_db.sql.gz" \
  "members=MANIFEST.txt authentik_db.sql.gz media_meta.tar.gz"
expect "a dump without pg_dump's closing line" "the dump was cut" "incomplete=authentik_db.sql.gz"
if [ "$(verdict "$(facts_for 'members=MANIFEST.txt authentik_db.sql.gz postgres_auth_db.sql.gz')")" = "0" ]; then
  pass "a NEW archive (no media_meta.tar.gz member) is whole: the legacy member is no longer wanted"
else
  fail "an archive without media_meta.tar.gz was reported as a finding"
fi
expect "an offsite copy of a different size" "one disk holds the only whole copy" "offsite_archive_size=1234"
expect "an offsite copy absent" "one disk holds the only whole copy" "offsite_archive_size=absent"
expect "an offsite host unreachable" "cannot be reached" "offsite_archive_size=unreachable"

printf '\nLe Cercle, on the same crontab (2026-10-30 to 2026-12-03: 36 nights with no offsite copy)\n'
# ═════════════════════════════════════════════════════════════════════════════
expect "an offsite host inherited without an offsite path (the 36 nights)" \
  "no BACKUP_SSH_PATH" "cercle_offsite_size=no-path"
expect "Le Cercle's archive absent offsite" "Le Cercle's only whole copy" "cercle_offsite_size=absent"
expect "Le Cercle's offsite host unreachable" "cannot be reached" "cercle_offsite_size=unreachable"
expect "no Le Cercle archive since its run" "no Le Cercle archive since the run due" \
  "cercle_archive=cercle-backup-20261128-041501.tar.gz" "cercle_archive_epoch=$DAYS_AGO"
expect "no crontab line for Le Cercle's backup.sh" "nothing schedules Le Cercle's backup.sh" "cercle_cron="
expect "no Le Cercle archive at all" "no cercle-backup-*.tar.gz at all" "cercle_archive="
expect "a Le Cercle archive without its database" "has no le_cercle.db.gz" "cercle_members=MANIFEST.txt"
if [ "$(verdict "$(facts_for 'cercle_offsite_size=disabled')")" = "0" ]; then
  pass "an empty BACKUP_SSH_HOST on Le Cercle's line is a decision, not a finding"
else
  fail "Le Cercle's disabled offsite was reported as a failure"
fi

printf '\nfindings accumulate, so one run names everything wrong\n'
# ═════════════════════════════════════════════════════════════════════════════
out="$(text_of "$(facts_for "archive_epoch=$DAYS_AGO" 'node_key=0' 'offsite_snapshot=absent')")"
n=0
case "$out" in *"no archive since"*) n=$((n + 1)) ;; esac
case "$out" in *"different node"*) n=$((n + 1)) ;; esac
case "$out" in *"offsite mirror"*) n=$((n + 1)) ;; esac
if [ "$n" -eq 3 ]; then
  pass "the 09-26 night reports all three of its faults in one run"
else
  fail "only $n of 3 findings were reported"
fi

printf '\nwhen "last night" is comes from the crontab\n'
# ═════════════════════════════════════════════════════════════════════════════
TAB='BACKUP_DIR=/srv/canari-backups
# 30 2 * * * cd /old && ./infrastructure/backup/backup.sh
30 3 * * * cd /srv/canari && ./infrastructure/backup/backup.sh >> /srv/canari-backups/backup.log 2>&1
0 4 * * * cd /srv/canari && ./infrastructure/backup/backup-objects.sh >> x 2>&1
15 4 * * * BACKUP_DIR=/srv/le-cercle-backups /srv/le-cercle-backups/backup.sh >> y 2>&1'
if [ "$(cron_of "$TAB" infrastructure/backup/backup.sh)" = "30 3 yes /srv/canari" ]; then
  pass "the active backup.sh line is read, the commented one and the Cercle's backup.sh are not"
else
  fail "cron_of read '$(cron_of "$TAB" infrastructure/backup/backup.sh)'"
fi
if [ "$(cron_of "$TAB" infrastructure/backup/backup-objects.sh)" = "0 4 yes /srv/canari" ]; then
  pass "backup-objects.sh is read as its own line"
else
  fail "cron_of read '$(cron_of "$TAB" infrastructure/backup/backup-objects.sh)' for backup-objects.sh"
fi
if [ "$(cron_of '30 3 * * 1 cd /srv/canari && ./infrastructure/backup/backup.sh' infrastructure/backup/backup.sh)" = "30 3 no /srv/canari" ]; then
  pass "a weekly line is read as not daily"
else
  fail "a weekly line was read as daily"
fi

CERCLE=le-cercle-backups/backup.sh
if [ "$(cron_of "$TAB" "$CERCLE")" = "15 4 yes " ]; then
  pass "Le Cercle's line is read as its own"
else
  fail "cron_of read '$(cron_of "$TAB" "$CERCLE")' for Le Cercle"
fi
# The shape of 2026-10-30 to 2026-12-03: a crontab-wide host meant for Canari, no path on the line.
HOSTTAB="BACKUP_SSH_HOST=backup@offsite
$TAB"
if [ "$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_SSH_HOST)" = "backup@offsite" ] &&
  [ "$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_SSH_PATH)" = "<unset>" ] &&
  [ "$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_DIR)" = "/srv/le-cercle-backups" ]; then
  pass "the line inherits the crontab-wide host, and its own BACKUP_DIR wins over the crontab's"
else
  fail "cron_var read host '$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_SSH_HOST)', path '$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_SSH_PATH)', dir '$(cron_var "$HOSTTAB" "$CERCLE" BACKUP_DIR)'"
fi
FIXED="${HOSTTAB/BACKUP_DIR=\/srv\/le-cercle-backups /BACKUP_DIR=/srv/le-cercle-backups BACKUP_SSH_PATH=/srv/x/le-cercle }"
if [ "$(cron_var "$FIXED" "$CERCLE" BACKUP_SSH_PATH)" = "/srv/x/le-cercle" ] &&
  [ "$(cron_var "$TAB" "$CERCLE" BACKUP_SSH_HOST)" = "<unset>" ]; then
  pass "a per-line BACKUP_SSH_PATH is read, and a host no line or crontab sets is unset"
else
  fail "cron_var read path '$(cron_var "$FIXED" "$CERCLE" BACKUP_SSH_PATH)'"
fi
# A quoted EMPTY host disables the mirror: read as the two characters `""`, it raised a false
# "no BACKUP_SSH_PATH" finding (review of #4404).
for form in 'BACKUP_SSH_HOST=""' "BACKUP_SSH_HOST=''"; do
  if [ -z "$(cron_var "$form
$TAB" "$CERCLE" BACKUP_SSH_HOST)" ]; then
    pass "a crontab-wide $form is read as empty"
  else
    fail "$form was read as '$(cron_var "$form
$TAB" "$CERCLE" BACKUP_SSH_HOST)'"
  fi
done
QTAB='15 4 * * * BACKUP_SSH_HOST="" BACKUP_SSH_PATH='"'"'/srv/q/le-cercle'"'"' /srv/le-cercle-backups/backup.sh'
if [ -z "$(cron_var "$QTAB" "$CERCLE" BACKUP_SSH_HOST)" ] &&
  [ "$(cron_var "$QTAB" "$CERCLE" BACKUP_SSH_PATH)" = "/srv/q/le-cercle" ]; then
  pass "quoted values on the line itself are unquoted"
else
  fail "cron_var read host '$(cron_var "$QTAB" "$CERCLE" BACKUP_SSH_HOST)', path '$(cron_var "$QTAB" "$CERCLE" BACKUP_SSH_PATH)'"
fi
# The prefix as cron's shell reads it: through `cd DIR &&` and `env`, and under an indented global.
CDTAB='  BACKUP_SSH_HOST=backup@offsite
15 4 * * * cd /srv/le-cercle && BACKUP_SSH_PATH=/srv/cd/le-cercle /srv/le-cercle-backups/backup.sh
15 5 * * * env BACKUP_DIR=/srv/env-dir /srv/other/le-cercle-backups/backup.sh'
if [ "$(cron_var "$CDTAB" "$CERCLE" BACKUP_SSH_PATH)" = "/srv/cd/le-cercle" ] &&
  [ "$(cron_var "$CDTAB" "$CERCLE" BACKUP_SSH_HOST)" = "backup@offsite" ] &&
  [ "$(cron_var "$CDTAB" other/le-cercle-backups/backup.sh BACKUP_DIR)" = "/srv/env-dir" ]; then
  pass "a prefix after 'cd DIR &&' or 'env', and an indented crontab-wide host, are read"
else
  fail "cron_var read path '$(cron_var "$CDTAB" "$CERCLE" BACKUP_SSH_PATH)', host '$(cron_var "$CDTAB" "$CERCLE" BACKUP_SSH_HOST)', env dir '$(cron_var "$CDTAB" other/le-cercle-backups/backup.sh BACKUP_DIR)'"
fi
noon="$(date -d 'today 12:00' +%s)"
if [ "$(last_fire 30 3 "$noon")" = "$(date -d 'today 03:30' +%s)" ] &&
  [ "$(last_fire 30 13 "$noon")" = "$(date -d 'yesterday 13:30' +%s)" ]; then
  pass "the last run due is today's when its hour has passed, yesterday's when it has not"
else
  fail "last_fire picked the wrong day"
fi

printf '\nthe hypervisor dump mirror\n'
# ═════════════════════════════════════════════════════════════════════════════
expect "an empty mirror directory is a finding" "empty or missing" "hv_count=0" "hv_oldest=0" "hv_newest=0"
expect "a dump older than 30 h is a finding" "older than 30 h" "hv_oldest=$((NOW - 31 * 3600))"
expect "an unreachable offsite host is a finding" "cannot be read" "hv_state=unreachable"
SKIPPED="$(facts_for hv_state=skipped hv_count=0 hv_oldest=0)"
if [ "$(verdict "$SKIPPED")" = "0" ] && [[ "$(text_of "$SKIPPED")" == *"NOTICE: HYPERVISOR_MIRROR_DIR is empty"* ]]; then
  pass "an unset mirror directory skips the check and says so"
else
  fail "a skipped mirror check was silent or red"
fi
expect "a set directory with no offsite host is its own finding" "BACKUP_SSH_HOST is empty" "hv_state=no-host"
expect "a relative directory is refused" "not an absolute path" "hv_state=bad-dir"
expect "a find that failed is reported as unreadable, with its message" "unreadable on the offsite host: find: cannot open" \
  "hv_state=unreadable" "hv_error=find: cannot open"
# The window is 30 h EXACTLY: a file of 30 h passes, one second more fails.
if [ "$(verdict "$(facts_for "hv_oldest=$((NOW - 30 * 3600))")")" = "0" ]; then
  pass "a dump of exactly 30 h is still inside the window"
else
  fail "a dump of exactly 30 h was reported stale"
fi
expect "a dump one second past 30 h is stale" "older than 30 h" "hv_oldest=$((NOW - 30 * 3600 - 1))"

printf '\nthe mirror gather itself, against a fake ssh\n'
# A fake `ssh` first on PATH answers with a canned file and exit status, so `remote` and the
# parsing in hypervisor_mirror_facts run for real.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/ssh" <<'FAKE'
#!/bin/sh
cat "$FAKE_SSH_OUT"
exit "${FAKE_SSH_RC:-0}"
FAKE
chmod +x "$TMP/bin/ssh"
# `gathered OUTPUT RC DIR HOST` runs the real function and prints its facts.
gathered() {
  printf '%b' "$1" >"$TMP/ssh.out"
  ( PATH="$TMP/bin:$PATH" FAKE_SSH_OUT="$TMP/ssh.out" FAKE_SSH_RC="$2" HYPERVISOR_MIRROR_DIR="$3" BACKUP_SSH_HOST="$4" hypervisor_mirror_facts )
}
state_is() { if [ "$(fact "$G" hv_state)" = "$1" ]; then pass "$2"; else fail "$2 - got: $G"; fi; }
fact() { printf '%s\n' "$1" | grep "^$2=" | cut -d= -f2-; }
G="$(gathered '1765000000.1234567890 /m/a.zst\n1765086400.5 /m/b.zst\nrc=0\n' 0 /m u@h)"
if [ "$(fact "$G" hv_state)" = read ] && [ "$(fact "$G" hv_count)" = 2 ] &&
  [ "$(fact "$G" hv_oldest)" = 1765000000 ] && [ "$(fact "$G" hv_newest)" = 1765086400 ]; then
  pass "find's fractional %T@ times are cut to whole seconds, oldest and newest picked"
else
  fail "fractional parsing: $G"
fi
G="$(gathered 'rc=0\n' 0 /m u@h)"
if [ "$(fact "$G" hv_state)" = read ] && [ "$(fact "$G" hv_count)" = 0 ]; then
  pass "an empty listing is read, with zero files"
else
  fail "empty listing: $G"
fi
G="$(gathered "find: '/m': No such file or directory\nrc=1\n" 0 /m u@h)"
if [ "$(fact "$G" hv_state)" = unreadable ] && [[ "$(fact "$G" hv_error)" == *No*such*file* ]]; then
  pass "a find failure is unreadable and carries find's own message"
else
  fail "find failure: $G"
fi
G="$(gathered '' 255 /m u@h)"
state_is unreachable "an ssh failure is unreachable"
G="$(gathered 'rc=0\n' 0 /m '')"
state_is no-host "a set directory with an empty host is no-host"
G="$(gathered 'rc=0\n' 0 '' u@h)"
state_is skipped "an empty directory is skipped even with a host"
G="$(gathered 'rc=0\n' 0 rel/dir u@h)"
state_is bad-dir "a relative directory is refused before any ssh"


printf '\nLe Cercle offsite copy, plain or encrypted (!59), and the Le Cercle and Sky restore tests\n'
# -----------------------------------------------------------------------------
# before !59: the plain name at the plain size is whole (the healthy facts above); after: a .gpg name.
if [ "$(verdict "$(facts_for 'cercle_offsite_size=absent' 'cercle_offsite_gpg_size=16690900')")" = "0" ]; then
  pass "an encrypted Le Cercle copy (non-zero, other size) is whole though the plain name is absent"
else
  fail "an encrypted Le Cercle copy was reported as a finding"
fi
expect "an encrypted Le Cercle copy of the plain size was never encrypted" "empty or not encrypted" \
  'cercle_offsite_size=absent' 'cercle_offsite_gpg_size=16690144'
expect "an empty encrypted Le Cercle copy is no copy" "empty or not encrypted" \
  'cercle_offsite_size=absent' 'cercle_offsite_gpg_size=0'
expect "neither Le Cercle name offsite" "Le Cercle's only whole copy" \
  'cercle_offsite_size=absent' 'cercle_offsite_gpg_size=absent'
expect "a Le Cercle plain copy of another size and no .gpg lookup" "not looked up" 'cercle_offsite_size=1234'
expect "Le Cercle restore test failed" "does not restore" 'cercle_rt_state=failed' \
  'cercle_rt_archive=cercle-backup-20261203-041501.tar.gz' 'cercle_rt_detail=db empty after restore'
expect "Le Cercle restore test stale" "over 36 h ago" 'cercle_rt_state=ok' "cercle_rt_epoch=$((NOW - 40 * 3600))"
expect "Le Cercle restore test unreadable" "unreadable" 'cercle_rt_state=unreadable'
expect "Sky restore test failed" "does not restore" 'sky_configured=yes' 'sky_rt_state=failed' 'sky_rt_detail=people count differs'
expect "Sky restore test stale" "over 36 h ago" 'sky_configured=yes' 'sky_rt_state=ok' "sky_rt_epoch=$((NOW - 40 * 3600))"
expect "Sky restore test unreadable" "unreadable" 'sky_configured=yes' 'sky_rt_state=unreadable'
if [ "$(verdict "$(facts_for 'sky_configured=yes' 'sky_rt_state=ok' "sky_rt_epoch=$AFTER" 'cercle_rt_state=ok' "cercle_rt_epoch=$AFTER")")" = "0" ]; then
  pass "fresh Le Cercle and Sky restore tests pass"
else
  fail "fresh Le Cercle and Sky restore tests were a finding"
fi
out="$(text_of "$(facts_for 'sky_configured=yes' 'sky_rt_state=absent')")"
case "$out" in
  *"Sky's nightly restore test has never run"*"Le Cercle's nightly restore test has never run"* | *"Le Cercle's nightly restore test has never run"*"Sky's nightly restore test has never run"*) pass "a never-run Le Cercle or Sky restore test is a NOTICE" ;;
  *) fail "never-run notices missing: $out" ;;
esac
if [ "$(verdict "$(facts_for 'sky_configured=yes' 'sky_rt_state=absent')")" = "0" ]; then
  pass "a never-run Sky restore test is not red"
else
  fail "a never-run Sky restore test was a finding"
fi

expect "a restore test dated in the future proves nothing" "in the future" 'cercle_rt_state=ok' "cercle_rt_epoch=$((NOW + 3600))"
expect "a relative SKY_BACKUP_DIR is a finding" "not an absolute path" 'sky_configured=relative'
case "$(text_of "$(facts_for 'sky_configured=no')")" in
  *"add a SKY_BACKUP_DIR=<Sky's backup directory> line to this account's crontab"*) pass "the unset SKY_BACKUP_DIR notice says what to do" ;;
  *) fail "the unset notice is not an action" ;;
esac

# verdict_facts, on real files
VF="$TMP/vf"
mkdir -p "$VF"
printf 'epoch=1765000000\narchive=sky-backup-1.tar.gz\nstatus=ok\ndetail=fine\n' >"$VF/ok"
printf 'epoch=17x\nstatus=failed\ndetail=boom\n' >"$VF/bad"
printf 'epoch=1\nstatus=weird\n' >"$VF/odd"
vf() {
  # shellcheck disable=SC1090,SC2154  # p_* are assigned by the sourced facts
  ( . <(verdict_facts p "$1"); printf '%s|%s|%s|%s' "$p_state" "$p_epoch" "$p_archive" "$p_detail" )
}
vf_is() { # NAME FILE EXPECTED
  if [ "$(vf "$2")" = "$3" ]; then pass "$1"; else fail "$1: $(vf "$2")"; fi
}
vf_is "verdict_facts reads an ok verdict" "$VF/ok" "ok|1765000000|sky-backup-1.tar.gz|fine"
vf_is "verdict_facts zeroes a non-numeric epoch" "$VF/bad" "failed|0||boom"
vf_is "verdict_facts calls an unknown status unreadable" "$VF/odd" "unreadable|1||"
vf_is "verdict_facts calls a missing file absent" "$VF/none" "absent|0||"
printf 'status=ok\nstatus=failed\nepoch=5\nepoch=6\ndetail=a\n::error::injected\ndetail=b\n' >"$VF/dup"
vf_is "verdict_facts takes the first line of a key only, and no other line" "$VF/dup" "ok|5||a"

# the Le Cercle offsite lookup of gather, against a fake ssh that logs its command lines
cat >"$TMP/bin/ssh" <<'FAKE'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_SSH_LOG"
case "$*" in
  *.gpg*) printf '%s\n' "${FAKE_GPG_ANSWER:-absent}" ;;
  *) cat "$FAKE_SSH_OUT" ;;
esac
exit "${FAKE_SSH_RC:-0}"
FAKE
chmod +x "$TMP/bin/ssh"
cor() { # PLAIN_ANSWER RC GPG_ANSWER -> "PLAIN GPG"
  : >"$TMP/ssh.log"
  printf '%s\n' "$1" >"$TMP/ssh.out"
  ( PATH="$TMP/bin:$PATH" FAKE_SSH_OUT="$TMP/ssh.out" FAKE_SSH_RC="$2" FAKE_GPG_ANSWER="$3" FAKE_SSH_LOG="$TMP/ssh.log" \
    cercle_offsite_read u@h /off cercle-backup-1.tar.gz 100 )
}
cor_out="$(cor 100 0 999)"
if [ "$cor_out" = "100 " ] && ! grep -q '\.gpg' "$TMP/ssh.log"; then
  pass "a whole plain copy asks nothing about the .gpg name"
else fail "plain whole: $cor_out $(cat "$TMP/ssh.log")"; fi
cor_out="$(cor absent 0 321)"
if [ "$cor_out" = "absent 321" ] && grep -q 'stat -c %s /off/cercle-backup-1.tar.gz.gpg' "$TMP/ssh.log"; then
  pass "an absent plain copy stats the .gpg name"
else fail "gpg lookup: $cor_out $(cat "$TMP/ssh.log")"; fi
cor_out="$(cor 7 0 321)"
if [ "$cor_out" = "7 321" ]; then pass "a plain copy of another size also stats the .gpg name"; else fail "other size: $cor_out"; fi
cor_out="$(cor unreachable 255 321)"
if [ "$cor_out" = "unreachable " ] && [ "$(grep -c . "$TMP/ssh.log")" = 1 ]; then
  pass "an unreachable host skips the .gpg lookup (one ssh call only)"
else fail "unreachable: '$cor_out' $(cat "$TMP/ssh.log")"; fi

printf '\nSky, whose places are values: its newest archive and its encrypted offsite copy\n'
# -----------------------------------------------------------------------------
SKY_OK=(sky_dir_state=read sky_archive=sky-backup-20261203-044501.tar.gz "sky_archive_epoch=$((NOW - 24 * 3600))"
  sky_archive_size=1000 'sky_members=MANIFEST.txt sky.db.gz' sky_offsite_size=1200)
if [ "$(verdict "$(facts_for "${SKY_OK[@]}")")" = "0" ]; then
  pass "a Sky archive a day old, whole, with a larger .gpg offsite, is healthy"
else
  fail "a healthy Sky backup was a finding: $(text_of "$(facts_for "${SKY_OK[@]}")")"
fi
expect "Sky's missed night (about 28 h at the report)" "no Sky archive in 26 h" "${SKY_OK[@]}" "sky_archive_epoch=$((NOW - 28 * 3600))"
expect "no Sky archive at all" "no sky-backup-*.tar.gz at all" "${SKY_OK[@]}" 'sky_archive='
expect "a Sky archive without its database" "has no sky.db.gz" "${SKY_OK[@]}" 'sky_members=MANIFEST.txt'
expect "a Sky offsite copy cut short" "Sky's only whole copy" "${SKY_OK[@]}" 'sky_offsite_size=999'
expect "a Sky offsite copy absent" "Sky's only whole copy" "${SKY_OK[@]}" 'sky_offsite_size=absent'
expect "a Sky offsite host unreachable" "cannot be reached" "${SKY_OK[@]}" 'sky_offsite_size=unreachable'
expect "a Sky offsite path with no host" "no offsite host" "${SKY_OK[@]}" 'sky_offsite_size=no-host'
expect "a Sky directory this account cannot read" "missing or unreadable" 'sky_configured=yes' 'sky_dir_state=unreadable'
UNCHECKED="$(facts_for "${SKY_OK[@]}" sky_offsite_size=unchecked)"
if [ "$(verdict "$UNCHECKED")" = "0" ] && [[ "$(text_of "$UNCHECKED")" == *"Sky's offsite copy is NOT checked"* ]]; then
  pass "an unset Sky offsite path is a NOTICE, never silent and never red"
else
  fail "an unset Sky offsite path was silent or red"
fi

# The gather half, on a real directory and the logging fake ssh above.
SKYD="$TMP/sky"
mkdir -p "$SKYD/stage"
printf 'x' >"$SKYD/stage/sky.db.gz"
tar czf "$SKYD/sky-backup-20260101-044500.tar.gz" -C "$SKYD/stage" .
tar czf "$SKYD/sky-backup-20260102-044500.tar.gz" -C "$SKYD/stage" .
sky_gather() { # DIR PATH HOST SSH_ANSWER -> the facts
  : >"$TMP/ssh.log"
  printf '%s\n' "$4" >"$TMP/ssh.out"
  # shellcheck disable=SC2030,SC2031 # the fakes are scoped to this subshell on purpose
  ( export PATH="$TMP/bin:$PATH" FAKE_SSH_OUT="$TMP/ssh.out" FAKE_SSH_RC=0 FAKE_GPG_ANSWER="$4" FAKE_SSH_LOG="$TMP/ssh.log"
    SKY_BACKUP_DIR="$1" SKY_BACKUP_SSH_PATH="$2" SKY_BACKUP_SSH_HOST='' BACKUP_SSH_HOST="$3" sky_archive_facts )
}
G="$(sky_gather "$SKYD" /off/sky u@h 4321)"
if [ "$(fact "$G" sky_dir_state)" = read ] && [ "$(fact "$G" sky_archive)" = sky-backup-20260102-044500.tar.gz ] &&
  [ "$(fact "$G" sky_archive_epoch)" = "$(date -d '20260102 04:45:00' +%s)" ] &&
  [ "$(fact "$G" sky_offsite_size)" = 4321 ] && [[ "$(fact "$G" sky_members)" == *sky.db.gz* ]] &&
  grep -q 'u@h stat -c %s /off/sky/sky-backup-20260102-044500.tar.gz.gpg' "$TMP/ssh.log"; then
  pass "the newest Sky archive is read, timed by its name, and its .gpg name statted on BACKUP_SSH_HOST"
else
  fail "sky gather: $G $(cat "$TMP/ssh.log")"
fi
G="$(sky_gather "$SKYD" '' u@h 1)"
if [ "$(fact "$G" sky_offsite_size)" = unchecked ] && [ ! -s "$TMP/ssh.log" ]; then
  pass "no Sky offsite path: unchecked, and no ssh at all"
else
  fail "sky gather without a path: $G"
fi
G="$(sky_gather "$SKYD" /off/sky '' 1)"
if [ "$(fact "$G" sky_offsite_size)" = no-host ]; then pass "a path with no host anywhere is no-host"; else fail "no-host: $G"; fi
for case_ in "|skipped" "rel/dir|relative" "$TMP/nowhere|unreadable"; do
  G="$(sky_gather "${case_%|*}" /off/sky u@h 1)"
  if [ "$(fact "$G" sky_dir_state)" = "${case_#*|}" ]; then
    pass "a SKY_BACKUP_DIR of '${case_%|*}' is ${case_#*|}"
  else
    fail "SKY_BACKUP_DIR '${case_%|*}': $G"
  fi
done

printf '\nthe crontab, read as cron reads it, and gather wired end to end\n'
# -----------------------------------------------------------------------------
ENVTAB='SKY_BACKUP_DIR="/srv/q"
  SKY_BACKUP_SSH_PATH = '"'"'/srv/off sky'"'"'  
NAME = /x
EMPTY=""
BOTH="'"'"'y'"'"'"
# C=1
15 4 * * * D=1 /srv/x.sh'
want='SKY_BACKUP_DIR=/srv/q
SKY_BACKUP_SSH_PATH=/srv/off sky
NAME=/x
EMPTY=
BOTH='"'"'y'"'"
if [ "$(cron_env "$ENVTAB")" = "$want" ]; then
  pass "crontab-wide lines: one pair of quotes stripped, blanks around = allowed, schedules ignored"
else
  fail "cron_env read: $(cron_env "$ENVTAB")"
fi
if [ "$(cron_var 'BACKUP_SSH_HOST = "u@h"
15 4 * * * /srv/le-cercle-backups/backup.sh' le-cercle-backups/backup.sh BACKUP_SSH_HOST)" = "u@h" ]; then
  pass "cron_var reads a spaced crontab-wide line too"
else
  fail "cron_var missed a spaced crontab-wide line"
fi

# `gather` itself, against a fake crontab: nothing else calls it, so a dropped call would pass.
cat >"$TMP/bin/crontab" <<'FAKE'
#!/bin/sh
cat "$FAKE_CRONTAB"
FAKE
printf '#!/bin/sh\nexit 1\n' >"$TMP/bin/docker"
chmod +x "$TMP/bin/crontab" "$TMP/bin/docker"
mkdir -p "$TMP/canari"
cat >"$TMP/crontab" <<TAB
BACKUP_DIR=$TMP/canari
BACKUP_SSH_HOST=
RESTIC_PASSWORD_FILE=$TMP/no-password
SKY_BACKUP_DIR = "$SKYD"
SKY_BACKUP_SSH_PATH='/off/sky'
SKY_BACKUP_SSH_HOST="u@h"
TAB
: >"$TMP/ssh.log"
printf '4321\n' >"$TMP/ssh.out"
# shellcheck disable=SC2030,SC2031 # the fakes are scoped to this subshell on purpose
(
  unset SKY_BACKUP_DIR SKY_BACKUP_SSH_PATH SKY_BACKUP_SSH_HOST HYPERVISOR_MIRROR_DIR
  export PATH="$TMP/bin:$PATH" FAKE_CRONTAB="$TMP/crontab" FAKE_SSH_OUT="$TMP/ssh.out" FAKE_SSH_RC=0
  export FAKE_GPG_ANSWER=4321 FAKE_SSH_LOG="$TMP/ssh.log"
  gather "$TMP/gathered"
)
G="$(cat "$TMP/gathered")"
if [ "$(fact "$G" sky_configured)" = yes ] && [ "$(fact "$G" sky_dir_state)" = read ] &&
  [ "$(fact "$G" sky_archive)" = sky-backup-20260102-044500.tar.gz ] && [ "$(fact "$G" sky_offsite_size)" = 4321 ] &&
  grep -q 'u@h stat -c %s /off/sky/sky-backup-20260102-044500.tar.gz.gpg' "$TMP/ssh.log"; then
  pass "gather exports the quoted, spaced SKY_* crontab lines and reads Sky's archive and offsite copy"
else
  fail "gather did not carry Sky: $(grep '^sky' "$TMP/gathered") / $(cat "$TMP/ssh.log")"
fi
case "$(text_of "$TMP/gathered")" in
  *"sky         : sky-backup-20260102-044500.tar.gz"*"no Sky archive in 26 h"*) pass "the gathered Sky facts are judged" ;;
  *) fail "the gathered facts did not judge Sky's archive" ;;
esac

# A verdict that is there and cannot be read is not a test that never ran. A directory at the path is
# the shape every OS can make; the permission one is added where the account cannot read past it.
mkdir -p "$VF/dir.result"
vf_is "verdict_facts calls a result path it cannot read unreadable" "$VF/dir.result" "unreadable|0||"
printf 'status=ok\n' >"$VF/locked"
chmod 000 "$VF/locked"
if [ ! -r "$VF/locked" ]; then
  vf_is "verdict_facts calls a file without read permission unreadable" "$VF/locked" "unreadable|0||"
fi

printf '\n'
if [ "$FAIL" -ne 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
