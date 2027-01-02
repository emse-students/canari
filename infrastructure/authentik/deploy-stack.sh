#!/usr/bin/env bash
# THE RELEASE DEPLOYS MICONNECT'S VERSION (owner, 2026-11-13: "Pourquoi on a du authentik dans notre
# repo si ce n'est pour ça ?"). A pre-release puts the test stack on the authentik image this tree
# pins, a stable puts production on it - the image of `server` and `worker` in compose.yml, a literal
# Dependabot moves. Until this script, the tag lived only in each stack's `.env` on the host, and
# production ran 2026.8.0 while this repository said 2026.8.5.
#
#   deploy-stack.sh deploy --project <compose project> [--compose <pinning compose.yml>] [--oidc-slug canari]
#                          [--newer keep|refuse]
#   deploy-stack.sh health --project <compose project> [--compose <pinning compose.yml>] [--oidc-slug canari]
#   deploy-stack.sh access --project <compose project>
#   deploy-stack.sh prune  --project <compose project>
#   deploy-stack.sh preflight --project <compose project> [--compose <pinning compose.yml>] [--newer keep|refuse]
#   deploy-stack.sh rehearsal --project <test project> --production <production project> [--compose <pinning compose.yml>]
#   deploy-stack.sh caches --project <compose project> [--warn]
#   deploy-stack.sh set-caches --project <compose project>
#
# deploy: decides from the RUNNING images and the `.env` tag line (release-lib.sh, ak_decide) and
#   restarts only when they differ from the pin. Before a change: compose, in a scrubbed environment,
#   proves it would run the pin AND (dry run, with the tag each container runs) that nothing else
#   differs between the host's files and what runs; the root disk's 85 % ceiling is checked against
#   the image and the dump, the image pulled ANONYMOUSLY; the dump directory's free space is checked, the
#   database dumped and the dump read IN FULL; the database's state is read (db_state: Django's
#   migration count AND authentik's own version row, which its system migrations add). Then `.env` is backed up and
#   its line rewritten, and `server` and `worker` alone are recreated (`--no-deps`: postgres keeps
#   running). After: Docker's own health verdict for both, both running the pin, `/-/health/live/`,
#   `/-/health/ready/` and the OIDC discovery document (each probe asked up to AK_PROBE_ATTEMPTS
#   times in a row before it fails). A failure rolls back - server and worker
#   stopped, the state read again, the old tag, the dump restored only when the state MOVED - and
#   exits non-zero. The same after-checks also close the no-restart outcomes.
#   EVERY OTHER SERVICE OF THE STACK (the `gate`, ...) is compared too (owner, 2026-12-28): one whose RUNNING
#   image differs from the pin compose resolves is recreated alone (`--no-deps`) after server and worker
#   are healthy, on every outcome that keeps the stack, then checked (image, health, the front door). A
#   DATABASE whose image differs is only WARNED about (never recreated, never a refusal): that is a human
#   step, reported every morning by the drift report. The preflight names what the deploy would recreate.
#   --newer: what a stack already NEWER than the pin gets. `refuse` (the default, the pre-release):
#   refused, so the test stack always rehearses the stable's upgrade. `keep` (production's stable):
#   left on its version - a rerun of an older release is the estate's rollback, and authentik's
#   migrations do not run backwards - its `.env` line set to what runs, a warning, the checks.
#   Under GitHub Actions the outcome is a step output, `outcome` = noop | recorded | upgraded |
#   kept-newer, which the stable reads to skip the OLD release's blueprints on a kept newer version.
# health: the same after-checks alone, changing nothing (serve-prod runs it after the blueprints).
# access: is the stack's `.env` readable and writable by this account - the precondition, probed
#   read-only by the daily `drift` job so a lost permission is seen before a release meets it.
# prune: the retention alone (owner, 2026-11-19: "3 copies et 30 jours au plus"): per kind, the three
#   newest copies and none taken more than 30 days ago (release-lib.sh, ak_prune_select). The deploy
#   prunes on every outcome that keeps the stack (no-op, record, upgrade); the daily `drift` job
#   prunes too, so a copy expires on time when no release comes.
# preflight: the deploy's read-only half - the decision and, when it is an upgrade, compose's proof
#   that the up would change the tag and nothing else - then exit, changing nothing. Run FIRST by both
#   release jobs and every morning by the `drift` job, so a stack the release would refuse is named,
#   with the exact hand command, before a release reaches its MiConnect step.
# rehearsal: the pre-release's test stack must start from the version PRODUCTION runs, or it would
#   rehearse an upgrade the stable never makes (release-lib.sh, ak_rehearsal_verdict); read-only.
# caches: read-only - do `server` AND `worker` RUN with both authentik cache timeouts at 0
#   (release-lib.sh, ak_cache_vars: the authorization flow decides at plan time, 45-consent.yaml)?
#   Read from each container's own environment (`docker inspect`), filtered to those two names before
#   anything is printed. The stable's gate before its blueprints, and the daily `drift` job's report.
#   The morning preflight asks it too and WARNS: the stable writes them itself. `--warn` makes this
#   mode a warning and exit 0 as well - the drift job's, until a stable carrying the step is released.
# set-caches: the stable's step before its blueprints - both lines set to 0 in the stack's `.env`
#   (backed up first, the file rewritten in place as the tag line is), then server and worker
#   recreated on the tag they run, ONLY when the `.env` changed or a container does not run with them;
#   then the same after-checks as a deploy. A failure puts the `.env` back, recreates on it, and fails.
#   The `.env` is the one file of the stack the runner may write, and compose hands it to server and
#   worker (and to postgres, which ignores it; nothing here restarts postgres).
#
# WHAT IT DOES NOT DEPLOY: the stack's compose.yml and `.env` beyond that one line. The stack's
# directory, compose files and project are read from the running containers' compose labels, so no
# host path is written in this public repository - and none is PRINTED: the job log is public, so the
# dumps are named relative to the dump directory (`<dumps>`, `~/authentik-release-dumps` of the runner
# account), the account is never named, pg_restore's messages, which can quote rows, go to a 0600
# log beside the dump, and so do docker compose's, which name the stack's files by their host path.
#
# THE RUNNER ACCOUNT MUST READ AND WRITE THE STACK'S `.env` (compose reads its secrets from it), and
# the job REFUSES naming the command when it cannot - infrastructure/MIGRATION.md, "MiConnect".
#
# Exit: 0 done or nothing to do; 1 refused or rolled back (the stack runs what it ran before);
#       2 the rollback itself failed, could not decide, or the run was interrupted mid-change (the
#         stack needs a human NOW - the message says what state it is in and what to do).
# docs/wiki/infrastructure/authentik-release-deploy.md, "What one run does".
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"

mode="${1:-}"
shift || true
project=""
compose="$here/compose.yml"
oidc_slug="canari"
newer_policy="refuse"
production_project=""
caches_level=error
while [ $# -gt 0 ]; do
  case "$1" in
    --project) project="$2"; shift 2 ;;
    --compose) compose="$2"; shift 2 ;;
    --oidc-slug) oidc_slug="$2"; shift 2 ;;
    --newer) newer_policy="$2"; shift 2 ;;
    --production) production_project="$2"; shift 2 ;;
    --warn) caches_level=warn; shift ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
done
case "$mode" in deploy | health | access | prune | preflight | rehearsal | caches | set-caches) ;; *)
  echo "usage: deploy-stack.sh deploy|health|access|prune|preflight|rehearsal|caches|set-caches --project <name> [--compose <file>] [--oidc-slug <slug>] [--newer keep|refuse] [--production <name>]" >&2
  exit 64
  ;;
esac
[ -n "$project" ] || { echo "::error::--project is required" >&2; exit 64; }
case "$newer_policy" in keep | refuse) ;; *) echo "::error::--newer is keep or refuse, not '$newer_policy'" >&2; exit 64 ;; esac
if [ "$mode" = rehearsal ] && [ -z "$production_project" ]; then echo "::error::rehearsal needs --production <project>" >&2; exit 64; fi

