#!/usr/bin/env bash
# Asks the RUNNING social-service to push the campus grid into MiConnect now, and fails when MiConnect did
# not take it. (WP-D1b, owner 2026-12-24; docs/wiki/infrastructure/authentik-blueprints.md)
#
# WHY A STEP OF ITS OWN. social-service pushes the grid once at start-up, but on the FIRST deploy that
# carries the grid it starts BEFORE the release applies MiConnect's blueprints: the write flow
# `miconnect-grid-write` does not exist yet, so that push 404s (and during the rolling overlap it can hit the
# previous core, which has no route either). The release then creates the empty group `canari-campus-grid`.
# Nothing would ever retry. So `serve-prod.yml` runs THIS right after "Apply MiConnect's blueprints", then
# `campus-grid-drift.sh` compares what MiConnect holds with the public grid, BEFORE `prod-released` moves.
# Deterministic: one call, one comparison, no timer and no retry loop. Idempotent: pushing the same grid twice
# leaves the same stored copy. A MiConnect rebuilt from its blueprints is repaired the same way (the admin's
# "publish again", then the morning drift report names it).
#
# The call runs INSIDE the social container, where INTERNAL_SECRET already is: the secret never leaves it and
# is never printed.
#
# Usage: publish-campus-grid.sh --path /srv/canari [--environment prod|dev]
set -euo pipefail

ENVIRONMENT="prod"
DEPLOY_PATH=""

while [ $# -gt 0 ]; do
  case "$1" in
  --environment)
    ENVIRONMENT="${2:-}"
    shift 2
    ;;
  --path)
    DEPLOY_PATH="${2:-}"
    shift 2
    ;;
  *)
    printf 'publish-campus-grid: unknown argument %s\n' "$1" >&2
    exit 2
    ;;
  esac
done

[ -n "$DEPLOY_PATH" ] || {
  printf 'publish-campus-grid: --path is required\n' >&2
  exit 2
}
cd "$DEPLOY_PATH" || {
  printf 'publish-campus-grid: %s does not exist\n' "$DEPLOY_PATH" >&2
  exit 1
}

COMPOSE_FILE="infrastructure/docker-compose.${ENVIRONMENT}.yml"
ENV_FILE="infrastructure/.env"
for f in "$COMPOSE_FILE" "$ENV_FILE"; do
  [ -f "$f" ] || {
    printf '::error::publish-campus-grid: %s/%s is missing\n' "$DEPLOY_PATH" "$f" >&2
    exit 1
  }
done

# Same resolution as deploy-environment.sh and verify-secrets.sh.
if docker info >/dev/null 2>&1; then
  DOCKER_CLI="docker"
elif sudo -n docker info >/dev/null 2>&1; then
  DOCKER_CLI="sudo docker"
else
  printf 'publish-campus-grid: cannot reach the Docker daemon as %s\n' "$(whoami)" >&2
  exit 1
fi

printf 'publish-campus-grid: asking social-service to push the grid into MiConnect (%s)\n' "$ENVIRONMENT"
# shellcheck disable=SC2016 # the single quotes are the point: this is JavaScript for bun, not shell
if $DOCKER_CLI compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T social-service bun -e '
const url = "http://127.0.0.1:" + (process.env.PORT || "3014") + "/api/internal/grid/publish";
const res = await fetch(url, { method: "POST", headers: { "x-internal-secret": process.env.INTERNAL_SECRET || "" } });
const body = await res.text();
console.log("social-service answered " + res.status + (res.ok ? "" : " " + body.slice(0, 300)));
process.exit(res.status === 204 ? 0 : 1);
'; then
  printf 'publish-campus-grid: MiConnect was given the grid\n'
else
  printf '::error title=MiConnect campus grid::MiConnect did not take the grid social-service pushed - sign-up would offer none; read the line above\n' >&2
  exit 1
fi
