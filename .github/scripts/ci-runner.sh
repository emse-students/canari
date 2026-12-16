#!/usr/bin/env bash
# Decide which runner the SHORT Linux jobs of ci.yml take (the long ones are a literal ubuntu-24.04:
# on the box they run slower than hosted, so routing them lengthens a run). ONE implementation: the `changes` job
# calls it once, every routed job reads its `runner` output in `runs-on` (never a copy of the rule).
#
# Prints one line, `runner=<JSON>`, for $GITHUB_OUTPUT:
#   - the self-hosted runner's label (a JSON array) when BOTH hold:
#       (a) the event is `push`, `workflow_dispatch`, or a `pull_request` whose head repository is
#           this repository (any other event, and any fork, is refused). A fork's code must NEVER
#           reach the box.
#       (b) the repository variable CANARI_SELF_HOSTED is exactly `on` (the declared switch).
#   - `"ubuntu-24.04"` otherwise.
# The label is `canari-pve` ALONE, and the box is registered without the default labels: the estate's
# deploy and monitor jobs ask for the bare `self-hosted`, so a test box carrying that label would be
# handed them, and a test job asking for it could land on the runner that reaches production.
#
# Inputs (environment): EVENT_NAME, HEAD_REPO (the pull request's head repository, empty for any
# other event), REPO (this repository), SWITCH (the variable's value, empty when unset).
# See docs/wiki/cicd.md#the-short-linux-jobs-run-on-a-self-hosted-runner-when-the-switch-is-on-2026-12-16.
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

# An ALLOWLIST of events, not a denylist of the fork one: any other trigger (`pull_request_target`,
# `workflow_run`, `issue_comment`, a future one) can carry a stranger's code or a stranger's input
# with no head repository to compare, so it never reaches the box.
case "$event" in
  pull_request | push | workflow_dispatch) ;;
  *)
    echo "ci-runner: event '${event}' is not one of pull_request, push, workflow_dispatch: GitHub-hosted" >&2
    echo "runner=$hosted"
    exit 0
    ;;
esac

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
