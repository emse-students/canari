#!/bin/bash
# shellcheck source-path=SCRIPTDIR
# =================================================================================================
# WHETHER LAST NIGHT'S BACKUPS EXIST, ARE WHOLE, AND ARE OFFSITE - read from the artefacts, never
# from the scripts' exit codes.
#
# WHY IT EXISTS. Five nights in a row (2026-09-26 to 2026-09-30) `backup.sh` wrote NO archive, the
# Canari database included, and the same five nights `backup-objects.sh` stopped before its offsite
# mirror; its snapshots of 09-24 and 09-25 were EMPTY, and no snapshot had ever held Garage's
# `node_key`. Nothing reported any of it - a session found it by hand
# (docs/wiki/infrastructure/backup.md). Both scripts were loud; a loud script that nobody reads is
# a correct mechanism with no report.
#
# WHY THE ARTEFACTS AND NOT AN EXIT CODE. A cron line that vanished, a crontab that never fires and
# a script that dies before its last step all produce the same thing - no archive - and only the
# first two produce no exit code at all. So this asks the questions a restore would ask:
#
#   | reading                                          | what it means                            |
#   | ------------------------------------------------ | ---------------------------------------- |
#   | no crontab line for the script                   | nothing schedules it                     |
#   | newest archive older than the last scheduled run | the run failed, or never happened        |
#   | a member missing, or a dump without its trailer  | an archive a restore would find partial  |
#   | offsite copy absent or smaller                 | one disk holds the only copy             |
#   | newest snapshot older than the last run          | the media run failed, or never happened  |
#   | a snapshot with no garage_data file              | it backed up the wrong volumes (09-24)   |
#   | a snapshot without node_key                      | Garage would restore as another node     |
#   | the snapshot absent from the offsite mirror      | the run died before its step 5 (09-26)   |
#   | Le Cercle: no line, no archive since its run     | the sibling SQLite backup stopped        |
#   | Le Cercle: offsite host but no offsite path      | 10-30 to 12-03: its copy failed nightly  |
#   | Le Cercle: offsite copy absent or another size   | one disk holds its only copy             |
#   | hypervisor mirror empty, or a file over 30 h old | the hypervisor's dumps stopped arriving  |
#   | restore test failed, or last ran over 36 h ago   | the newest archive does not restore      |
#   | restore test never ran                           | a NOTICE: nothing proves a restore works |
#   | Le Cercle's or Sky's restore test, same rows     | the same four readings, per service      |
#   | Sky: no archive in 26 h, or no sky.db.gz         | its nightly backup stopped, or is empty  |
#   | Sky: offsite copy absent or smaller              | one disk holds its only copy             |
#
# LE CERCLE SHARES THIS CRONTAB (its 04:15 line runs its own deployed `backup.sh`), so it shares
# this report: its offsite copy failed 36 nights in a row (2026-10-30 to 2026-12-03) because its line
# inherited the crontab-wide BACKUP_SSH_HOST without a BACKUP_SSH_PATH, and nothing read its log.
# Its variables are read as cron hands them to THAT line - the crontab-wide ones, then the line's own
# `VAR=value` prefix - never from Canari's backup-config.sh or .env, which its script never sees.
#
# LE CERCLE'S OFFSITE COPY IS ENCRYPTED SINCE ITS !59 (cercle-backup-<stamp>.tar.gz.gpg): the check
# accepts the plain name at the plain size (before !59 lands) OR a `.gpg` name of a non-zero size
# other than the plain one (after), so the report is right on both sides of the deploy.
# SKY'S ARCHIVE, ITS OFFSITE COPY AND ITS RESTORE TEST (`sky-restore-test.result`, Sky #241). Sky's
# script is not one this report can be sure of finding by name, so its places are values: crontab-wide
# `VAR=value` lines of this account, which `gather` exports like BACKUP_SSH_HOST (host facts stay on
# the host, never in this public repository or its logs):
#   SKY_BACKUP_DIR       the local archives; unset, all of Sky is skipped with a NOTICE
#   SKY_BACKUP_SSH_PATH  the offsite directory; unset, the offsite copy is skipped with a NOTICE
#   SKY_BACKUP_SSH_HOST  the offsite host; unset, BACKUP_SSH_HOST
# With no schedule to read, an archive is due when the newest is older than SKY_ARCHIVE_WINDOW_H: a
# healthy daily run is never over 24 h old, and a missed 04:45 one is about 28 h old at the report.
#
# WHEN "LAST NIGHT" IS, is read from the crontab that schedules the scripts, never written here: a
# schedule moved there cannot leave this report judging the old hour.
#
# SCOPE: the box it runs on, production, as the account that owns the backups (`gha-runner` runs
# both the jobs and the crontab there). Structure: `gather` reads the host and writes facts, `judge`
# reads facts and decides - `.github/scripts/tests/backup-report.test.sh` runs the judgement against
# fabricated hosts, because a report never seen to FAIL is the same defect one level up.
# =================================================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The oldest Sky's newest archive may be: a daily run plus two hours (see the header).
SKY_ARCHIVE_WINDOW_H=26

# -------------------------------------------------------------------------------------------------
# GATHER - reads the host, writes facts, judges nothing.
# -------------------------------------------------------------------------------------------------

# `newest_archive DIR PREFIX` prints the name of the newest `PREFIX-<stamp>.tar.gz` in DIR, if any.
newest_archive() {
  find "$1" -maxdepth 1 -name "$2-*.tar.gz" -type f -printf '%f\n' 2>/dev/null | sort | tail -1
}

