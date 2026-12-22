#!/usr/bin/env bash
# Does a release replace an estate WITHOUT a member who is sending seeing a single failure?
#
# WHY THIS EXISTS (2026-10-17). Every production deploy answered `502` for the minute or two it took,
# and a message sent in that window showed "Echec de l'envoi" (backlog, 2026-10-09): the deploy's one
# `docker compose up -d` stopped each old container before its successor had booted.
# `infrastructure/lib/rolling.sh` replaces that, and the only honest proof is the outcome - a client
# sending throughout, and its count of failures. So this runs the REAL library, the REAL
# `replace-modes.py` and the REAL edge configuration against a four-service estate wired as
# production is (fixture in rolling-fixture/), with Docker, and asserts what the client saw:
#
#   0. the REAL frontend image and the REAL edge configuration accept the lists rolling.sh writes
#      (`nginx -t`), the frontend's `nginx -T` is what rolling.sh reads its subrequests from, and the
#      library of 1.6.2 (frozen in rolling-fixture/) takes that image for one it drains by DNS;
#   1. THE SWITCH: an estate deployed by 1.6.2, its frontend on that release's `upstream` lists, takes
#      a release that carries the target lists - the old frontend is drained the old way, never
#      refused, and the estate ends on targets;
#   2. a release under load: every POST answered 200, and only the new version is left running;
#   2b. THE RELOADS THEMSELVES: each proxy reloaded hundreds of times between a take-out list and the
#      resting one, under load - every POST answered 200 (the `upstream` lists failed this within a
#      few dozen reloads: a renamed `resolve` server starts its worker with no peer), the mesh's under
#      calls from another service;
#   2c. ONE SERVICE CALLING ANOTHER across that one's release: every call through the mesh answered
#      200, pooled connections or not - and, as its control, the same calls made to the API by its own
#      DNS name DO fail: the reset the mesh removes, reproduced;
#   2d. THE MESH ITSELF RECREATED (an nginx digest bump) under calls: a caller keeping a resolved address
#      the resolver lifetime, as production's Bun callers do, sends nothing that fails once the new mesh
#      has settled, and is answered after it;
#   3. a request held in its `auth_request` when the release starts: the pairing check waits for it
#      to choose its upstream, and it is answered;
#   4. TWO ROLLBACKS, each run by the library an older release shipped (frozen in rolling-fixture/):
#      to 1.6.2, whose library finds this frontend naming every service by DNS and drains it so, and
#      then, after a roll-forward, to a release from before any list - the targets it finds name each
#      service by DNS, so the estate answers on the rolled-back version without anybody rewriting them;
#   5. a release whose new replica never starts: the deploy FAILS, and still no POST fails;
#   5b. THE CONTROL OF THE PIN: a replica that listens late, started beside the running one with no pin,
#      IS chosen before it listens (`connect() failed (111`) - so case 2's zero, with the pin, is the pin's;
#   6. THE CONTROL - a release made the old way, one `up -d`: POSTs DO fail. Without it, a fixture too
#      slow or too gentle to catch an outage would pass the cases above for nothing.
#
# Needs Docker with compose, and bun for the client. ROLLTEST_COMPOSE overrides the compose command
# (to run it under the compose version a host actually has: 2.26.1 on the shared host, 2026-10-17).
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
FIX="$REPO/.github/scripts/tests/rolling-fixture"
PASS=0
FAIL=0
ok() {
  printf '  ok   %s\n' "$1"
  PASS=$((PASS + 1))
}
fail() {
  printf '  FAIL %s\n' "$1"
  FAIL=$((FAIL + 1))
}

docker info >/dev/null 2>&1 || {
  printf '::error::deploy-rolling.test.sh needs a reachable Docker daemon - a skipped gate reads exactly like a passed one, so this fails instead\n' >&2
  exit 1
}

# The interpreter that runs replace-modes.py on the host is `python3`; on a workstation it may be
# named `python`. Each is asked to run, because a name on PATH can be a stub that prints and fails.
PYTHON=""
for candidate in python3 python; do
  if "$candidate" -c 'import json' >/dev/null 2>&1; then
    PYTHON="$candidate"
    break
  fi
done
[ -n "$PYTHON" ] || {
  printf '::error::no Python interpreter runs here - replace-modes.py cannot be exercised\n' >&2
  exit 1
}

# nopath <command...> - runs it with Git Bash's path rewriting off, for an argument that is a path
# INSIDE a container (`/etc/nginx/...`), which Git Bash would otherwise turn into a Windows path before
# docker.exe saw it. No effect off Windows.
nopath() { MSYS_NO_PATHCONV=1 "$@"; }
# Docker on Windows needs a Windows path for the bind mount; `pwd -W` gives one under Git Bash.
host_path() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }); }
export EDGE_DIR FIX_DIR
FIX_DIR="$(host_path "$FIX")"
export ROLLTEST_PORT="${ROLLTEST_PORT:-18481}"
URL="http://127.0.0.1:${ROLLTEST_PORT}/api/send"

COMPOSE="${ROLLTEST_COMPOSE:-docker compose}"
# What rolling.sh asks of its caller.
DOCKER_CLI="docker"
PROJECT="canari-rolltest"
dc() {
  # shellcheck disable=SC2086 # COMPOSE may be two words
  $COMPOSE -f "$FIX_DIR/compose.yml" "$@"
}
on_port_conflict() { return 1; }
# Three seconds instead of ten: the fixture's API is busy for 1.5 s when SIGTERM arrives (api.mjs says
# why) and then answers what it holds in 150 ms, and a frontend replica holds no WebSocket here. A
# drained replica leaves by itself; this bounds only the one that cannot.
export ROLLING_DRAIN_SECONDS=3
# shellcheck source-path=SCRIPTDIR source=../../../infrastructure/lib/rolling.sh
. "$REPO/infrastructure/lib/rolling.sh"

