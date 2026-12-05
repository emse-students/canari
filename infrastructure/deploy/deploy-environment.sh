#!/usr/bin/env bash
#
# Deploys ONE Canari estate on the machine it runs on. Production and dev.canari-emse.fr differ by
# the arguments below and by nothing else.
#
# WHY IT IS A SCRIPT AND NOT A WORKFLOW STEP. `cd.yml`'s deploy job is ~780 lines of shell embedded
# in YAML, which can be run by exactly one thing: a push to `main` that deploys production. So it has
# never been tested, only used - and a second environment could not reuse a line of it without
# copying it, which is how `cd-dev.yml` reached 734 lines that had never worked. As a script it takes
# the environment as an argument and can be read, linted (`shellcheck -x`, in CI) and reasoned about.
#
# THE ORDER OF THE TWO SCRIPTS IN THIS DIRECTORY IS LOAD-BEARING. `render-env.sh` runs FIRST and
# refuses to write anything if a required secret is missing; only then does this script start
# containers. That way an incomplete environment fails while the previous deployment is still up,
# rather than starting a half-configured estate. This script therefore does NOT render: it requires
# the file, so the secrets never need to be in its own environment.
#
# WHAT IT IS NOT. It does not build images, it does not decide what changed, and it does not move the
# deployed-commit tag - all three need credentials or context that belong to the workflow. It takes a
# tag that already exists in the registry and makes the estate run it.
#
# Usage:
#   deploy-environment.sh --environment prod|dev --path /srv/canari --tag v1.0.4 \
#     [--pull-services "core-service frontend"] [--registry ghcr.io] [--image-prefix owner/repo]
#
# GHCR_USERNAME and GHCR_TOKEN are read from the environment when present; without them the script
# assumes the daemon is already authenticated and says so.

set -euo pipefail

ENVIRONMENT=""
DEPLOY_PATH=""
TAG=""
PULL_SERVICES=""
REGISTRY="ghcr.io"
IMAGE_PREFIX="emse-students/canari"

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
  --tag)
    TAG="${2:-}"
    shift 2
    ;;
  --pull-services)
    PULL_SERVICES="${2:-}"
    shift 2
    ;;
  --registry)
    REGISTRY="${2:-}"
    shift 2
    ;;
  --image-prefix)
    IMAGE_PREFIX="${2:-}"
    shift 2
    ;;
  *)
    printf 'deploy-environment: unknown argument %s\n' "$1" >&2
    exit 2
    ;;
  esac
done

case "$ENVIRONMENT" in
prod)
  COMPOSE_FILE="infrastructure/docker-compose.prod.yml"
  # The host port the estate's nginx is published on. Read from .env below when it says otherwise;
  # this is only the fallback. It was 80 - the compose file's own default, written when production
  # had a machine to itself. On the shared host 80 belongs to the host's nginx and 8080 to another local service,
  # so a fallback that fires here must name the port production actually answers on.
  DEFAULT_FRONTEND_PORT=8081
  ;;
dev)
  COMPOSE_FILE="infrastructure/docker-compose.dev.yml"
  DEFAULT_FRONTEND_PORT=3080
  ;;
*)
  printf 'deploy-environment: --environment must be prod or dev (got "%s")\n' "$ENVIRONMENT" >&2
  exit 2
  ;;
esac

[ -n "$DEPLOY_PATH" ] || {
  printf 'deploy-environment: --path is required\n' >&2
  exit 2
}
# The compose files require TAG with `${TAG:?}`, so an empty one fails at `up` with a message about
# a variable rather than about a deployment. Refuse here, where the message can say what to pass.
[ -n "$TAG" ] || {
  printf 'deploy-environment: --tag is required - the compose files have no default\n' >&2
  exit 2
}

cd "$DEPLOY_PATH" || {
  printf 'deploy-environment: %s does not exist\n' "$DEPLOY_PATH" >&2
  exit 1
}

[ -f "$COMPOSE_FILE" ] || {
  printf 'deploy-environment: %s not found under %s - is this the right checkout?\n' \
    "$COMPOSE_FILE" "$DEPLOY_PATH" >&2
  exit 1
}

