#!/usr/bin/env bash
# =================================================================================================
# THE OFFSITE COPY OF THE DATABASE ARCHIVE IS ENCRYPTED BEFORE IT LEAVES THE HOST, AND NEVER PLAIN.
#
# WHY. Owner, 2026-12-24: "Chiffrer avant la copie". The host holds only a PUBLIC key, so a stolen
# offsite copy (or host) gives no readable archive. The worst failure is the silent one: a missing
# key that makes the script send the plain archive "so that a backup exists". This runs the real
# backup.sh, encrypt-offsite.sh and restore-side decrypt_offsite against a generated TEST key (never
# a real one) and reads what reached the offsite directory.
#
# HOW. A sandbox checkout beside a fabricated .env; `ssh` and `rsync` are stubs (rsync copies into
# $TMP/offsite), `docker` is a stub that runs the host's own gpg in place of the gpg container,
# mapping the container paths (-v) it was given. Needs gpg on PATH.
# =================================================================================================
# shellcheck disable=SC2030,SC2031,SC2317,SC1091
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/../../../infrastructure/backup"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

[ -r "$SRC/backup.sh" ] || { printf 'cannot read %s/backup.sh\n' "$SRC"; exit 1; }
command -v gpg >/dev/null 2>&1 || { printf 'gpg is required for this test\n'; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"

# --- a throwaway key pair: the test's private key stands for the one held off the host ---------
export GNUPGHOME="$TMP/keyring"
mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME" 2>/dev/null || true
gpg --batch --pinentry-mode loopback --passphrase '' --quick-gen-key 'backup-test@example.invalid' ed25519 cert,sign never >/dev/null 2>&1
FPR="$(gpg --list-keys --with-colons backup-test@example.invalid | awk -F: '/^fpr/ && !seen {print $10; seen=1}')"
gpg --batch --pinentry-mode loopback --passphrase '' --quick-add-key "$FPR" cv25519 encr never >/dev/null 2>&1
gpg --armor --export "$FPR" >"$TMP/recipient.pub"
gpg --batch --pinentry-mode loopback --passphrase '' --armor --export-secret-keys "$FPR" >"$TMP/private.asc"
unset GNUPGHOME
if [ ! -s "$TMP/recipient.pub" ] || [ ! -s "$TMP/private.asc" ]; then
  printf 'test key generation failed\n'
  exit 1
fi

mkdir -p "$TMP/repo/infrastructure/backup" "$TMP/bin" "$TMP/offsite"
cp "$SRC/backup.sh" "$SRC/backup-config.sh" "$SRC/dump-auth-db.sh" "$SRC/encrypt-offsite.sh" "$SRC/Dockerfile.gpg" \
  "$TMP/repo/infrastructure/backup/"

# docker: `exec` prints a dump, `run alpine` writes media_meta, `run <gpg image>` runs the host gpg
# with the container paths replaced by the host paths of the -v mounts.
cat >"$TMP/bin/docker" <<'EOF2'
#!/usr/bin/env bash
case "$1" in
  compose) exit 0 ;;
  image) [ -z "${NO_IMAGE:-}" ] || exit 1; exit 0 ;;
  build) printf '%s\n' "$*" >>"$BUILD_LOG"; cat >"$BUILD_STDIN"; [ -z "${BUILD_FAIL:-}" ] || exit 1; exit 0 ;;
  exec) printf 'a readable SQL dump line\n'; exit 0 ;;
esac
[ "$1" = run ] || exit 0
shift
mounts=()
while [ $# -gt 0 ]; do
  case "$1" in
    --rm|-i) shift ;;
    --user) shift 2 ;;
    -v) mounts+=("$2"); shift 2 ;;
    *) break ;;
  esac
done
image="$1"; shift
if [[ "$image" != canari-backup-gpg:* ]]; then
  for m in "${mounts[@]}"; do
    case "$m" in *:/out) printf 'x' >"${m%:/out}/media_meta.tar.gz" ;; esac
  done
  exit 0
fi
args=()
for a in "$@"; do
  for m in "${mounts[@]}"; do
    host="${m%%:/*}"; rest="/${m#*:/}"; cont="${rest%%:*}"
    [ "$a" = "$cont" ] && a="$host"
  done
  args+=("$a")
done
exec gpg "${args[@]}"
EOF2
cat >"$TMP/bin/ssh" <<'EOF2'
#!/bin/sh
printf '%s\n' "$*" >>"$SSH_LOG"
exit 0
EOF2
cat >"$TMP/bin/rsync" <<'EOF2'
#!/bin/sh
# the last two arguments are SOURCE and HOST:DEST
eval "src=\${$(($# - 1))}"
printf '%s\n' "$src" >>"$RSYNC_LOG"
cp "$src" "$OFFSITE_DIR/"
EOF2
chmod +x "$TMP/bin/docker" "$TMP/bin/ssh" "$TMP/bin/rsync"