VERSIONS="v1 v2 v3 v3m v3d v4 v5a v5b v5 broken v6"
TMP="$(mktemp -d)"
cleanup() {
  # A client still running is stopped, not abandoned: a failed run never writes its stop file.
  if [ -n "${CLIENT_PID:-}" ]; then kill "$CLIENT_PID" 2>/dev/null || true; fi
  # TAG and EDGE_DIR given: the file requires them, and the cleanup that runs FIRST has neither -
  # without them `down` failed silently and a previous run's estate survived into this one.
  TAG="${TAG:-cleanup}" EDGE_DIR="${EDGE_DIR:-/cleanup}" dc down -v --remove-orphans >/dev/null 2>&1 || true
  for v in $VERSIONS; do docker image rm -f "rolltest/api:$v" "rolltest/frontend:$v" >/dev/null 2>&1 || true; done
  docker image rm -f rolltest/frontend-real >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT
cleanup
TMP="$(mktemp -d)"
# THE EDGE'S DIRECTORY IS A COPY of infrastructure/edge, mounted as production mounts the deployed
# checkout's: a rollback's `git reset --hard` puts an older release's nginx.conf there before that
# release's library runs, and the test does the same (use_edge_conf) without touching the repository.
# rolling.sh writes its target lists into targets/ (both proxies read them, as in production); the
# frozen library of 1.6.2 writes its `upstream` lists into rotation/.
EDGE="$TMP/edge"
mkdir -p "$EDGE/targets" "$EDGE/rotation"
EDGE_DIR="$(host_path "$EDGE")"
ROTATION_DIR="$EDGE/targets"
# use_edge_conf <file> - the edge's nginx.conf on disk becomes <file>, as a checkout of that release has it.
use_edge_conf() { cp "$1" "$EDGE/nginx.conf"; }
use_edge_conf "$REPO/infrastructure/edge/nginx.conf"
# THE MESH RUNS THE REAL edge/mesh.conf, its routes swapped for the fixture's one: every `server` of the
# real file is dropped, and one for the API (port 3000, `$target_api`) closes its `http` block. So every
# directive the fixture proves - keep-alive, buffering, the resolver, the connect failover - is the one
# production runs, by construction rather than by a comparison.
# shellcheck disable=SC2016 # nginx text, unexpanded on purpose
awk '
  /^http \{$/ { inhttp = 1 }
  /^    server \{$/ { skip = 1; next }
  skip && /^    \}$/ { skip = 0; next }
  skip { next }
  inhttp && /^\}$/ { print "    server {\n        listen 3000;\n        location / {\n            proxy_pass http://$target_api;\n        }\n    }" }
  { print }' "$REPO/infrastructure/edge/mesh.conf" >"$EDGE/mesh.conf"
# with_release_1_6_2 <function...> - runs it with the library 1.6.2 shipped, in a subshell (it defines
# the same functions, and must not replace this file's), writing that release's lists where it did.
with_release_1_6_2() {
  (
    # shellcheck disable=SC2030 # this subshell's own, for the older library alone
    ROTATION_DIR="$EDGE/rotation"
    # shellcheck source-path=SCRIPTDIR source=rolling-fixture/rolling-upstream-lists.sh
    . "$FIX/rolling-upstream-lists.sh"
    "$@"
  )
}

# with_release_1_8_3 <function...> - runs it with the library 1.8.3 shipped, in a subshell, as a rollback
# to it does. It writes the lists where the caller's ROTATION_DIR says (it knows the same `targets/`).
with_release_1_8_3() {
  (
    # shellcheck source-path=SCRIPTDIR source=rolling-fixture/rolling-v1-8-3.sh
    . "$FIX/rolling-v1-8-3.sh"
    "$@"
  )
}

# build <version> [<frontend conf>] - the API and the frontend of one release.
build() {
  # The fixture's nginx is the one production's frontend image is built on, read from its Dockerfile
  # (one source of truth: Dependabot bumps that file only).
  local nginx_image
  nginx_image="$(grep -m1 -E '^FROM ' "$REPO/infrastructure/local/Dockerfile.frontend" | awk '{ print $2 }')"
  echo "build: fixture frontend base is $nginx_image" >&2
  docker build -q -t "rolltest/api:$1" --build-arg "VERSION=$1" -f "$FIX/api.Dockerfile" "$FIX" >/dev/null &&
    docker build -q -t "rolltest/frontend:$1" --build-arg "VERSION=$1" --build-arg "CONF=${2:-frontend.conf}" \
      --build-arg "NGINX_IMAGE=$nginx_image" \
      -f "$FIX/frontend.Dockerfile" "$FIX" >/dev/null
}

# start_client <name> - POSTs through the edge until stop_client <name>.
start_client() {
  rm -f "$TMP/$1.stop"
  bun "$FIX/client.mjs" "$URL" "$TMP/$1.stop" "${ROLLTEST_CONCURRENCY:-4}" >"$TMP/$1.json" &
  CLIENT_PID=$!
  sleep 2
}
stop_client() {
  sleep 2
  : >"$TMP/$1.stop"
  wait "$CLIENT_PID"
  printf '    client: %s\n' "$(cat "$TMP/$1.json")"
}
# field <name> <js expression over the client's result r> - prints the value.
field() {
  bun -e "const r = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); console.log($2)" "$TMP/$1.json"
}
failures() {
  field "$1" "Object.entries(r.statuses).filter(([k]) => k !== '200').map(([k, n]) => k + ' x' + n).join(', ')"
}
plan() {
  # `tr`: a Windows Python ends its lines with CR, which would end up inside a replica list.
  dc config --format json | "$PYTHON" "$REPO/infrastructure/lib/replace-modes.py" rolltest/ | tr -d '\r'
}
# older_plan - the plan as a release from before the mesh computed it from ITS compose file: no mesh,
# no caller, and one route per service (its label named the frontend alone). A rollback runs the older
# release's own checkout, so its library never meets a second route; this fixture keeps one compose
# file for every era, so the older libraries are handed what their release would have read.
older_plan() {
  plan | awk '$1 != "mesh" && $1 != "caller" { sub(/,.*/, "", $4); print }'
}
# deploy - what deploy-environment.sh does with the plan: the lists first, then the services.
deploy() {
  local p
  p="$(plan)"
  rotation_seed <<<"$p" && replace_services <<<"$p"
}
running_versions() {
  docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=api" \
    --format '{{.Image}}' | sort | tr '\n' ' '
}
# start_caller <name> <url> [keepalive] - client.mjs INSIDE the `caller` container: one service calling
# another, at concurrency 12, until stop_callers names it. Not through the edge - a service's call never
# is. CALLER_ENV, when set, is one `-e NAME=value` for that client alone.
CALLER_PIDS=""
start_caller() {
  nopath dc exec -T caller rm -f "/tmp/$1.stop"
  # shellcheck disable=SC2086 # CALLER_ENV is "-e NAME=value" or nothing
  nopath dc exec -T ${CALLER_ENV:-} caller bun /fixture/client.mjs "$2" "/tmp/$1.stop" 12 ${3:+"$3"} >"$TMP/$1.json" &
  CALLER_PIDS="$CALLER_PIDS $!"
}
# stop_callers <name...> - stops those clients and prints what each got.
stop_callers() {
  local name
  sleep 2
  for name in "$@"; do nopath dc exec -T caller touch "/tmp/$name.stop"; done
  # shellcheck disable=SC2086 # one pid per word
  wait $CALLER_PIDS
  CALLER_PIDS=""
  for name in "$@"; do printf '    %s: %s\n' "$name" "$(cat "$TMP/$name.json")"; done
}
# answered_by - the version that answers one POST through the edge, or nothing.
answered_by() {
  curl -fsS -X POST "$URL" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'
}
# lists_at_rest - every target of every list is its own service's DNS name, and no replica's name.
lists_at_rest() {
  local f
  # shellcheck disable=SC2031 # this file's own value; the older library's lived in its subshell
  for f in "$ROTATION_DIR"/*.conf; do
    [ -f "$f" ] || return 1
    # `map "" $target_<service> { default <host>:<port>; }` - the host must be the service, `-` as `_`.
    awk '$1 == "map" { n++; v = $3; sub(/^\$target_/, "", v); split($6, a, ":"); h = a[1]; gsub(/-/, "_", h); if (h != v) bad = 1 } END { exit bad || !n }' "$f" || return 1
  done
}
# auth_held - how many subrequests the auth service holds.
auth_held() {
  dc exec -T auth wget -qO- http://127.0.0.1:3001/held 2>/dev/null
}

# ── 0. The real configurations accept the lists ──────────────────────────────
printf 'deploy-rolling: the real frontend image and edge configuration, with rendered lists\n'
CTX="$TMP/frontend-ctx"
mkdir -p "$CTX/frontend/build/client" "$CTX/frontend/build/prerendered" "$CTX/frontend/build/transcription"
: >"$CTX/frontend/build/transcription/.keep"
: >"$CTX/frontend/build/client/.keep"
: >"$CTX/frontend/build/prerendered/.keep"
if docker build -q -t rolltest/frontend-real -f "$REPO/infrastructure/local/Dockerfile.frontend" "$CTX" >/dev/null; then
  ok "Dockerfile.frontend builds (its own nginx -t, on the list it bakes)"
else
  fail "Dockerfile.frontend builds"
fi
# shellcheck disable=SC2016 # the image prefix as the compose file spells it, unexpanded on purpose
prod_plan="$(docker compose -f "$REPO/infrastructure/docker-compose.prod.yml" config --no-interpolate --format json 2>/dev/null |
  "$PYTHON" "$REPO/infrastructure/lib/replace-modes.py" '${REGISTRY:-ghcr.io}/${IMAGE_PREFIX:-emse-students/canari}/' | tr -d '\r')"
edge_image="$(docker compose -f "$REPO/infrastructure/docker-compose.prod.yml" config --no-interpolate --format json 2>/dev/null |
  "$PYTHON" -c 'import json, sys; print(json.load(sys.stdin)["services"]["edge"]["image"])')"
# The checks run in a subshell (they move ROTATION_DIR) and print "ok|fail <message>", counted here.
while read -r verdict message; do
  if [ "$verdict" = ok ]; then ok "$message"; else fail "$message"; fi
done < <(
  ROTATION_DIR="$TMP/real/edge/targets"
  # A project nothing runs: these lists are rendered, never applied to a live proxy.
  PROJECT="canari-rolltest-render"
  mkdir -p "$ROTATION_DIR"
  cp "$REPO/infrastructure/edge/nginx.conf" "$TMP/real/edge/nginx.conf"
  cp "$REPO/infrastructure/edge/mesh.conf" "$TMP/real/edge/mesh.conf"
  rotation_seed <<<"$prod_plan" >/dev/null || {
    echo fail "rotation_seed writes the production lists"
    exit 1
  }
  rot="$(host_path "$ROTATION_DIR")"
  rest="$(nopath docker run --rm -v "$rot:/etc/nginx/targets:ro" rolltest/frontend-real nginx -T -q 2>&1)"
  # A ROLLBACK RUNS THE LIBRARY OF 1.6.2 AGAINST THIS IMAGE. That library reads `nginx -T`: an image
  # that names a `/rotation/` path, or leaves a routed service unnamed by DNS, is refused and the
  # rollback stops; this one must be taken for an image it drains by DNS (its rotation_is_legacy).
  # 1.6.2 read its own compose file, with no mesh and one route per label - the plan older_plan gives.
  # shellcheck disable=SC2034 # read by the eval below
  prod_plan_1_6_2="$(awk '$1 != "mesh" { sub(/,.*/, "", $4); print }' <<<"$prod_plan")"
  # shellcheck disable=SC2016 # evaluated in the subshell that loaded the older library
  if with_release_1_6_2 eval 'rotation_routes_set <<<"$prod_plan_1_6_2" && printf "%s\n" "$rest" | rotation_is_legacy frontend'; then
    echo ok "the library of 1.6.2 takes the real frontend at rest for one it drains by DNS, so a rollback to it is not refused"
  else
    echo fail "the library of 1.6.2 would REFUSE the real frontend - a rollback to it would stop (a /rotation/ path in nginx -T, or a service not named by DNS)"
  fi
  # A ROLLBACK TO 1.8.3 RUNS ITS LIBRARY AGAINST THIS RELEASE'S RUNNING FRONTEND (2026-12-02, review of
  # #4372). That library rewrites targets/frontend.conf from a plan that has no route for call-service,
  # so the list loses every line this release added; the configuration must still load, or the
  # rollback stops at its own `nginx -T` and the next frontend restart cannot start nginx. The seed
  # runs over a directory this release had already written, with a take-out left in it, and over an
  # empty one.
  rb="$TMP/real/rollback-1-8-3"
  mkdir -p "$rb/after-this-release" "$rb/fresh"
  # shellcheck disable=SC2034 # read by the eval below
  prod_plan_1_8_3="$(awk '$1 == "call-service" { $4 = "-" } { print }' <<<"$prod_plan")"
  (
    # shellcheck disable=SC2030,SC2031 # this subshell's own
    ROTATION_DIR="$rb/after-this-release"
    rotation_seed <<<"$prod_plan" >/dev/null &&
      rotation_write frontend call-service "$(rotation_block call-service 3004 canari-call-service-2)"
  ) || echo fail "this release writes its lists, call-service taken out, for the rollback case"
  for where in after-this-release fresh; do
    # shellcheck disable=SC2016 # evaluated in the subshell that loaded the older library
    ROTATION_DIR="$rb/$where" PROJECT="canari-rolltest-render" with_release_1_8_3 eval \
      'rotation_routes_set <<<"$prod_plan_1_8_3" && rotation_seed <<<"$prod_plan_1_8_3"' >/dev/null 2>&1 ||
      echo fail "the library of 1.8.3 seeds the lists ($where)"
    if dump_1_8_3="$(nopath docker run --rm -v "$(host_path "$rb/$where"):/etc/nginx/targets:ro" rolltest/frontend-real nginx -T -q 2>&1)"; then
      echo ok "the real frontend loads the lists the library of 1.8.3 rewrites ($where), so a rollback to it does not stop"
    else
      echo fail "the real frontend REFUSES the lists the library of 1.8.3 rewrites ($where): $(tail -2 <<<"$dump_1_8_3" | tr '\n' ' ')"
    fi
    if [ "$where" = fresh ] && grep -q 'default call-service:3004;' <<<"$dump_1_8_3"; then
      echo ok "with no side file, call-service is named by its DNS name"
    elif [ "$where" = after-this-release ] && grep -q '"" canari-call-service-2:3004;' <<<"$dump_1_8_3"; then
      # THE DOCUMENTED COST, STATED AS ONE (cicd.md): the older library does not touch the side file, so a
      # take-out this release left behind is still named after the rollback's seed. It is not a pass of
      # the side file; the next deploy of this release puts it at rest, which is asserted below.
      echo ok "STALE TAKE-OUT, as documented: the older library leaves this release's take-out in the side file"
      (
        # shellcheck disable=SC2030,SC2031 # this subshell's own
        ROTATION_DIR="$rb/$where"
        # shellcheck disable=SC2030 # this subshell's own
        PROJECT="canari-rolltest-render"
        rotation_seed <<<"$prod_plan" >/dev/null 2>&1 && ! grep -q '^"" ' "$ROTATION_DIR/frontend-call-service.entries"
      ) && echo ok "this release's rotation_seed puts the stale take-out back at rest (no entry)" ||
        echo fail "this release's rotation_seed did not clear the stale take-out"
    else
      echo fail "the side file of call-service is not what the dump shows ($where)"
    fi
  done
  # A TEMPORARY FILE LEFT BY A KILLED WRITE NEVER REACHES THE CONFIGURATION: the include names the side
  # file exactly (`entrie[s]`) and the write goes through a dot-file the glob cannot match. A planted
  # `frontend-call-service.entries.tmp` (a conflicting key) beside a real entry must not stop nginx.
  mkdir -p "$rb/killed-write"
  cp "$rb/after-this-release/frontend.conf" "$rb/killed-write/frontend.conf"
  printf '"" canari-call-service-2:3004;\n' >"$rb/killed-write/frontend-call-service.entries"
  printf '"" x:3004;\n' >"$rb/killed-write/frontend-call-service.entries.tmp"
  if dump_tmp="$(nopath docker run --rm -v "$(host_path "$rb/killed-write"):/etc/nginx/targets:ro" rolltest/frontend-real nginx -T -q 2>&1)" &&
    ! grep -q '"" x:3004;' <<<"$dump_tmp"; then
    echo ok "a leftover frontend-call-service.entries.tmp is not read: nginx loads, and its entry is not in the configuration"
  else
    echo fail "a leftover temporary file reaches the frontend configuration: $(tail -2 <<<"$dump_tmp" | tr '\n' ' ')"
  fi
  # NO `upstream` BLOCK, so no idle upstream connection is ever cached: the pairing check counts every
  # upstream connection of an old worker as a request that has chosen, which a cached one is not.
  if grep -qE '^[[:space:]]*upstream[[:space:]]' <<<"$rest"; then
    echo fail "the real frontend declares an upstream block - an idle cached connection would pass for a chosen request"
  else
    echo ok "the real frontend declares no upstream block, so it caches no upstream connection"
  fi
  # A list mid-replacement: core-service at one replica's container name, the rest at rest.
  rotation_write frontend core-service "$(rotation_block core-service 3012 canari-core-service-2)" || {
    echo fail "rotation_write sets core-service to a container's name"
    exit 1
  }
  # shellcheck disable=SC2031 # set by the rotation_write just above, in this same subshell
  token="$ROTATION_TOKEN"
  rotation_write edge frontend "$(rotation_block frontend 80 canari-frontend-2)" || {
    echo fail "rotation_write sets the frontend to a container's name"
    exit 1
  }
  if nopath docker run --rm -v "$rot:/etc/nginx/targets:ro" rolltest/frontend-real nginx -t -q >&2; then
    echo ok "the real frontend accepts a list naming a container"
  else
    echo fail "the real frontend accepts a list naming a container"
  fi
  dump="$(nopath docker run --rm -v "$rot:/etc/nginx/targets:ro" rolltest/frontend-real nginx -T -q 2>&1)"
  if grep -qE '^# configuration file /etc/nginx/targets/frontend\.conf:$' <<<"$dump" &&
    grep -qxF "# render $token" <<<"$dump"; then
    echo ok "the real frontend's nginx -T shows the mounted list, render id included"
  else
    echo fail "the real frontend's nginx -T does not show the mounted list with its render id"
  fi
  ports="$(printf '%s\n' "$dump" | rotation_subrequest_ports frontend | tr '\n' ' ')"
  if [ "$ports" = "3012 " ]; then
    echo ok "the real frontend's auth_request subrequests are read as core-service's port, 3012"
  else
    echo fail "the real frontend's auth_request subrequest ports read as '$ports', not '3012 '"
  fi
  if nopath docker run --rm -v "$(host_path "$TMP/real/edge"):/etc/nginx/edge:ro" "$edge_image" nginx -t -q -c /etc/nginx/edge/nginx.conf >&2; then
    echo ok "the real edge configuration accepts a list naming a container, on production's image $edge_image"
  else
    echo fail "the real edge configuration accepts a list naming a container, on $edge_image"
  fi
  # THE REAL MESH, on the image it runs, with the production list at rest and then mid-replacement.
  if nopath docker run --rm -v "$(host_path "$TMP/real/edge"):/etc/nginx/edge:ro" "$edge_image" nginx -t -q -c /etc/nginx/edge/mesh.conf >&2; then
    echo ok "the real mesh configuration accepts the production list at rest, on $edge_image"
  else
    echo fail "the real mesh configuration refuses the production list at rest, on $edge_image"
  fi
  rotation_write mesh core-service "$(rotation_block core-service 3012 canari-core-service-2)" || {
    echo fail "rotation_write sets core-service to a container's name in the mesh's list"
    exit 1
  }
  # shellcheck disable=SC2031 # set by the rotation_write just above, in this same subshell
  mesh_token="$ROTATION_TOKEN"
  mesh_dump="$(nopath docker run --rm -v "$(host_path "$TMP/real/edge"):/etc/nginx/edge:ro" "$edge_image" nginx -T -q -c /etc/nginx/edge/mesh.conf 2>&1)"
  # shellcheck disable=SC2016 # nginx text, unexpanded on purpose
  if grep -qE '^# configuration file /etc/nginx/edge/targets/mesh\.conf:$' <<<"$mesh_dump" &&
    grep -qxF "# render $mesh_token" <<<"$mesh_dump" &&
    grep -qF 'map "" $target_core_service { default canari-core-service-2:3012; }' <<<"$mesh_dump"; then
    echo ok "the real mesh accepts a list naming a container, and its nginx -T shows that list with its render id"
  else
    echo fail "the real mesh refuses a list naming a container, or its nginx -T does not show it with its render id"
  fi
  # And a fresh host with no list at all: the reason rotation_seed runs before any `up`.
  # shellcheck disable=SC2031 # the estate's list directory, not the rollback case's
  rm -f "$ROTATION_DIR"/*.conf
  if nopath docker run --rm -v "$rot:/etc/nginx/targets:ro" rolltest/frontend-real nginx -t -q >/dev/null 2>&1; then
    echo fail "the real frontend starts with an EMPTY targets mount - the seed would be unnecessary, or the include is not the list"
  else
    echo ok "the real frontend refuses to start with no list - which is why the deploy seeds them first"
  fi
)

# ── 1. The switch, from an estate deployed by 1.6.2 ──────────────────────────
printf '\ndeploy-rolling: v1 up, deployed by the library of 1.6.2 with its upstream lists\n'
build v1 frontend-upstream-lists.conf || {
  fail "the fixture images build"
  exit 1
}
export TAG=v1
# The checkout of 1.6.2: its edge configuration reads edge/rotation/edge.conf.
use_edge_conf "$FIX/edge-upstream-lists.conf"
# Through the library too, which is the estate's first deploy: every service has no replica yet. Not
# `dc up`: compose 2.26 (the host's) hashes a service that has `depends_on` differently with and
# without `--no-deps`, so an estate brought up WITH dependencies would see its edge recreated by the
# first deploy - a real, one-time cost of the transition, and not what the cases measure.
deploy_1_6_2() {
  local p
  p="$(older_plan)"
  rotation_seed <<<"$p" && replace_services <<<"$p"
}
with_release_1_6_2 deploy_1_6_2 >"$TMP/v1.log" 2>&1 || {
  fail "the v1 estate comes up"
  cat "$TMP/v1.log" >&2
  exit 1
}
# ONE POST, NO RETRY: replace_services returned only once every service, the edge included, was
# HEALTHY - and the edge's healthcheck is its listener. A reset here is the deploy believing an edge
# that was not yet listening (3 runs in 62, 2026-10-18, before the edge had a healthcheck), so the
# edge's own log is printed: it separates "never listened" from "listened and could not reach frontend".
if [ "$(answered_by)" = v1 ]; then
  ok "v1 answers through the edge"
else
  fail "v1 answers through the edge"
  edge_cid="$(containers_of edge)"
  $DOCKER_CLI inspect -f 'edge state: {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$edge_cid" >&2 || true
  $DOCKER_CLI logs --tail 20 "$edge_cid" >&2 2>&1 || true
fi
edge_before="$(containers_of edge)"

printf '\ndeploy-rolling: v1 -> v2, the first release carrying the target lists\n'
build v2
export TAG=v2
# The checkout of this release: `git reset --hard` puts its edge configuration in place first.
use_edge_conf "$REPO/infrastructure/edge/nginx.conf"
if deploy >"$TMP/switch.log" 2>&1; then ok "the release is not refused by the old frontend"; else
  fail "the release is not refused by the old frontend"
  cat "$TMP/switch.log" >&2
fi
if grep -q '::warning title=A proxy from before the target lists::frontend' "$TMP/switch.log" &&
  grep -qE '^  frontend: waiting [0-9]+s for the DNS-resolving proxy' "$TMP/switch.log"; then
  ok "the old frontend is said, and drained the way every deploy drained before the lists"
else
  fail "the old frontend was neither named nor drained the old way"
fi
if grep -qE '^  edge: [0-9a-f]+ reloaded; paired' "$TMP/switch.log"; then
  ok "the edge took the old frontend out of its list, the pairing check holding"
else
  fail "the edge never proved the old frontend out of its list"
fi
if [ "$(answered_by)" = v2 ] && lists_at_rest; then
  ok "v2 answers, and every list is back at rest"
else
  # shellcheck disable=SC2031 # the lists of the estate, not of the 1.8.3 rollback case
  fail "after the switch: answered by '$(answered_by)', lists: $(cat "$ROTATION_DIR"/*.conf 2>/dev/null | grep '^map' | tr -s ' ' | tr '\n' ' ')"
fi

# ── 2. A release under load ──────────────────────────────────────────────────
printf '\ndeploy-rolling: v2 -> v3, replaced by rolling.sh under load\n'
build v3
export TAG=v3
# A connection held open across the release, as a WebSocket is: the nginx worker proxying it keeps
# the OLD replica list after the reload, for as long as the connection lives. The release must prove
# that worker can no longer choose a replica, not wait for it to exit - which would be never.
curl -sN "http://127.0.0.1:${ROLLTEST_PORT}/api/hold" >/dev/null 2>&1 &
HOLD_PID=$!
# TWO reset lines in the OLD replica's log, the first BEFORE the window the library reads (the one
# second between them is the resolution of `docker logs --since`, a boundary and not an assertion
# about time): only the second may be counted, and it must be read before the container (and its log)
# is removed.
curl -s "http://127.0.0.1:${ROLLTEST_PORT}/api/s2s-reset" >/dev/null 2>&1
sleep 2
export ROLLING_LOG_SINCE
ROLLING_LOG_SINCE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -s "http://127.0.0.1:${ROLLTEST_PORT}/api/s2s-reset" >/dev/null 2>&1
start_client release
# The new api listens four seconds after it starts (api.mjs, LISTEN_DELAY_MS): a proxy that could
# choose it in that window WOULD be refused, every run - so the zero asserted below is decided, not a
# lucky draw (the control of the pin, before case 6, shows the same window refused without the pin).
export API_LISTEN_DELAY_MS=4000
if deploy | tee "$TMP/release.log"; then ok "replace_services succeeded"; else fail "replace_services succeeded"; fi
unset API_LISTEN_DELAY_MS
kill "$HOLD_PID" 2>/dev/null || true
release_since="$ROLLING_LOG_SINCE"
unset ROLLING_LOG_SINCE
# The EXACT set of lines: every replaced service's retired replica (read before removal), then every
# running container of every service of the plan (the end-of-deploy sweep), then the total. api's
# retired replica holds ONE line inside the window (the one before it is excluded); v3's own start line
# is seen only by the sweep, api having been replaced before the frontend.
got="$(sed -nE 's/^\[TRANSPORT_RESETS\] service=([a-z_-]+) container=[0-9a-f]+ state=([a-z]+) count=([0-9a-z]+)$/\1 \2 \3/p' "$TMP/release.log" | sort | tr '\n' '|')"
want='api retired 1|api running 1|auth running 0|caller running 0|edge running 0|frontend retired 0|frontend running 0|mesh running 0|'
if [ "$got" = "$want" ]; then
  ok "the transport-reset lines are exactly the retired and running containers, one reset inside the window and one outside excluded"
else
  fail "transport-reset lines: got '$got', wanted '$want'"
fi
# The retired replicas' error lines are printed before `docker rm` deletes them: api's holds the one
# `Error:` line inside the window (the one before it excluded), and the frontend's holds the nginx
# `[error]` of the same held request (`/api/hold`, proxied through the old frontend, cut when the old api
# leaves after its drain): the two sides of ONE cut connection, so each is exactly one line.
got="$(sed -nE 's/^\[RETIRED_ERRORS\] service=([a-z_-]+) container=[0-9a-f]+ count=([0-9a-z]+)$/\1 \2/p' "$TMP/release.log" | sort | tr '\n' '|')"
want='api 1|frontend 1|'
if [ "$got" = "$want" ] && grep -qE '^\[RETIRED_ERRORS\] api [0-9a-f]+: Error: socket hang up' "$TMP/release.log" \
  && grep -qE '^\[RETIRED_ERRORS\] frontend [0-9a-f]+: .*\[error\].*upstream prematurely closed connection.*/api/hold' "$TMP/release.log"; then
  ok "each retired replica's error lines are printed before its removal, one inside the window and none outside"
