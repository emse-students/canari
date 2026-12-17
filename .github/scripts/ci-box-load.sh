#!/usr/bin/env bash
# Read, from the Actions API, how loaded the self-hosted boxes and the hosted pool are RIGHT NOW.
# ONE implementation, called by `ci-runner.sh` only when it is about to route to the boxes.
#
# Prints two lines for the caller to `eval`-free parse:
#   box_queued=<N>      jobs asking for the `canari-pve` label that no runner has picked up yet
#   hosted_queued=<M>   jobs asking for a GitHub-hosted `ubuntu-*` runner that none has picked up yet
# Both are counted over every queued or in-progress run of this repository, EXCEPT the run asking
# (its own jobs do not exist yet, and `changes` is hosted).
#
# Why these two facts and not a runner's online flag: the runner list needs an administration
# token, which a job's GITHUB_TOKEN never holds. A queued job is a FACT the token can read, and a
# queue on the boxes is exactly what makes a routed job wait.
#
# Inputs (environment): GH_TOKEN, REPO, GITHUB_RUN_ID (optional, excluded), API (default
# https://api.github.com, overridable so a test can point at a local fixture).
# Exit 0 with both lines, or exit 1 after naming what failed (the caller treats that as "unknown").
set -euo pipefail

api="${API:-https://api.github.com}"
repo="${REPO:-}"
self_run="${GITHUB_RUN_ID:-0}"

echo "ci-box-load: repo=${repo:-<empty>} excluding run ${self_run}" >&2
if [ -z "$repo" ] || [ -z "${GH_TOKEN:-}" ]; then
  echo "ci-box-load: REPO or GH_TOKEN is empty, so the queues cannot be read" >&2
  exit 1
fi

get() {
  curl -fsS --retry 2 --max-time 20 \
    -H "Authorization: Bearer ${GH_TOKEN}" -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" "${api}/repos/${repo}/$1"
}

ids=""
for status in queued in_progress; do
  echo "ci-box-load: listing ${status} runs" >&2
  page="$(get "actions/runs?status=${status}&per_page=100")" || {
    echo "ci-box-load: the ${status} runs could not be listed" >&2
    exit 1
  }
  ids+="$(echo "$page" | jq -r '.workflow_runs[].id' | tr -d '\r')"$'\n'
done

box=0
hosted=0
for id in $(echo "$ids" | sort -u); do
  [ "$id" = "$self_run" ] && continue
  jobs="$(get "actions/runs/${id}/jobs?per_page=100")" || {
    echo "ci-box-load: the jobs of run ${id} could not be listed" >&2
    exit 1
  }
  b="$(echo "$jobs" | jq '[.jobs[] | select(.status == "queued" and (.labels | index("canari-pve")))] | length' | tr -d '\r')"
  h="$(echo "$jobs" | jq '[.jobs[] | select(.status == "queued" and (.labels | any(startswith("ubuntu-"))))] | length' | tr -d '\r')"
  box=$((box + b))
  hosted=$((hosted + h))
done

echo "ci-box-load: box_queued=${box} hosted_queued=${hosted}" >&2
echo "box_queued=${box}"
echo "hosted_queued=${hosted}"
