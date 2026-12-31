#!/usr/bin/env bash
# =================================================================================================
# THE OBJECT BACKUP READS AN ALLOWLIST OF VOLUMES, AND THE LIVE SEGMENTS ARE NOT ON IT.
#
# WHY. The owner decided on 2026-11-09 that live replays are NEVER in backups (D2,
# docs/wiki/live-replays.md): a replay is promised gone three days after its live, and a nightly
# restic snapshot kept 14 days and 8 weeks (6 months before 2026-12-09) would keep it for two months. Garage stores an
# object as content-addressed blocks, so no prefix of `garage_data` can be excluded - the live
# segments therefore live on a volume of their own, `live_segments`, written by media-service
# (WP-R3). What keeps them out of the backup is that `backup-objects.sh` mounts volumes BY NAME. A
# later edit that mounts the new volume ("back up every media volume") would put every replay back
# into the snapshots and nothing would fail - so this runs the real script against a stub `docker`
# and reads the volumes it actually mounted.
#
# WHAT IT HOLDS.
#   1. backup-objects.sh mounts exactly garage_data and garage_meta of the project (never media_meta: the legacy
#      index volume is gone since 2026-12-26).
#   2. No script of infrastructure/backup names `live_segments` (its README.md, which says why the
#      volume is left out, is the one file allowed to).
#   3. Since slice 5 of the media move the segments live in garage-live (asserted below) and the
#      compose files carry no `live_segments` or upload-sessions volume; media-service mounts NO volume at
#      all (no media_meta either) and its deploy mode is `overlap`.
#
# Run by `make test-ci-scripts`.
# =================================================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
SRC="$ROOT/infrastructure/backup"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

[ -r "$SRC/backup-objects.sh" ] || { printf 'cannot read %s/backup-objects.sh\n' "$SRC"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/repo/infrastructure/backup" "$TMP/bin" "$TMP/state"
cp "$SRC/backup-objects.sh" "$SRC/backup-config.sh" "$TMP/repo/infrastructure/backup/"
printf 'pw\n' >"$TMP/state/pw"

# Every `docker` call is appended, one argument per line, between two markers.
cat >"$TMP/bin/docker" <<'EOF'
#!/bin/sh
{ printf -- '--call--\n'; for a in "$@"; do printf '%s\n' "$a"; done; } >>"$DOCKER_LOG"
exit 0
EOF
chmod +x "$TMP/bin/docker"

echo "backup-objects.sh mounts an allowlist of volumes"
unset RESTIC_KEEP_MONTHLY
DOCKER_LOG="$TMP/docker.log" \
  PATH="$TMP/bin:$PATH" \
  BACKUP_SSH_HOST="" \
  BACKUP_DIR="$TMP/state/backups" \
  RESTIC_REPO_DIR="$TMP/state/repo" \
  RESTIC_CACHE_DIR="$TMP/state/cache" \
  RESTIC_PASSWORD_FILE="$TMP/state/pw" \
  CANARI_COMPOSE_PROJECT="proj" \
  bash "$TMP/repo/infrastructure/backup/backup-objects.sh" >"$TMP/run.log" 2>&1
status=$?
if [ "$status" -eq 0 ]; then pass "the script ran against the stubs"; else
  fail "the script exited $status"
  sed 's/^/        /' "$TMP/run.log"
fi

# The volume sources: every argument after a `-v` whose source is a NAMED volume of the project.
mounted="$(awk 'prev == "-v" { print } { prev = $0 }' "$TMP/docker.log" |
  sed -n 's/^proj_\([^:]*\):.*/\1/p' | sort -u | tr '\n' ' ')"
expected="garage_data garage_meta "
if [ "$mounted" = "$expected" ]; then pass "it mounts exactly: $expected"; else
  fail "it mounts [$mounted], the allowlist is [$expected]"
fi
case " $mounted " in
  *" media_meta "*) fail "it mounts media_meta: the legacy index volume is gone" ;;
  *" live_segments "*) fail "it mounts live_segments: every replay would be in the snapshots" ;;
  *) pass "it never mounts live_segments" ;;
esac

echo "the retention keeps NO monthly point by default (about 2 months, owner 2026-12-09)"
monthly="$(awk 'prev == "--keep-monthly" { print } { prev = $0 }' "$TMP/docker.log" | sort -u | tr '
' ' ')"
if [ "$monthly" = "0 " ]; then pass "--keep-monthly defaults to 0"; else
  fail "--keep-monthly is [$monthly], the default must be 0 (docs/wiki/decisions/2026-12-09/media-backups-keep-about-two-months.md)"
fi

echo "the retention groups by host and tags: a change of backed-up paths never strands old snapshots"
group_by="$(awk 'prev == "--group-by" { print } { prev = $0 }' "$TMP/docker.log" | sort -u | tr '\n' ' ')"
if [ "$group_by" = "host,tags " ]; then pass "restic forget runs with --group-by host,tags"; else
  fail "restic forget is grouped by [$group_by], it must be host,tags (the default host,paths strands the snapshots of an older path set)"
fi

echo "no backup script names the live segments volume (its README says why it is not backed up)"
if grep -rln --exclude='*.md' 'live_segments' "$SRC" >/dev/null 2>&1; then
  fail "a backup script names live_segments: $(grep -rln --exclude='*.md' 'live_segments' "$SRC" | tr '\n' ' ')"
else
  pass "no script of infrastructure/backup names live_segments"
fi