else
  fail "retired-error lines: got '$got', wanted '$want' (and api's 'Error: socket hang up' and the frontend's 'upstream prematurely closed' lines printed)"
fi
# NO REPLICA WAS CHOSEN BEFORE IT LISTENED (main CI run 46232910456 read a second frontend line, `connect()
# failed (111: Connection refused)`, healed by nginx's retry): the new replica is in Docker's DNS from its
# start, so `replace_overlap` pins the proxies to the running one before starting it. A refused connect is
# that defect again, healed or not, in EVERY proxy of the release: the retired frontend (it chose the api,
# read before its removal) and the two proxies that are never retired, so their own logs are read over
# the window - the edge (it chose the frontend) and the mesh (it chose the api).
if grep -qE '^api: pinning frontend mesh to [a-z0-9_-]+ \([0-9a-f]+\) before the new replica starts$' "$TMP/release.log" &&
  grep -qE '^frontend: pinning edge to [a-z0-9_-]+ \([0-9a-f]+\) before the new replica starts$' "$TMP/release.log"; then
  ok "each proxy of the api and of the frontend was pinned, and said so, before the new replica started"
else
  fail "a pin was not made or not said: $(grep -E 'pinning|NOT pinned' "$TMP/release.log" | tr '\n' ' ')"
fi
refused="$(grep -E '^\[RETIRED_ERRORS\] [a-z_-]+ [0-9a-f]+: .*connect\(\) failed \(111' "$TMP/release.log")"
for proxy in edge mesh; do
  refused="$refused$(docker logs --since "$release_since" "$(containers_of "$proxy")" 2>&1 | grep -F 'connect() failed (111' | sed "s/^/$proxy: /")"