# The estate is identified by the compose file's own `name:`, not by the directory or by a `-p` this
# script passes. Read it back and SAY it: the two deployed files sit in one directory, and a missing
# `name:` used to mean dev silently joined production's project and its volumes.
PROJECT="$(grep -E '^name:[[:space:]]*' "$COMPOSE_FILE" | sed -n 1p |
  sed 's/^name:[[:space:]]*//; s/[[:space:]]*$//' || true)"
[ -n "$PROJECT" ] || {
  printf 'deploy-environment: %s declares no top-level "name:" - refusing, because its project would then be named after its directory, which is shared with the other deployed estate\n' \
    "$COMPOSE_FILE" >&2
  exit 1
}

ENV_FILE="infrastructure/.env"
[ -f "$ENV_FILE" ] || {
  printf '::error::%s/%s is missing - render-env.sh must run before this script\n' \
    "$DEPLOY_PATH" "$ENV_FILE" >&2
  exit 1
}

printf '\n=== deploying the %s estate ===\n' "$ENVIRONMENT"
printf '  path      %s\n' "$DEPLOY_PATH"
printf '  compose   %s\n' "$COMPOSE_FILE"
printf '  project   %s\n' "$PROJECT"
printf '  tag       %s\n' "$TAG"
printf '  commit    %s\n' "$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
printf '  user      %s\n\n' "$(whoami)"

# ── Docker access ────────────────────────────────────────────────────────────
# The runner user may or may not be in the docker group; both estates deploy the same way.
if docker info >/dev/null 2>&1; then
  DOCKER_CLI="docker"
elif sudo -n docker info >/dev/null 2>&1; then
  DOCKER_CLI="sudo docker"
else
  printf 'deploy-environment: cannot reach the Docker daemon as %s\n' "$(whoami)" >&2
  id >&2 || true
  ls -l /var/run/docker.sock >&2 || true
  printf 'The runner user must be in the docker group or have passwordless sudo for docker.\n' >&2
  exit 1
fi
printf 'docker access: %s\n' "$DOCKER_CLI"

