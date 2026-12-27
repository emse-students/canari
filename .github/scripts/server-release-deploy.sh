#!/usr/bin/env bash
# =================================================================================================
# A SERVER-ONLY RELEASE DEPLOYS PINNED THIRD-PARTY IMAGES AND NOTHING ELSE (lead, 2026-12-27).
#
# It does NOT build, does NOT render the environment, does NOT reset the deployment tree and does NOT run
# production's `deploy-environment.sh`: the rendered `infrastructure/.env`, the application images (production's
# own `vX.Y.Z` tags) and every service whose pin did not change stay exactly as they are. It pulls and recreates
# the services whose `image:` line differs between what production serves (`--base`, the `prod-released` commit)
# and the target, using the TARGET's compose file read from git (`compose -f -`), never written to the tree.
#
# THE ALLOWLIST IS DERIVED FROM THE PIN DIFF: the services whose image changed, nothing else. It refuses, BEFORE
# touching docker, a service built from source (`build:`), a service added or removed, an image without a
# digest, and an empty diff. Each service is logged, and after `up` the container must really run the expected
# reference and image id (`docker inspect`): anything else fails loudly, naming the service.
#
# Usage: server-release-deploy.sh --path <deploy dir> --base <sha> --target <sha> --tag <vX.Y.Z>
#                                 [--compose infrastructure/docker-compose.prod.yml] [--registry ghcr.io]
#                                 [--image-prefix owner/repo]
# Env:   DOCKER_CLI (default: `docker`, else `sudo docker`), GIT (default `git`).
# =================================================================================================
# shellcheck disable=SC2015
set -uo pipefail

DEPLOY_PATH=''
BASE=''
TARGET=''
TAG=''
COMPOSE_FILE='infrastructure/docker-compose.prod.yml'
REGISTRY='ghcr.io'
IMAGE_PREFIX='emse-students/canari'
GIT="${GIT:-git}"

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
log "path $DEPLOY_PATH, base ${BASE:0:8}, target ${TARGET:0:8}, tag $TAG, compose $COMPOSE_FILE"

G=("$GIT" -C "$DEPLOY_PATH")
# The objects only: `fetch` never moves the checked-out tree.
"${G[@]}" cat-file -e "$TARGET^{commit}" 2>/dev/null || "${G[@]}" fetch -q origin "$TARGET" || die "could not fetch $TARGET"
old="$("${G[@]}" show "$BASE:$COMPOSE_FILE")" || die "cannot read $COMPOSE_FILE at the base ${BASE:0:8}"
new="$("${G[@]}" show "$TARGET:$COMPOSE_FILE")" || die "cannot read $COMPOSE_FILE at the target ${TARGET:0:8}"