done
if [ -z "$refused" ]; then
  ok "no proxy was refused by a replica during the release (retired frontend, edge, mesh): the new replica is not chosen before it listens"
else
  fail "a proxy was refused by a replica during the release: $(printf '%s\n' "$refused" | sed -n 1,3p | tr '\n' ' ')"
fi
if grep -qxF '[TRANSPORT_RESETS] total=2 unknown=0' "$TMP/release.log"; then
  ok "the deploy-wide total counts the retired replica's line and the caller replaced before its peer"
else
  fail "no '[TRANSPORT_RESETS] total=2 unknown=0' line: $(grep 'total=' "$TMP/release.log" | tr '\n' ' ')"
fi
if grep -qE '^  frontend: [0-9a-f]+ reloaded; paired .*\([1-9][0-9]* old worker\(s\) still finishing' "$TMP/release.log"; then
  ok "a connection an old frontend worker was still proxying did not hold the release back"
else
  fail "no frontend reload was paired with an old worker still proxying - the held connection was not seen, or was waited for"
fi
if nopath dc exec -T edge nginx -s reload -c /etc/nginx/edge/nginx.conf >/dev/null 2>&1; then
  ok "the edge reloads its configuration in place"
else
  fail "the edge reloads its configuration in place"
fi
stop_client release
bad="$(failures release)"
total="$(field release "Object.values(r.statuses).reduce((a, b) => a + b, 0)")"
if [ -z "$bad" ] && [ "${total:-0}" -gt 20 ]; then
  ok "every one of $total POSTs sent across the release was answered 200"