# Every compose invocation in this script goes through this, so the file and the environment are
# named once. `--env-file` is explicit rather than relying on the cwd: compose's implicit `.env`
# lookup is relative to the compose file's directory, which happens to be right here and would
# silently become wrong if either file moved.
dc() {
  $DOCKER_CLI compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

export REGISTRY IMAGE_PREFIX TAG

# ── The registry is OBSERVED, never owned ────────────────────────────────────
# A deploy can fail for a reason it OWNS - a migration refused, a container that will not start,
# `/api/version` unanswered - or for one it merely OBSERVED: the registry. Run 33633156004
# (2026-09-02) failed in 16 s on `TLS handshake timeout` to ghcr.io, after every image had been
# built and pushed, and reported the same red run as a broken change. On dev that means the
# pre-release silently did not reach the estate; on production, a release that did not happen.
#
# So the two registry steps - login and pull - go through this, which does two things and no more:
# re-attempts a transport hiccup a bounded number of times (the delays are the list below, so it
# terminates by construction), and when the registry still does not answer, says THAT, in its own
# annotation title and with its own exit code, 75 (EX_TEMPFAIL) - so a reader, or the run summary,
# tells "the registry was unreachable" from "the change is broken" without opening the log. A pull
# of an image that does not exist fails the same way after the same attempts; the title says
# "registry or image" because only the log line separates the two, and this never parses it.
REGISTRY_RETRY_DELAYS="${REGISTRY_RETRY_DELAYS:-5 15 45}"

# with_registry_retry <what> <command...> - runs the command, re-attempting after each delay.
with_registry_retry() {
  local what="$1" attempt=1 delay
  shift
  if "$@"; then return 0; fi
  for delay in $REGISTRY_RETRY_DELAYS; do
    printf '%s failed (attempt %s) - the registry is observed, not owned; retrying in %ss\n' \
      "$what" "$attempt" "$delay" >&2
    sleep "$delay"
    attempt=$((attempt + 1))
    if "$@"; then return 0; fi
  done
  printf '::error title=Registry unreachable - not a broken change::%s failed %s times against %s. Nothing about this release was deployed or changed; re-run the deploy once the registry answers.\n' \
    "$what" "$attempt" "$REGISTRY" >&2
  exit 75
}

ghcr_login() {
  printf '%s' "$GHCR_TOKEN" | $DOCKER_CLI login "$REGISTRY" -u "$GHCR_USERNAME" --password-stdin
}

# ── GHCR ─────────────────────────────────────────────────────────────────────
if [ -n "${GHCR_TOKEN:-}" ] && [ -n "${GHCR_USERNAME:-}" ]; then
  with_registry_retry "docker login" ghcr_login
  printf 'authenticated to %s\n' "$REGISTRY"
else
  printf 'no GHCR credentials passed - assuming the daemon is already authenticated to %s\n' "$REGISTRY"
fi

# ── The host port this estate answers on ─────────────────────────────────────
FRONTEND_HOST_PORT="$(grep -E '^FRONTEND_HOST_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
[ -n "$FRONTEND_HOST_PORT" ] || FRONTEND_HOST_PORT="$DEFAULT_FRONTEND_PORT"
printf 'frontend host port: %s\n' "$FRONTEND_HOST_PORT"

# ── Pull ─────────────────────────────────────────────────────────────────────
# Only what changed, when the caller knows. `latest`-style tags are mutable, so a service whose image
# did not change is already the right one; a service whose image did change must be re-pulled or
# `up -d` sees no reason to recreate it.
#
# THE CALLER PASSES WHAT THE RELEASE BUILT, AND AN ESTATE PULLS WHAT IT RUNS. `build.yml` builds one
# set for both estates, and production runs a service dev does not (`adminer`, absent from dev by
# design - `compose-wiring.test.sh` names it), so `compose pull` would refuse the unknown name. Each
# built service this estate's compose file does not declare is named here, never dropped silently.
if [ -n "$PULL_SERVICES" ]; then
  declared_services="$(dc config --services)"
  pulled=""
  for service in $PULL_SERVICES; do
    if grep -qx "$service" <<<"$declared_services"; then
      pulled="$pulled $service"
    else
      printf 'built by this release, not run by the %s estate, so not pulled: %s\n' "$ENVIRONMENT" "$service"
    fi
  done
  PULL_SERVICES="${pulled# }"
fi
if [ -n "$PULL_SERVICES" ]; then
  printf '\npulling changed images: %s\n' "$PULL_SERVICES"
  # shellcheck disable=SC2086 # deliberate word splitting: the caller passes a service list
  with_registry_retry "image pull" dc pull $PULL_SERVICES
else
  printf '\nno service image changes were reported - not pulling\n'
fi

# ── How each service may be replaced, and the proxies' replica lists ─────────
# Read BEFORE ANY `up`, for two reasons. A declaration two replicas could not honour is refused while
# nothing has changed. And the frontend, the edge and the mesh include their replica list unconditionally, so a
# list that does not exist - a fresh host, a lost directory - is a proxy that cannot start:
# rotation_seed writes every list in its resting form (each service by its DNS name) first.
#
# Where rolling.sh writes the lists: inside edge/, which the edge and the mesh already mount, and mounted
# read-only into the frontend as /etc/nginx/targets (both compose files). Not tracked by git, so
# `git reset --hard` leaves the lists the running proxies were reloaded on. edge/rotation/ holds the
# `upstream` lists of 1.6.2, which this library never touches: a frontend of that release still reads
# them on the first deploy carrying the targets, and its library rewrites them on a rollback.
# docs/wiki/cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to.
ROTATION_DIR="$DEPLOY_PATH/infrastructure/edge/targets"
# shellcheck source-path=SCRIPTDIR source=../lib/rolling.sh
. "$DEPLOY_PATH/infrastructure/lib/rolling.sh"
# WHATEVER ENDS THIS SCRIPT puts a list a replacement had taken out back at rest, and says so: a
# failure, `set -e`, a cancelled job or a dropped session. A signal becomes an exit, so the EXIT trap
# runs for it too (bash runs no EXIT trap on a signal it has no trap for). Best effort - a proxy that
# cannot be reloaded now is reloaded by the next deploy's rotation_seed, first.
trap 'rotation_restore_in_flight "the deploy exited (status $?)" || true' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

printf '\nreading how each service may be replaced\n'
REPLACE_PLAN="$(dc config --format json | python3 "$DEPLOY_PATH/infrastructure/lib/replace-modes.py" "${REGISTRY}/${IMAGE_PREFIX}/")" || {
  printf '::error::%s declares a service this deploy cannot replace safely - see the lines above; nothing was changed\n' \
    "$COMPOSE_FILE" >&2
  exit 1
}
printf '%s\n' "$REPLACE_PLAN"
rotation_seed <<<"$REPLACE_PLAN" || {
  printf '::error::the replica lists in %s could not be written or loaded - nothing was changed\n' "$ROTATION_DIR" >&2
  exit 1
}

# ── A pinned image the host does not hold is fetched HERE, before any `up` ───
# The pull above names only what the release built. A pinned service (a datastore, the edge) names
# an image by digest that this repository does not build, and the day that digest moves the host
# does not hold it: `up -d` would then fetch it itself, as an unnamed side effect of the step that
# replaces the database - outside `with_registry_retry`, so a registry that hiccups reads as a
# broken change (exit 1, not 75) and is not re-attempted. Asked of the daemon as a fact (`image
# inspect`), so an ordinary release pulls nothing here and reaches no registry for these images.
#
# pinned_services_missing_image - reads the replacement plan on stdin, prints each pinned service
# whose image the daemon does not hold, one per line.
pinned_services_missing_image() {
  local service mode image
  while read -r service mode _ _ image; do
    [ "$mode" = pinned ] || continue
    case "$image" in "" | "-") continue ;; esac
    $DOCKER_CLI image inspect "$image" >/dev/null 2>&1 || printf '%s\n' "$service"
  done
}

