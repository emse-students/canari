#!/usr/bin/env bash
#
# Puts the PUBLIC gpg key the offsite backup is encrypted to on the deploy account's host
# (owner, 2026-12-24, docs/wiki/infrastructure/backup.md "Encrypted offsite copy"). The key reaches
# it through the deploy because nobody writes into the deploy account's home by hand: it is the
# repository VARIABLE BACKUP_GPG_RECIPIENT_PUB (a public key is not a secret), read here from the
# environment, never inlined in a script.
#
# REFUSES (exit 1, the deploy fails) an empty value, anything that is not one armored PUBLIC key
# block, and anything naming a PRIVATE key. IDEMPOTENT: rewrites only when the content differs, and
# says which. Rotation: replace the variable, deploy.
#
# Reads  BACKUP_GPG_RECIPIENT_PUB            the armored public key (required)
#        BACKUP_GPG_RECIPIENT_FILE           the target (default: $HOME/.config/canari/backup-recipient.pub,
#                                            the path backup-config.sh defaults to for the same account)
set -euo pipefail

log() { printf '[backup-recipient] %s\n' "$*"; }
refuse() { printf '::error::[backup-recipient] %s\n' "$*" >&2; exit 1; }

pub="${BACKUP_GPG_RECIPIENT_PUB:-}"
target="${BACKUP_GPG_RECIPIENT_FILE:-${HOME:?HOME is not set}/.config/canari/backup-recipient.pub}"
log "target ${target}"

[ -n "$pub" ] || refuse "the repository variable BACKUP_GPG_RECIPIENT_PUB is empty: the offsite backup would be refused every night"
case "$pub" in
  *PRIVATE*) refuse "BACKUP_GPG_RECIPIENT_PUB names a PRIVATE key: only the public half may be a repository variable" ;;
esac
case "$pub" in
  *"-----BEGIN PGP PUBLIC KEY BLOCK-----"*"-----END PGP PUBLIC KEY BLOCK-----"*) ;;
  *) refuse "BACKUP_GPG_RECIPIENT_PUB is not an armored PGP PUBLIC KEY BLOCK" ;;
esac
case "$target" in
  /*) ;;
  *) refuse "BACKUP_GPG_RECIPIENT_FILE must be an absolute path (got '${target}')" ;;
esac

dir="$(dirname "$target")"
mkdir -p "$dir"
tmp="$(mktemp "${dir}/.backup-recipient.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
printf '%s\n' "$pub" >"$tmp"
chmod 0644 "$tmp"

if [ -f "$target" ] && cmp -s "$tmp" "$target"; then
  chmod 0644 "$target"
  log "unchanged: the public key at ${target} is already the variable's"
else
  mv "$tmp" "$target"
  log "written: ${target} now holds the variable's public key"
fi
