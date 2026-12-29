#!/usr/bin/env bash
# Refuse a desktop build that cannot produce a verifiable update, BEFORE spending a runner on it.
#
#   TAURI_SIGNING_PRIVATE_KEY=... desktop-updater-preflight.sh <tauri.conf.json>
#
# The updater needs two halves of one key pair (docs/wiki/desktop-app.md#updates): the PRIVATE half
# signs the build (repository secret `TAURI_SIGNING_PRIVATE_KEY`, its password in
# `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), the PUBLIC half is `plugins.updater.pubkey` in the
# configuration. Either missing would ship a dead updater, so the leg fails here, saying which.
set -euo pipefail

conf="${1:?tauri.conf.json}"
echo "desktop-updater-preflight: conf=$conf"
fail=0

if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  echo "::error::the repository secret TAURI_SIGNING_PRIVATE_KEY is not set: the desktop build cannot sign its updater artefacts (generate the pair with 'bun tauri signer generate', see docs/wiki/desktop-app.md#updates)"
  fail=1
fi

pub=$(jq -r '.plugins.updater.pubkey // ""' "$conf")
if [ -z "$pub" ]; then
  echo "::error::plugins.updater.pubkey is empty in $conf: put the public half of the updater key there (docs/wiki/desktop-app.md#updates)"
  fail=1
elif decoded=$(printf '%s' "$pub" | base64 -d 2>/dev/null) && [[ "$decoded" != "untrusted comment:"* ]] || [ -z "${decoded:-}" ]; then
  echo "::error::plugins.updater.pubkey in $conf is not a minisign public key (base64 of 'untrusted comment: ...'): paste the content of the .key.pub file as is"
  fail=1
fi

# THE PRIVATE KEY MUST DECRYPT WITH ITS PASSWORD, which presence checks cannot tell: the first desktop
# build (1.12.5-alpha.2) compiled for 8 minutes per leg, then died at signing with "Wrong password for
# that key". Signing a throwaway file here costs seconds and fails the leg before the runner is spent.
# SIGNER_CMD is the Tauri CLI's `signer sign` (the workflow passes it, run from frontend/); it reads
# TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD from the environment itself.
if [ "$fail" -eq 0 ]; then
  if [ -z "${SIGNER_CMD:-}" ]; then
    echo "::error::SIGNER_CMD is unset: the private key cannot be test-signed, and a wrong password would only show at the end of the build. The workflow step must pass it (the Tauri CLI's signer sign)"
    fail=1
  else
    probe=$(mktemp)
    echo "desktop-updater-preflight: test-signing a throwaway file with the updater key"
    # shellcheck disable=SC2086
    if ! $SIGNER_CMD "$probe" >/dev/null 2>"$probe.err"; then
      echo "::error::the updater private key could not sign a test file: $(tr '\n' ' ' <"$probe.err" | cut -c1-300). Check that TAURI_SIGNING_PRIVATE_KEY_PASSWORD is the password the key was generated with, and that TAURI_SIGNING_PRIVATE_KEY holds the whole .key file content (docs/wiki/desktop-app.md#updates)"
      fail=1
    fi
    rm -f "$probe" "$probe.sig" "$probe.err"
  fi
fi

[ "$fail" -eq 0 ] && echo "updater key pair wired: ok"
exit "$fail"