PINNED_TO_PULL="$(pinned_services_missing_image <<<"$REPLACE_PLAN" | tr '\n' ' ')"
PINNED_TO_PULL="${PINNED_TO_PULL% }"
if [ -n "$PINNED_TO_PULL" ]; then
  printf '\npulling pinned images this host does not hold yet: %s\n' "$PINNED_TO_PULL"
  # The assignment lasts for this one call: these images come from their own registries, and the
  # annotation of a failure names what did not answer.
  # shellcheck disable=SC2086 # deliberate word splitting: a service list
  REGISTRY="the registry of a pinned image ($PINNED_TO_PULL)" \
    with_registry_retry "pinned image pull" dc pull $PINNED_TO_PULL
else
  printf '\nevery pinned image is already on this host - not pulling\n'
fi

# ── The database first, and its migrations BEFORE any application service ──────
# Services used to start first and migrate after, so a deploy had a window in which new code met the
# old schema: `relation "spaces" does not exist` and `column "Post.publishedAt" does not exist`
# were logged by production at 12:16:59 on 2026-10-07, the release that shipped migration 074-075.
# Only postgres is brought up here; the rest of the estate follows once the schema is current.
# ── Keep the logs of what this deploy is about to replace ────────────────────
# `up -d` RECREATES a container, and a container's log dies with it. This is the last moment the
# old containers exist; docs/wiki/infrastructure/logging.md.
# shellcheck source-path=SCRIPTDIR source=../lib/archive-logs.sh
. "$DEPLOY_PATH/infrastructure/lib/archive-logs.sh"
archive_logs "$DOCKER_CLI" "$PROJECT" "$LOG_ARCHIVE_ROOT" 10

dc up -d postgres

# POSTGRES_USER comes from the .env this estate was just rendered with, not from a second copy of the
# secret: two sources for one value is two things to keep in step.
POSTGRES_USER="$(grep -E '^POSTGRES_USER=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
[ -n "$POSTGRES_USER" ] || {
  printf '::error::POSTGRES_USER is absent from %s, so no migration can be run\n' "$ENV_FILE" >&2
  exit 1
}

printf '\nwaiting for PostgreSQL\n'
pg_ready=0
for i in $(seq 1 30); do
  if dc exec -T postgres pg_isready -U "$POSTGRES_USER" -d auth_db >/dev/null 2>&1; then
    pg_ready=1
    break
  fi
  printf '  not ready yet (%s/30)\n' "$i"
  sleep 2