# `stamp_epoch NAME PREFIX` prints when the run named by `PREFIX-YYYYMMDD-HHMMSS.tar.gz` started, 0
# when unreadable: the name is when the run started, the mtime is whatever last touched the file.
stamp_epoch() {
  local stamp="${1#"$2"-}"
  stamp="${stamp%.tar.gz}"
  date -d "${stamp:0:8} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2}" +%s 2>/dev/null || echo 0
}

# `members_of ARCHIVE` prints the archive's member names on one line.
members_of() {
  tar -tzf "$1" 2>/dev/null | sed 's|^\./||' | grep -v '^$' | sort | paste -sd' '
}

# `cron_of TAB SCRIPT` prints "MIN HOUR DAILY CHECKOUT" for the first active line running SCRIPT.
cron_of() {
  printf '%s\n' "$1" | awk -v s="$2" '
    /^[[:space:]]*#/ { next }
    index($0, s) {
      daily = ($3 == "*" && $4 == "*" && $5 == "*" && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/) ? "yes" : "no"
      dir = ""
      if (match($0, /cd [^ ]+ &&/)) dir = substr($0, RSTART + 3, RLENGTH - 6)
      print $1, $2, daily, dir
      exit
    }'
}

# `last_fire MIN HOUR NOW` prints the epoch of the most recent MIN:HOUR, local time, at or before NOW.
last_fire() {
  local hm t
  hm="$(printf '%02d:%02d' "$2" "$1")"
  t="$(date -d "today $hm" +%s)"
  [ "$t" -le "$3" ] || t="$(date -d "yesterday $hm" +%s)"
  printf '%s' "$t"
}

# `cron_env TAB` prints "NAME=VALUE" for each crontab-wide assignment, read as cron reads it: blanks
# allowed before the name and around `=`, and one pair of matching quotes around the value removed.
cron_env() {
  printf '%s\n' "$1" | awk -v q="'" '
    /^[[:space:]]*[A-Z_][A-Z0-9_]*[[:space:]]*=/ {
      eq = index($0, "=")
      name = substr($0, 1, eq - 1)
      val = substr($0, eq + 1)
      gsub(/[[:space:]]/, "", name)
      sub(/^[[:space:]]+/, "", val)
      sub(/[[:space:]]+$/, "", val)
      f = substr(val, 1, 1)
      if (length(val) >= 2 && (f == "\"" || f == q) && substr(val, length(val), 1) == f)
        val = substr(val, 2, length(val) - 2)
      print name "=" val
    }'
}

# `cron_var TAB SCRIPT VAR` prints the value cron hands VAR on the first active line running SCRIPT:
# the line's own prefix wins over a crontab-wide `VAR=value` (indented or not) written above it;
# prints `<unset>` when neither sets it. The prefix is read through any `cd DIR &&` and `env`
# words, as cron's shell would; one pair of surrounding quotes is stripped, so `VAR=""` is EMPTY,
# not the two characters `""`. A quoted value containing a space is NOT supported: awk splits it.
cron_var() {
  printf '%s\n' "$1" | awk -v s="$2" -v v="$3" -v q="'" '
    function unquote(x,   f) {
      f = substr(x, 1, 1)
      if (length(x) >= 2 && (f == "\"" || f == q) && substr(x, length(x), 1) == f)
        return substr(x, 2, length(x) - 2)
      return x
    }
    /^[[:space:]]*#/ { next }
    !found {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (match(line, "^" v "[[:space:]]*=[[:space:]]*")) {
        val = substr(line, RLENGTH + 1)
        sub(/[[:space:]]+$/, "", val)
        val = unquote(val); has = 1; next
      }
    }
    !found && index($0, s) && $1 !~ /=/ {
      for (i = 6; i <= NF; i++) {
        if ($i == "cd" && $(i + 2) == "&&") { i += 2; continue }
        if ($i == "env") continue
        if ($i !~ /^[A-Za-z_][A-Za-z0-9_]*=/) break
        if (index($i, v "=") == 1) { val = unquote(substr($i, length(v) + 2)); has = 1 }
      }
      found = 1
    }
    END { if (has) print val; else print "<unset>" }'
}

# `load_backup_env TAB` gives this shell the variables the backup line runs with: the crontab-wide
# ones applied as cron applies them, then the shared defaults, then the .env of the checkout that
# line `cd`s into - the order backup.sh itself reads them in. Shared with run-restore-test.sh.
load_backup_env() {
  local tab="$1" line dir=""
  while IFS= read -r line; do
    [ -n "$line" ] && export "${line?}"
  done <<<"$(cron_env "$tab")"
  # shellcheck source=backup-config.sh
  . "$SCRIPT_DIR/backup-config.sh"

  read -r _ _ _ dir <<<"$(cron_of "$tab" infrastructure/backup/backup.sh)"
  if [ -n "$dir" ] && [ -r "$dir/infrastructure/.env" ]; then
    set -a
    # shellcheck disable=SC1090,SC1091  # the production checkout's .env: secrets, never in the tree
    . "$dir/infrastructure/.env"
    set +a
  fi
}

