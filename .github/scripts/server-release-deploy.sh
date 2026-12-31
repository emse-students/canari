#!/usr/bin/env bash
# =================================================================================================
# A SERVER-ONLY RELEASE DEPLOYS PINNED THIRD-PARTY IMAGES AND NOTHING ELSE (lead, 2026-12-27).
#
# It does NOT build, does NOT render the environment, does NOT reset the deployment tree and does NOT run
# production's `deploy-environment.sh`: the rendered `infrastructure/.env`, the application images (production's
# own `vX.Y.Z` tags) and every service whose pin did not change stay as they are. It pulls and recreates the
# services whose `image:` differs between what production serves (`--base`, the commit the GATE judged) and the
# target, using each side's compose file read from git (`compose -f -`), never written to the tree.
#
# WHAT IT PROVES BEFORE TOUCHING DOCKER (every refusal changes nothing):
#   - the host's own `prod-released` tag IS the base the gate judged (the local tag is written before it is pushed,
#     so the two can diverge);
#   - the base is an ancestor of the target and the diff base..target is image pins alone (`classify_pin_only_diff`,
#     the gate's own classifier): this script never trusts that a gate ran;
#   - compose's resolved configuration (`config --format json`, same project, directory and env file) of the old and
#     new files is IDENTICAL once every `image` is deleted: so nothing but the pins moves, whatever an anchor or an
#     interpolation did. The services and their images are read from that JSON, not from the YAML text; a changed
#     service built from source, or an image without a digest, is refused.
# WHAT IT DOES: per changed service, a dump first for postgres (the backup entry point, never modified), pull, the
# major-version guard (PG_MAJOR, REDIS_VERSION, any `*_MAJOR` of the old and the new image must agree), recreate,
# verify the container runs the expected reference and image id; then the dependents of a recreated datastore are
# restarted, and the estate must pass the stable's own post-checks (critical services running, `Restarting` fatal,
# `/api/version` 200, `pg_isready` in a bounded loop). ANY failure recreates every touched service from the base
# text (old digests), verifies that, and exits non-zero: the caller moves no marker.
#
# Usage: server-release-deploy.sh --path <deploy dir> --base <sha> --target <sha> --tag <vX.Y.Z>
#                                 [--compose infrastructure/docker-compose.prod.yml] [--registry ghcr.io]
#                                 [--image-prefix owner/repo]
# Env:   DOCKER_CLI, GIT, CURL (stubs in tests), SERVER_RELEASE_BACKUP_LIB (default: the host tree's
#        infrastructure/backup/dump-auth-db.sh), SERVER_RELEASE_ATTEMPTS / SERVER_RELEASE_DELAY (bounded waits).
# =================================================================================================
# shellcheck disable=SC2015
# shellcheck disable=SC2016  # the $-names inside the jq programs are jq variables, never shell ones
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/release-preconditions.sh
source "$HERE/lib/release-preconditions.sh"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib/estate-postchecks.sh
source "$HERE/lib/estate-postchecks.sh"

DEPLOY_PATH=''
BASE=''
TARGET=''
TAG=''
COMPOSE_FILE='infrastructure/docker-compose.prod.yml'
REGISTRY='ghcr.io'
IMAGE_PREFIX='emse-students/canari'
GIT="${GIT:-git}"
CURL="${CURL:-curl}"
ATTEMPTS="${SERVER_RELEASE_ATTEMPTS:-30}"
DELAY="${SERVER_RELEASE_DELAY:-3}"
DATASTORES='postgres redis garage garage-live'

die() { printf '::error::server-release-deploy: %s\n' "$*" >&2; exit 1; }
log() { printf 'server-release-deploy: %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --path) DEPLOY_PATH="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --tag) TAG="${2:-}"; shift 2 ;;
    --compose) COMPOSE_FILE="${2:-}"; shift 2 ;;
    --registry) REGISTRY="${2:-}"; shift 2 ;;
    --image-prefix) IMAGE_PREFIX="${2:-}"; shift 2 ;;
    *) die "unknown argument $1" ;;
  esac