done
if [ "$pg_ready" -ne 1 ]; then
  printf '::error::PostgreSQL did not accept a connection within 60s\n' >&2
  dc logs --tail 50 postgres || true
  exit 1
fi
printf 'PostgreSQL is ready\n'

psql() {
  dc exec -T postgres psql -U "$POSTGRES_USER" -d auth_db -v ON_ERROR_STOP=1 "$@"
}

# The ledger, its precondition and the loop live in `infrastructure/lib/migrations.sh`, shared with
# the dev refresh, which replaces this database and must end on the same schema a deploy leaves.
# shellcheck source-path=SCRIPTDIR source=../lib/migrations.sh
. "$DEPLOY_PATH/infrastructure/lib/migrations.sh"

# THE BACKUP RIGHT BEFORE A MIGRATION THE OWNER APPROVED (owner, 2026-11-01). The loop calls this
# before each held file `migration-approvals.txt` approves, and applies nothing more if it fails. The
# dump is the nightly backup's own (`dump-auth-db.sh`), so a restore reads it the same way; it lands
# in `pre-migration/` under the directory THIS account's crontab names for the nightly backup (no
# default: an unnamed directory refuses), named after the estate and the migration.
# shellcheck source-path=SCRIPTDIR source=../backup/dump-auth-db.sh
. "$DEPLOY_PATH/infrastructure/backup/dump-auth-db.sh"
migration_backup() {
  pre_migration_backup "$1" "$PROJECT" dc
}

apply_migrations

# ── Replace every service, without taking the estate off the air ─────────────
# It used to be ONE `dc up -d --remove-orphans`, which recreates every container whose image moved -
# every service this repository builds, at every release - by stopping the old one before the new one
# had booted: 502 for the minute or two that took (backlog, 2026-10-09). Each service now declares how
# it may be replaced, `replace-modes.py` refuses a declaration two replicas could not honour and orders
# the services by `depends_on`, and `rolling.sh` starts each new replica beside the old one before
# retiring it. docs/wiki/cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to.
#
# on_port_conflict <service> - the one repair this script may make by itself, called by rolling.sh
# when a service holding a host port cannot start. A stale container of THIS estate's own entry point
# can hold the port after a previous deploy was killed - the edge, or the frontend that held the port
# until 2026-10-17. The allowlist is narrow on purpose: this project's own label AND one of those two
# services. Anything else on that port is somebody else's container, and the deploy stops rather
# than removing it.
on_port_conflict() {
  local conflicts foreign=0 cid service name owner
  conflicts="$($DOCKER_CLI ps -a --filter "publish=$FRONTEND_HOST_PORT" \
    --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Names}} {{.Label "com.docker.compose.project"}}' || true)"
  if [ -z "$conflicts" ]; then
    printf '::error::%s did not start and nothing holds host port %s - the failure is not a port conflict\n' \
      "$1" "$FRONTEND_HOST_PORT" >&2
    return 1
  fi
  # fd 3 for the same reason as `apply_migrations`: this body runs docker commands, and one
  # `compose exec` added here would silently eat the rest of the list.
  while IFS=' ' read -r cid service name owner <&3; do
    [ -n "$cid" ] || continue
    if [ "$owner" = "$PROJECT" ] && { [ "$service" = edge ] || [ "$service" = frontend ]; }; then
      printf 'removing this estate'"'"'s own stale %s holding port %s: %s (%s)\n' \
        "$service" "$FRONTEND_HOST_PORT" "$name" "$cid"
      $DOCKER_CLI rm -f "$cid" >/dev/null
    else
      printf '::error::host port %s is held by %s (service %s, project %s) which this estate does not own\n' \
        "$FRONTEND_HOST_PORT" "$name" "${service:-none}" "${owner:-none}" >&2
      foreign=1
    fi
  done 3<<<"$conflicts"
  [ "$foreign" -eq 0 ] || {
    printf '::error::resolve the host port %s conflict and redeploy\n' "$FRONTEND_HOST_PORT" >&2
    return 1
  }
}

if ! replace_services <<<"$REPLACE_PLAN"; then
  printf '::error::the estate was not fully replaced - every service before the failing one runs the new release, the failing one and those after it still run the previous one\n' >&2
  dc ps --all || true
  exit 1