# THE COMPOSE FILE AS THE PUBLIC LOG MAY NAME IT: relative to the repository, or not at all - an
# absolute path names the runner's work directory.
repo_root="$(cd "$here/../.." && pwd)"
case "$compose" in
  "$repo_root"/*) compose_shown="${compose#"$repo_root"/}" ;;
  /*) compose_shown="the --compose file" ;;
  *) compose_shown="$compose" ;;
esac

# set_outcome <outcome> - the step output the stable's blueprint step reads (nothing outside Actions).
set_outcome() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "outcome=$1" >>"$GITHUB_OUTPUT"; fi
}

poll_seconds="${AK_POLL_SECONDS:-10}"
# A FLOOR UNDER THE WORST CASE, never the verdict: Docker's healthcheck answers within its start
# period plus three intervals (~4 min for authentik's), and a migration still running extends the
# wait up to here. Reaching this deadline FAILS, it never passes.
deadline_seconds="${AK_HEALTH_DEADLINE_SECONDS:-900}"
dump_root="${AK_DUMP_DIR:-$HOME/authentik-release-dumps}"
# THE ONE READ OF THE CLOCK: it names this run's copies and is the "now" their age is measured from.
# AK_NOW (a stamp) replaces it in the tests, which never assert a wall clock.
now_stamp="${AK_NOW:-$(date -u +%Y%m%dT%H%M%SZ)}"
# The owner's bound on the rollback copies (2026-11-19), which hold every MiConnect account.
keep_copies=3
max_copy_days=30
# The release's own words go to the job log; nothing here prints `.env` content.
unset AUTHENTIK_TAG AUTHENTIK_IMAGE

log() { echo "[miconnect-deploy:$project] $*"; }
err() { echo "::error title=MiConnect ($project)::$*" >&2; }
# shown <path> - a path under the dump directory as the public log may name it.
shown() {
  if [ -n "${preflight_log:-}" ] && [ "$1" = "$preflight_log" ]; then printf 'not kept - a preflight leaves no file; run the dry run by hand to read them'; return 0; fi
  case "$1" in "$dump_root"/*) printf '<dumps>/%s' "${1#"$dump_root"/}" ;; "") printf 'none' ;; *) printf '%s' "$1" ;; esac
}

# prune_copies - deletes this stack's rollback copies beyond the owner's bound (ak_prune_select
# decides, from the stamp in each name; only the names this script writes are candidates).
prune_copies() {
  local dir="$dump_root/$project" doomed name n=0
  [ -d "$dir" ] || { log "rollback copies: none kept for $project"; return 0; }
  doomed="$(find "$dir" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | ak_prune_select "$now_stamp" "$keep_copies" "$max_copy_days")" ||
    { err "the rollback copies of $project could not be listed, so none was pruned"; return 1; }
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    rm -f -- "${dir:?}/$name" 2>/dev/null || { err "the rollback copy $(shown "$dir/$name") could not be deleted"; return 1; }
    n=$((n + 1))
  done <<<"$doomed"
  log "rollback copies: $n deleted (kept: the $keep_copies newest of each kind, none older than $max_copy_days days)"
}

if [ "$mode" = prune ]; then
  prune_copies || exit 1
  exit 0
fi

# container_of <service> [<project>] - the ONE running container of a service of this project (or of
# <project>), or empty.
container_of() {
  local ids in="${2:-$project}"
  ids="$(docker ps -q --filter "label=com.docker.compose.project=$in" --filter "label=com.docker.compose.service=$1")"
  if [ "$(printf '%s\n' "$ids" | grep -c .)" -gt 1 ]; then
    err "more than one running $1 container in project $in"
    exit 1
  fi
  printf '%s\n' "$ids"
}
image_of() { if [ -n "$1" ]; then docker inspect -f '{{.Config.Image}}' "$1" || true; fi; }
label_of() { docker inspect -f "{{index .Config.Labels \"$2\"}}" "$1"; }

server_id="$(container_of server)"
worker_id="$(container_of worker)"
pg_id="$(container_of postgresql)"

# DOCKER'S RestartCount IS CUMULATIVE over a container's life, so a restart weeks ago would fail every
# later check. What judges THIS run is the increase from the count each container had when the run
# began; a container this run creates has a new id, and starts from 0.
declare -A restarts_at_start=()
restart_count() { docker inspect -f '{{.RestartCount}}' "$1"; }
# A count that cannot be read is stored as `unreadable` and judged so - never taken as 0.
for id in $server_id $worker_id; do
  count="$(restart_count "$id" 2>/dev/null || true)"
  [[ "$count" =~ ^[0-9]+$ ]] || count=unreadable
  restarts_at_start[$id]="$count"
done

# THE ONE PRECONDITION THE OWNER OWES, refused by name rather than skipped. The account is not named:
# the log is public.
env_file=""
if [ -n "$server_id" ]; then
  # A LABEL THAT CANNOT BE READ IS SAID, never a silent `set -e` exit that ends the job red with no
  # line naming why. Docker's own message can name a host path, so it is not relayed.
  stack_dir="$(label_of "$server_id" com.docker.compose.project.working_dir 2>/dev/null || true)"
  [ -n "$stack_dir" ] ||
    { err "the server container's compose label working_dir could not be read, so the stack's directory is unknown - nothing was changed"; exit 1; }
  config_files="$(label_of "$server_id" com.docker.compose.project.config_files 2>/dev/null || true)"
  [ -n "$config_files" ] ||
    { err "the server container's compose label config_files could not be read, so the stack's compose files are unknown - nothing was changed"; exit 1; }
  env_file="$stack_dir/.env"
fi
env_access_ok() { [ -n "$env_file" ] && [ -r "$env_file" ] && [ -w "$env_file" ]; }
env_access_refusal="the runner account cannot read and write $project's .env, which compose reads its secrets from and which holds the AUTHENTIK_TAG line this release owns. One-off, on the host: sudo chgrp <the runner account's group> <the stack's .env> && sudo chmod 0660 <the stack's .env> (infrastructure/MIGRATION.md, MiConnect)."

if [ "$mode" = access ]; then
  [ -n "$server_id" ] || { err "no running server container in project $project, so its .env cannot be found"; exit 1; }
  env_access_ok || { err "$env_access_refusal"; exit 1; }
  log "the runner account reads and writes the stack's .env"
  exit 0
fi

# check_caches [warn|quiet] - do server and worker run with both cache timeouts at 0
# (release-lib.sh, ak_cache_vars)? Each container's environment is FILTERED to those two names before
# anything reads it: the rest holds the stack's secrets. 0 when both do; otherwise 1 and, unless
# `quiet`, a line per container naming what is missing - an error, or a warning with `warn`.
check_caches() {
  local level="${1:-error}" service id verdict bad=0
  for service in server worker; do
    id="$(container_of "$service")"
    if [ -z "$id" ]; then
      verdict="missing:no running $service container"
    else
      verdict="$( (docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null || true) | grep -E "^(${ak_cache_vars// /|})=" | ak_cache_verdict)"
    fi
    [ "$verdict" = ok ] && continue
    bad=1
    case "$level" in
      quiet) ;;
      warn) echo "::warning title=MiConnect ($project)::$service does not run with authentik's cache timeouts at 0 (${verdict#missing:}). The next stable's MiConnect step writes them into the stack's .env and recreates server and worker (sign-in down about a minute) before its blueprints (deploy-stack.sh set-caches)." ;;
      *) err "$service does not run with authentik's cache timeouts at 0 (${verdict#missing:}): the authorization flow decides at plan time whether the terms or the Alumni step is owed (45-consent.yaml), and a cached plan can omit one. deploy-stack.sh set-caches --project $project writes them and recreates server and worker." ;;
    esac
  done
  return "$bad"
}

if [ "$mode" = caches ]; then
  [ -n "$server_id" ] || { err "no running server container in project $project"; exit 1; }
  if ! check_caches "$caches_level"; then
    [ "$caches_level" = warn ] && exit 0
    exit 1
  fi
  log "server and worker run with both cache timeouts at 0 ($ak_cache_vars)"
  exit 0
fi

pin="$(ak_pin_image "$compose" 2>&1)" || { err "cannot read the pinned image from $compose_shown: $pin"; exit 1; }
pin_tag="$(ak_tag_of "$pin")"

# THE BASE URL THIS RELEASE WRITES (release-lib.sh, "THE BASE URL AUTHENTIK 2026.11 NEEDS"): handed by
# the workflow as AK_BASE_URL from the estate's GitHub secret, MICONNECT_BASE_URL for production and
# DEV_MICONNECT_BASE_URL for the test stack. Owed by every deploy and preflight, refused before
# anything is read from the stack when missing or not a URL .env can carry. The value is never printed:
# the log is public, and the public names of MiConnect stay out of this repository.
base_url=""
base_url_md5=""
if [ "$mode" = deploy ] || [ "$mode" = preflight ]; then
  base_url="$(ak_base_url_normal "${AK_BASE_URL:-}")"
  if [ -z "$base_url" ]; then
    err "AK_BASE_URL is empty: the workflow hands it from the estate's GitHub secret (MICONNECT_BASE_URL for production, DEV_MICONNECT_BASE_URL for the test stack), and the release writes it into the stack's .env as AUTHENTIK_WEB__BASE_URL, which authentik 2026.11 fills its base URL from. Set the secret, then re-run. Nothing was changed."
    exit 1
  fi
  if ! ak_base_url_renderable "$base_url"; then
    err "AK_BASE_URL is not an http(s) URL the stack's .env can carry (http:// or https://, a host, and no whitespace, quote, backslash, backtick, \$ or #): correct the estate's GitHub secret (MICONNECT_BASE_URL for production, DEV_MICONNECT_BASE_URL for the test stack), then re-run. Nothing was changed."
    exit 1
  fi
  base_url_md5="$(printf '%s' "$base_url" | md5sum | cut -c1-32)"
fi
unset AK_BASE_URL

# THE PRE-RELEASE REHEARSES PRODUCTION'S UPGRADE, or says it cannot (review of #3486, 2026-11-19):
# both tags are read from the `server` each stack RUNS.
if [ "$mode" = rehearsal ]; then
  test_tag="$(ak_tag_of "$(image_of "$server_id")")"
  production_tag="$(ak_tag_of "$(image_of "$(container_of server "$production_project")")")"
  verdict="$(ak_rehearsal_verdict "$production_tag" "$test_tag" "$pin_tag")"
  case "$verdict" in
    ok) log "rehearsal: the test stack runs ${test_tag:-?}, production ${production_tag:-?}, the pin is $pin_tag - the stable's upgrade is the one rehearsed" ;;
    expected:*) log "rehearsal: ${verdict#expected:}" ;;
    warn:*) echo "::warning title=MiConnect ($project)::${verdict#warn:}" ;;
    *) err "${verdict#fail:}. Nothing was changed."; exit 1 ;;
  esac
  exit 0
fi

# migrations - django_migrations' row count, or empty when it cannot be read. What the health wait
# watches rise while a migration runs.
migrations() {
  [ -n "$pg_id" ] || return 0
  docker exec "$pg_id" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM django_migrations"' 2>/dev/null | tr -d '[:space:]' || true
}

# db_state - `<django_migrations rows>:<newest authentik_version_history id>`, or empty when either
# cannot be read. Whether the DATABASE moved (ak_rollback_plan): authentik's system migrations
# (lifecycle/migrate.py) run before Django's and, on a new version, add a version row - a release that
# reached them and no further changed the database without moving the Django count. chr(58) is `:`,
# spelled so to stay out of the shell's quoting.
db_state() {
  [ -n "$pg_id" ] || return 0
  docker exec "$pg_id" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT (SELECT count(*) FROM django_migrations)::text || chr(58) || COALESCE((SELECT max(id) FROM authentik_version_history), 0)::text"' 2>/dev/null | tr -d '[:space:]' || true
}

# restarts_since_start <id> - how many times the container restarted during this run, or `unreadable`
# (which ak_health_verdict fails on, as it is not 0).
restarts_since_start() {
  local now base="${restarts_at_start[$1]-0}"
  now="$(restart_count "$1" 2>/dev/null || true)"
  if [[ "$now" =~ ^[0-9]+$ ]] && [[ "$base" =~ ^[0-9]+$ ]]; then echo $((now - base)); else echo unreadable; fi
}

# wait_healthy <service> - Docker's verdict, polled until it is one (ak_health_verdict). The migration
# count is read on every poll: while it still rises, `unhealthy` is a wait, not a verdict.
wait_healthy() {
  local service="$1" waited=0 id verdict count previous migrating
  previous="$(migrations)"
  while :; do
    id="$(container_of "$service")"
    count="$(migrations)"
    migrating=no
    if ak_migrations_rising "$previous" "$count"; then migrating=yes; fi
    previous="$count"
    if [ -z "$id" ]; then
      verdict="failed:no running container"
    else
      verdict="$(ak_health_verdict \
        "$(docker inspect -f '{{.State.Status}}' "$id")" \
        "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")" \
        "$(restarts_since_start "$id")" \
        "$migrating")"
    fi
    case "$verdict" in
      healthy) log "$service healthy"; return 0 ;;
      failed:*) err "$service: ${verdict#failed:}"; return 1 ;;
    esac
    [ "$migrating" = yes ] && log "$service: migrations still running ($count applied), waiting"
    if [ "$waited" -ge "$deadline_seconds" ]; then
      err "$service: no health verdict after ${deadline_seconds}s"
      return 1
    fi
    sleep "$poll_seconds"
    waited=$((waited + poll_seconds))
  done
}

# probe <what> <command...> - the command, asked up to `probe_attempts` times in a row before its
# failure is a verdict (review of #3486, 2026-11-19). Docker already called the container healthy when
# a probe runs, and a probe's failure can lead to a rollback that DROPS the database and restores the
# dump: one answer missed by a server still warming its workers is not the proof such a repair needs,
# N consecutive misses are. A COUNT decides, never a clock: the pause between two asks only spaces
# them, and no outcome depends on how long anything took.
probe_attempts="${AK_PROBE_ATTEMPTS:-5}"
probe() {
  local what="$1" n=1
  shift
  while :; do
    if "$@"; then return 0; fi
    if [ "$n" -ge "$probe_attempts" ]; then
      err "$what failed $n times in a row"
      return 1
    fi
    log "$what did not answer (attempt $n of $probe_attempts); asking again"
    sleep "$poll_seconds"
    n=$((n + 1))
  done
}

# oidc_discovery_ok <port> - the discovery document answers and names an issuer.
oidc_discovery_ok() {
  local body
  body="$(curl -fsS --max-time 10 "http://127.0.0.1:$1/application/o/$oidc_slug/.well-known/openid-configuration" || true)"
  case "$body" in
    *'"issuer"'*'"authorization_endpoint"'* | *'"authorization_endpoint"'*'"issuer"'*) return 0 ;;
    *) return 1 ;;
  esac
}

# THE FRONT DOOR: the address the host's nginx proxies MiConnect to, `AUTHENTIK_PUBLISH` in the
# stack's `.env` (release-lib.sh, ak_front_door, which also owns compose's default). Once MiConnect's
# in-app browser gate is in place that address is the `gate` service, before it authentik's server -
# one probe, whichever stands there, so a gate that stopped answering is named by the morning
# preflight and by every release instead of by the first person signing in (docs/wiki/frontend/
# leaving-in-app-browsers.md). An ordinary client asks, so the gate lets it through. A line that
# names no probe-able address is a REFUSAL naming its cause, never a skip. The address is not
# printed: the log is public.
front_door=""
front_door_ok() {
  curl -fsS -o /dev/null --max-time 10 -A 'canari-miconnect-deploy' "http://$front_door/-/health/live/"
}
check_front_door() {
  front_door="$(ak_front_door <"$env_file" 2>/dev/null)" || front_door="refuse:the stack's .env could not be read"
  case "$front_door" in
    refuse:*)
      err "MiConnect's front door cannot be probed: ${front_door#refuse:} (the stack's .env)"
      return 1
      ;;
  esac
  probe "GET /-/health/live/ through the front door (AUTHENTIK_PUBLISH, the gate once it stands)" front_door_ok
}

# after_checks <expected-tag> - both containers healthy, both on the tag, the endpoints answering.
after_checks() {
  local expected="$1" service id running address port body
  for service in server worker; do
    wait_healthy "$service" || return 1
    running="$(image_of "$(container_of "$service")")"
    if [ "$(ak_tag_of "$running")" != "$expected" ]; then
      err "$service runs $running, expected the tag $expected - the host's compose.yml does not take AUTHENTIK_TAG"
      return 1
    fi
  done
  id="$(container_of server)"
  # The first IPv4 binding; awk reads to the end, so no writer is cut off under pipefail. Its PORT is
  # asked on loopback: the stacks publish on 127.0.0.1 (a binding on another address fails here,
  # loudly, rather than being probed somewhere else).
  address="$(docker port "$id" 9000/tcp | awk '!/^\[/ && !seen++')"
  [ -n "$address" ] || { err "the server publishes no port 9000"; return 1; }
  port="${address##*:}"
  for path in /-/health/live/ /-/health/ready/; do
    probe "GET $path" curl -fsS -o /dev/null --max-time 10 "http://127.0.0.1:$port$path" || return 1
  done
  probe "the OIDC discovery document of '$oidc_slug' (with an issuer)" oidc_discovery_ok "$port" || return 1
  check_front_door || return 1
  log "checks passed: server and worker healthy on $expected, health endpoints, OIDC discovery and the front door answer"
}

if [ "$mode" = health ]; then
  [ -n "$server_id" ] || { err "no running server container"; exit 1; }
  after_checks "$(ak_tag_of "$(image_of "$server_id")")" || exit 1
  exit 0
fi

[ -n "$server_id" ] || { err "no running server container in project $project - the release upgrades a running stack, it never creates one"; exit 1; }
env_access_ok || { err "$env_access_refusal Nothing was changed."; exit 1; }

old_server="$(image_of "$server_id")"
old_worker="$(image_of "$worker_id")"
old_tag="$(ak_tag_of "$old_server")"
env_before="$(cat -- "$env_file" 2>/dev/null)" || { err "the stack's .env could not be read - nothing was changed"; exit 1; }
env_tag="$(printf '%s\n' "$env_before" | ak_env_tag)"
decision="$(ak_decide "$pin" "$old_server" "$old_worker" "$env_tag" "$newer_policy")"
if [ "$mode" != set-caches ]; then
  log "pinned $pin; running server=$old_server worker=${old_worker:-none}; .env tag=${env_tag:-unset} -> $decision"
fi

# PREFLIGHT ASKS WHAT THE STABLE WOULD REFUSE: a refusal, and - EVERY morning, whatever the decision -
# the compose proof (refuse_unseen_changes, below), which the stable's cache step asks even when the
# version does not move; a block then shows the morning before, never first in a release.
if [ "$mode" = preflight ]; then
  # The front door first: a dead one is what every sign-in meets, whatever the release decides.
  check_front_door ||
    { err "MiConnect's front door fails - the host's nginx proxies every sign-in to it. Nothing was changed."; exit 1; }
  # A WARNING, not a refusal: the stable writes the cache timeouts itself, before its blueprints.
  check_caches warn || true
  case "$decision" in
    refuse:*) err "${decision#refuse:}. Nothing was changed."; exit 1 ;;
  esac
fi

# EVERY FILE THIS RUN WRITES (dump, `.env` backup, logs) is the runner's, mode 0600, in a 0700 tree.
umask 077
dump_dir="$dump_root/$project"
stamp="$now_stamp"
dump=""
env_backup=""
state_before=""
pull_config=""
env_override=""
env_override_file=""
stale_pins=()
preflight_log=""
if [ "$mode" = preflight ]; then
  # A PREFLIGHT LEAVES NO FILE (review of #3486, 2026-11-19): it runs every morning and first in every
  # release, and a `<stamp>-compose.log` per run would crowd the copies the retention keeps. Compose's
  # messages, which name host paths, go to a private temporary file deleted on exit - a signal's exit
  # included, since on_signal ends in `exit`.
  compose_log="$(mktemp 2>/dev/null)" || { err "no temporary file for compose's messages - nothing was changed"; exit 1; }
  preflight_log="$compose_log"
  trap 'rm -f -- "$preflight_log"' EXIT
else
  mkdir -p -- "$dump_dir" 2>/dev/null || { err "the dump directory <dumps>/$project could not be created - nothing was changed"; exit 1; }
  # THE RUN'S PRIVATE LOG: docker compose's own messages and those of the file tools (cp, df, the
  # dump's redirection) name the stack's files by their HOST path: they go here, 0600, and the public
  # log names this file as `<dumps>/...` (shown).
  compose_log="$dump_dir/$stamp-compose.log"
fi

# WHAT AN INTERRUPTION LEAVES, said rather than discovered. `phase` is what a signal finds: before
# `changing`, nothing was touched; after it, the stack may be half-way and a human takes it.
phase=preflight
manual_steps() {
  echo "By hand, on the host, in the stack's directory: (1) the .env as it was is $(shown "$env_backup") - put it back, or set the line AUTHENTIK_TAG=$old_tag; (2) ONLY if the database moved - django_migrations' row count and authentik_version_history's newest id no longer read ${state_before:-<unread>} (count:id): server and worker stopped, the database dropped, recreated and restored from $(shown "$dump") with pg_restore; (3) docker compose up -d --no-deps server worker (docs/wiki/infrastructure/authentik.md, 'When the rollback fails')."
}
state_now() {
  local tag s w
  tag="$( (ak_env_tag <"$env_file") 2>/dev/null || true)"
  s="$( (image_of "$(container_of server)") 2>/dev/null || true)"
  w="$( (image_of "$(container_of worker)") 2>/dev/null || true)"
  echo ".env names ${tag:-?}; server runs ${s:-nothing}; worker runs ${w:-nothing}"
}
on_signal() {
  trap '' INT TERM
  # The anonymous pull's empty config, if a signal met the pull: nothing in it, but nothing left either.
  if [ -n "$pull_config" ]; then rm -rf -- "$pull_config"; fi
  if [ -n "${env_override_file:-}" ]; then rm -f -- "$env_override_file"; fi
  if [ "$phase" = preflight ]; then
    err "interrupted ($1) before any change - nothing was changed. The dump, if taken: $(shown "$dump")"
    exit 1
  fi
  if [ "$phase" = record ]; then
    err "INTERRUPTED ($1) while the .env line was being set to the tag the stack already runs, nothing restarted: $(state_now). The .env as it was is $(shown "$env_backup"); check the stack answers (deploy-stack.sh health)."
    exit 2
  fi
  case "$phase" in caches*)
    err "INTERRUPTED ($1) during the cache-timeout step ($phase): $(state_now). The .env as it was is $(shown "$env_backup"); read 'deploy-stack.sh caches' and 'deploy-stack.sh health', and put the backup back by hand if the stack does not answer."
    exit 2
    ;;
  esac
  if [ "$phase" = recorded ]; then
    err "interrupted ($1) during the checks: the .env line already names the tag the stack runs, and nothing was restarted ($(state_now)). Check the stack answers (deploy-stack.sh health)."
    exit 1
  fi
  err "INTERRUPTED ($1) during $phase: $(state_now). $(manual_steps)"
  exit 2
}
arm_traps() { trap 'on_signal INT' INT; trap 'on_signal TERM' TERM; }
arm_traps

# backup_env - a byte-for-byte copy of `.env`, 0600, beside the dumps; read back before it is trusted.
backup_env() {
  env_backup="$dump_dir/$stamp-$project.env"
  if ! cp -- "$env_file" "$env_backup" 2>>"$compose_log" || ! cmp -s -- "$env_file" "$env_backup"; then
    err "the .env could not be backed up to $(shown "$env_backup") (the messages: $(shown "$compose_log")) - nothing was changed"
    exit 1
  fi
}

# write_env <content> - the new `.env`, verified. Not a rename: the stack's directory is not the
# runner's to write, and a rename would hand the file to the runner account; the file is rewritten IN
# PLACE (inode, owner, mode kept) from a temporary copy that is complete before the one write, the
# write is read back byte for byte, and signals are ignored while it happens.
#   0 written; 1 not written and the file is the BACKUP again (byte for byte the `.env` before this
#   run); 2 neither (the file is damaged).
# EVERY failure ends on the backup, the temporary copy's included: a 1 that left the file untouched
# would mean "as before this run" in the change and "still on the failed tag" in the rollback.
# Their messages name host paths, so they are not relayed to the public log.
write_env() {
  local tmp="" rc=0
  trap '' INT TERM
  if tmp="$(mktemp "$dump_dir/$stamp-env-next.XXXXXX" 2>/dev/null)" &&
    { printf '%s\n' "$1" >"$tmp"; } 2>/dev/null &&
    { cat -- "$tmp" >"$env_file"; } 2>/dev/null &&
    cmp -s -- "$tmp" "$env_file"; then
    :
  else
    rc=1
    { cat -- "$env_backup" >"$env_file"; } 2>/dev/null && cmp -s -- "$env_backup" "$env_file" || rc=2
  fi
  [ -z "$tmp" ] || rm -f -- "$tmp"
  arm_traps
  return "$rc"
}

# record_line <tag> - the `.env` line set to <tag>, which BOTH containers already run: backed up,
# written, nothing restarted. Called only when the line differs, so nothing is backed up for nothing.
record_line() {
  local st=0
  backup_env
  phase=record
  write_env "$(printf '%s\n' "$env_before" | ak_env_set_tag "$1")" || st=$?
  case "$st" in
    0) ;;
    1) err "the .env line could not be written; the file is as it was - nothing was changed"; exit 1 ;;
    *) err "the .env could not be written NOR put back: compose will misread the stack's secrets on its next start. Put $(shown "$env_backup") back by hand."; exit 2 ;;
  esac
  # WRITTEN: from here an interrupt meets the checks, not the write.
  phase=recorded
  log "the stack already runs $1; the .env line now says so too (nothing restarted)"
}

# compose_cmd [--log | --errlog] [AUTHENTIK_TAG=<tag>] <compose arguments> - docker compose on this
# stack's files, in a SCRUBBED environment: compose lets the caller's environment override `.env`, so
# a runner exporting PG_PASS, POSTGRES_* or AUTHENTIK_* would leak into what it renders and starts.
# Only the variables the docker CLI itself needs pass, and the tag when one is given.
# --log sends compose's output and messages, --errlog its messages only, to the 0600 compose log:
# they name the stack's files by their host path, and the job log is public. THE REDIRECTION IS ON
# THE DOCKER COMMAND ITSELF, never on a call of this function: a signal's trap runs inside the
# redirections of the command it interrupts, and the INT/TERM report must reach the job log.
compose_cmd() {
  local envs=("PATH=$PATH" "HOME=$HOME") args=(--project-name "$project" --project-directory "$stack_dir") f files v to=""
  case "${1:-}" in --log | --errlog) to="$1"; shift ;; esac
  case "${1:-}" in AUTHENTIK_TAG=*) envs+=("$1"); shift ;; esac
  for v in DOCKER_HOST DOCKER_CONFIG DOCKER_CONTEXT DOCKER_CERT_PATH DOCKER_TLS_VERIFY XDG_RUNTIME_DIR; do
    if [ -n "${!v:-}" ]; then envs+=("$v=${!v}"); fi
  done
  IFS=',' read -r -a files <<<"$config_files"
  for f in "${files[@]}"; do args+=(-f "$f"); done
  if [ -n "${env_override:-}" ]; then args+=(-f "$env_override"); fi
  case "$to" in
    --log) env -i "${envs[@]}" docker compose "${args[@]}" "$@" >>"$compose_log" 2>&1 ;;
    --errlog) env -i "${envs[@]}" docker compose "${args[@]}" "$@" 2>>"$compose_log" ;;
    *) env -i "${envs[@]}" docker compose "${args[@]}" "$@" ;;
  esac
}

# refuse_unseen_changes - asked with the tag each container already runs and the stack's files as they
# are NOW, compose's own dry run must leave server and worker RUNNING; otherwise the host's compose file
# or .env hold a change nobody applied, and any `up` of this script would roll it into production with
# its own. Read-only. Its comparison is the one `up` makes (the config-hash label); `config --hash` is
# not, measured 2026-11-13 on the host's compose 2.26.1, where it differed from the label even for an
# untouched container. Used by the version deploy, by every preflight (each morning, whatever the
# release would decide) and by set-caches, BEFORE either writes the .env.
#
# ONE DIFFERENCE IS CARRIED, NOT REFUSED: a container that would be recreated for its ENVIRONMENT ALONE,
# where every differing variable is DECLARED (.env.example, ak_declared_names), is not a security
# setting (ak_never_carried_names), and would get the value its SIBLING - server for worker, worker
# for server, the same .env - ALREADY RUNS, healthy (owner, 2026-11-30: a secret added for the worker,
# which the server never needed and never restarted for). So a release only ever brings a container
# up to a value production already runs: never a hand-staged rotation (a new AUTHENTIK_SECRET_KEY
# would sign everyone out, a new PG_PASS lock authentik out of its database, a new CAS or MiGallery
# secret change a client in another repository), which stays refused with the hand step - and the
# .env backup, taken after such a change, could not undo it. Proven, not inferred: the names and the
# sibling comparison come from the containers' environments against compose's rendering of the files
# (env_only_diff, compared inside jq, values never printed), and compose's OWN dry run, handed an
# override that gives the container exactly the environment it runs, must then say `Running` - so
# nothing but the environment differs: not the compose file's other fields, not a field interpolated
# from the .env, not the image. An edit of a declared name in the host compose file's own
# `environment:` block passes that proof like a .env line; it is carried only when the sibling
# already runs that value, which is what makes it moot.
refuse_unseen_changes() {
  local service sibling running_tag st plan name kind refused carried
  for service in server worker; do
    if [ "$service" = server ]; then sibling=worker; else sibling=server; fi
    running_tag="$(ak_tag_of "$(image_of "$(container_of "$service")")")"
    st=0
    plan="$(compose_cmd "AUTHENTIK_TAG=$running_tag" --dry-run up -d --no-deps --pull never "$service" 2>&1)" || st=$?
    printf '%s\n' "$plan" >>"$compose_log"
    [ "$st" -eq 0 ] || { err "docker compose's dry run of $service failed (its messages: $(shown "$compose_log")) - nothing was changed"; exit 1; }
    ak_dry_run_recreates <<<"$plan" || continue
    if env_only_diff "$service" "$sibling" "$running_tag"; then
      refused=""
      carried=""
      while IFS=' ' read -r name kind; do
        [ -n "$name" ] || continue
        if ! grep -qxF -- "$name" <<<"$env_declared"; then
          refused="$refused, $name (not declared in infrastructure/authentik/.env.example)"
        elif grep -qxF -- "$name" <<<"$env_never"; then
          refused="$refused, $name (a security setting, never carried by a release)"
        elif [ "$kind" = sibling-unhealthy ]; then
          refused="$refused, $name (the value $sibling runs, but $sibling is not healthy)"
        elif [ "$kind" != sibling ] && [ "$kind" != zero ]; then
          refused="$refused, $name (the value $service would get is not the one $sibling runs)"
        else
          carried="$carried $name"
        fi
      done <<<"$env_diff"
      if [ -z "$refused" ]; then
        log "$service: compose would recreate it for its environment alone -$carried differ between the .env and what it runs, each declared and already run by $sibling, healthy; carried by this run's recreate"
        continue
      fi
      err "$service: its environment differs from the .env in what a release does not carry: ${refused#, }. A release carries only a declared variable whose value $sibling already runs, healthy; anything else is a change for a human: apply it on the host with 'AUTHENTIK_TAG=$running_tag docker compose up -d --no-deps server worker' in the stack's directory (its containers' com.docker.compose.project.working_dir label; sign-in on $project down about a minute), check MiConnect, then re-run this job - or take it out of the .env. Nothing was changed."
      exit 1
    fi
    # THE EXACT HAND STEP, said where it is needed: no secret in it, and no host path (the directory is
    # named by the label that holds it).
    err "with the tag $service already runs ($running_tag), compose would still recreate it: the host's compose file or .env differ from what runs beyond its environment, and this run's recreate would apply that difference too. By hand, on the host, in the stack's directory (its containers' com.docker.compose.project.working_dir label): read what differs with 'AUTHENTIK_TAG=$running_tag docker compose --dry-run up -d --no-deps server worker', then recreate the stack on the version it runs with 'AUTHENTIK_TAG=$running_tag docker compose up -d --no-deps server worker' (sign-in on $project down about a minute) - or bring its files back to what runs. Then re-run this job. Nothing was changed."
    exit 1
  done
}

# env_only_diff <service> <sibling> <running-tag> - status 0 when compose would recreate the service for
# its ENVIRONMENT ALONE; then `env_diff` holds one line per differing name, `NAME sibling` when the
# value the service would get is the one its sibling runs (and the sibling is healthy),
# `NAME sibling-unhealthy` when it is but the sibling is not healthy, `NAME zero` for a cache timeout
# the .env sets to exactly 0 under set-caches (a killed run's leftover), `NAME other` otherwise; and
# `env_declared` / `env_never` the template's lists. Status 1 when anything else differs, or when it
# cannot be read. Called directly, NEVER in a `$(...)`: the override it writes holds every value of
# the container's environment, and only this shell's on_signal can delete it if a signal lands. Its
# path is created first, in the 0700 dump directory (never a shared /tmp), named so the retention
# always removes one a SIGKILL left (ak_prune_select). Values go from docker and compose into jq and
# that one file, never into an argument, the log or a variable printed.
env_only_diff() {
  local service="$1" sibling="$2" tag="$3" id sib_id healthy st plan
  env_diff=""
  env_declared="$(ak_declared_names "$here/.env.example")"
  env_never="$(ak_never_carried_names "$here/.env.example")"
  id="$(container_of "$service")"
  sib_id="$(container_of "$sibling")"
  [ -n "$id" ] && [ -n "$sib_id" ] || return 1
  # set-caches alone carries the cache lines left at 0 by a killed run (they are what it writes anyway).
  env_diff="$(env_documents "$id" "$tag" "$sib_id" | ak_env_diff_names "$service" "$([ "$mode" = set-caches ] && printf '%s' "$ak_cache_vars")")" || return 1
  [ -n "$env_diff" ] || return 1
  healthy="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$sib_id" 2>/dev/null || true)"
  if [ "$healthy" != healthy ]; then env_diff="${env_diff// sibling/ sibling-unhealthy}"; fi
  mkdir -p -- "$dump_dir" 2>/dev/null || return 1
  env_override_file="$(mktemp "$dump_dir/$stamp-env-override.XXXXXX" 2>/dev/null)" || { env_override_file=""; return 1; }
  if ! env_documents "$id" "$tag" "$sib_id" | ak_env_override "$service" >"$env_override_file"; then
    rm -f -- "$env_override_file"; env_override_file=""; return 1
  fi
  env_override="$env_override_file"
  st=0
  plan="$(compose_cmd "AUTHENTIK_TAG=$tag" --dry-run up -d --no-deps --pull never "$service" 2>&1)" || st=$?
  env_override=""
  rm -f -- "$env_override_file"
  env_override_file=""
  printf '%s\n' "$plan" >>"$compose_log"
  [ "$st" -eq 0 ] || return 1
  if ak_dry_run_recreates <<<"$plan"; then return 1; fi
  return 0
}

# env_documents <container> <tag> <sibling> - the four JSON documents ak_env_diff_names and
# ak_env_override read: the container's environment, its image's, compose's rendering, the sibling's.
env_documents() {
  docker inspect -f '{{json .Config.Env}}' "$1" &&
    docker image inspect -f '{{json .Config.Env}}' "$(docker inspect -f '{{.Image}}' "$1")" &&
    compose_cmd --errlog "AUTHENTIK_TAG=$2" config --format json &&
    docker inspect -f '{{json .Config.Env}}' "$3"
}

# THE OTHER SERVICES OF THE STACK (owner, 2026-12-28): the version decision above reads server and
# worker alone, so a pin moved on any other service of compose.yml (the `gate`'s nginx, 1.31.9 running
# while the tree said 1.31.11 for weeks) was invisible to every deploy. Each of them is now compared,
# by image reference, with what compose resolves for it, and a service whose RUNNING image differs is
# recreated alone (`--no-deps`) after server and worker. A DATABASE is never one of them and never
# refuses the run (owner review, 2026-12-28): its image change is a human step, so its drift is a WARNING
# naming both images and the hand command, and the run goes on (a refusal would hold an authentik
# security upgrade behind a manual database recreate). The daily drift report's image compare names it
# every morning, which is the standing report.
other_drift=()

# is_database_service <service> <image> - the stack's data stores, by name or by the image's repository.
is_database_service() {
  case "$1" in postgresql | postgres | mariadb | mysql) return 0 ;; esac
  case "${2%%[:@]*}" in */postgres | postgres | */mariadb | mariadb | */mysql | mysql) return 0 ;; esac
  return 1
}

