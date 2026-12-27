# shellcheck shell=bash
#
# THE OFFSITE COPY IS ENCRYPTED BEFORE IT LEAVES THE HOST (owner, 2026-12-24: "Chiffrer avant la
# copie"), WITH A KEY THAT IS NOT ON THE HOST. Sourced by backup.sh and restore.sh; the commands
# are in docs/wiki/infrastructure/backup.md ("Encrypted offsite copy").
#
# ASYMMETRIC ON PURPOSE: the host holds only a PUBLIC key (BACKUP_GPG_RECIPIENT_FILE), so it can
# encrypt and can not decrypt, and a stolen offsite copy or a stolen host gives no readable archive
# of the past nights. The private key is held off the host, by the owner, and is needed only to
# restore. The local archive stays plain (owner's decision): it is the fast restore.
#
# NEVER A PLAIN FALLBACK: a missing, unreadable, empty or private key stops the offsite copy with
# a non-zero return, and the caller fails the run. A copy that "falls back" to plain is the exact
# copy this decision removes, and it would still look like a backup.
#
# gpg RUNS IN A CONTAINER built from Dockerfile.gpg (alpine + gnupg): nothing is installed on the
# host. The caller defines log() and fail() beforehand (backup.sh and restore.sh both do).

# The image tag IS a hash of Dockerfile.gpg: a changed Dockerfile (a digest bump by Dependabot) gives
# a new tag, so the build below runs on the host instead of an old image being reused for ever.
# BACKUP_GPG_IMAGE overrides it (tests only).
gpg_image_tag() {
  printf 'canari-backup-gpg:%s' "$(sha256sum "$SCRIPT_DIR/Dockerfile.gpg" | cut -c1-12)"
}

# Sets BACKUP_GPG_IMAGE and builds the image when this host has not got that tag yet. Idempotent.
# Built from STDIN: no build context, so the script directory is never sent to the daemon.
ensure_gpg_image() {
  BACKUP_GPG_IMAGE="${BACKUP_GPG_IMAGE:-$(gpg_image_tag)}"
  log "ensure_gpg_image: $BACKUP_GPG_IMAGE"
  if docker image inspect "$BACKUP_GPG_IMAGE" >/dev/null 2>&1; then
    return 0
  fi
  log "image $BACKUP_GPG_IMAGE absente, construction depuis Dockerfile.gpg"
  docker build -q -t "$BACKUP_GPG_IMAGE" - < "$SCRIPT_DIR/Dockerfile.gpg" >/dev/null || {
    log "ERROR construction de $BACKUP_GPG_IMAGE impossible"
    return 1
  }
}

# Refuses anything but a readable file holding a PUBLIC key and no private one. The host must
# never carry the means to decrypt: finding a secret key here is a configuration error to stop on.
check_recipient_file() {
  local f="$1"
  log "check_recipient_file: $f"
  if [ -z "$f" ] || [ ! -s "$f" ]; then
    log "ERROR cle publique de sauvegarde absente ou vide ($f): copie offsite refusee"
    return 1
  fi
  if grep -q 'BEGIN PGP PRIVATE KEY BLOCK' "$f"; then
    log "ERROR $f contient une cle PRIVEE: l hote ne doit tenir que la cle publique, copie offsite refusee"
    return 1
  fi
  if ! grep -q 'BEGIN PGP PUBLIC KEY BLOCK' "$f"; then
    log "ERROR $f n est pas une cle publique gpg armoree: copie offsite refusee"
    return 1
  fi
}

# encrypt_for_offsite SRC DEST - writes DEST, an OpenPGP message only the off-host private key
# opens. Returns non-zero, leaving no DEST, when the key is not fit or gpg fails or the result
# looks like a gzip stream (an encryption that silently did nothing).
encrypt_for_offsite() {
  local src="$1" dest="$2" home rc=0
  log "encrypt_for_offsite: $src -> $dest"
  check_recipient_file "$BACKUP_GPG_RECIPIENT_FILE" || return 1
  ensure_gpg_image || return 1
  home="$(mktemp -d "${TMPDIR:-/tmp}/canari-gpg.XXXXXX")"
  docker run --rm -i --user "$(id -u):$(id -g)" \
    -v "$home":/gnupg -v "$BACKUP_GPG_RECIPIENT_FILE":/recipient.pub:ro \
    "$BACKUP_GPG_IMAGE" --homedir /gnupg --batch --no-tty --recipient-file /recipient.pub \
    --encrypt --compress-algo none < "$src" > "$dest" || rc=$?
  rm -rf "$home"
  if [ "$rc" -ne 0 ] || [ ! -s "$dest" ]; then
    log "ERROR chiffrement impossible (code $rc): copie offsite refusee"
    rm -f "$dest"
    return 1
  fi
  if [ "$(head -c 2 "$dest" | od -An -tx1 | tr -d ' \n')" = "1f8b" ]; then
    log "ERROR le fichier chiffre est un flux gzip: copie offsite refusee"
    rm -f "$dest"
    return 1
  fi
}

# decrypt_offsite SRC DEST - restore side, needs the off-host private key as a FILE
# (RESTORE_GPG_KEY_FILE, exported by the owner for the length of the restore and deleted after),
# and optionally its passphrase file (RESTORE_GPG_PASSPHRASE_FILE).
decrypt_offsite() {
  local src="$1" dest="$2" home rc=0
  log "decrypt_offsite: $src -> $dest"
  if [ -z "${RESTORE_GPG_KEY_FILE:-}" ] || [ ! -s "$RESTORE_GPG_KEY_FILE" ]; then
    log "ERROR RESTORE_GPG_KEY_FILE absent: la copie offsite est chiffree, la cle privee (hors hote) est requise"
    return 1
  fi
  ensure_gpg_image || return 1
  home="$(mktemp -d "${TMPDIR:-/tmp}/canari-gpg.XXXXXX")"
  local pass=()
  if [ -n "${RESTORE_GPG_PASSPHRASE_FILE:-}" ]; then
    pass=(--pinentry-mode loopback --passphrase-file /passphrase)
  fi
  local mounts=(-v "$home":/gnupg -v "$RESTORE_GPG_KEY_FILE":/key:ro)
  [ -z "${RESTORE_GPG_PASSPHRASE_FILE:-}" ] || mounts+=(-v "$RESTORE_GPG_PASSPHRASE_FILE":/passphrase:ro)
  docker run --rm --user "$(id -u):$(id -g)" "${mounts[@]}" "$BACKUP_GPG_IMAGE" \
    --homedir /gnupg --batch --no-tty "${pass[@]}" --import /key >/dev/null 2>&1 || rc=$?
  if [ "$rc" -eq 0 ]; then
    docker run --rm -i --user "$(id -u):$(id -g)" "${mounts[@]}" "$BACKUP_GPG_IMAGE" \
      --homedir /gnupg --batch --no-tty "${pass[@]}" --decrypt < "$src" > "$dest" || rc=$?
  fi
  rm -rf "$home"
  if [ "$rc" -ne 0 ] || [ ! -s "$dest" ]; then
    log "ERROR dechiffrement impossible (code $rc): mauvaise cle, mauvaise phrase de passe ou fichier corrompu"
    rm -f "$dest"
    return 1
  fi
}