else
  fail "POSTs sent across the release failed: ${bad:-none} (of $total)"
  # What the proxies said, so the failure names its cause in the CI log (2026-11-02: one ECONNRESET
  # in 401 could only be explained by reproducing it; the edge had logged `no live upstreams`).
  dc logs --no-color --timestamps edge frontend api 2>&1 | grep -E '\[(warn|error|crit|alert|emerg)\]|DRAIN' | sed 's/^/    /'
  # BOTH frontends: the running one above, the retired one from what `retire` printed before
  # removing it - the 502s of run 39796209603 were written by one of the two, and only the running
  # one's log survived then.
  printf '    retired replicas, read before removal:\n'
  grep -E '^\[RETIRED_ERRORS\]' "$TMP/release.log" | sed 's/^/    /'
fi
if [ "$(field release "r.versions.v3 > 0 ? 'yes' : 'no'")" = yes ]; then
  ok "the new release answered during the run"
else
  fail "the new release never answered during the run"
fi
if [ "$(running_versions)" = "rolltest/api:v3 " ]; then
  ok "only v3 is left running"
else
  fail "left running after the release: $(running_versions)"
fi
if lists_at_rest; then ok "every list is back at rest"; else fail "a list still names a replica after the release"; fi
if [ "$(containers_of edge)" = "$edge_before" ]; then
  ok "the edge is the same container it was before the release"
else
  fail "the release recreated the edge ($edge_before -> $(containers_of edge)) - the one container that must never be replaced"
fi

# ── 2b. Every proxy reloaded between a take-out and its restore, under load ──
# THE RELOAD ITSELF MUST COST NOTHING (2026-11-02, main CI run 41368923993: one ECONNRESET in 401
# POSTs). A release reloads each proxy twice per replaced service - onto the take-out list, then back
# onto the resting one - and the `upstream` lists made each of those reloads start a worker with NO
# peer until its DNS query returned: what it took meanwhile was refused (`no live upstreams`). Case 2
# crosses four such reloads, which is why it failed once in 58 runs; this crosses hundreds, so a
# window that small fails it every time (measured on the `upstream` lists: see the wiki).
# The two lists of each proxy are rendered by the library itself, then swapped in and reloaded, the
# edge's and the frontend's in turn. rotation_reload returns once a worker started after the reload
# exists, so every reload counted here took effect.
# THE API IS A REAL OLD -> NEW SWITCH (2026-11-02 review): a second API replica runs beside the first,
# so the frontend's resting list (the DNS name) reaches both and its take-out list names the new one
# alone - each frontend reload takes the old replica out of rotation or puts it back, as a release
# does, under load. The case ends the way a release does, by the library: the new one alone, the old
# one retired, the list at rest. The edge's take-out names the one frontend running.
STORM_CYCLES="${ROLLTEST_STORM_CYCLES:-75}"
printf '\ndeploy-rolling: each proxy reloaded %s times between its take-out list and its resting one, under load\n' \
  "$((STORM_CYCLES * 2))"