# major_of <image reference> - the leading number of its tag, or nothing.
major_of() { local ref="${1%%@*}"; case "${ref##*/}" in *:*) sed -n 's/^\([0-9][0-9]*\).*/\1/p' <<<"${ref##*:}" ;; esac; }

# persist_pin <service> <image> - writes <image> on the service's `image:` line of the host's compose
# file, so a hand `docker compose up -d` does not put the old image back (`.env` cannot carry it:
# server and worker take the whole file as their environment, and a new name there reads as a staged
# change). Only that line changes, so no other service's config hash moves. The file is the LAST of the
# stack's files that names the service's image; it is rewritten in place (inode, owner, mode kept),
# verified, and put back on a failure. A line that cannot be written is a `::warning::` naming the edit:
# the release already runs the pin, so it does not fail the run.
persist_pin() {
  local service="$1" image="$2" f target="" files old="" ok=no
  # shellcheck disable=SC2016 # awk's own $1, and the literal ${ it looks for.
  # NO `next` here: the rewrite below prints every line these rules read.
  local walk='/^[^[:space:]#]/ { i = /^services:/ }
    i && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc) }'
  IFS=',' read -r -a files <<<"$config_files"
  for f in "${files[@]}"; do
    if awk -v s="$service" "$walk"' i && svc == s && $1 == "image:" && !index($2, "${") { found = 1 } END { exit !found }' "$f" 2>/dev/null; then target="$f"; fi
  done
  if [ -n "$target" ] && [ -w "$target" ]; then
    trap '' INT TERM
    # Named like the environment override and the .env's temporary copy, so the retention takes any
    # a killed run left.
    if env_override_file="$(mktemp "$dump_dir/$stamp-env-override.XXXXXX" 2>/dev/null)" &&
      old="$(mktemp "$dump_dir/$stamp-env-next.XXXXXX" 2>/dev/null)" &&
      cp -- "$target" "$old" 2>>"$compose_log" &&
      awk -v s="$service" -v new="$image" "$walk"' i && svc == s && $1 == "image:" { sub(/image:.*/, "image: " new) } { print }' "$old" >"$env_override_file"; then
      if { cat -- "$env_override_file" >"$target"; } 2>/dev/null && cmp -s -- "$env_override_file" "$target"; then
        ok=yes
      else
        { cat -- "$old" >"$target"; } 2>/dev/null || err "$service: the host's compose file could not be written NOR put back - look at it before any 'docker compose' command"
      fi
    fi
    rm -f -- "$env_override_file" "$old"
    env_override_file=""
    arm_traps
  fi
  if [ "$ok" = yes ]; then
    log "other services: the host's compose file now pins $service to $image"
    return 0
  fi
  echo "::warning title=MiConnect ($project)::the release could not write $service's image line in the host's compose file. Set it to $image by hand (or let the runner account write the file, infrastructure/MIGRATION.md): until then a hand 'docker compose up -d' puts the old image back."
}