done
[ -n "$DEPLOY_PATH" ] && [ -n "$BASE" ] && [ -n "$TARGET" ] && [ -n "$TAG" ] || die 'usage: --path --base --target --tag are required'
[[ "$BASE" =~ ^[0-9a-f]{40}$ && "$TARGET" =~ ^[0-9a-f]{40}$ ]] || die 'base and target must be full commit ids'
command -v jq >/dev/null 2>&1 || die 'jq is not on PATH: the resolved compose configuration cannot be read'
# jq on a Windows runner ends lines with CRLF: strip it, so a name read from the JSON is the name.
jqr() { jq -r "$@" | tr -d '\r'; }
log "path $DEPLOY_PATH, base ${BASE:0:8}, target ${TARGET:0:8}, tag $TAG, compose $COMPOSE_FILE"

G=("$GIT" -C "$DEPLOY_PATH")
# The objects only: `fetch` never moves the checked-out tree.
"${G[@]}" cat-file -e "$TARGET^{commit}" 2>/dev/null || "${G[@]}" fetch -q origin "$TARGET" || die "could not fetch $TARGET"

# 1. THE BASE IS THE ONE THE GATE JUDGED: the host's own tag must equal it.
LOCAL_MARKER="$("${G[@]}" rev-parse -q --verify 'refs/tags/prod-released^{commit}' 2>/dev/null)" || LOCAL_MARKER=''
[ "$LOCAL_MARKER" = "$BASE" ] || die "the host's prod-released (${LOCAL_MARKER:0:8}) is not the base the gate judged (${BASE:0:8}): production changed, or the marker diverged from GitHub's. Nothing was changed. If a previous run deployed and then FAILED TO PUSH its marker, the host tag is ahead of GitHub: align it with GitHub's, then dispatch again: git -C '$DEPLOY_PATH' fetch origin '+refs/tags/prod-released:refs/tags/prod-released'"
# 2. THE TARGET DESCENDS FROM IT AND THE DIFF IS IMAGE PINS ALONE, re-proved here.
"${G[@]}" cat-file -e "$BASE^{commit}" 2>/dev/null || die "the base ${BASE:0:8} is not in the host repository"
"${G[@]}" merge-base --is-ancestor "$BASE" "$TARGET" || die "the base ${BASE:0:8} is not an ancestor of the target ${TARGET:0:8}: this is not a forward server release. Nothing was changed."
verdict="$("${G[@]}" -c diff.noprefix=false -c diff.mnemonicPrefix=false diff --no-color "$BASE" "$TARGET" | classify_pin_only_diff)"
case "$verdict" in
  pin-only*) log "the diff ${BASE:0:8}..${TARGET:0:8} is image pins only (${verdict#pin-only })" ;;
  *) die "the diff ${BASE:0:8}..${TARGET:0:8} is not image pins alone ($verdict). Nothing was changed." ;;
esac

old="$("${G[@]}" show "$BASE:$COMPOSE_FILE")" || die "cannot read $COMPOSE_FILE at the base ${BASE:0:8}"
new="$("${G[@]}" show "$TARGET:$COMPOSE_FILE")" || die "cannot read $COMPOSE_FILE at the target ${TARGET:0:8}"
PROJECT="$(sed -n 's/^name:[[:space:]]*//p' <<<"$new" | sed -n 1p | sed 's/[[:space:]]*$//')"
[ -n "$PROJECT" ] || die "$COMPOSE_FILE declares no top-level name: the project would be named after a directory"
[ "$PROJECT" = "$(sed -n 's/^name:[[:space:]]*//p' <<<"$old" | sed -n 1p | sed 's/[[:space:]]*$//')" ] || die 'the compose project name differs between the base and the target'

if [ -n "${DOCKER_CLI:-}" ]; then :
elif docker info >/dev/null 2>&1; then DOCKER_CLI=docker
elif sudo -n docker info >/dev/null 2>&1; then DOCKER_CLI='sudo docker'
else die 'cannot reach the Docker daemon'
fi
log "docker access: $DOCKER_CLI, project $PROJECT"