# `run KEYFILE` - one backup whose recipient file is KEYFILE; leaves $TMP/offsite, the logs, the status.
run() {
  rm -rf "$TMP/backups" "$TMP/offsite" "$TMP/ssh.log" "$TMP/rsync.log"
  mkdir -p "$TMP/backups" "$TMP/offsite"
  printf 'POSTGRES_USER=test\nMICONNECT_PG_CONTAINER=\nBACKUP_SSH_HOST=offsite-stub\nBACKUP_SSH_PATH=/offsite\nBACKUP_DIR=%s\n' \
    "$TMP/backups" >"$TMP/repo/infrastructure/.env"
  (
    export BACKUP_SSH_HOST=offsite-stub BACKUP_GPG_RECIPIENT_FILE="$1" SSH_LOG="$TMP/ssh.log" \
      RSYNC_LOG="$TMP/rsync.log" OFFSITE_DIR="$TMP/offsite" PATH="$TMP/bin:$PATH" TMPDIR="$TMP"
    bash "$TMP/repo/infrastructure/backup/backup.sh" >"$TMP/run.log" 2>&1
  )
  STATUS=$?
}
offsite_files() { find "$TMP/offsite" -maxdepth 1 -type f -printf '%f\n' | sort | paste -sd' '; }

printf 'a valid public key: the offsite copy is encrypted\n'
run "$TMP/recipient.pub"
ENC="$(find "$TMP/offsite" -maxdepth 1 -name 'canari-backup-*.tar.gz.gpg' -type f | sed -n 1p)"
PLAIN="$(find "$TMP/backups" -maxdepth 1 -name 'canari-backup-*.tar.gz' -type f | sed -n 1p)"
if [ "$STATUS" -eq 0 ] && [ -n "$ENC" ] && [ -n "$PLAIN" ]; then
  pass "the run succeeds, a plain local archive stays and an encrypted copy reaches the offsite directory"
else
  fail "status $STATUS, offsite '$(offsite_files)'"; cat "$TMP/run.log"
fi
if [ "$(offsite_files | wc -w)" = "1" ]; then
  pass "the offsite directory holds exactly one file, and it is the .gpg"
else
  fail "offsite holds: $(offsite_files)"
fi
if [ -n "$ENC" ] && ! gzip -t "$ENC" 2>/dev/null && ! tar -tzf "$ENC" >/dev/null 2>&1 \
  && ! grep -aq 'readable SQL dump line' "$ENC" && ! grep -aq 'MANIFEST.txt' "$ENC" \
  && [ "$(head -c 2 "$ENC" | od -An -tx1 | tr -d ' \n')" != "1f8b" ]; then
  pass "the offsite payload is not a gzip stream, not a tar, and shows no readable member or SQL"
else
  fail "the offsite payload is readable without the key"
fi
if [ -n "$ENC" ]; then
  GNUPGHOME="$TMP/restore-home"; export GNUPGHOME
  mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME" 2>/dev/null || true
  gpg --batch --pinentry-mode loopback --passphrase '' --import "$TMP/private.asc" >/dev/null 2>&1
  if gpg --batch --decrypt "$ENC" 2>/dev/null | cmp -s - "$PLAIN"; then
    pass "the test private key decrypts it to the byte-identical local archive"
  else
    fail "decryption with the test key did not give the local archive"
  fi
  # the host's own keyring (empty) can not: that is the property the whole change is for
  GNUPGHOME="$TMP/empty-home"; mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME" 2>/dev/null || true
  if gpg --batch --decrypt "$ENC" >/dev/null 2>&1; then
    fail "a keyring without the private key decrypted the offsite copy"
  else
    pass "without the private key it does not decrypt"
  fi
  unset GNUPGHOME
fi

printf '\nthe restore side\n'
(
  # shellcheck disable=SC1091
  SCRIPT_DIR="$TMP/repo/infrastructure/backup"
  log() { :; }
  . "$SCRIPT_DIR/encrypt-offsite.sh"
  export PATH="$TMP/bin:$PATH" TMPDIR="$TMP"
  RESTORE_GPG_KEY_FILE="$TMP/private.asc" decrypt_offsite "$ENC" "$TMP/restored.tar.gz"
) >/dev/null 2>&1
if [ -s "$TMP/restored.tar.gz" ] && cmp -s "$TMP/restored.tar.gz" "$PLAIN"; then
  pass "decrypt_offsite with the off-host key returns the archive restore.sh extracts"
else
  fail "decrypt_offsite did not restore the archive"
fi
NOKEY_RC=0
(
  SCRIPT_DIR="$TMP/repo/infrastructure/backup"
  log() { :; }
  . "$SCRIPT_DIR/encrypt-offsite.sh"
  export PATH="$TMP/bin:$PATH" TMPDIR="$TMP"
  unset RESTORE_GPG_KEY_FILE
  decrypt_offsite "$ENC" "$TMP/nokey.tar.gz"
) >/dev/null 2>&1 || NOKEY_RC=$?
if [ "$NOKEY_RC" -ne 0 ] && [ ! -e "$TMP/nokey.tar.gz" ]; then
  pass "decrypt_offsite without the key refuses and leaves nothing"