# plan_other_services - fills `other_drift` with `service|running image|pinned image` for every service
# other than server and worker whose running container's image differs from the pin compose resolves.
# Read-only, deterministic (the order is compose's service names, sorted), and logged. A service with no
# running container is said and skipped: a release upgrades a running stack, it never creates a
# service. A database whose image differs is warned about, never recreated and never a refusal.
plan_other_services() {
  local json service pinned declared id running had_log=no
  other_drift=()
  stale_pins=()
  log "other services: comparing each service's pinned image with the one it runs"
  if [ -e "$compose_log" ]; then had_log=yes; fi
  json="$(compose_cmd --errlog "AUTHENTIK_TAG=$pin_tag" config --format json)" ||
    { err "docker compose cannot read the stack's configuration (its messages: $(shown "$compose_log")) - nothing was changed"; exit 1; }
  # A READ THAT SAID NOTHING LEAVES NO FILE: a no-op run would otherwise add one empty log per run.
  if [ "$had_log" = no ] && [ ! -s "$compose_log" ]; then rm -f -- "$compose_log"; fi
  while IFS=' ' read -r service pinned; do
    [ -n "$service" ] || continue
    # THE REPOSITORY'S PIN WINS: the host's compose file is copied by hand, so a pin moved here never
    # reached it (production's gate, 2027-01-01). A service --compose does not name keeps the host's.
    declared="$(awk -v s="$service" '/^services:/ { i = 1; next } /^[^[:space:]#]/ { i = 0 }
      i && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); next }
      i && svc == s && $1 == "image:" { img = $2; gsub(/^["\047]|["\047]$/, "", img); print img; exit }' "$compose" | tr -d '\r')"
    # shellcheck disable=SC2016 # the literal `${` is what is searched for, not an expansion.
    case "$declared" in '' | *'${'*) declared="" ;; esac
    if [ -n "$declared" ] && [ "$declared" != "$pinned" ]; then
      log "other services: the host's compose file pins $service to ${pinned:-nothing}, the release to $declared - the release's pin is used"
      # A database's line is never rewritten: a hand `up` would then recreate the database.
      if ! is_database_service "$service" "$declared"; then stale_pins+=("$service|$declared"); fi
      pinned="$declared"
    fi
    if [ -z "$pinned" ]; then log "other services: $service has no image to compare (built or empty) - skipped"; continue; fi
    id="$(container_of "$service")"
    if [ -z "$id" ]; then log "other services: $service has no running container - skipped (a release never creates one)"; continue; fi
    running="$(image_of "$id")"
    if [ "$running" = "$pinned" ]; then log "other services: $service runs its pin - unchanged"; continue; fi
    if is_database_service "$service" "$pinned" || is_database_service "$service" "$running"; then
      if [ -n "$(major_of "$running")" ] && [ "$(major_of "$running")" != "$(major_of "$pinned")" ]; then
        echo "::warning title=MiConnect ($project)::$service (a database) runs ${running} but is pinned $pinned, ANOTHER MAJOR VERSION: that is a data migration, never a recreate (docs/wiki/infrastructure/authentik.md, 'Database and backup'). Do not change its image line alone. The run goes on without it."
        log "other services: $service is a database on another major version - warned, never recreated"
        continue
      fi
      echo "::warning title=MiConnect ($project)::$service (a database) runs ${running:-an unreadable image} but is pinned $pinned. A release never recreates a database: when the change is wanted, dump it, set that image on its line of the stack's compose file, then recreate it by hand in the stack's directory with 'docker compose up -d --no-deps $service'. The run goes on without it."
      log "other services: $service is a database whose image differs - warned, never recreated"
      continue
    fi
    log "other services: $service runs ${running:-an unreadable image}, pinned $pinned -> to be recreated"
    other_drift+=("$service|$running|$pinned")
  done < <(jq -r '.services | to_entries | sort_by(.key)[] | select(.key != "server" and .key != "worker") | "\(.key) \(.value.image // "")"' <<<"$json" | tr -d '\r')
  if [ "${#other_drift[@]}" -eq 0 ]; then log "other services: none differs from its pin - nothing to recreate"; fi
}

