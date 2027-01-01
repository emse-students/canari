#!/usr/bin/env bash
#
# The weekly count of history SEALS by cause, over what the estate's containers logged in the last
# seven days (tools/seal-count/count.mjs, docs/wiki/protocols/mls-availability-no-holder.md).
#
# Run by `scheduled.yml`'s `seal-count` job on the self-hosted runner, which reads the local daemon.
# A seal line is written by the CLIENT, so a server log holds one only when a client line reaches
# it: a count of zero here is "none reached a server log", never "no honest device was sealed" - a
# device's own log goes through the same script by hand (`bun logs.mjs --device <id> --raw | bun
# tools/seal-count/count.mjs`). Exit 1 only when a log could not be read: an unread log must never
# pass for a log with no seal.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DOCKER_CLI="${DOCKER_CLI:-docker}"
PROJECT="${SEAL_COUNT_PROJECT:-canari-prod}"
HOURS="${SEAL_COUNT_HOURS:-168}"

# shellcheck disable=SC2086 # DOCKER_CLI may be "sudo docker"
if ! $DOCKER_CLI info >/dev/null 2>&1; then
  printf '::error::seal-count: cannot reach the Docker daemon as %s - nothing was read\n' "$(whoami)" >&2
  exit 1
fi

# shellcheck disable=SC2086
ids="$($DOCKER_CLI ps -a -q --filter "label=com.docker.compose.project=$PROJECT")" || {
  printf '::error::seal-count: cannot list the containers of %s - their logs were not read\n' "$PROJECT" >&2
  exit 1
}

count=0
status=0
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
for id in $ids; do
  count=$((count + 1))
  # shellcheck disable=SC2086
  if ! $DOCKER_CLI logs --since "${HOURS}h" "$id" >>"$tmp" 2>&1; then
    printf '::error::seal-count: could not read the log of %s, so its seals are unknown\n' "$id" >&2
    status=1
  fi
done
printf 'seal-count: %s, the last %sh, %s container(s)\n' "$PROJECT" "$HOURS" "$count"
bun "$ROOT/tools/seal-count/count.mjs" "$tmp" || status=1
exit "$status"
