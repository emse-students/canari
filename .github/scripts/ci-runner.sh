#!/usr/bin/env bash
# Decide which runner the long Linux jobs of ci.yml take. ONE implementation: the `changes` job
# calls it once, every routed job reads its `runner` output in `runs-on` (never a copy of the rule).
#
# Prints one line, `runner=<JSON>`, for $GITHUB_OUTPUT:
#   - the self-hosted runner's label (a JSON array) when BOTH hold:
#       (a) the run is not a pull request from a fork: the event is not `pull_request`, or the head
#           repository is this repository. A fork's code must NEVER reach the box.
#       (b) the repository variable CANARI_SELF_HOSTED is exactly `on` (the declared switch).
#   - `"ubuntu-24.04"` otherwise.
# The label is `canari-pve` ALONE, and the box is registered without the default labels: the estate's
# deploy and monitor jobs ask for the bare `self-hosted`, so a test box carrying that label would be
# handed them, and a test job asking for it could land on the runner that reaches production.
#
# Inputs (environment): EVENT_NAME, HEAD_REPO (the pull request's head repository, empty for any
# other event), REPO (this repository), SWITCH (the variable's value, empty when unset).
# See docs/wiki/cicd.md#the-long-linux-jobs-run-on-a-self-hosted-runner-when-the-switch-is-on-2026-12-16.
set -euo pipefail

event="${EVENT_NAME:-}"
head_repo="${HEAD_REPO:-}"
repo="${REPO:-}"
switch="${SWITCH:-}"

hosted='"ubuntu-24.04"'
self='["canari-pve"]'

echo "ci-runner: event=${event:-<empty>} head_repo=${head_repo:-<none>} repo=${repo:-<empty>} switch=${switch:-<unset>}" >&2

if [ -z "$event" ] || [ -z "$repo" ]; then
  echo "ci-runner: EVENT_NAME or REPO is empty, so no decision can be trusted: GitHub-hosted" >&2
  echo "runner=$hosted"
  exit 0
fi

if [ "$event" = "pull_request" ] && [ "$head_repo" != "$repo" ]; then
  echo "ci-runner: pull request from '${head_repo:-<unknown>}', not from this repository: GitHub-hosted (forks never reach the self-hosted runner)" >&2
  echo "runner=$hosted"
  exit 0
fi

if [ "$switch" != "on" ]; then
  echo "ci-runner: CANARI_SELF_HOSTED is not 'on' (declared switch): GitHub-hosted" >&2
  echo "runner=$hosted"
  exit 0
fi

echo "ci-runner: same-repository run and the switch is on: self-hosted" >&2
echo "runner=$self"
