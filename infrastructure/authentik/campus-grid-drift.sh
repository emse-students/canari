#!/usr/bin/env bash
# DOES MICONNECT HOLD THE GRID CANARI PUBLISHES? Read-only. (WP-D1b, owner 2026-12-24)
#
#   campus-grid-drift.sh <public grid url or file> [worker container]
#
# Canari PUSHES its campus and formation grid into MiConnect (the group `canari-campus-grid`, written through
# the flow `miconnect-grid-write`, 85-campus-grid.yaml), and the enrolment reads that copy. This compares the
# stored copy with what Canari publishes (`GET /api/public/campus-grid`, or a file in a test) and fails when they
# differ or the copy is missing: the sign-up page would offer a grid the platform settings no longer say. Run
# daily by `scheduled.yml` (job `drift`) against production, and by test-blueprints.sh against the test
# instance. It also has MiConnect evaluate the enrolment's three stored expressions against that grid (read-only,
# campus-grid-drift.py). Prints `CAMPUS-GRID-OK` or one `FINDING` per problem; ids and counts only.
#
# Exit: 0 clean; 1 a finding or no verdict.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
source_of_grid="${1:?usage: campus-grid-drift.sh <public grid url or file> [worker container]}"
container="${2:-}"
if [ -z "$container" ]; then
  # As blueprint-drift.sh: production's worker, found by its compose labels.
  container="$(docker ps -q --filter label=com.docker.compose.project=miconnect --filter label=com.docker.compose.service=worker 2>/dev/null || true)"
  if [ "$(printf '%s\n' "$container" | grep -c .)" -ne 1 ]; then
    echo "::error title=MiConnect campus grid::expected exactly one running worker in compose project miconnect, found $(printf '%s\n' "$container" | grep -c .) - no verdict"
    exit 1
  fi
fi

# shellcheck source-path=SCRIPTDIR
# shellcheck source=ak-shell.sh
. "$here/ak-shell.sh"

case "$source_of_grid" in
  http://* | https://*) public="$(curl -fsS --max-time 20 "$source_of_grid")" ;;
  *) public="$(cat "$source_of_grid")" ;;
esac || {
  echo "::error title=MiConnect campus grid::Canari's public grid could not be read - no verdict"
  exit 1
}
if ! grep -q '"campuses"' <<<"$public"; then
  echo "::error title=MiConnect campus grid::what was read as Canari's public grid is not a grid - no verdict"
  exit 1
fi

output="$({
  echo "import base64"
  printf "PUBLIC = base64.b64decode('%s').decode('utf-8')\n" "$(printf '%s' "$public" | base64 -w0)"
  cat "$here/campus-grid-drift.py"
} | run_ak_shell "$container" 2>&1)" || true
printf '%s\n' "$output" | grep -E '^(FINDING|CAMPUS-GRID-OK|MiConnect holds|Enrolment expressions|[0-9]+ finding)' || true
if grep -qx 'CAMPUS-GRID-OK' <<<"$output"; then
  exit 0
fi
if grep -q '^FINDING' <<<"$output"; then
  echo "::error title=MiConnect campus grid::the enrolment does not offer what Canari publishes - read the FINDING lines above"
else
  printf '%s\n' "$output" | tail -n 15
  echo "::error title=MiConnect campus grid::no verdict - the check did not run to its end"
fi
exit 1
