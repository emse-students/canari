#!/usr/bin/env bash
# =================================================================================================
# THE BACKUP ENCRYPTION KEY TRAVELS THROUGH THE DEPLOY, AND ONLY IF IT IS A PUBLIC KEY.
#
# install-backup-recipient.sh writes the repository variable BACKUP_GPG_RECIPIENT_PUB to the deploy
# account's backup-recipient.pub. This runs it against a target in a scratch HOME: it refuses an
# empty value, a private key and a non-key and writes nothing; it writes a public key block with
# mode 0644, creating the directory; a second run with the same value leaves the file alone and a
# changed value (a rotation) replaces it. And serve-prod.yml carries the step, passing the variable
# through `env:`, before the step that moves `prod-released`.
# =================================================================================================
# shellcheck disable=SC2016
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../../../infrastructure/deploy/install-backup-recipient.sh"
WORKFLOW="$HERE/../../workflows/serve-prod.yml"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PUB1=$'-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmQENtest1\n-----END PGP PUBLIC KEY BLOCK-----'
PUB2=$'-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmQENtest2\n-----END PGP PUBLIC KEY BLOCK-----'
PRIV=$'-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQVYtest\n-----END PGP PRIVATE KEY BLOCK-----'
BOTH="$PUB1"$'\n'"$PRIV"

install() { # install VALUE [TARGET]
  HOME="$TMP/home" BACKUP_GPG_RECIPIENT_PUB="$1" BACKUP_GPG_RECIPIENT_FILE="${2:-}" \
    bash "$SCRIPT" >"$TMP/out.log" 2>&1
}
DEFAULT="$TMP/home/.config/canari/backup-recipient.pub"

refused() { # refused LABEL VALUE
  rm -rf "${TMP:?}/home"
  if ! install "$2" && [ ! -e "$DEFAULT" ] && grep -q '::error::' "$TMP/out.log"; then
    pass "$1: the step fails and writes nothing"
  else
    fail "$1: did not refuse"; cat "$TMP/out.log"
  fi
}
refused "an empty variable" ""
refused "a private key" "$PRIV"
refused "a public block next to a private one" "$BOTH"
refused "text that is not a key" "hello"

rm -rf "${TMP:?}/home"
if install "$PUB1" && [ "$(cat "$DEFAULT")" = "$PUB1" ] && [ "$(stat -c %a "$DEFAULT")" = "644" ] \
  && grep -q 'written' "$TMP/out.log"; then
  pass "a public key is written to \$HOME/.config/canari/backup-recipient.pub, mode 0644, directory created"
else
  fail "valid key not written"; cat "$TMP/out.log"
fi
touch -d '2020-01-01' "$DEFAULT"
if install "$PUB1" && grep -q 'unchanged' "$TMP/out.log" && [ "$(stat -c %Y "$DEFAULT")" = "$(date -d 2020-01-01 +%s)" ]; then
  pass "the same value again leaves the file untouched and says unchanged"
else
  fail "not idempotent"; cat "$TMP/out.log"
fi
if install "$PUB2" && [ "$(cat "$DEFAULT")" = "$PUB2" ] && grep -q 'written' "$TMP/out.log"; then
  pass "a rotated value replaces the file"
else
  fail "rotation not applied"
fi
if [ -z "$(find "$TMP/home/.config/canari" -name '.backup-recipient.*' | sed -n 1p)" ]; then
  pass "no temporary file is left behind"
else
  fail "temporary file left"
fi
if ! install "$PUB1" "relative/key.pub"; then pass "a relative target path is refused"; else fail "relative target accepted"; fi

printf '\nthe deploy carries the step\n'
# THE STABLE'S JOB ONLY (lib/workflow-job.mjs): serve-prod.yml also holds the server-only job, with its own "Record the released commit".
bun "$HERE/../lib/workflow-job.mjs" "$WORKFLOW" deploy-to-server >"$TMP/deploy-job.yml" || fail 'no deploy-to-server job in serve-prod.yml'
WORKFLOW="$TMP/deploy-job.yml"
step_line="$(grep -n 'name: Install the backup encryption public key' "$WORKFLOW" | cut -d: -f1 | sed -n 1p)"
released_line="$(grep -n 'name: Record the released commit' "$WORKFLOW" | cut -d: -f1 | sed -n 1p)"
deploy_line="$(grep -n 'name: Deploy the production estate' "$WORKFLOW" | cut -d: -f1 | sed -n 1p)"
if [ -n "$step_line" ] && [ -n "$released_line" ] && [ "$step_line" -lt "$deploy_line" ] && [ "$deploy_line" -lt "$released_line" ]; then
  pass "the step sits before the deploy and before the step that moves prod-released"
else
  fail "step order: install=$step_line deploy=$deploy_line released=$released_line"
fi
STEP_BLOCK="$(sed -n "${step_line},$((step_line + 10))p" "$WORKFLOW")"
if grep -q 'BACKUP_GPG_RECIPIENT_PUB: ${{ vars.BACKUP_GPG_RECIPIENT_PUB }}' <<<"$STEP_BLOCK" \
  && grep -q 'install-backup-recipient.sh' <<<"$STEP_BLOCK"; then
  pass "the variable reaches the script through env:, and the step runs the script"
else
  fail "step wiring"
fi

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && printf 'all %s assertions passed\n' "$PASS"
exit "$FAIL"