# `verdict_facts PREFIX FILE` prints the facts of a restore-test verdict file (key=value: epoch,
# archive, status, detail): state is absent (no file), ok, failed or unreadable (any other status, or
# a file that is there and cannot be read: that is not a test that never ran).
# Shared by Canari's, Le Cercle's and Sky's, which write the same format.
verdict_facts() {
  local pre="$1" f="$2" st="absent" ep=0 ar="" de=""
  if [ -f "$f" ] && [ -r "$f" ]; then
    # ONLY THE FIRST line of each key, control characters dropped: a duplicated key or a planted
    # `::error::` line in a value cannot reach the report.
    st="$(sed -n '/^status=/{s///p;q}' "$f" | tr -d '\000-\037')"
    ep="$(sed -n '/^epoch=/{s///p;q}' "$f" | tr -d '\000-\037')"
    ar="$(sed -n '/^archive=/{s///p;q}' "$f" | tr -d '\000-\037')"
    de="$(sed -n '/^detail=/{s///p;q}' "$f" | tr -d '\000-\037')"
    case "$st" in ok | failed) : ;; *) st="unreadable" ;; esac
    case "$ep" in '' | *[!0-9]*) ep=0 ;; esac
  elif [ -e "$f" ] || { [ -d "${f%/*}" ] && [ ! -x "${f%/*}" ]; }; then
    st="unreadable"
  fi
  printf '%s_state=%q\n' "$pre" "$st"
  printf '%s_epoch=%q\n' "$pre" "$ep"
  printf '%s_archive=%q\n' "$pre" "$ar"
  printf '%s_detail=%q\n' "$pre" "$de"
}

# `cercle_offsite_read HOST PATH ARCHIVE SIZE` prints "PLAIN GPG": the offsite size of the plain name
# and of the encrypted one (Le Cercle !59). The `.gpg` name is only asked when the plain copy is not
# whole, and never on an unreachable host; GPG is then empty. A word (absent, unreachable) when no size.
cercle_offsite_read() {
  local host="$1" path="$2" archive="$3" size="$4" plain gpg=""
  plain="$(remote "stat -c %s $(printf '%q' "$path/$archive") 2>/dev/null || echo absent" "$host")"
  if [ "$plain" != "$size" ] && [ "$plain" != "unreachable" ]; then
    gpg="$(remote "stat -c %s $(printf '%q' "$path/$archive.gpg") 2>/dev/null || echo absent" "$host")"
  fi
  printf '%s %s\n' "$plain" "$gpg"
}

# `remote CMD [HOST]` runs CMD on the offsite host (BACKUP_SSH_HOST by default); prints
# `unreachable` when ssh itself fails.
remote() {
  local out rc
  out="$(ssh -o BatchMode=yes -o ConnectTimeout=10 "${2:-$BACKUP_SSH_HOST}" "$1" 2>/dev/null)"
  rc=$?
  if [ "$rc" -eq 255 ]; then printf 'unreachable'; else printf '%s' "$out"; fi
}