fi

# THE EDGE AND THE MESH ARE NOT REPLACED, SO THEIR CONFIGURATIONS ARE RELOADED: `edge/` is
# bind-mounted from this checkout, which `git reset --hard` has just moved. `nginx -t` first, so a
# broken file is refused by a test while the running configuration keeps serving; `-s reload` is
# graceful - the old workers finish their connections, and the listening sockets pass to the new ones.
printf '\nreloading the edge configuration\n'
dc exec -T edge nginx -t -c /etc/nginx/edge/nginx.conf
dc exec -T edge nginx -s reload -c /etc/nginx/edge/nginx.conf
printf '\nreloading the mesh configuration\n'
dc exec -T mesh nginx -t -c /etc/nginx/edge/mesh.conf
dc exec -T mesh nginx -s reload -c /etc/nginx/edge/mesh.conf

# Anything this file no longer declares (`--remove-orphans`), and nothing else: every declared service
# is already running what this release asked for, and `--no-recreate` keeps this from replacing any
# of them the old way.
dc up -d --no-recreate --remove-orphans
printf 'containers started\n'


# ── Every service must be running ────────────────────────────────────────────
# THE LIST IS DERIVED FROM THE COMPOSE FILE, AND WHAT IS WRITTEN DOWN IS WHAT MAY BE ABSENT. The
# workflow this replaces named ten services by hand, and the shape of that list is the defect: on
# 2026-09-01 it named seven application services and none of the three datastores they all depend on,
# while a postgres major crossing crash-looped the only database for 33 minutes. The datastores were
# then added - and `frontend-ssr` was in NEITHER version, so an estate whose server-side renderer
# never came up would still have deployed green.
#
# Inverting it fixes the class rather than the instance: everything the compose file declares is
# required, and a service is exempt only by being named here. A service added later is covered on the
# day it is declared, by whoever declares it. `adminer` is the exemption production actually needs -
# a database console, whose absence breaks nothing a member can see.
NON_CRITICAL="adminer"

declared="$(dc config --services | sort)"
critical=""
for service in $declared; do
  exempt=0
  for skip in $NON_CRITICAL; do
    [ "$service" = "$skip" ] && exempt=1
  done
  [ "$exempt" -eq 0 ] && critical="$critical $service"
done
# shellcheck disable=SC2086
printf '\nrequiring %s service(s) to be running:%s\n' "$(printf '%s\n' $critical | wc -l | tr -d ' ')" "$critical"

# `Restarting` is fatal here and safe to treat as such: an ordinary `up -d` recreate goes
# Created -> Running, and Docker reports `Restarting` only after a non-zero exit brought the restart
# policy in. So it is never a transient state on a healthy deploy.
critical_pattern="$(printf '%s' "$critical" | tr ' ' '|' | sed 's/^|//; s/|$//')"

ready=0
for _ in $(seq 1 36); do
  running="$(dc ps --status running --services || true)"
  all="$(dc ps --all || true)"

  if printf '%s' "$all" | grep -E "($critical_pattern)" | grep -E 'Restarting|Exit|Dead|unhealthy' >/dev/null; then
    printf '::error::a required service is restarting, exited, dead or unhealthy\n' >&2
    printf '%s\n' "$all"
    exit 1
  fi

  missing=""
  for service in $critical; do
    grep -qx "$service" <<<"$running" || missing="$missing $service"
  done

  if [ -z "$missing" ]; then
    ready=1
    break
  fi
  sleep 5
done

if [ "$ready" -ne 1 ]; then
  printf '::error::timed out waiting for:%s\n' "$missing" >&2
  dc ps --all || true
  exit 1
fi
printf 'every required service is running\n'

# ── Health ───────────────────────────────────────────────────────────────────
# THE CONTAINERS STARTING IS NOT THE SITE ANSWERING, which is the house rule these four checks exist
# to honour. They go through this estate's own nginx on loopback, so they exercise the routing rather
# than the containers.
sleep 5