rotation_routes_set <<<"$(plan)"
storm=ready
api_old="$(containers_of api)"
dc up -d --no-deps --no-recreate --scale api=2 api >"$TMP/storm.log" 2>&1 || storm=unscaled
api_cid=""
for cid in $(containers_of api); do [ "$cid" = "$api_old" ] || api_cid="$cid"; done
if [ -z "$api_cid" ] || ! wait_healthy "$api_cid" api >>"$TMP/storm.log" 2>&1; then storm=unscaled; fi
fe_cid="$(containers_of frontend)"
edge_cid="$(containers_of edge)"
mesh_cid="$(containers_of mesh)"
# The API's take-out writes BOTH its lists, the frontend's and the mesh's: one service calls it too.
if [ "$storm" = ready ] &&
  ! { rotation_take_out api "$api_cid" && cp "$(rotation_file frontend)" "$TMP/frontend.out" &&
    cp "$(rotation_file mesh)" "$TMP/mesh.out" &&
    rotation_restore api force && cp "$(rotation_file frontend)" "$TMP/frontend.rest" &&
    cp "$(rotation_file mesh)" "$TMP/mesh.rest" &&
    rotation_take_out frontend "$fe_cid" && cp "$(rotation_file edge)" "$TMP/edge.out" &&
    rotation_restore frontend force && cp "$(rotation_file edge)" "$TMP/edge.rest"; } >>"$TMP/storm.log" 2>&1; then
  storm=unrendered
fi
for proxy in frontend edge mesh; do
  # The render id aside, the two lists must differ, or this would reload one list onto itself.
  cmp -s <(grep -v '^# render ' "$TMP/$proxy.out") <(grep -v '^# render ' "$TMP/$proxy.rest") && storm=unrendered
done
reloads=0
if [ "$storm" = ready ]; then
  ROLLTEST_CONCURRENCY=12 start_client storm
  # A SERVICE CALLING THE API THROUGH THE MESH, POOLING ITS CONNECTIONS as a service's fetch does: a
  # reload's old worker closes the idle keep-alive connections it holds, and a caller writing into one
  # would read a reset. The mesh keeps none (`keepalive_timeout 0`), so this must see nothing.
  start_caller storm-calls http://mesh:3000/api/send keepalive
  sleep 2
  for _ in $(seq 1 "$STORM_CYCLES"); do
    for form in out rest; do
      for proxy in frontend edge mesh; do
        case "$proxy" in frontend) cid="$fe_cid" ;; mesh) cid="$mesh_cid" ;; *) cid="$edge_cid" ;; esac
        if cp "$TMP/$proxy.$form" "$(rotation_file "$proxy")" && rotation_reload "$proxy" "$cid" plain "" >>"$TMP/storm.log" 2>&1; then
          reloads=$((reloads + 1))
        else
          storm=failed
        fi
      done
    done
  done
  stop_client storm
  stop_callers storm-calls
fi
if [ "$storm" = ready ]; then
  ok "$reloads reloads, each proxy alternating between a take-out list and the resting one, every one taking effect"
else
  fail "the reloads could not all be made ($storm, $reloads made)"
  cat "$TMP/storm.log" >&2
fi
if [ -s "$TMP/storm.json" ]; then
  bad="$(failures storm)"
  total="$(field storm "Object.values(r.statuses).reduce((a, b) => a + b, 0)")"
  if [ -z "$bad" ] && [ "${total:-0}" -gt 100 ]; then
    ok "every one of $total POSTs sent across $reloads reloads was answered 200"
  else
    fail "POSTs sent across $reloads reloads failed: ${bad:-none} (of $total)"
    dc logs --no-color --timestamps edge frontend 2>&1 | grep -E '\[(warn|error|crit|alert|emerg)\]' | tail -n 10 | sed 's/^/    /'
  fi
fi
if [ -s "$TMP/storm-calls.json" ]; then
  bad="$(failures storm-calls)"
  total="$(field storm-calls "Object.values(r.statuses).reduce((a, b) => a + b, 0)")"
  if [ -z "$bad" ] && [ "${total:-0}" -gt 100 ]; then
    ok "every one of $total calls another service made through the mesh, pooling its connections, across $reloads reloads was answered 200"
  else
    fail "calls through the mesh across $reloads reloads failed: ${bad:-none} (of ${total:-0})"
    dc logs --no-color --timestamps mesh 2>&1 | grep -E '\[(warn|error|crit|alert|emerg)\]' | tail -n 10 | sed 's/^/    /'
  fi
else
  fail "the calls through the mesh during the reloads reported nothing"
fi
# The release's own end: the new API replica alone, the old one drained and removed, the list at rest.
if { rotation_take_out api "$api_cid" && retire api "$api_old" && rotation_restore api; } >>"$TMP/storm.log" 2>&1 &&
  [ "$(containers_of api)" = "$api_cid" ]; then
  ok "the old API replica is retired by the library, the new one alone serving"
else
  fail "the old API replica could not be retired after the reloads"
  cat "$TMP/storm.log" >&2
fi
if lists_at_rest; then ok "every list is back at rest after the reloads"; else fail "a list still names a replica after the reloads"; fi

# ── 2c. One service calling another across that one's release ───────────────
# THE GAP THE MESH CLOSES (2026-11-07, backlog P2 since 2026-11-01). A call from one service to another
# never went through the frontend nginx, so the take-out never covered it: it resolved the API by
# Docker's DNS, which names the retiring replica until it stops, and a call queued on it when its
# listener closed was reset - a POST, which nothing may replay. The callers now name the mesh, which
# the API's rotation takes it out of before it stops. Two callers through the mesh, one pooling its
# connections as a service's fetch does and one opening a connection per call, across a release of
# the API: every call answered 200.
printf '\ndeploy-rolling: v3 -> v3m, another service calling the API through the mesh\n'
build v3m
export TAG=v3m
start_caller mesh-pooled http://mesh:3000/api/send keepalive
start_caller mesh-close http://mesh:3000/api/send
sleep 2
if deploy >"$TMP/mesh.log" 2>&1; then ok "the release succeeded"; else
  fail "the release succeeded"
  cat "$TMP/mesh.log" >&2
fi
stop_callers mesh-pooled mesh-close
if grep -qE '^  mesh: [0-9a-f]+ reloaded; paired' "$TMP/mesh.log"; then
  ok "the mesh took the old API replica out of its list, the pairing check holding, before it stopped"
else
  fail "the mesh never proved the old API replica out of its list"
  cat "$TMP/mesh.log" >&2
fi
for caller in mesh-pooled mesh-close; do
  bad="$(failures "$caller")"
  total="$(field "$caller" "Object.values(r.statuses).reduce((a, b) => a + b, 0)")"
  if [ -z "$bad" ] && [ "${total:-0}" -gt 20 ] && [ "$(field "$caller" "r.versions.v3m > 0 ? 'yes' : 'no'")" = yes ]; then
    ok "$caller: every one of $total calls across the API's release was answered 200, the new release among them"
  else
    fail "$caller: calls across the API's release failed: ${bad:-none} (of ${total:-0}), or none reached v3m"
    dc logs --no-color --timestamps mesh api 2>&1 | grep -E '\[(warn|error|crit|alert|emerg)\]|DRAIN' | sed 's/^/    /'
  fi
done