# `sky_archive_facts` prints the facts of Sky's newest archive and of its offsite copy (see the
# header for the variables). sky_dir_state is skipped (SKY_BACKUP_DIR unset), relative, unreadable
# (missing, or not this account's to read) or read; sky_offsite_size is unchecked (no
# SKY_BACKUP_SSH_PATH), no-host, unreachable, absent or a size.
sky_archive_facts() {
  local dir="${SKY_BACKUP_DIR-}" state="read" archive="" epoch=0 size=0 members="" offsite="unchecked"
  local path="${SKY_BACKUP_SSH_PATH-}" host="${SKY_BACKUP_SSH_HOST:-${BACKUP_SSH_HOST-}}"
  if [ -z "$dir" ]; then
    state="skipped"
  elif [[ "$dir" != /* ]]; then
    state="relative"
  elif [ ! -d "$dir" ] || [ ! -r "$dir" ] || [ ! -x "$dir" ]; then
    state="unreadable"
  else
    archive="$(newest_archive "$dir" sky-backup)"
    if [ -n "$archive" ]; then
      epoch="$(stamp_epoch "$archive" sky-backup)"
      size="$(stat -c %s "$dir/$archive")"
      members="$(members_of "$dir/$archive")"
      if [ -z "$path" ]; then
        offsite="unchecked"
      elif [ -z "$host" ]; then
        offsite="no-host"
      else
        # ENCRYPTED ONLY (Sky #241): the mirror receives `.tar.gz.gpg` and never the plain archive.
        offsite="$(remote "stat -c %s $(printf '%q' "$path/$archive.gpg") 2>/dev/null || echo absent" "$host")"
      fi
    fi
  fi
  printf 'sky_dir_state=%q\n' "$state"
  printf 'sky_archive=%q\n' "$archive"
  printf 'sky_archive_epoch=%q\n' "$epoch"
  printf 'sky_archive_size=%q\n' "$size"
  printf 'sky_members=%q\n' "$members"
  printf 'sky_offsite_size=%q\n' "$offsite"
}

# `hypervisor_mirror_facts` prints the facts of the hypervisor's dump mirror, listed on the offsite host
# over the same SSH (`remote`). One remote line per file, "EPOCH.FRACTION PATH" (mtime = the dump
# time, rsync -a keeps it), then a closing `rc=N` line so find's own failure is read, not hidden.
# Reads HYPERVISOR_MIRROR_DIR and BACKUP_SSH_HOST. hv_state is one of:
#   skipped     the variable is empty - judge prints a notice, so a skipped check is never silent
#   no-host     the variable is set but there is no offsite host to ask
#   bad-dir     the value is not an absolute path
#   unreachable ssh itself failed
#   unreadable  find failed (hv_error carries its first line)
#   read        the listing is in hv_count / hv_oldest / hv_newest
hypervisor_mirror_facts() {
  local hv_dir="${HYPERVISOR_MIRROR_DIR-}" hv_state="skipped" hv_error="" raw="" rc="" list=""
  if [ -z "$hv_dir" ]; then
    hv_state="skipped"
  elif [ -z "${BACKUP_SSH_HOST-}" ]; then
    hv_state="no-host"
  elif [[ "$hv_dir" != /* ]]; then
    hv_state="bad-dir"
  else
    raw="$(remote "find -- $(printf '%q' "$hv_dir") -type f -printf '%T@ %p\\n' 2>&1; echo rc=\$?")"
    if [ "$raw" = "unreachable" ]; then
      hv_state="unreachable"
    else
      rc="$(printf '%s\n' "$raw" | tail -1)"
      rc="${rc#rc=}"
      list="$(printf '%s\n' "$raw" | grep -E '^[0-9]+(\.[0-9]+)? ' || true)"
      if [ "$rc" != "0" ]; then
        hv_state="unreadable"
        hv_error="$(printf '%s\n' "$raw" | grep -v -E '^(rc=|[0-9]+(\.[0-9]+)? )' | sed -n 1p)"
        [ -n "$hv_error" ] || hv_error="no answer from find (exit '$rc')"
      else
        hv_state="read"
      fi
    fi
  fi
  local hv_count=0 hv_oldest=0 hv_newest=0
  if [ "$hv_state" = "read" ] && [ -n "$list" ]; then
    hv_count="$(printf '%s\n' "$list" | grep -c .)"
    hv_oldest="$(printf '%s\n' "$list" | cut -d' ' -f1 | cut -d. -f1 | sort -n | sed -n 1p)"
    hv_newest="$(printf '%s\n' "$list" | cut -d' ' -f1 | cut -d. -f1 | sort -n | tail -1)"
  fi
  printf 'hv_state=%q\n' "$hv_state"
  printf 'hv_error=%q\n' "$hv_error"
  printf 'hv_count=%q\n' "$hv_count"
  printf 'hv_oldest=%q\n' "$hv_oldest"
  printf 'hv_newest=%q\n' "$hv_newest"
}

gather() {
  local out="$1"
  export LC_ALL=C
  local now tab
  now="$(date +%s)"
  tab="$(crontab -l 2>/dev/null)"

  load_backup_env "$tab"

  local b_min="" b_hour="" b_daily="" o_min="" o_hour="" o_daily=""
  read -r b_min b_hour b_daily _ <<<"$(cron_of "$tab" infrastructure/backup/backup.sh)"
  read -r o_min o_hour o_daily _ <<<"$(cron_of "$tab" infrastructure/backup/backup-objects.sh)"

  local backup_expected=0 objects_expected=0
  [ "$b_daily" = "yes" ] && backup_expected="$(last_fire "$b_min" "$b_hour" "$now")"
  [ "$o_daily" = "yes" ] && objects_expected="$(last_fire "$o_min" "$o_hour" "$now")"

  # THE NEWEST ARCHIVE, and its time from its NAME (`stamp_epoch`).
  local archive="" archive_epoch=0 archive_size=0 members="" incomplete=""
  archive="$(newest_archive "$BACKUP_DIR" canari-backup)"
  if [ -n "$archive" ]; then
    archive_epoch="$(stamp_epoch "$archive" canari-backup)"
    archive_size="$(stat -c %s "$BACKUP_DIR/$archive")"
    members="$(members_of "$BACKUP_DIR/$archive")"
    local m
    for m in $members; do
      case "$m" in
        *.sql.gz)
          # pg_dump's LAST line: a dump cut anywhere before it lacks it, whatever its size.
          tar -xOzf "$BACKUP_DIR/$archive" "./$m" 2>/dev/null | gzip -dc 2>/dev/null | tail -c 512 |
            grep 'PostgreSQL database dump complete' >/dev/null || incomplete="$incomplete $m"
          ;;
      esac
    done
  fi

  local offsite_archive_size="disabled" offsite_snapshot="disabled"
  if [ -n "$BACKUP_SSH_HOST" ] && [ -n "$archive" ]; then
    offsite_archive_size="$(remote "stat -c %s '$BACKUP_SSH_PATH/$archive.gpg' 2>/dev/null || echo absent")"
  fi

  # THE NEWEST MEDIA SNAPSHOT, read-only: no lock, so a report can never block a backup.
  local snapshot_id="" snapshot_epoch=0 node_key=0 garage_files=0
  if [ -r "$RESTIC_PASSWORD_FILE" ]; then
    local r=(docker run --rm --user "$(id -u):$(id -g)"
      -v "$RESTIC_REPO_DIR":/repo:ro -v "$RESTIC_PASSWORD_FILE":/pw:ro
      -e RESTIC_PASSWORD_FILE=/pw -e RESTIC_REPOSITORY=/repo
      "$RESTIC_IMAGE" --no-cache --no-lock)
    local json listing
    json="$("${r[@]}" snapshots --tag objects --latest 1 --json 2>/dev/null)"
    snapshot_id="$(printf '%s' "$json" | jq -r 'max_by(.time) | .id // empty' 2>/dev/null)"
    if [ -n "$snapshot_id" ]; then
      snapshot_epoch="$(date -d "$(printf '%s' "$json" | jq -r 'max_by(.time) | .time')" +%s 2>/dev/null || echo 0)"
      listing="$("${r[@]}" ls "$snapshot_id" 2>/dev/null)"
      node_key="$(printf '%s\n' "$listing" | grep -c '^/data/garage_meta/node_key$')"
      garage_files="$(printf '%s\n' "$listing" | grep -c '^/data/garage_data/.')"
      if [ -n "$BACKUP_SSH_HOST" ]; then
        offsite_snapshot="$(remote "test -f '$BACKUP_SSH_PATH/restic-objects/snapshots/$snapshot_id' && echo present || echo absent")"
      fi
    fi
  fi

  # LE CERCLE'S ARCHIVE, with the variables cron hands ITS line - see the header. Its script's own
  # defaults apply where neither the crontab nor the line sets one.
  local c_script="${CERCLE_BACKUP_SCRIPT:-le-cercle-backups/backup.sh}"
  local c_min="" c_hour="" c_daily="" c_expected=0 c_dir c_host c_path
  read -r c_min c_hour c_daily _ <<<"$(cron_of "$tab" "$c_script")"
  [ "$c_daily" = "yes" ] && c_expected="$(last_fire "$c_min" "$c_hour" "$now")"
  c_dir="$(cron_var "$tab" "$c_script" BACKUP_DIR)"
  [ "$c_dir" != "<unset>" ] || c_dir=/srv/le-cercle-backups
  c_host="$(cron_var "$tab" "$c_script" BACKUP_SSH_HOST)"
  [ "$c_host" != "<unset>" ] || c_host=""
  c_path="$(cron_var "$tab" "$c_script" BACKUP_SSH_PATH)"
  [ "$c_path" != "<unset>" ] || c_path=""
  local c_archive="" c_epoch=0 c_size=0 c_members="" c_offsite="disabled" c_offsite_gpg=""
  c_archive="$(newest_archive "$c_dir" cercle-backup)"
  if [ -n "$c_archive" ]; then
    c_epoch="$(stamp_epoch "$c_archive" cercle-backup)"
    c_size="$(stat -c %s "$c_dir/$c_archive")"
    c_members="$(members_of "$c_dir/$c_archive")"
    if [ -n "$c_host" ] && [ -z "$c_path" ]; then
      c_offsite="no-path"
    elif [ -n "$c_host" ]; then
      read -r c_offsite c_offsite_gpg <<<"$(cercle_offsite_read "$c_host" "$c_path" "$c_archive" "$c_size")"
    fi
  fi

  # THE NIGHTLY RESTORE TESTS' verdicts (each restore-test.sh writes one beside its archives): when
  # the newest archive last restored into a scratch database, and whether it did. Absent = never run.
  # Sky's directory is a value of the environment (SKY_BACKUP_DIR), never written here.
  local sky_dir="${SKY_BACKUP_DIR-}" sky_file=""
  [ -z "$sky_dir" ] || sky_file="$sky_dir/sky-restore-test.result"

  {
    printf 'host=%q\n' "$(hostname)"
    printf 'now_epoch=%q\n' "$now"
    printf 'backup_dir=%q\n' "$BACKUP_DIR"
    printf 'backup_cron=%q\n' "${b_min:+$b_min $b_hour}"
    printf 'backup_daily=%q\n' "$b_daily"
    printf 'backup_expected=%q\n' "$backup_expected"
    printf 'objects_cron=%q\n' "${o_min:+$o_min $o_hour}"
    printf 'objects_daily=%q\n' "$o_daily"
    printf 'objects_expected=%q\n' "$objects_expected"
    printf 'archive=%q\n' "$archive"
    printf 'archive_epoch=%q\n' "$archive_epoch"
    printf 'archive_size=%q\n' "$archive_size"
    printf 'members=%q\n' "$members"
    printf 'incomplete=%q\n' "${incomplete# }"
    printf 'authentik_expected=%q\n' "$([ -n "$MICONNECT_PG_CONTAINER" ] && echo yes || echo no)"
    printf 'offsite_archive_size=%q\n' "$offsite_archive_size"
    printf 'password_readable=%q\n' "$([ -r "$RESTIC_PASSWORD_FILE" ] && echo yes || echo no)"
    printf 'snapshot_id=%q\n' "$snapshot_id"
    printf 'snapshot_epoch=%q\n' "$snapshot_epoch"
    printf 'node_key=%q\n' "$node_key"
    printf 'garage_files=%q\n' "$garage_files"
    printf 'offsite_snapshot=%q\n' "$offsite_snapshot"
    printf 'cercle_dir=%q\n' "$c_dir"
    printf 'cercle_cron=%q\n' "${c_min:+$c_min $c_hour}"
    printf 'cercle_daily=%q\n' "$c_daily"
    printf 'cercle_expected=%q\n' "$c_expected"
    printf 'cercle_archive=%q\n' "$c_archive"
    printf 'cercle_archive_epoch=%q\n' "$c_epoch"
    printf 'cercle_archive_size=%q\n' "$c_size"
    printf 'cercle_members=%q\n' "$c_members"
    printf 'cercle_offsite_size=%q\n' "$c_offsite"
    printf 'cercle_offsite_gpg_size=%q\n' "$c_offsite_gpg"
  } >"$out"
  {
    verdict_facts rt "$BACKUP_DIR/restore-test.result"
    verdict_facts cercle_rt "$c_dir/restore-test.result"
    printf 'sky_configured=%q\n' "$(if [ -z "$sky_dir" ]; then echo no; elif [[ "$sky_dir" != /* ]]; then echo relative; else echo yes; fi)"
    verdict_facts sky_rt "$sky_file"
    sky_archive_facts
    hypervisor_mirror_facts
  } >>"$out"
}

# scrub_paths TEXT replaces every absolute path in text this script did not write (a find error, a
# restore test's detail) with "?": the annotations it reaches are public.
scrub_paths() { printf '%s' "$1" | sed -E "s#(^|[[:space:]'\"(=:])/[^[:space:]'\":]*#\1?#g"; }

# -------------------------------------------------------------------------------------------------
# JUDGE - reads facts, prints the report, decides. Touches no host, so it is testable.
# -------------------------------------------------------------------------------------------------
# Every variable below arrives from the facts file sourced on the first line; shellcheck cannot see
# through a `.` of a runtime path, hence SC2154 for the function.
# shellcheck disable=SC2154
judge() {
  local facts="$1"
  local findings=0
  # shellcheck disable=SC1090  # written by `gather` above
  . "$facts"

  # An older facts file has no restore-test facts: read it as "never ran", not as an unbound variable.
  rt_state="${rt_state:-absent}"
  rt_epoch="${rt_epoch:-0}"
  rt_archive="${rt_archive:-}"
  rt_detail="${rt_detail:-}"
  cercle_rt_state="${cercle_rt_state:-absent}"
  cercle_rt_epoch="${cercle_rt_epoch:-0}"
  cercle_rt_archive="${cercle_rt_archive:-}"
  cercle_rt_detail="${cercle_rt_detail:-}"
  sky_configured="${sky_configured:-no}"
  sky_rt_state="${sky_rt_state:-absent}"
  sky_rt_epoch="${sky_rt_epoch:-0}"
  sky_rt_archive="${sky_rt_archive:-}"
  sky_rt_detail="${sky_rt_detail:-}"
  cercle_offsite_gpg_size="${cercle_offsite_gpg_size:-}"
  sky_dir_state="${sky_dir_state:-skipped}"
  sky_archive="${sky_archive:-}"
  sky_archive_epoch="${sky_archive_epoch:-0}"
  sky_archive_size="${sky_archive_size:-0}"
  sky_members="${sky_members:-}"
  sky_offsite_size="${sky_offsite_size:-unchecked}"

  at() { if [ "$1" -gt 0 ]; then date -d "@$1" '+%Y-%m-%d %H:%M %Z'; else printf 'never'; fi; }
  finding() { printf '::error::%s\n' "$1"; findings=$((findings + 1)); }

  printf '=== Backups on %s\n' "${host:-unknown}"
  printf '    archive     : %s (%s bytes, started %s)\n' "${archive:-NONE}" "$archive_size" "$(at "$archive_epoch")"
  printf '    members     : %s\n' "${members:-none}"
  printf '    offsite     : %s\n' "$offsite_archive_size"
  printf '    snapshot    : %s (%s; %s garage_data files, node_key %s)\n' \
    "${snapshot_id:0:8}" "$(at "$snapshot_epoch")" "$garage_files" "$node_key"
  printf '    offsite     : %s\n' "$offsite_snapshot"
  printf '    le cercle   : %s (%s bytes, started %s; offsite %s)\n\n' \
    "${cercle_archive:-NONE}" "$cercle_archive_size" "$(at "$cercle_archive_epoch")" "$cercle_offsite_size"

  # --- the nightly archive (backup.sh) ---
  if [ -z "$backup_cron" ]; then
    finding "nothing schedules infrastructure/backup/backup.sh in this account's crontab on ${host} - no archive will ever be written"
  elif [ "$backup_daily" != "yes" ]; then
    finding "backup.sh is scheduled '${backup_cron}' but not daily on ${host} - this report only knows how to judge a daily run"
  elif [ -z "$archive" ]; then
    finding "no canari-backup-*.tar.gz at all in Canari's backup directory on ${host}"
  elif [ "$archive_epoch" -lt "$backup_expected" ]; then
    finding "no archive since the run due $(at "$backup_expected") on ${host} - the newest is ${archive}; read backup.log in Canari's backup directory"
  fi

  if [ -n "$archive" ]; then
    # media_meta.tar.gz is no longer a member (2026-12-26): an older archive that still holds it is simply not judged on it.
    local want="MANIFEST.txt postgres_auth_db.sql.gz" w
    [ "$authentik_expected" = "yes" ] && want="$want authentik_db.sql.gz"
    for w in $want; do
      case " $members " in
        *" $w "*) : ;;
        *) finding "${archive} has no ${w} - a restore from it would come back without it" ;;
      esac
    done
    [ -z "$incomplete" ] || finding "${archive}: ${incomplete} lack pg_dump's closing line - the dump was cut"
    # media_meta_ok (is the legacy member readable) was deleted 2026-12-26: archives that held it have aged out
    # of the retention, and a restore ignores the member anyway.
    # THE OFFSITE COPY IS THE ENCRYPTED ONE (${archive}.gpg, 2026-12-24): never smaller than the
    # plain archive it holds (gpg adds a few bytes and the archive is already compressed), so a
    # smaller one is a cut copy and an absent one is no copy.
    case "$offsite_archive_size" in
      disabled) : ;;
      unreachable) finding "the offsite host cannot be reached from ${host} - ${archive} may be the only copy" ;;
      ''|*[!0-9]*) finding "${archive}.gpg offsite is '${offsite_archive_size}' against ${archive_size} bytes here - one disk holds the only whole copy" ;;
      *)
        [ "$offsite_archive_size" -ge "$archive_size" ] ||
          finding "${archive}.gpg offsite is '${offsite_archive_size}' against ${archive_size} bytes here - one disk holds the only whole copy"
        ;;
    esac
  fi

  # --- the media snapshot (backup-objects.sh) ---
  if [ -z "$objects_cron" ]; then
    finding "nothing schedules infrastructure/backup/backup-objects.sh in this account's crontab on ${host} - the media blobs have no backup"
  elif [ "$objects_daily" != "yes" ]; then
    finding "backup-objects.sh is scheduled '${objects_cron}' but not daily on ${host} - this report only knows how to judge a daily run"
  elif [ "$password_readable" != "yes" ]; then
    finding "the restic password file is unreadable on ${host} - this report cannot see the media backup, so a failed one would pass"
  elif [ -z "$snapshot_id" ]; then
    finding "the restic repository on ${host} has no snapshot tagged objects"
  else
    [ "$snapshot_epoch" -ge "$objects_expected" ] ||
      finding "no media snapshot since the run due $(at "$objects_expected") on ${host} - read backup-objects.log"
    [ "$garage_files" -gt 0 ] ||
      finding "snapshot ${snapshot_id:0:8} holds no garage_data file - it backed up empty volumes, not the media"
    [ "$node_key" -gt 0 ] ||
      finding "snapshot ${snapshot_id:0:8} has no garage_meta/node_key - a restored Garage would come back as a different node, absent from its own layout"
    case "$offsite_snapshot" in
      disabled | present) : ;;
      unreachable) finding "the offsite host cannot be reached from ${host} - the media mirror may be stale" ;;
      *) finding "snapshot ${snapshot_id:0:8} is not in the offsite mirror - the run stopped before its offsite step" ;;
    esac
  fi

  # --- Le Cercle's archive (its own backup.sh, on this same crontab) ---
  if [ -z "$cercle_cron" ]; then
    finding "nothing schedules Le Cercle's backup.sh in this account's crontab on ${host} - its database has no backup"
  elif [ "$cercle_daily" != "yes" ]; then
    finding "Le Cercle's backup.sh is scheduled '${cercle_cron}' but not daily on ${host} - this report only knows how to judge a daily run"
  elif [ -z "$cercle_archive" ]; then
    finding "no cercle-backup-*.tar.gz at all in Le Cercle's backup directory on ${host}"
  elif [ "$cercle_archive_epoch" -lt "$cercle_expected" ]; then
    finding "no Le Cercle archive since the run due $(at "$cercle_expected") on ${host} - the newest is ${cercle_archive}; read backup.log in Le Cercle's backup directory"
  fi
  if [ -n "$cercle_archive" ]; then
    case " $cercle_members " in
      *" le_cercle.db.gz "*) : ;;
      *) finding "${cercle_archive} has no le_cercle.db.gz - a restore from it would come back empty" ;;
    esac
    case "$cercle_offsite_size" in
      disabled | "$cercle_archive_size") : ;;
      no-path) finding "Le Cercle's crontab line has an offsite host but no BACKUP_SSH_PATH on ${host} - its offsite copy fails every night" ;;
      unreachable) finding "the offsite host cannot be reached from ${host} - ${cercle_archive} may be the only copy" ;;
      *)
        # Encrypted since Le Cercle !59: the .gpg copy is whole when it is there, non-zero, and not the
        # plain archive's size (a copy the same size as the plain one was never encrypted).
        case "$cercle_offsite_gpg_size" in
          '' | *[!0-9]*) finding "${cercle_archive} offsite is '${cercle_offsite_size}' against ${cercle_archive_size} bytes here (encrypted copy: '${cercle_offsite_gpg_size:-not looked up}') - one disk holds Le Cercle's only whole copy" ;;
          *)
            if [ "$cercle_offsite_gpg_size" -eq 0 ] || [ "$cercle_offsite_gpg_size" -eq "$cercle_archive_size" ]; then
              finding "${cercle_archive}.gpg offsite is ${cercle_offsite_gpg_size} bytes against ${cercle_archive_size} here - empty or not encrypted, one disk holds Le Cercle's only whole copy"
            fi
            ;;
        esac
        ;;
    esac
  fi

  # --- Sky's archive (its own backup.sh, its places handed over as values) ---
  case "$sky_dir_state" in
    skipped | relative) : ;; # said once below, with Sky's restore test
    unreadable) finding "Sky's backup directory is missing or unreadable for this account on ${host} - its archive cannot be checked" ;;
    *)
      printf '    sky         : %s (%s bytes, started %s; offsite %s)\n' \
        "${sky_archive:-NONE}" "$sky_archive_size" "$(at "$sky_archive_epoch")" "$sky_offsite_size"
      if [ -z "$sky_archive" ]; then
        finding "no sky-backup-*.tar.gz at all in Sky's backup directory on ${host}"
      else
        [ $((now_epoch - sky_archive_epoch)) -le $((SKY_ARCHIVE_WINDOW_H * 3600)) ] ||
          finding "no Sky archive in ${SKY_ARCHIVE_WINDOW_H} h on ${host} - the newest is ${sky_archive}; read Sky's backup.log"
        case " $sky_members " in
          *" sky.db.gz "*) : ;;
          *) finding "${sky_archive} has no sky.db.gz - a restore from it would come back empty" ;;
        esac
        case "$sky_offsite_size" in
          unchecked) printf "NOTICE: Sky's offsite copy is NOT checked: add a SKY_BACKUP_SSH_PATH= line to this account's crontab (see docs/wiki/infrastructure/backup.md).\n" ;;
          no-host) finding "SKY_BACKUP_SSH_PATH is set but there is no offsite host on ${host} - Sky's offsite copy cannot be read" ;;
          unreachable) finding "the offsite host cannot be reached from ${host} - ${sky_archive} may be the only copy" ;;
          '' | *[!0-9]*) finding "${sky_archive}.gpg offsite is '${sky_offsite_size}' against ${sky_archive_size} bytes here - one disk holds Sky's only whole copy" ;;
          *)
            # gpg does not compress (`--compress-algo none`), so a whole copy is never smaller.
            [ "$sky_offsite_size" -ge "$sky_archive_size" ] ||
              finding "${sky_archive}.gpg offsite is '${sky_offsite_size}' against ${sky_archive_size} bytes here - one disk holds Sky's only whole copy"
            ;;
        esac
      fi
      ;;
  esac

  # --- the nightly restore tests (restore-test.sh): the newest archive restored into a scratch database ---
  # Each has its own cron line after the archive's; 36 h tolerates one missed night before a finding.
  # `restore_verdict WHO STATE EPOCH ARCHIVE DETAIL FILE` judges one verdict, the same words for all.
  restore_verdict() {
    local who="$1" st="$2" ep="$3" ar="$4" de="$5" file="$6" rt_window=$((36 * 3600))
    case "$st" in
      absent) printf 'NOTICE: %s nightly restore test has never run on %s - no archive is yet PROVEN to restore.\n' "$who" "${host}" ;;
      failed) finding "the restore test of ${ar:-an archive} FAILED at $(at "$ep") on ${host}: $(scrub_paths "${de:-no detail}") - that archive does not restore" ;;
      ok)
        printf '    restore test: %s restored at %s\n' "${ar:-?}" "$(at "$ep")"
        if [ "$ep" -gt "$now_epoch" ]; then
          finding "the restore test of ${ar:-an archive} on ${host} claims $(at "$ep"), in the future - a clock or a forged result, so it proves nothing"
          return 0
        fi
        [ $((now_epoch - ep)) -le "$rt_window" ] ||
          finding "the last successful restore test of ${ar:-an archive} on ${host} was $(at "$ep") - over 36 h ago, so the newest archive is not proven to restore"
        ;;
      *) finding "the restore test result on ${host} is unreadable - read ${file##*/} in its backup directory" ;;
    esac
  }
  restore_verdict "the" "$rt_state" "$rt_epoch" "$rt_archive" "$rt_detail" "${backup_dir}/restore-test.result"
  restore_verdict "Le Cercle's" "$cercle_rt_state" "$cercle_rt_epoch" "$cercle_rt_archive" "$cercle_rt_detail" "${cercle_dir}/restore-test.result"
  if [ "$sky_configured" = "yes" ]; then
    restore_verdict "Sky's" "$sky_rt_state" "$sky_rt_epoch" "$sky_rt_archive" "$sky_rt_detail" "Sky's sky-restore-test.result"
  elif [ "$sky_configured" = "relative" ]; then
    finding "SKY_BACKUP_DIR is not an absolute path - Sky's restore test cannot be read"
  else
    printf "NOTICE: Sky's backups are NOT checked: add a SKY_BACKUP_DIR=<Sky's backup directory> line to this account's crontab (see docs/wiki/infrastructure/backup.md).\n"
  fi

  # --- the hypervisor's dump mirror (a root script there, 04:30, into the offsite host) ---
  # Each container's newest dump is mirrored every night, so ANY file older than the window is a
  # finding, not only the newest one.
  local hv_window=$((30 * 3600))
  case "$hv_state" in
    skipped) printf 'NOTICE: HYPERVISOR_MIRROR_DIR is empty - the hypervisor dump mirror is NOT checked.\n' ;;
    no-host) finding "HYPERVISOR_MIRROR_DIR is set but BACKUP_SSH_HOST is empty on ${host} - there is no offsite host to read the hypervisor dump mirror from" ;;
    bad-dir) finding "HYPERVISOR_MIRROR_DIR is not an absolute path - the hypervisor dump mirror cannot be read" ;;
    unreadable) finding "the hypervisor dump mirror directory is unreadable on the offsite host: $(scrub_paths "$hv_error")" ;;
    unreachable) finding "the offsite host cannot be reached from ${host} - the hypervisor dump mirror cannot be read" ;;
    *)
      printf '    hypervisor  : %s file(s), oldest %s, newest %s\n' "$hv_count" "$(at "$hv_oldest")" "$(at "$hv_newest")"
      if [ "$hv_count" -eq 0 ]; then
        finding "the hypervisor dump mirror on the offsite host is empty or missing - the hypervisor's dumps are not arriving"
      elif [ $((now_epoch - hv_oldest)) -gt "$hv_window" ]; then
        finding "the hypervisor dump mirror holds a file older than 30 h (oldest $(at "$hv_oldest")) - a container's dump stopped being mirrored"
      fi
      ;;
  esac

  if [ "$findings" -eq 0 ]; then
    printf 'OK: last night'"'"'s archive and media snapshot, and Le Cercle'"'"'s archive, on %s are whole and offsite.\n' "${host}"
    return 0
  fi
  printf '\n%s finding(s) on %s.\n' "$findings" "${host}"
  return 1
}

main() {
  local facts
  facts="$(mktemp)"
  # shellcheck disable=SC2064  # expand `$facts` now, deliberately
  trap "rm -f '$facts'" EXIT
  gather "$facts"
  judge "$facts"
}

# Sourced by the self-test, run directly by the workflow.
if [ "${BASH_SOURCE[0]}" = "${0}" ]; then
  main "$@"
fi