# restore_old_container <service> <old-container-id> - after a failed recreate: compose stops (and
# renames) the old container before it creates the new one, so a failure can leave the service DOWN.
# One try to bring the old container back with `docker start`; otherwise the exact hand command is said.
restore_old_container() {
  local service="$1" old_id="$2"
  if [ -n "$(container_of "$service")" ]; then
    log "other services: $service still has a running container after the failed recreate - nothing to restore"
    return 0
  fi
  if [ -n "$old_id" ] && docker start "$old_id" >/dev/null 2>&1; then
    err "$service: the old container was started again, so the service answers on its OLD image; recreate it on the pin by hand once the cause above is fixed"
    return 0
  fi
  err "$service is DOWN: the recreate failed and the old container could not be started again. By hand, in the stack's directory (its containers' com.docker.compose.project.working_dir label): 'docker compose up -d --no-deps $service' (on the pin) - or 'docker start' the stopped $service container if 'docker ps -a' still lists it."
  return 1
}

# converge_other_services - recreates each service of `other_drift`, alone (`--no-deps`), on its pin
# (pulled anonymously first, like authentik's), then checks that it runs the pin, is healthy and, for the
# front door, answers. Called AFTER server and worker are healthy, so a failure here leaves the version
# upgrade intact and says which service to look at. Returns 1 on a failure (it never exits: the caller
# still prunes the rollback copies, converge_and_prune).
converge_other_services() {
  local entry service running pinned id old_id st
  [ "${#other_drift[@]}" -gt 0 ] || return 0
  for entry in "${other_drift[@]}"; do
    IFS='|' read -r service running pinned <<<"$entry"
    log "other services: recreating $service on $pinned (was ${running:-unreadable}); nothing else restarts"
    pull_config="$(mktemp -d 2>/dev/null)" || { err "no temporary directory for the anonymous pull of $service's image - $service was not recreated"; return 1; }
    st=0
    DOCKER_CONFIG="$pull_config" docker pull --quiet "$pinned" >/dev/null || st=$?
    rm -rf -- "$pull_config"
    pull_config=""
    [ "$st" -eq 0 ] || { err "cannot pull $pinned - $service was not recreated (it still runs ${running:-its old image})"; return 1; }
    old_id="$(container_of "$service")"
    # In the dump directory under the environment override's name, so that on_signal removes it and the
    # retention selects one a killed run left.
    env_override_file="$(mktemp "$dump_dir/$stamp-env-override.XXXXXX" 2>/dev/null)" ||
      { env_override_file=""; err "no temporary file for $service's image override - $service was not recreated"; return 1; }
    printf 'services:\n  %s:\n    image: %s\n' "$service" "$pinned" >"$env_override_file"
    env_override="$env_override_file"
    st=0
    compose_cmd --log up -d --no-deps --pull never "$service" || st=$?
    env_override=""
    rm -f -- "$env_override_file"
    env_override_file=""
    if [ "$st" -ne 0 ]; then
      err "$service: compose could not recreate it on $pinned (its messages: $(shown "$compose_log")). Server and worker are on the new version and healthy."
      restore_old_container "$service" "$old_id" || true
      return 1
    fi
    id="$(container_of "$service")"
    if [ "$(image_of "$id")" != "$pinned" ]; then
      err "$service runs $(image_of "$id"), expected $pinned after the recreate - the host's compose file does not resolve this pin"
      return 1
    fi
    if [ -n "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")" ]; then
      wait_healthy "$service" || { err "$service did not become healthy on $pinned (compose's messages: $(shown "$compose_log"))"; return 1; }
    elif [ "$(docker inspect -f '{{.State.Status}}' "$id")" != running ]; then
      err "$service is not running after the recreate on $pinned"
      return 1
    fi
    log "other services: $service now runs $pinned"
  done
  check_front_door || { err "MiConnect's front door fails after the recreate of the other services - look at it now"; return 1; }
}

