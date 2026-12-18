#!/usr/bin/env bash
# Read, from the Actions API, how loaded the self-hosted boxes and the hosted pool are RIGHT NOW.
# ONE implementation, called by `ci-runner.sh` only when it is about to route to the boxes.
#
# Prints two lines:
#   box_queued=<N>      jobs asking for the `canari-pve` label that no runner has picked up yet
#   hosted_queued=<M>   jobs asking for a GitHub-hosted `ubuntu-*` runner that none has picked up yet
# Both are counted over every queued or in-progress run of this repository, EXCEPT the run asking
# (its own jobs do not exist yet, and `changes` is routed from the event alone).
#
# Why these two facts and not a runner's online flag: the runner list needs an administration
# token, which a job's GITHUB_TOKEN never holds. A queued job is a FACT the token can read, and a
# queue on the boxes is exactly what makes a routed job wait.
#
# EVERY LIST IS PAGINATED (100 a page, at most MAX_PAGES): a count read from a truncated page would
# under-report the queue and send jobs to a full box. A list still full at the cap is an unknown,
# like any failed read: exit 1 after naming it, which the caller turns into hosted.
#
# Inputs (environment): GH_TOKEN, REPO, GITHUB_RUN_ID (optional, excluded; the runner sets it),
# API (default https://api.github.com, overridable so a test can point at a local fixture),
# MAX_PAGES (default 10).
set -euo pipefail

api="${API:-https://api.github.com}"
repo="${REPO:-}"
self_run="${GITHUB_RUN_ID:-0}"
max_pages="${MAX_PAGES:-10}"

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

# list_all <path-with-query> <jq-array-path>: print every element of the array across all pages as
# compact JSON lines. Exits 1 (after saying why) on a failed read, a bad payload or a full last page.
list_all() {
  local path="$1" key="$2" page=1 body n
  while [ "$page" -le "$max_pages" ]; do
    body="$(get "${path}&per_page=100&page=${page}")" || {
      echo "ci-box-load: reading ${path} page ${page} failed" >&2
      return 1
    }
    n="$(echo "$body" | jq "${key} | length" | tr -d '\r')" || {
      echo "ci-box-load: the payload of ${path} page ${page} is not the expected JSON" >&2
      return 1
    }
    echo "$body" | jq -c "${key}[]" | tr -d '\r' || {
      echo "ci-box-load: jq could not read ${key} in ${path} page ${page}" >&2
      return 1
    }
    if [ "$n" -lt 100 ]; then
      return 0
    fi
    page=$((page + 1))
  done
  echo "ci-box-load: ${path} is still full after ${max_pages} pages: the count would be truncated" >&2
  return 1
}

ids=""
for status in queued in_progress; do
  echo "ci-box-load: listing ${status} runs" >&2
  runs="$(list_all "actions/runs?status=${status}" '.workflow_runs')" || exit 1
  ids+="$(echo "$runs" | jq -r '.id' | tr -d '\r')"$'\n'
done

box=0
hosted=0
for id in $(echo "$ids" | sort -u); do
  [ -z "$id" ] && continue
  [ "$id" = "$self_run" ] && continue
  jobs="$(list_all "actions/runs/${id}/jobs?filter=latest" '.jobs')" || exit 1
  b="$(echo "$jobs" | jq -s '[.[] | select(.status == "queued" and (.labels | index("canari-pve")))] | length' | tr -d '\r')"
  h="$(echo "$jobs" | jq -s '[.[] | select(.status == "queued" and (.labels | any(startswith("ubuntu-"))))] | length' | tr -d '\r')"
  box=$((box + b))
  hosted=$((hosted + h))
done

echo "ci-box-load: box_queued=${box} hosted_queued=${hosted}" >&2
echo "box_queued=${box}"
echo "hosted_queued=${hosted}"
