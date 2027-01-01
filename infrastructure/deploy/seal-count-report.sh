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

count=$(printf '%s\n' "$ids" | grep -c . || true)
failed="$(mktemp)"
trap 'rm -f "$failed"' EXIT
printf 'seal-count: %s, the last %sh, %s container(s)\n' "$PROJECT" "$HOURS" "$count"
printf 'seal-count: NOTE no path carries a client console line (where a seal is written) into a container log, so a zero below is expected and proves nothing about the devices - count a device log by hand (see the header)\n'

# STREAMED: each container's log goes straight into the counter, never into a file or a variable.
# A container whose log cannot be read is said and marks the run failed (the flag file survives the
# pipe's subshell).
{
  for id in $ids; do
    # shellcheck disable=SC2086
    $DOCKER_CLI logs --since "${HOURS}h" "$id" 2>&1 || {
      printf '::error::seal-count: could not read the log of %s, so its seals are unknown\n' "$id" >&2
      echo unreadable >"$failed"
    }
  done
} | bun "$ROOT/tools/seal-count/count.mjs"
counted=${PIPESTATUS[1]}
[ "$counted" -eq 0 ] || exit 1
# The flag is written only by a failed read: a run with an unread log must never pass.
[ ! -s "$failed" ] || exit 1
exit 0