# converge_and_prune - converge_other_services, THEN the retention whatever it said, so a failure of
# the gate never skips the prune; returns the convergence's status.
converge_and_prune() {
  local st=0 entry
  converge_other_services || st=1
  # Only a stack that converged has its host file moved: a pin that did not start stays out of it.
  if [ "$st" -eq 0 ]; then
    for entry in "${stale_pins[@]}"; do persist_pin "${entry%%|*}" "${entry#*|}"; done
  fi
  prune_copies || err "the retention failed (above); the daily drift job's prune fails red until it is fixed"
  return "$st"
}

# run_sql_file <file> - one SQL file run read-only in the stack's postgres, its output with the
# whitespace removed. The SQL travels on stdin, so its literals never sit inside two levels of shell
# quoting; psql's messages go to the run's private log (they can name the stack), never the public one.
run_sql_file() {
  [ -n "$pg_id" ] || return 0
  docker exec -i "$pg_id" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -v ON_ERROR_STOP=1' <"$1" 2>>"$compose_log" | tr -d '[:space:]' || true
}

# base_url_probe - what authentik 2026.11 would find on this stack's 2026.8 database, read-only, as
# `<setting>:<md5>:<outpost>:<md5>` (release-lib.sh, ak_base_url_verdict): the Base URL system setting,
# which 2026.11's first migration copies from 2026.8's tenant row and keeps whenever it is set, and the
# embedded outpost's authentik_host, its fallback. Each is `empty`, `valid` or `invalid` after
# authentik's own normalization, with the md5 of the normalized value, so ak_base_url_notes can compare
# it with the rendered one and no value leaves the database. Empty when it cannot be read. The SQL is
# its own file (base-url-probe.sql), which test-blueprints.sh also runs on a real 2026.8 database.
base_url_probe() { run_sql_file "$here/base-url-probe.sql"; }