# compose_services <text>: one `service<TAB>image<TAB>built` line per service of the top-level `services:` map.
compose_services() {
  awk '
    function emit() { if (svc != "") printf "%s\t%s\t%s\n", svc, img, built }
    /^services:/ { ins = 1; next }
    ins && /^[^ #\t]/ { emit(); svc = ""; ins = 0 }
    ins && /^  [A-Za-z0-9_.-]+:[ \t]*$/ { emit(); svc = $1; sub(/:$/, "", svc); img = ""; built = 0; next }
    ins && /^    image:/ { img = $0; sub(/^    image:[ \t]*/, "", img); sub(/[ \t]*(#.*)?$/, "", img); gsub(/"/, "", img) }
    ins && /^    build:/ { built = 1 }
    END { emit() }
  ' <<<"$1"
}
old_map="$(compose_services "$old")"
new_map="$(compose_services "$new")"
[ -n "$new_map" ] || die "no services found in $COMPOSE_FILE at the target"

declare -A OLD_IMG=() NEW_IMG=() OLD_BUILT=() NEW_BUILT=()
while IFS=$'\t' read -r s i b; do [ -n "$s" ] && { OLD_IMG[$s]="$i"; OLD_BUILT[$s]="$b"; }; done <<<"$old_map"
while IFS=$'\t' read -r s i b; do [ -n "$s" ] && { NEW_IMG[$s]="$i"; NEW_BUILT[$s]="$b"; }; done <<<"$new_map"

fail=0
changed=()
for s in "${!NEW_IMG[@]}"; do
  if [ -z "${OLD_IMG[$s]+x}" ]; then log "REFUSED: service '$s' is new in the target (a larger change)"; fail=1; continue; fi
  if [ "${NEW_IMG[$s]}" != "${OLD_IMG[$s]}" ]; then changed+=("$s"); fi
done
for s in "${!OLD_IMG[@]}"; do
  if [ -z "${NEW_IMG[$s]+x}" ]; then log "REFUSED: service '$s' is gone in the target (a larger change)"; fail=1; fi
done
mapfile -t changed < <(printf '%s\n' "${changed[@]}" | sort)
for s in "${changed[@]}"; do
  [ -n "$s" ] || continue
  if [ "${NEW_BUILT[$s]}" = 1 ] || [ "${OLD_BUILT[$s]}" = 1 ]; then
    log "REFUSED: service '$s' is built from source (build:), not a pulled third-party image"; fail=1
  fi
  if ! [[ "${NEW_IMG[$s]}" =~ @sha256:[0-9a-f]{64}$ ]]; then
    log "REFUSED: service '$s' image '${NEW_IMG[$s]}' carries no sha256 digest"; fail=1
  fi
done
if [ "${#changed[@]}" -eq 0 ] || [ -z "${changed[0]:-}" ]; then log 'REFUSED: no service changes its image between the base and the target: nothing to deploy'; fail=1; fi
[ "$fail" -eq 0 ] || die 'refused before touching docker; nothing was changed'
log "allowlist (services whose image changed): ${changed[*]}"

if [ -n "${DOCKER_CLI:-}" ]; then :
elif docker info >/dev/null 2>&1; then DOCKER_CLI=docker
elif sudo -n docker info >/dev/null 2>&1; then DOCKER_CLI='sudo docker'
else die 'cannot reach the Docker daemon'
fi
log "docker access: $DOCKER_CLI"

ENV_FILE="$DEPLOY_PATH/infrastructure/.env"
[ -f "$ENV_FILE" ] || die "$ENV_FILE is missing: this estate has no rendered environment, a server-only release does not render one"
export TAG REGISTRY IMAGE_PREFIX
# The target's compose file goes through stdin: the deployment tree is never written or moved.
dc() { printf '%s\n' "$new" | $DOCKER_CLI compose -f - --project-directory "$DEPLOY_PATH/infrastructure" --env-file "$ENV_FILE" "$@"; }

for s in "${changed[@]}"; do
  want="${NEW_IMG[$s]}"
  log "service $s: ${OLD_IMG[$s]:0:60} -> $want"
  dc pull "$s" || die "service $s: pull failed"
  dc up -d --wait --no-deps "$s" || die "service $s: up failed (the previous container is the one compose kept if it could not start the new one)"
  cid="$(dc ps -q "$s")"
  [ -n "$cid" ] && [ "$(wc -l <<<"$cid")" -eq 1 ] || die "service $s: expected exactly one container, got '${cid:-none}'"
  running_ref="$($DOCKER_CLI inspect -f '{{.Config.Image}}' "$cid")" || die "service $s: cannot inspect $cid"
  running_id="$($DOCKER_CLI inspect -f '{{.Image}}' "$cid")" || die "service $s: cannot inspect $cid"
  want_id="$($DOCKER_CLI image inspect -f '{{.Id}}' "$want")" || die "service $s: the expected image $want is not local after the pull"
  if [ "$running_ref" != "$want" ] || [ "$running_id" != "$want_id" ]; then
    die "service $s: the container runs '$running_ref' ($running_id), expected '$want' ($want_id). The estate is NOT on the release; the services before it were already recreated: $(printf '%s ' "${changed[@]}")"
  fi
  log "service $s: verified, the container runs $want"
done
log "done: ${#changed[@]} service(s) recreated on the pinned digests, nothing else touched"