PROJECT_DIR="$DEPLOY_PATH/infrastructure"
ENV_FILE="$PROJECT_DIR/.env"
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing: this estate has no rendered environment, a server-only release does not render one"
export TAG REGISTRY IMAGE_PREFIX
# dcx <compose text> <args...>: the project, the directory and the env file are always named, never implied.
dcx() { local text="$1"; shift; printf '%s\n' "$text" | $DOCKER_CLI compose -p "$PROJECT" -f - --project-directory "$PROJECT_DIR" --env-file "$ENV_FILE" "$@"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
dcx "$old" config --format json >"$tmp/old.json" || die 'compose could not resolve the base configuration'
dcx "$new" config --format json >"$tmp/new.json" || die 'compose could not resolve the target configuration'

# 3. NOTHING BUT THE IMAGES DIFFERS, IN THE RESOLVED CONFIGURATION (read from compose, not from the YAML text).
jq -S 'del(.services[].image)' "$tmp/old.json" >"$tmp/old.noimg.json" || die 'cannot read the base configuration'
jq -S 'del(.services[].image)' "$tmp/new.json" >"$tmp/new.noimg.json" || die 'cannot read the target configuration'
if ! cmp -s "$tmp/old.noimg.json" "$tmp/new.noimg.json"; then
  log "REFUSED: the resolved configuration differs in more than image pins, at these paths (values are never printed: the resolved config holds the environment's secrets):"
  # The paths only. A path names a key, never its value; a structural change with no scalar leaf has no path.
  jqr -n --slurpfile a "$tmp/old.noimg.json" --slurpfile b "$tmp/new.noimg.json" '
    [($a[0] | [paths(scalars)]), ($b[0] | [paths(scalars)])] | add | unique
    | map(select(. as $p | ($a[0] | getpath($p)) != ($b[0] | getpath($p)))) | map(map(tostring) | join(".")) | .[]' |
    sed -n 1,20p | sed 's/^/    /'
  log '    (a structural difference with no scalar leaf prints no path: compare the two compose files)'
  die 'refused before touching docker; nothing was changed'
fi
mapfile -t changed < <(jqr --slurpfile o "$tmp/old.json" '. as $n | $n.services | to_entries[] | select(.value.image != $o[0].services[.key].image) | .key' "$tmp/new.json" | sort)
fail=0
declare -A OLD_IMG=() NEW_IMG=()
for s in "${changed[@]}"; do
  [ -n "$s" ] || continue
  OLD_IMG[$s]="$(jqr --arg s "$s" '.services[$s].image' "$tmp/old.json")"
  NEW_IMG[$s]="$(jqr --arg s "$s" '.services[$s].image' "$tmp/new.json")"
  if [ "$(jqr --arg s "$s" '.services[$s] | has("build")' "$tmp/new.json")" = true ]; then
    log "REFUSED: service '$s' is built from source (build:), not a pulled third-party image"; fail=1
  fi
  if ! [[ "${NEW_IMG[$s]}" =~ @sha256:[0-9a-f]{64}$ ]]; then
    log "REFUSED: service '$s' image '${NEW_IMG[$s]}' carries no sha256 digest"; fail=1
  fi
done
if [ "${#changed[@]}" -eq 0 ] || [ -z "${changed[0]:-}" ]; then log 'REFUSED: no service changes its image between the base and the target: nothing to deploy'; fail=1; fi
[ "$fail" -eq 0 ] || die 'refused before touching docker; nothing was changed'
log "allowlist (services whose image changed): ${changed[*]}"

POSTGRES_USER="$(grep -E '^POSTGRES_USER=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
FRONTEND_HOST_PORT="$(grep -E '^FRONTEND_HOST_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
[ -n "$FRONTEND_HOST_PORT" ] || FRONTEND_HOST_PORT=8081

# verify <service> <expected image>: the container runs that reference AND image id. Status 0 or 1, says why.
verify() {
  local s="$1" want="$2" cid running_ref running_id want_id
  cid="$(dcx "$new" ps -q "$s")"
  if [ -z "$cid" ] || [ "$(wc -l <<<"$cid")" -ne 1 ]; then log "service $s: expected exactly one container, got '${cid:-none}'"; return 1; fi
  running_ref="$($DOCKER_CLI inspect -f '{{.Config.Image}}' "$cid")" || { log "service $s: cannot inspect $cid"; return 1; }
  running_id="$($DOCKER_CLI inspect -f '{{.Image}}' "$cid")" || { log "service $s: cannot inspect $cid"; return 1; }
  want_id="$($DOCKER_CLI image inspect -f '{{.Id}}' "$want")" || { log "service $s: the expected image $want is not local"; return 1; }
  if [ "$running_ref" != "$want" ] || [ "$running_id" != "$want_id" ]; then
    log "service $s: the container runs '$running_ref' ($running_id), expected '$want' ($want_id)"
    return 1
  fi
  log "service $s: verified, the container runs $want"
}

# major_of <image> : the major-version variables of an image (PG_MAJOR, REDIS_VERSION, any *_MAJOR), as `NAME=major`.
major_of() {
  $DOCKER_CLI image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" |
    sed -n -E 's/^(PG_MAJOR|REDIS_VERSION|[A-Z0-9_]*_MAJOR)=([0-9]+).*/\1=\2/p'
}

# preflight_backup <service>: a dump through the existing entry point before a datastore with data is recreated.
BACKUP_LIB="${SERVER_RELEASE_BACKUP_LIB:-$DEPLOY_PATH/infrastructure/backup/dump-auth-db.sh}"
take_dump() {
  [ -f "$BACKUP_LIB" ] || { log "no backup entry point at $BACKUP_LIB"; return 1; }
  [ -n "$POSTGRES_USER" ] || { log "POSTGRES_USER is absent from $ENV_FILE: no dump can be taken"; return 1; }
  # shellcheck source=/dev/null
  . "$BACKUP_LIB"
  export POSTGRES_USER
  pre_migration_backup "server-release-${TARGET:0:8}" "$PROJECT" dc_old || return 1
  prune_dumps
}

# prune_dumps: keep the 3 latest server-release dumps of this project, delete older ones. The lib's own rule
# (no retention) is about migration dumps and stays true: only files named `server-release-*` go.
prune_dumps() {
  local root dir f n=0
  root="$(canari_backup_dir)" || return 0
  dir="$root/pre-migration"
  # shellcheck disable=SC2012  # newest first by mtime; the names are ours (no odd characters)
  while IFS= read -r f; do
    n=$((n + 1))
    [ "$n" -gt 3 ] || continue
    log "retention: removing the older server-release dump $(basename "$f")"
    rm -f -- "$f" || log "retention: could not remove $f"
  done < <(ls -1t "$dir"/"$PROJECT"-*-server-release-*.sql.gz 2>/dev/null)
  return 0
}

# The compose of each side, for the rollback and the post-checks.
dc_new() { dcx "$new" "$@"; }
dc_old() { dcx "$old" "$@"; }

touched=()
# apply_service <service>: 0 when the new image runs, 1 (with the reason logged) otherwise.
apply_service() {
  local s="$1" want="${NEW_IMG[$1]}" a b
  log "service $s: ${OLD_IMG[$s]:0:60} -> $want"
  if [ "$s" = postgres ]; then
    take_dump || { log "service $s: the dump failed: refusing to recreate the database"; return 2; }
  fi
  dcx "$new" pull "$s" || { log "service $s: pull failed"; return 2; }
  a="$(major_of "${OLD_IMG[$s]}")" || { log "service $s: cannot read the old image's major version"; return 2; }
  b="$(major_of "$want")" || { log "service $s: cannot read the new image's major version"; return 2; }
  if [ "$a" != "$b" ]; then
    log "service $s: the MAJOR version differs between the old image (${a:-none}) and the new one (${b:-none}): a major upgrade is a stable's"
    return 2
  fi
  # A datastore whose image names no major variable cannot be proven to stay on its major: refuse it.
  case " $DATASTORES " in
    *" $s "*)
      if [ -z "$a" ] || [ -z "$b" ]; then
        log "service $s: a datastore image must name its major version (PG_MAJOR, REDIS_VERSION or *_MAJOR) for the guard to compare: refusing, this bump is a stable's"
        return 2
      fi ;;
    *) [ -n "$a" ] || log "service $s: the image names no major-version variable to compare" ;;
  esac
  touched+=("$s")
  dcx "$new" up -d --wait --no-deps "$s" || { log "service $s: up failed"; return 1; }
  verify "$s" "$want" || return 1
  if [ "$s" = postgres ]; then
    local i ready=0
    for i in $(seq 1 "$ATTEMPTS"); do
      if dcx "$new" exec -T postgres pg_isready -U "$POSTGRES_USER" -d auth_db >/dev/null 2>&1; then ready=1; break; fi
      log "postgres is not ready yet ($i/$ATTEMPTS)"
      sleep "$DELAY"
    done
    [ "$ready" -eq 1 ] || { log "postgres did not accept a connection within $ATTEMPTS attempts"; return 1; }
    log 'postgres accepts connections'
  fi
}