# THE CONTROL, AND THE REPRODUCTION: the same calls made the way every service made them before the
# mesh - to the API by its own DNS name, one connection per call, with Bun's own 30 s address cache as
# every Bun service had it - across the same kind of release. They must FAIL: without that, a fixture
# too gentle to catch the reset would pass the case above for nothing. (With the 2 s cache the callers
# now keep, the same calls by DNS saw no failure in one CI run, 2026-11-13: most of this control's
# failures are the cache dialling a stopped replica's address. The race the mesh closes by construction
# - a call queued on a replica that DNS still names as it stops - is not shown to be gone by that.)
printf '\ndeploy-rolling: v3m -> v3d, the same calls made to the API by its DNS name, which must be seen to fail\n'
build v3d
export TAG=v3d
CALLER_ENV='-e BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS=30' start_caller direct http://api:3000/api/send
sleep 2
deploy >"$TMP/direct.log" 2>&1 || {
  fail "the release under direct calls succeeded"
  cat "$TMP/direct.log" >&2
}
stop_callers direct
bad="$(failures direct)"
total="$(field direct "Object.values(r.statuses).reduce((a, b) => a + b, 0)")"
# NOT EVENT-ORDERED YET: the witness depends on a call landing on the old replica as it stops, ordered
# only by the `sleep 2` above and the caller's loop, so a quiet machine misses it as easily as a busy
# one. The fix (hold one call open on the old replica, then stop it) is planned in
# docs/wiki/backlog.d/cross-client-rig-and-test-tooling.md
if [ -n "$bad" ]; then
  ok "calls to the API by its DNS name fail across its release ($bad of ${total:-0}) - the reset the mesh removes, reproduced"
else
  fail "calls to the API by its DNS name saw NO failure across its release (bad: ${bad:-none}, of ${total:-0} calls) - the fixture cannot show the gap, so the case above proves nothing"
fi

# ── 2d. The mesh itself recreated, under calls ──────────────────────────────
# THE ONE DEPLOY THAT REPLACES THE MESH (2026-11-07 review): an nginx digest bump, which it shares with
# the edge, recreates it, and the new container may have a new address. Bun's `fetch` keeps a resolved
# address 30 s by default; on a workstation the review measured failures until t=30 s across such a
# recreate. Production's Bun callers keep it the resolver lifetime (BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS,
# held equal to it by deploy-replace.test.sh), as the fixture's caller does. Event-ordered, not timed:
# once the new mesh is healthy and one resolver lifetime (+1 s) has passed, such a caller has
# re-resolved, so it may send NOTHING that fails after that moment - and it must have sent calls that
# were answered after it, or the case would pass on a caller that had stopped. A 2 s request bound so a
# worker stuck on a removed address sends again soon (a request counts at the moment it was SENT).
# A caller on Bun's default runs beside it and is PRINTED, not asserted: whether its stale address
# refuses at once (the old container still on the network: Bun re-resolves on the refusal, CI
# 2026-11-13) or swallows the SYN (gone: the 30 s gap) depends on the Docker host, not on this code.
printf '
deploy-rolling: the mesh recreated under calls, with the callers'"'"' DNS lifetime (and Bun'"'"'s default, printed)
'
start_caller recreate-prod http://mesh:3000/api/send close
CALLER_ENV='-e BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS=30' start_caller recreate-default http://mesh:3000/api/send close
sleep 2
old_mesh="$(containers_of mesh running)"
dc up -d --no-deps --force-recreate mesh >"$TMP/recreate.log" 2>&1 || cat "$TMP/recreate.log" >&2
new_mesh="$(containers_of mesh running)"
if [ -n "$new_mesh" ] && [ "$new_mesh" != "$old_mesh" ] && wait_healthy "$new_mesh" mesh; then
  ok "the mesh was recreated, and its new container is healthy"
else
  fail "the mesh was not recreated, or its new container never turned healthy"
fi
# shellcheck disable=SC2031 # this file's own value; the older library's lived in its subshell
sleep "$((ROLLING_RESOLVER_TTL_SECONDS + 1))"
settled="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
# Long enough for every worker to send again after that moment (2 s bound).
sleep 5
stop_callers recreate-prod recreate-default
prod_last="$(field recreate-prod 'r.lastFailedSent ?? ""')"
prod_ok="$(field recreate-prod 'r.lastOkSent ?? ""')"
printf '    Bun'"'"'s default: last failure %s, settled %s
' "$(field recreate-default 'r.lastFailedSent ?? "none"')" "$settled"
if [ -n "$prod_ok" ] && [[ "$prod_ok" > "$settled" ]] && { [ -z "$prod_last" ] || [[ ! "$prod_last" > "$settled" ]]; }; then
  ok "with the callers' DNS lifetime, calls sent after the new mesh had settled ($settled) were answered, and none failed (last failure '${prod_last:-none}')"
else
  fail "with the callers' DNS lifetime, a call sent after the new mesh had settled ($settled) failed, or none was answered (last failure '${prod_last:-none}', last answer '${prod_ok:-none}'): $(failures recreate-prod)"
fi

# ── 3. A request held in its auth_request ────────────────────────────────────
printf '\ndeploy-rolling: v3 -> v4 with a POST still in its auth_request\n'
build v4
export TAG=v4
curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:${ROLLTEST_PORT}/api/hold-auth" >"$TMP/hold-auth.code" &
AUTH_PID=$!
for _ in $(seq 1 50); do
  [ "$(auth_held)" = 1 ] && break
  sleep 0.2
done
if [ "$(auth_held)" = 1 ]; then ok "the POST is held in its auth subrequest before the release starts"; else fail "the POST never reached its auth subrequest"; fi
# NO IDLE CONNECTION TO THE API IS CACHED (2026-11-01): an idle cached connection is one the pairing
# check cannot tell from a chosen request (CI: 13 of them paired this POST, which then got a 502). Only
# an `upstream` block with `keepalive` caches one, and the target lists declare none - asserted on the
# running frontend's own `nginx -T`, not on a socket count: a count read right after a request also
# sees the upstream nginx is in the middle of closing (measured: 4, gone a second later), which no read
# can tell from a cached one without a clock.
cached=""
for c in $(containers_of frontend); do
  dump="$(docker exec "$c" nginx -T 2>/dev/null)" || {
    cached="$cached unreadable:${c:0:12}"
    continue
  }
  grep -qE '^[[:space:]]*upstream[[:space:]]' <<<"$dump" && cached="$cached ${c:0:12}"
done
if [ -z "$cached" ] && [ -n "$(containers_of frontend)" ]; then
  ok "the running frontend declares no upstream block, so it caches no connection to the api"
else
  fail "the running frontend declares an upstream block, or could not be read:${cached:- no frontend running}"
fi
deploy >"$TMP/auth.log" 2>&1 &
DEPLOY_PID=$!
# Released once the deploy either waits for it (the check is sound) or has moved on to retiring the
# old API without it (the check counted the subrequest's connection as a chosen request). Bounded
# only for the failure case: the deploy builds nothing, so either line comes within seconds.
waited=no
for _ in $(seq 1 600); do
  if grep -qE '^  frontend: [0-9a-f]+ waiting for [1-9][0-9]* request' "$TMP/auth.log"; then
    waited=yes
    break
  fi
  grep -q '^  api: retiring' "$TMP/auth.log" && break
  sleep 0.2
done
dc exec -T auth wget -qO- http://127.0.0.1:3001/release >/dev/null 2>&1
wait "$AUTH_PID"
# The check's own evidence, pass or fail: what it counted in the old frontend workers.
grep -E '^  frontend: [0-9a-f]+ (reloaded; paired|waiting for)' "$TMP/auth.log" || true
if wait "$DEPLOY_PID"; then ok "the release succeeded"; else
  fail "the release succeeded"
  cat "$TMP/auth.log" >&2
fi
if [ "$waited" = yes ]; then
  ok "the pairing check waited for the request in its auth_request, rather than count the subrequest as its upstream"
else
  fail "the pairing check did not wait for the request in its auth_request"
  cat "$TMP/auth.log" >&2
fi
if [ "$(cat "$TMP/hold-auth.code")" = 200 ]; then
  ok "the POST released from its auth_request was answered 200"
else
  fail "the POST released from its auth_request was answered $(cat "$TMP/hold-auth.code")"
fi

