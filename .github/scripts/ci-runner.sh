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
#       (b) the repository variable CANARI_SELF_HOSTED is `on`, case ignored (the declared switch). GitHub's own
#           `==` in `changes`'s runs-on ignores case and cannot be made to care, so this side does the
#           same: one rule, asserted by evaluating that expression in ci-runner.test.mjs.
#       (c) the boxes are not backlogged while hosted has room: a FACT read now, not a timeout.
#           Both runners take ONE job at a time, so a queue on them is a wait with no end in sight
#           while hosted capacity may be free. `ci-box-load.sh` reads the queued jobs asking for
#           `canari-pve` (BOX_QUEUED) and for a hosted `ubuntu-*` runner (HOSTED_QUEUED). The boxes
#           are refused when BOX_QUEUED > BOX_QUEUE_MAX (default 6: about two minutes for two boxes)
#           AND HOSTED_QUEUED < HOSTED_QUEUE_BUSY (default 20: one full wave of the hosted
#           concurrency, so hosted is itself saturated and the boxes are the shorter queue).
#           A load that cannot be read is refused too (hosted, named loudly): routing blind is how a
#           job waits for ever. An OFFLINE box shows no queue until its first job is stuck, so that
#           case stays the declared switch (set CANARI_SELF_HOSTED to off).
#   - `"ubuntu-24.04"` otherwise.
# The label is `canari-pve` ALONE, and the box is registered without the default labels: the estate's
# deploy and monitor jobs ask for the bare `self-hosted`, so a test box carrying that label would be
# handed them, and a test job asking for it could land on the runner that reaches production.
#
# Inputs (environment): EVENT_NAME, HEAD_REPO (the pull request's head repository, empty for any
# other event), REPO (this repository), SWITCH (the variable's value, empty when unset), and for (c)
# either BOX_QUEUED and HOSTED_QUEUED (given, as a test does) or GH_TOKEN, which makes the script
# read them itself, only once every check above passed (a fork never reaches the API call).
# See docs/wiki/cicd.md#the-short-linux-jobs-run-on-a-self-hosted-runner-when-the-switch-is-on.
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

# Repository names are compared the way GitHub compares them (case ignored: one owner cannot hold two
# names differing by case, and the expression of `changes` cannot do otherwise).
if [ "$event" = "pull_request" ] && [ "${head_repo,,}" != "${repo,,}" ]; then
  echo "ci-runner: pull request from '${head_repo:-<unknown>}', not from this repository: GitHub-hosted (forks never reach the self-hosted runner)" >&2
  echo "runner=$hosted"
  exit 0
fi

if [ "${switch,,}" != "on" ]; then
  echo "ci-runner: CANARI_SELF_HOSTED is not 'on' (declared switch): GitHub-hosted" >&2
  echo "runner=$hosted"
  exit 0
fi

box_queued="${BOX_QUEUED:-}"
hosted_queued="${HOSTED_QUEUED:-}"
if [ -z "$box_queued" ] || [ -z "$hosted_queued" ]; then
  echo "ci-runner: reading the queues of the boxes and of hosted" >&2
  if load="$(bash "$(dirname "$0")/ci-box-load.sh")"; then
    box_queued="$(echo "$load" | sed -n 's/^box_queued=//p')"
    hosted_queued="$(echo "$load" | sed -n 's/^hosted_queued=//p')"
  fi
fi
if ! [[ "$box_queued" =~ ^[0-9]+$ && "$hosted_queued" =~ ^[0-9]+$ ]]; then
  echo "::warning title=CI runner::the queues could not be read (box_queued='${box_queued}' hosted_queued='${hosted_queued}'): GitHub-hosted, because routing blind to two single-job boxes can wait for ever" >&2
  echo "runner=$hosted"
  exit 0
fi

box_max="${BOX_QUEUE_MAX:-6}"
hosted_busy="${HOSTED_QUEUE_BUSY:-20}"
echo "ci-runner: box_queued=${box_queued} (max ${box_max}) hosted_queued=${hosted_queued} (busy from ${hosted_busy})" >&2
if [ "$box_queued" -gt "$box_max" ] && [ "$hosted_queued" -lt "$hosted_busy" ]; then
  echo "ci-runner: the boxes have a queue and hosted has room: GitHub-hosted" >&2
  echo "runner=$hosted"
  exit 0
fi

echo "ci-runner: same-repository run, the switch is on and the boxes are not the longer queue: self-hosted" >&2
echo "runner=$self"