# THE DEPENDENTS OF A DATASTORE THAT IS RECREATED: restarted afterwards (same images), so no app service keeps a
# pool on the killed container. ALL replicas of a dependent restart at once: a short outage, by design.
dependents=()
for s in "${changed[@]}"; do
  case " $DATASTORES " in *" $s "*) ;; *) continue ;; esac
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    case " ${changed[*]} ${dependents[*]:-} " in *" $d "*) continue ;; esac
    dependents+=("$d")
  done < <(jqr --arg s "$s" '.services | to_entries[] | select((.value.depends_on // {}) | has($s)) | .key' "$tmp/new.json")
done
# datastore_touched: 0 when a datastore was (or is being) recreated.
datastore_touched() {
  local t
  for t in "${touched[@]:-}"; do
    case " $DATASTORES " in *" $t "*) return 0 ;; esac
  done
  return 1
}

ESTATE_CRITICAL="$(jqr '.services | keys[]' "$tmp/new.json" | estate_critical_services | tr '\n' ' ' | sed 's/ *$//')"
ESTATE_PORT="$FRONTEND_HOST_PORT"
export ESTATE_CRITICAL ESTATE_PORT

# rollback: every touched service back on the base text, verified; then, if a datastore was touched, the SAME
# dependents restart and the SAME post-checks as the deploy. 0 only when all of it passes; 1 when a service did
# not come back; 2 when the services are back but the estate post-checks fail (DEGRADED).
rollback() {
  local i s rc=0
  log "ROLLING BACK ${touched[*]:-nothing}: recreating from the base text (old digests)"
  for ((i = ${#touched[@]} - 1; i >= 0; i--)); do
    s="${touched[$i]}"
    if dc_old up -d --wait --no-deps "$s" && verify "$s" "${OLD_IMG[$s]}"; then
      log "service $s: rolled back to ${OLD_IMG[$s]}"
    else
      log "service $s: THE ROLLBACK FAILED, the container may not run ${OLD_IMG[$s]}"
      rc=1
    fi
  done
  [ "$rc" -eq 0 ] || return 1
  if datastore_touched && [ "${#dependents[@]}" -gt 0 ]; then
    log "rollback: restarting the dependents of the datastore(s) again: ${dependents[*]}"
    dc_old restart "${dependents[@]}" || { log "rollback: the dependents ${dependents[*]} did not restart"; return 2; }
  fi
  ESTATE_DC=dc_old estate_postchecks || return 2
  return 0
}
fail_deploy() {
  local why="$1" rc
  # A HANDLER, not `trap "" ...`: an IGNORED signal is inherited by every child (docker would ignore TERM during the
  # rollback), a handled one is reset to default in children; the no-op still stops this shell re-entering fail_deploy.
  trap : INT TERM
  log "FAILED: $why"
  if [ "${#touched[@]}" -gt 0 ]; then
    rollback
    rc=$?
    case "$rc" in
      0) die "$why. Every touched service was recreated on its previous digest, its dependents restarted and the estate post-checks passed: the estate is as it was, and prod-released does not move." ;;
      2) die "$why. ROLLBACK DEGRADED: the services run their previous digests, but the estate post-checks FAIL after the rollback (see above): the estate is NOT as it was, a human looks. prod-released does not move." ;;
      *) die "$why. THE ROLLBACK ALSO FAILED for at least one service (see above): the estate is in an unknown state, a human looks. prod-released does not move." ;;
    esac
  fi
  die "$why. Nothing was recreated."
}
# A CANCELLED JOB ROLLS BACK TOO: the runner sends INT/TERM, and the handler is the same fail_deploy.
trap 'fail_deploy "the job was cancelled (signal)"' INT TERM

for s in "${changed[@]}"; do
  apply_service "$s"
  rc=$?
  [ "$rc" -eq 0 ] || fail_deploy "service $s was not deployed"
done

if [ "${#dependents[@]}" -gt 0 ]; then
  log "restarting the dependents of the recreated datastore(s): ${dependents[*]}"
  dc_new restart "${dependents[@]}" || fail_deploy "the dependents ${dependents[*]} did not restart"
fi

# THE STABLE'S OWN POST-CHECKS (lib/estate-postchecks.sh, shared with the rollback).
ESTATE_DC=dc_new estate_postchecks || fail_deploy 'the estate post-checks failed'
trap - INT TERM
log "done: ${#changed[@]} service(s) recreated on the pinned digests (${changed[*]}), dependents restarted: ${dependents[*]:-none}"
