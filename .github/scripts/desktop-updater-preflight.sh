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

[ "$fail" -eq 0 ] && echo "updater key pair wired: ok"
exit "$fail"