# base_url_setting_check <running-tag> - ON A STACK ALREADY ON 2026.11 OR LATER, the secret is no longer
# what authentik reads: its Base URL system setting is (filled once, at the first start). A setting that
# is not the secret's value is a WARNING naming the way to change it - a blueprint or the admin
# interface, never the secret alone - read from base-url-setting.sql as `<state>:<md5>`. Never refuses:
# the stack runs on the setting it has.
base_url_setting_check() {
  local answer note
  if ! ak_is_version "$1" || ak_version_gt 2026.11 "$1"; then return 0; fi
  answer="$(run_sql_file "$here/base-url-setting.sql")"
  case "$answer" in
    empty:* | valid:* | invalid:*) ;;
    *)
      echo "::warning title=MiConnect ($project)::the Base URL system setting of authentik $1 could not be read (psql's messages: $(shown "$compose_log")), so whether it is the estate's secret is unknown"
      return 0
      ;;
  esac
  while IFS= read -r note; do
    if [ -n "$note" ]; then echo "::warning title=MiConnect ($project)::$note"; fi
  done < <(ak_base_url_notes "$base_url_md5" "$answer:empty:")
}

# EVERY OTHER SERVICE AGAINST ITS PIN, read-only, before anything is changed: a database drift refuses here,
# and the preflight says what the deploy would recreate.
if [ "$mode" = deploy ] || [ "$mode" = preflight ]; then plan_other_services; fi

if [ "$mode" = preflight ] && [ "$decision" != upgrade ]; then
  refuse_unseen_changes
  base_url_setting_check "$old_tag"
  log "preflight: $decision - nothing restarts for the version, and compose would recreate nothing the release could not carry"
  exit 0
fi

# THE STABLE'S CACHE STEP (set-caches): see the header. Decided from what RUNS and what the `.env` says,
# so a second run changes nothing and restarts nothing.
if [ "$mode" = set-caches ]; then
  running_tag="$(ak_tag_of "$old_server")"
  env_next="$(printf '%s\n' "$env_before" | ak_env_set_caches)"
  if [ "$env_next" = "$env_before" ] && check_caches quiet; then
    log "caches: the .env sets both cache timeouts to 0 and server and worker run with them - nothing changed"
    exit 0
  fi
  # NOTHING STAGED BY HAND RIDES ALONG: the recreate below may change the cache lines and declared stack
  # variables only (refuse_unseen_changes), so the files as they are, before this step writes, are
  # checked first. A .env that already holds the cache lines while the containers run without them is
  # carried (they are declared). Read-only, so an interrupt here is still the `preflight` phase.
  refuse_unseen_changes
  wrote=no
  if [ "$env_next" != "$env_before" ]; then
    backup_env
    phase=caches-write
    st=0
    write_env "$env_next" || st=$?
    case "$st" in
      0) wrote=yes ;;
      1) err "the .env could not be written; the file is as it was - nothing was changed"; exit 1 ;;
      *) err "the .env could not be written NOR put back: compose will misread the stack's secrets on its next start. Put $(shown "$env_backup") back by hand."; exit 2 ;;
    esac
    log "caches: the .env now sets $ak_cache_vars to 0 (the .env as it was: $(shown "$env_backup"))"
  fi
  phase=caches-recreate
  log "caches: recreating server and worker on $running_tag so they run with them (postgres keeps running; sign-in down about a minute)"
  if compose_cmd --log "AUTHENTIK_TAG=$running_tag" up -d --no-deps server worker && after_checks "$running_tag" && check_caches; then
    phase=finished
    log "caches: server and worker run with both cache timeouts at 0, healthy on $running_tag"
    prune_copies || err "the retention failed (above); the daily drift job's prune fails red until it is fixed"
    exit 0
  fi
  if [ "$wrote" = no ]; then
    err "caches: the .env already set them, and server and worker still do not run with them, or are not healthy, after a recreate ($(state_now); compose's messages: $(shown "$compose_log")) - does the host's compose file hand the .env to them? The blueprints are NOT applied."
    exit 1
  fi
  phase=caches-restore
  trap '' INT TERM
  if { cat -- "$env_backup" >"$env_file"; } 2>/dev/null && cmp -s -- "$env_backup" "$env_file"; then
    arm_traps
    if compose_cmd --log "AUTHENTIK_TAG=$running_tag" up -d --no-deps server worker && after_checks "$running_tag"; then
      err "caches: the recreate with the cache timeouts failed, so the .env was put back as it was and server and worker run on it again, healthy ($(state_now)). The blueprints are NOT applied; compose's messages: $(shown "$compose_log")."
      exit 1
    fi
    err "caches: the recreate failed, the .env was put back, and the stack is STILL not healthy on it ($(state_now)). By hand, on the host, in the stack's directory: docker compose up -d --no-deps server worker, then deploy-stack.sh health."
    exit 2
  fi
  arm_traps
  err "caches: the recreate failed and the .env could not be put back from $(shown "$env_backup") ($(state_now)). Put it back by hand, then docker compose up -d --no-deps server worker."
  exit 2
fi

case "$decision" in
  noop)
    log "nothing to restart"
    set_outcome noop
    after_checks "$pin_tag" || { err "$project runs $pin, but its checks fail - this run changed nothing"; exit 1; }
    converge_and_prune || exit 1
    exit 0
    ;;
  keep-newer:*)
    kept="${decision#keep-newer:}"
    echo "::warning title=MiConnect ($project)::$project runs authentik $kept, NEWER than the pin $pin_tag of this release - left on its version (authentik's migrations do not run backwards; a rerun of an older release, or of one whose estate deploy failed, meets exactly this), and this release's blueprints are NOT applied to it. The release goes on; pin $kept or newer again on main."
    set_outcome kept-newer
    # .env ALWAYS NAMES WHAT RUNS: a line on another tag is set to the running one, as `record` does.
    if [ "$env_tag" != "$kept" ]; then record_line "$kept"; fi
    after_checks "$kept" || { err "$project runs authentik $kept (newer than the pin) and its checks fail - nothing was restarted"; exit 1; }
    # AN OLDER RELEASE'S PINS ARE NOT APPLIED: this tree would move the other services backwards.
    log "other services: this release is older than what $project runs - none is recreated"
    other_drift=()
    stale_pins=()
    converge_and_prune || exit 1
    exit 0
    ;;
  record)
    record_line "$pin_tag"
    set_outcome recorded
    after_checks "$pin_tag" || { err "$project runs $pin, but its checks fail - this run restarted nothing"; exit 1; }
    converge_and_prune || exit 1
    exit 0
    ;;
  refuse:*)
    err "${decision#refuse:}. Nothing was changed."
    exit 1
    ;;
esac

[ -n "$pg_id" ] || { err "no running postgresql container - nothing to dump, so nothing is changed"; exit 1; }

# AUTHENTIK 2026.11 DOES NOT START WITHOUT A BASE URL (release-lib.sh, ak_base_url_verdict): refused here,
# read-only and before the pull and the dump, so `preflight` - the morning's and each release's first
# step - says so. The database is read only by an upgrade that crosses 2026.11: after it, the tenant
# table is gone and the setting is authentik's own.
base_url_answer=""
if ak_base_url_crosses "$old_tag" "$pin_tag"; then
  base_url_answer="$(base_url_probe)"
else
  base_url_setting_check "$old_tag"
fi
base_url_verdict="$(ak_base_url_verdict "$old_tag" "$pin_tag" valid "$base_url_answer")"
case "$base_url_verdict" in
  ok) ;;
  *"could not be read"*) err "${base_url_verdict#refuse:} (psql's messages: $(shown "$compose_log")). Nothing was changed."; exit 1 ;;
  *) err "${base_url_verdict#refuse:}. Nothing was changed."; exit 1 ;;
esac
# WHAT 2026.11 WOULD KEEP THAT IS NOT THE RENDERED VALUE, said and never refused: production's outpost
# names a public name that only redirects now (read 2026-12-05), and that stays visible here.
if [ -n "$base_url_answer" ]; then
  while IFS= read -r note; do
    [ -n "$note" ] && echo "::warning title=MiConnect ($project)::$note"
  done < <(ak_base_url_notes "$base_url_md5" "$base_url_answer")
fi

# 1. Everything that can fail without touching the stack, first - and READ-ONLY up to the end of the
# dry run, which is the whole of `preflight`.
images="$(compose_cmd --errlog "AUTHENTIK_TAG=$pin_tag" config --images)" ||
  { err "docker compose cannot read the stack's configuration (its messages: $(shown "$compose_log")) - nothing was changed"; exit 1; }
if ! grep -qxF "$pin" <<<"$images"; then
  err "with AUTHENTIK_TAG=$pin_tag, the host's compose would not run $pin (it resolves: $(tr '\n' ' ' <<<"$images")). Its image line must be \${AUTHENTIK_IMAGE:-ghcr.io/goauthentik/server}:\${AUTHENTIK_TAG:-...} and its .env must not set another AUTHENTIK_IMAGE. Nothing was changed."
  exit 1