else
  fail "decrypt_offsite without a key did not refuse"
fi

# --- refusals: each must stop the copy and send NOTHING -----------------------------------------
refused() {
  # refused LABEL KEYFILE
  run "$2"
  if [ "$STATUS" -ne 0 ] && [ -z "$(offsite_files)" ] && [ ! -s "$TMP/rsync.log" ] \
    && grep -q 'REFUSEE' "$TMP/run.log"; then
    pass "$1: the run fails, says REFUSEE, and nothing is copied"
  else
    fail "$1: status $STATUS, offsite '$(offsite_files)', rsync '$(cat "$TMP/rsync.log" 2>/dev/null)'"; cat "$TMP/run.log"
  fi
}
printf '\nno usable public key: refused, never a plain copy\n'
refused "a missing key file" "$TMP/absent.pub"
: >"$TMP/empty.pub"
refused "an empty key file" "$TMP/empty.pub"
refused "a PRIVATE key where the public one belongs" "$TMP/private.asc"
printf 'not a key\n' >"$TMP/garbage.pub"
refused "a file that is not a key" "$TMP/garbage.pub"

if [ -z "$(find "$TMP/backups" -maxdepth 1 -name '*.gpg*' | sed -n 1p)" ]; then
  pass "no encrypted temporary file is left in the backup directory after a refusal"
else
  fail "a .gpg file was left behind"
fi

printf '\nfirst use: the image is built from stdin, tagged by the Dockerfile hash\n'
export BUILD_LOG="$TMP/build.log" BUILD_STDIN="$TMP/build.stdin"
rm -f "$BUILD_LOG" "$BUILD_STDIN"
NO_IMAGE=1 run "$TMP/recipient.pub"
WANT="canari-backup-gpg:$(sha256sum "$SRC/Dockerfile.gpg" | cut -c1-12)"
if [ "$STATUS" -eq 0 ] && grep -q -- "-t $WANT -" "$BUILD_LOG" && cmp -s "$BUILD_STDIN" "$SRC/Dockerfile.gpg" \
  && [ -n "$(offsite_files)" ]; then
  pass "no image: it is built from stdin (no context), tagged $WANT, and the copy goes on"
else
  fail "build path: status $STATUS, log '$(cat "$BUILD_LOG" 2>/dev/null)'"
fi
rm -f "$BUILD_LOG" "$BUILD_STDIN"
NO_IMAGE=1 BUILD_FAIL=1 run "$TMP/recipient.pub"
if [ "$STATUS" -ne 0 ] && [ -z "$(offsite_files)" ] && [ ! -s "$TMP/rsync.log" ] && grep -q 'REFUSEE' "$TMP/run.log"; then
  pass "a failed build refuses the offsite copy (REFUSEE) and sends nothing"
else
  fail "failed build: status $STATUS, offsite '$(offsite_files)'"
fi

printf '\nthe other refusals of the run\n'
run "relative/key.pub"
if [ "$STATUS" -ne 0 ] && [ -z "$(offsite_files)" ] && grep -q 'chemin absolu' "$TMP/run.log"; then
  pass "a relative BACKUP_GPG_RECIPIENT_FILE fails early"
else
  fail "relative key path: status $STATUS"
fi
# a failing rsync makes the run red and skips the offsite purge
mv "$TMP/bin/rsync" "$TMP/bin/rsync.real"; printf '#!/bin/sh\nexit 23\n' >"$TMP/bin/rsync"; chmod +x "$TMP/bin/rsync"
run "$TMP/recipient.pub"
if [ "$STATUS" -ne 0 ] && ! grep -q -- '-mtime' "$TMP/ssh.log" && grep -q 'rsync offsite echoue' "$TMP/run.log"; then
  pass "a failing rsync fails the run and skips the offsite purge"
else
  fail "rsync failure: status $STATUS"
fi
mv "$TMP/bin/rsync.real" "$TMP/bin/rsync"
# a stale half-written encrypted copy is purged locally
mkdir -p "$TMP/backups"
run "$TMP/recipient.pub"
touch -d '3 days ago' "$TMP/backups/canari-backup-old.tar.gz.gpg.partial"
(
  export BACKUP_SSH_HOST=offsite-stub BACKUP_GPG_RECIPIENT_FILE="$TMP/recipient.pub" SSH_LOG="$TMP/ssh.log" \
    RSYNC_LOG="$TMP/rsync.log" OFFSITE_DIR="$TMP/offsite" PATH="$TMP/bin:$PATH" TMPDIR="$TMP"
  bash "$TMP/repo/infrastructure/backup/backup.sh" >"$TMP/run.log" 2>&1
)
if [ ! -e "$TMP/backups/canari-backup-old.tar.gz.gpg.partial" ]; then
  pass "a stale .gpg.partial is removed by the local purge"
else
  fail "a stale .gpg.partial survived"
fi

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && printf 'all %s assertions passed\n' "$PASS"
exit "$FAIL"