echo "the deployed compose files no longer carry the live_segments directory (slice 5)"
for compose in docker-compose.prod.yml docker-compose.dev.yml local/docker-compose.yml; do
  file="$ROOT/infrastructure/$compose"
  # The media-service block: from its key to the next service key at the same indent.
  block="$(awk '/^  media-service:/ { on = 1; print; next } on && /^  [a-z]/ { on = 0 } on' "$file")"
  if grep -q -e 'LIVE_SEGMENTS_DIR' -e 'live_segments' -e 'upload_sessions' <<<"$block" ||
    grep -q -e '^  live_segments:' -e '^  media_upload_sessions:' "$file"; then
    fail "$compose: media-service still names the live_segments or upload_sessions volume"
  else
    pass "$compose: media-service mounts neither live_segments nor upload_sessions"
  fi
  # The pre-Postgres JSON index volume is gone (2026-12-26): no mount, no volume definition.
  if grep -q -e media_meta <<<"$block" || grep -q -e '^  media_meta:' "$file"; then
    fail "$compose: media_meta is back (the legacy index volume was removed)"
  else
    pass "$compose: media-service mounts no media_meta"
  fi
done
for compose in docker-compose.prod.yml docker-compose.dev.yml; do
  block="$(awk '/^  media-service:/ { on = 1; print; next } on && /^  [a-z]/ { on = 0 } on' "$ROOT/infrastructure/$compose")"
  if grep -q 'canari.deploy.replace: overlap$' <<<"$block"; then
    pass "$compose: media-service is overlap"
  else
    fail "$compose: media-service must be replaced in overlap"
  fi
done

echo "the live segments' own Garage node (slice 4) is never in a backup either"
case " $mounted " in
  *" garage_live_data "* | *" garage_live_meta "*) fail "it mounts the live node's volumes: every replay would be in the snapshots" ;;
  *) pass "it never mounts garage_live_data or garage_live_meta" ;;
esac
if grep -rln --exclude='*.md' -e 'garage_live' -e 'garage-live' "$SRC" >/dev/null 2>&1; then
  fail "a backup script names the live node: $(grep -rln --exclude='*.md' -e 'garage_live' -e 'garage-live' "$SRC" | tr '\n' ' ')"
else
  pass "no script of infrastructure/backup names the live node"
fi
for compose in docker-compose.prod.yml docker-compose.dev.yml local/docker-compose.yml; do
  file="$ROOT/infrastructure/$compose"
  block="$(awk '/^  garage-live:/ { on = 1; print; next } on && /^  [a-z]/ { on = 0 } on' "$file")"
  if grep -q -- '- garage_live_data:/var/lib/garage/data' <<<"$block" &&
    grep -q -- '- garage_live_meta:/var/lib/garage/meta' <<<"$block" &&
    grep -q 'GARAGE_DEFAULT_BUCKET: canari-live$' <<<"$block"; then
    pass "$compose: garage-live holds its own two volumes and the canari-live bucket"
  else
    fail "$compose: garage-live must mount garage_live_data and garage_live_meta and provision canari-live"
  fi
  if grep -q '^  garage_live_data:' "$file" && grep -q '^  garage_live_meta:' "$file"; then
    pass "$compose: declares the live node's volumes"
  else
    fail "$compose: the live node's volumes are not declared"
  fi
  media="$(awk '/^  media-service:/ { on = 1; print; next } on && /^  [a-z]/ { on = 0 } on' "$file")"
  if grep -q 'GARAGE_LIVE_ENDPOINT: garage-live$' <<<"$media" && grep -q 'GARAGE_LIVE_BUCKET: canari-live$' <<<"$media"; then
    pass "$compose: media-service points its live segments at garage-live"
  else
    fail "$compose: media-service must set GARAGE_LIVE_ENDPOINT=garage-live and GARAGE_LIVE_BUCKET=canari-live"
  fi
done

echo "a failed offsite mirror fails the run (it was swallowed: 'rsync && log' under set -e)"
cat >"$TMP/bin/ssh" <<'EOS'
#!/bin/sh
exit 0
EOS
cat >"$TMP/bin/rsync" <<'EOS'
#!/bin/sh
exit "${RSYNC_STUB_EXIT:-0}"
EOS
chmod +x "$TMP/bin/ssh" "$TMP/bin/rsync"
mirror_run() {
  RSYNC_STUB_EXIT="$1" DOCKER_LOG="$TMP/docker2.log" PATH="$TMP/bin:$PATH" \
    BACKUP_SSH_HOST=offsite-stub BACKUP_SSH_PATH=/offsite \
    BACKUP_DIR="$TMP/state/backups" RESTIC_REPO_DIR="$TMP/state/repo" \
    RESTIC_CACHE_DIR="$TMP/state/cache" RESTIC_PASSWORD_FILE="$TMP/state/pw" \
    CANARI_COMPOSE_PROJECT="proj" \
    bash "$TMP/repo/infrastructure/backup/backup-objects.sh" >"$TMP/mirror.log" 2>&1
}
mirror_run 1
status=$?
if [ "$status" -ne 0 ] && grep -q 'ERROR offsite mirror failed' "$TMP/mirror.log" && ! grep -q 'Done' "$TMP/mirror.log"; then
  pass "an rsync exiting 1 ends the run non-zero with the failure line and no Done"
else
  fail "a failed rsync mirror was swallowed (exit $status): $(tail -3 "$TMP/mirror.log")"
fi
mirror_run 0
status=$?
if [ "$status" -eq 0 ] && grep -q 'Offsite mirror complete' "$TMP/mirror.log"; then
  pass "an rsync exiting 0 completes the run"
else
  fail "a good mirror failed the run (exit $status)"
fi

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