fi
# THE UP CHANGES THE TAG AND NOTHING ELSE (refuse_unseen_changes, above).
refuse_unseen_changes
if [ "$mode" = preflight ]; then
  log "preflight passed: the upgrade from $old_tag to $pin_tag would change the tag and nothing else"
  exit 0
fi

# THE SHARED HOST'S ROOT DISK STAYS UNDER ITS CEILING (85 %, the `hosts` report's DISK_FAIL_PERCENT;
# docs/wiki/infrastructure/host-updates.md, "The root disk"). What this run adds there: the new image,
# estimated by the size of the image it replaces (an authentik release of the same line; the layers
# they share make the real download smaller, so the estimate errs towards refusing), 0 when the pin is
# already present; and the dump, bounded by the database's size.
disk_ceiling="${AK_DISK_CEILING_PERCENT:-85}"
db_bytes="$(docker exec "$pg_id" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT pg_database_size(current_database())"' 2>/dev/null | tr -d '[:space:]' || true)"
if docker image inspect "$pin" >/dev/null 2>&1; then
  image_bytes=0
else
  image_bytes="$(docker image inspect -f '{{.Size}}' "$old_server" 2>/dev/null | tr -d '[:space:]' || true)"
fi
root_line="$(df -Pk / 2>>"$compose_log" | awk 'NR == 2 { print $3, $2 }' || true)"
read -r root_used_kb root_size_kb <<<"$root_line"
if [ -z "${root_size_kb:-}" ]; then
  err "the root filesystem's use could not be read (df's messages: $(shown "$compose_log")), so the host's 85 % ceiling cannot be checked - nothing was changed"
  exit 1
fi
# An unreadable size leaves `added` empty, which ak_disk_ceiling_ok refuses: never taken as 0.
added=""
if [[ "${image_bytes:-}" =~ ^[0-9]+$ ]] && [[ "${db_bytes:-}" =~ ^[0-9]+$ ]]; then added=$((image_bytes + db_bytes)); fi
if ! ak_disk_ceiling_ok "$root_used_kb" "$root_size_kb" "$added" "$disk_ceiling"; then
  err "the new image (about ${image_bytes:-?} bytes, measured on the image it replaces) and the dump (up to ${db_bytes:-?} bytes) would take the root filesystem past its $disk_ceiling % ceiling ($root_used_kb of $root_size_kb KiB used) - the shared host's rule (docs/wiki/infrastructure/host-updates.md). Nothing was changed."
  exit 1
fi

# THE PULL IS ANONYMOUS: the image is public, and the runner's own docker config can hold a STALE login
# to ghcr.io - the estate's deploy logs in with the job's github.token (deploy-environment.sh), which
# expires with that job, and a daemon handed an expired credential refuses the pull rather than
# falling back to none. A private, empty DOCKER_CONFIG for this one call carries no credential at all;
# DOCKER_HOST is still honoured, and the runner uses the default context.
pull_config="$(mktemp -d 2>/dev/null)" || { err "no temporary directory for the anonymous pull - nothing was changed"; exit 1; }
log "pulling $pin (anonymously)"
pulled=0
DOCKER_CONFIG="$pull_config" docker pull --quiet "$pin" >/dev/null || pulled=$?
rm -rf -- "$pull_config"
pull_config=""
[ "$pulled" -eq 0 ] || { err "cannot pull $pin - nothing was changed"; exit 1; }
state_before="$(db_state)"
[[ "$state_before" =~ ^[0-9]+:[0-9]+$ ]] ||
  { err "cannot read django_migrations and authentik_version_history - the database is not answering, or is not an authentik database of a version this release knows; nothing is changed"; exit 1; }

# 2. The dump: room for it first, then read back IN FULL before it is trusted.
avail_kb="$(df -Pk "$dump_dir" 2>>"$compose_log" | awk 'NR == 2 { print $4 }' || true)"
if [ -z "$avail_kb" ]; then
  err "the dump directory's free space could not be read (df's messages: $(shown "$compose_log")) - nothing is changed"
  exit 1
fi
if ! ak_space_ok "$db_bytes" "$avail_kb"; then
  err "no room for the dump: the database is ${db_bytes:-?} bytes and the dump directory has ${avail_kb:-?} KiB free (twice the database is asked) - nothing is changed"
  exit 1
fi
dump="$dump_dir/$stamp-$old_tag-to-$pin_tag.dump"
restore_log="$dump_dir/$stamp-pg.log"
log "dumping the database to $(shown "$dump")"
# THE REDIRECTIONS ARE INSIDE THE BRACES, so bash's own message when one fails (it names the host
# path) reaches the private log too.
{ docker exec "$pg_id" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$dump"; } 2>"$restore_log" ||
  { err "pg_dump failed (its messages: $(shown "$restore_log")) - nothing is changed"; exit 1; }
entries="$({ docker exec -i "$pg_id" pg_restore --list <"$dump"; } 2>>"$restore_log" | grep -c '^[0-9]' || true)"
if [ ! -s "$dump" ] || [ "${entries:-0}" -eq 0 ]; then
  err "the dump $(shown "$dump") is empty or its table of contents unreadable ($entries entries) - nothing is changed"
  exit 1
fi
# The table of contents proves the header; this reads every data block, as a restore would.
if ! { docker exec -i "$pg_id" pg_restore -f /dev/null <"$dump"; } 2>>"$restore_log"; then
  err "the dump $(shown "$dump") does not read back in full (pg_restore's messages: $(shown "$restore_log")) - nothing is changed"
  exit 1
fi
log "dump: $(wc -c <"$dump") bytes, $entries entries, read back in full; database state $state_before (migrations:version row)"
backup_env

# 3. The change.
rollback_failed() {
  err "THE ROLLBACK FAILED: $1. State: $(state_now). $(manual_steps)"
  exit 2
}

# rollback <why> - never dies on its own: every step is checked, and any failure ends at
# rollback_failed (exit 2) with the state and the hand procedure. `set -e` would otherwise kill it
# with status 1, which says "the stack runs what it ran before".
rollback() {
  set +e
  local why="$1" plan after st
  phase=rollback
  err "$pin failed ($why); rolling back to $old_server"
  # STOPPED BEFORE THE STATE IS READ, so nothing is still migrating while it is.
  compose_cmd --log stop server worker ||
    rollback_failed "server and worker could not be stopped (compose's messages: $(shown "$compose_log"))"
  after="$(db_state)"
  plan="$(ak_rollback_plan "$state_before" "$after")"
  log "database state (migrations:version row) $state_before -> ${after:-unreadable}: $plan"
  if [ "$plan" = unknown ]; then
    rollback_failed "the database's state cannot be read, so whether it moved is unknown and nothing is restored on a guess; server and worker are STOPPED"
  fi
  write_env "$(printf '%s\n' "$env_before" | ak_env_set_tag "$old_tag")"
  st=$?
  case "$st" in
    0) ;;
    # WRITTEN BACK, by the other route: the file is byte for byte the .env before this run. Compose is
    # handed the old tag below either way, so the start does not depend on which route wrote it.
    1) err "the .env line could not be rewritten to $old_tag, so the .env was put back byte for byte as it was before this run ($(shown "$env_backup"))" ;;
    *) rollback_failed "the .env could not be put back on $old_tag NOR restored from $(shown "$env_backup")" ;;
  esac
  if [ "$plan" = restore ]; then
    phase=restore
    trap '' INT TERM
    { docker exec -i "$pg_id" sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB" && pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error' <"$dump"; } >>"$restore_log" 2>&1
    st=$?
    arm_traps
    phase=rollback
    [ "$st" -eq 0 ] || rollback_failed "the dump could not be restored (pg_restore's messages, which can quote rows, are in $(shown "$restore_log"))"
  fi
  compose_cmd --log "AUTHENTIK_TAG=$old_tag" up -d --no-deps server worker ||
    rollback_failed "compose could not start server and worker on $old_server (its messages: $(shown "$compose_log"))"
  if after_checks "$old_tag"; then
    err "ROLLED BACK: $project runs $old_server again ($plan). The release fails so the version is looked at; the dump stays at $(shown "$dump")."
    exit 1
  fi
  rollback_failed "$project is not healthy on $old_server"
}

phase=changing
st=0
# THE VERSION LINE AND THE BASE URL, in ONE write that the recreate below applies: 2026.11 fills its
# Base URL setting from AUTHENTIK_WEB__BASE_URL at its first start (release-lib.sh). The rollback puts
# the .env before this run back, line included.
write_env "$(printf '%s\n' "$env_before" | ak_env_set_tag "$pin_tag" | ak_env_set_base_url "$base_url")" || st=$?
case "$st" in
  0) ;;
  1) err "the .env line could not be written; the file is as it was - nothing was changed"; exit 1 ;;
  *) rollback_failed "the .env could not be written NOR put back" ;;
esac
log "recreating server and worker on $pin (postgres keeps running)"
compose_cmd --log up -d --no-deps server worker || rollback "compose up failed (its messages: $(shown "$compose_log"))"
after_checks "$pin_tag" || rollback "the checks after the restart failed"
phase=finished
set_outcome upgraded

# 4. The owner's bound: three of each kind and none older than 30 days. The dump exists for THIS
# change's rollback, and the nightly backup is what keeps history. The other services converge first;
# the retention runs whatever they said (converge_and_prune).
converge_st=0
converge_and_prune || converge_st=1
log "$project now runs $pin (was $old_server); dump kept at $(shown "$dump")"
[ "$converge_st" -eq 0 ] # the last command is the exit status: 1 when the other services failed
