#!/usr/bin/env bash
# Delete what a routed job leaves on a self-hosted box and the NEXT job would trust: the node and bun
# the setup actions put in the runner's tool cache, bun's own home and cache, npm's cache.
#
# WHY. The two `canari-pve` boxes keep their tool cache and the runner user's home between jobs
# (the registration is persistent). A pull request from a writer, or Dependabot, runs its own
# workflow there: it could replace the `node` or `bun` binary, and a later job on `main` would run
# the planted one. Deleting these paths at the end of every routed job means the next job downloads
# them again instead of inheriting them.
#
# THIS IS HYGIENE, NOT THE BOUNDARY: the step that calls it lives in the pull request's own workflow,
# which the pull request may edit. The boundary is the runner's job-completed hook, which the box's
# owner installs (docs/wiki/cicd.md, "Residual risk of the boxes"). An ALLOWLIST of paths, each under
# a root that must be a non-empty absolute path: it never deletes the tool cache or the home itself.
#
# Inputs (environment): RUNNER_TOOL_CACHE, HOME, and RUNNER_ENVIRONMENT (only `self-hosted` acts; a
# hosted VM is thrown away by itself, so there is nothing to clean).
set -euo pipefail

echo "box-cleanup: RUNNER_ENVIRONMENT=${RUNNER_ENVIRONMENT:-<unset>}" >&2
if [ "${RUNNER_ENVIRONMENT:-}" != "self-hosted" ]; then
  echo "box-cleanup: not a self-hosted runner, nothing to clean" >&2
  exit 0
fi

remove_under() {
  local root="$1"
  shift
  case "$root" in
    /?*) ;;
    *)
      echo "box-cleanup: root '${root}' is empty or not absolute, refusing to delete under it" >&2
      return 0
      ;;
  esac
  local rel
  for rel in "$@"; do
    if [ -e "${root}/${rel}" ]; then
      echo "box-cleanup: removing ${root}/${rel}" >&2
      rm -rf -- "${root:?}/${rel:?}"
    fi
  done
}

remove_under "${RUNNER_TOOL_CACHE:-}" node bun
remove_under "${HOME:-}" .bun .npm
echo "box-cleanup: done" >&2