# ── 3b. A list at rest on disk that the proxy does not run ──────────────────
# What a restore whose reload failed leaves (2026-11-01 review): the file names the API by DNS, the
# frontend still runs a list naming its container. The next deploy's seed must reload anyway - the
# rollback below would otherwise retire that replica under a frontend still choosing it.
printf '\ndeploy-rolling: a list at rest on disk, while the frontend still runs a container name\n'
api_name="$(docker inspect -f '{{.Name}}' "$(containers_of api)")"
rotation_write frontend api "$(rotation_block api 3000 "${api_name#/}")" &&
  rotation_apply frontend plain >/dev/null &&
  rotation_write frontend "" ""
# The seed's own report: rotation_reload says `reloaded` only once it has seen a worker started after
# the reload it sent, and the render id it wrote read back through `nginx -T`.
if rotation_seed <<<"$(plan)" >"$TMP/seed.log" 2>&1 && grep -qE '^  frontend: [0-9a-f]+ reloaded; a new worker runs on the list$' "$TMP/seed.log"; then
  ok "the next deploy's seed reloads a frontend whose list is at rest on disk but not in what it runs"
else
  fail "the seed did not reload the frontend whose list was at rest on disk only"
  cat "$TMP/seed.log" >&2
fi

# ── 4a. A rollback to 1.6.2, by its own library ─────────────────────────────
# What re-running the deploy of 1.6.2 does: its checkout's edge configuration (reading edge/rotation/),
# then its library, which writes its `upstream` lists and never reads the targets. It finds THIS
# frontend running, which includes no `/rotation/` list and names every service by DNS, so it takes it
# for a frontend from before its lists and drains it the way it drains those: by DNS, and a wait.
printf '\ndeploy-rolling: v4 -> v5a, ROLLED BACK by the library of 1.6.2 with its frontend\n'
build v5a frontend-upstream-lists.conf
export TAG=v5a
use_edge_conf "$FIX/edge-upstream-lists.conf"
if with_release_1_6_2 deploy_1_6_2 >"$TMP/rollback-1-6-2.log" 2>&1; then
  ok "the library of 1.6.2 replaces the estate, not refused by this release's frontend"
else
  fail "the library of 1.6.2 replaces the estate"
  cat "$TMP/rollback-1-6-2.log" >&2
fi
if grep -q '::warning title=A proxy from before the replica lists::frontend' "$TMP/rollback-1-6-2.log"; then
  ok "the library of 1.6.2 drained this release's frontend by DNS, as one from before its lists"
else
  fail "the library of 1.6.2 did not take this release's frontend for one it drains by DNS"
fi
if [ "$(answered_by)" = v5a ] && [ "$(running_versions)" = "rolltest/api:v5a " ]; then
  ok "the estate rolled back to 1.6.2 answers v5a"
else
  fail "after the rollback to 1.6.2: answered by '$(answered_by)', running $(running_versions)"
fi

printf '\ndeploy-rolling: v5a -> v5b, rolled forward again by this library\n'
build v5b
export TAG=v5b
use_edge_conf "$REPO/infrastructure/edge/nginx.conf"
if deploy >"$TMP/forward.log" 2>&1 && [ "$(answered_by)" = v5b ] && lists_at_rest; then
  ok "the roll-forward replaces the 1.6.2 estate, v5b answers, and every list is at rest"
else
  fail "the roll-forward: answered by '$(answered_by)', running $(running_versions)"
  cat "$TMP/forward.log" >&2
fi

# ── 4. A rollback, by the library of a release older than the lists ─────────
printf '\ndeploy-rolling: v5b -> v5, ROLLED BACK by the pre-lists library with a pre-lists frontend\n'
build v5 frontend-pre-rotation.conf
export TAG=v5
if lists_at_rest; then ok "the lists a rollback finds name each service by DNS"; else fail "the lists a rollback finds name a replica"; fi
# A subshell: the frozen library defines the same functions, and must not replace this one's.
if (
  # shellcheck source-path=SCRIPTDIR source=rolling-fixture/rolling-pre-rotation.sh
  . "$FIX/rolling-pre-rotation.sh"
  replace_services <<<"$(older_plan)"
) >"$TMP/rollback.log" 2>&1; then
  ok "the older library replaces the estate"
else
  fail "the older library replaces the estate"
  cat "$TMP/rollback.log" >&2
fi
# NO edge reload in between: what the edge loaded from the list it found must reach v5 by itself.
# The older library retires the old frontend as soon as its own 3 s wait is over, so the edge may still
# hold that address for the rest of its `valid=2s` - the reset window that library always had (CI,
# 2026-11-01: the first POST failed, the next answered v5). A list still naming a removed replica
# would fail EVERY attempt, so the attempts span one resolver lifetime and no more: one POST each
# half second, ROLLING_RESOLVER_TTL_SECONDS * 2 + 2 of them.
rolled=""
# shellcheck disable=SC2031 # this file's own rolling.sh value; the frozen library's copy lived in its subshell
for _ in $(seq 1 $((ROLLING_RESOLVER_TTL_SECONDS * 2 + 2))); do
  rolled="$(answered_by)"
  [ "$rolled" = v5 ] && break
  sleep 0.5
done
if [ "$rolled" = v5 ] && [ "$(running_versions)" = "rolltest/api:v5 " ]; then
  ok "the rolled-back estate answers v5 through the edge within one resolver lifetime, the lists untouched"
else
  fail "after the rollback: answered by '$rolled', running $(running_versions)"
fi

# ── 5. A new replica that never becomes healthy ──────────────────────────────
printf '\ndeploy-rolling: v5 -> broken, whose new replica never starts\n'
build broken
export TAG=broken
start_client broken
if deploy >"$TMP/broken.log" 2>&1; then
  fail "a release whose replica never starts makes replace_services fail"
else
  ok "a release whose replica never starts makes replace_services fail"
fi
stop_client broken
bad="$(failures broken)"
if [ -z "$bad" ]; then
  ok "and not one POST failed meanwhile"
else
  fail "POSTs failed while the broken release was refused: $bad"
fi
if [ "$(running_versions)" = "rolltest/api:v5 " ] && lists_at_rest; then
  ok "the old replica (v5) is still the one serving, and the lists are at rest"
else
  fail "serving after the refused release: $(running_versions)"
fi

# ── 5b. THE CONTROL OF THE PIN: a replica started beside v5 WITHOUT it ───────
# Case 2 asserts that no proxy is refused while a new replica that listens four seconds late boots. That
# zero means something only if the same window, unpinned, IS refused: here a replica listening as late
# is started beside v5 by hand, as `replace_overlap` did before the pin, under the same load. The
# frontend running now (v5, from before the lists) names the api by DNS, exactly as a list at rest does
# (`api:3000`, resolved per request, `valid=2s`), so it must log `connect() failed (111` for the new
# replica. The replica is then removed with the client stopped; case 6 recreates everything anyway.
printf '\ndeploy-rolling: the control of the pin - a late-listening replica started beside v5 with no pin\n'
export TAG=v5
start_client unpinned
unpinned_since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
api_before="$(containers_of api)"
API_LISTEN_DELAY_MS=4000 dc up -d --no-deps --no-recreate --scale api=2 api >/dev/null 2>&1
late=""
for cid in $(containers_of api); do grep -qx "$cid" <<<"$api_before" || late="$cid"; done
if [ -n "$late" ] && wait_healthy "$late" api >/dev/null; then
  stop_client unpinned
  n="$(docker logs --since "$unpinned_since" "$(containers_of frontend)" 2>&1 | grep -cF 'connect() failed (111')"
  if [ "${n:-0}" -gt 0 ]; then
    ok "unpinned, the frontend chose the replica before it listened ($n refused connect(s)) - the zero of case 2 is the pin's"
  else
    fail "unpinned, the frontend was never refused by the late replica - case 2's zero proves nothing about the pin"
  fi
else
  stop_client unpinned
  fail "the late-listening replica of the control never became healthy"
fi
[ -z "$late" ] || docker rm -f "$late" >/dev/null 2>&1

# ── 6. THE CONTROL: the same release, the old way ────────────────────────────
printf '\ndeploy-rolling: v5 -> v6 the OLD way (one "up -d"), which must be seen to fail\n'
build v6
export TAG=v6
start_client control
dc up -d >/dev/null 2>&1
stop_client control
bad="$(failures control)"
if [ -n "$bad" ]; then
  ok "the control sees the outage the old deploy caused ($bad) - this fixture can fail"
else
  fail "the control saw NO failure under a plain 'up -d' - the fixture cannot detect an outage, so the cases above prove nothing"
fi

printf '\ndeploy-rolling: %s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