retry_http() {
  local label="$1" expected="$2" cmd="$3" attempts="${4:-12}" delay="${5:-3}" status="000"
  local i
  for i in $(seq 1 "$attempts"); do
    status="$(eval "$cmd" || true)"
    if grep -Eq "$expected" <<<"$status"; then
      printf 'ok   %s (HTTP %s)\n' "$label" "$status"
      return 0
    fi
    sleep "$delay"
  done
  printf '::error::%s failed after %s attempts (last HTTP %s)\n' "$label" "$attempts" "$status" >&2
  return 1
}

BASE="http://127.0.0.1:${FRONTEND_HOST_PORT}"
printf '\nhealth checks against %s\n' "$BASE"

retry_http "frontend answers" '^(2|3)[0-9][0-9]$' \
  "curl -s -o /dev/null -w '%{http_code}' $BASE/"

retry_http "chat-delivery-service liveness" '^200$' \
  "curl -s -o /dev/null -w '%{http_code}' $BASE/api/chat-delivery-health"

retry_http "media-service reachable" '^[1-5][0-9][0-9]$' \
  "curl -s -o /dev/null -w '%{http_code}' $BASE/api/media"

# ROUTE EXISTENCE, not merely reachability. The check above passes on ANY status, which is what let a
# media-service missing `POST /media/touch` deploy green while the endpoint answered 404 for a day.
# Unauthenticated, an existing route answers 401 and an absent one 404, so the two are
# distinguishable without a credential - and this asserts the image really carries the code.
retry_http "media-service /touch route present" '^401$' \
  "curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{\"mediaIds\":[]}' $BASE/api/media/touch"

# AND THE ONE CHECK THE 2026-09-01 OUTAGE PROVED WAS MISSING. Every check above passes with the
# database on the floor: nginx answers `/`, and the liveness routes are deliberately anonymous.
# `/api/version` reads it, so this is the cheapest end-to-end statement that the estate is really
# serving - the frontend answered 200 throughout a 33-minute outage nobody was told about.
retry_http "api/version answers, which needs the database" '^200$' \
  "curl -s -o /dev/null -w '%{http_code}' $BASE/api/version"

# AND THE PATH EVERY SERVICE-TO-SERVICE CALL TAKES (2026-11-07 review of the mesh). Every check above
# goes through the edge and the frontend, never through the mesh: a mesh routing a port nowhere, or
# not at all, left `/` and `/api/version` at 200 while every payment, presence read and delivery
# between services failed - a deploy green on an estate that does not work. So each route the plan
# gives the mesh is asked, from INSIDE the service it routes to (a caller of the mesh like any other,
# on the runtime the callers run), for that service's own health, through the mesh.
# mesh_route_status <service> <port> - the HTTP status the mesh answers for <service>'s health on
# <port>, asked from a running replica of <service>; 000 when nothing answered.
mesh_route_status() {
  local cid
  cid="$(containers_of "$1" running | sed -n 1p)"
  [ -n "$cid" ] || {
    echo 000
    return 0
  }
  # shellcheck disable=SC2086 # DOCKER_CLI may be "sudo docker"
  $DOCKER_CLI exec "$cid" node -e "fetch('http://mesh:$2/api/health').then(r => console.log(r.status)).catch(() => console.log('000'))" 2>/dev/null || echo 000
}
while read -r route_service route_proxy route_port; do
  [ "$route_proxy" = mesh ] || continue
  retry_http "the mesh routes port $route_port to $route_service" '^200$' "mesh_route_status $route_service $route_port"
done <<<"$ROTATION_ROUTES"

# ── Housekeeping ─────────────────────────────────────────────────────────────
# ONLY WHAT CANARI OWNS. This daemon is SHARED with other tenants, and the host-wide prunes that
# stood here deleted their unused images (a co-tenant's whole rollback set) on every deploy
# (2026-12-03). The allowlist, the retention and what is never touched are in the library;
# docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
# shellcheck source-path=SCRIPTDIR source=../lib/canari-housekeeping.sh
. "$DEPLOY_PATH/infrastructure/lib/canari-housekeeping.sh"
canari_housekeeping "$DOCKER_CLI" "$PROJECT" "$REGISTRY/$IMAGE_PREFIX/" "https://github.com/$IMAGE_PREFIX"

dc ps
printf '\n=== the %s estate is deployed: %s at %s ===\n' "$ENVIRONMENT" "$TAG" "$BASE"
