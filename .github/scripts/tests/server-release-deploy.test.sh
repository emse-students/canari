#!/usr/bin/env bash
#
# Does a server-only release recreate ONLY the third-party services whose pin changed, refuse everything else
# before touching docker, and fail loudly when the container does not run the expected digest? A real git
# repository (production's compose file at the base, the target's at the target) and a `docker` stub that
# records every call and models `compose -f - pull|up|ps`, `inspect` and `image inspect`.
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2015,SC2016
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/server-release-deploy.sh"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export CALLS="$TMP/calls" STATE="$TMP/state"
mkdir -p "$STATE"
cat >"$TMP/docker" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
if [ "$1" = compose ]; then
  svc="${*: -1}"
  case "$*" in
    *" ps -q "*) echo "cid-$svc" ;;
    *" up "*)
      compose="$(cat)"
      img="$(grep -A12 "^  $svc:\$" <<<"$compose" | grep '^    image:' | sed -n 1p | sed 's/^    image:[ ]*//')"
      printf '%s' "$img" >"$STATE/$svc.img" ;;
    *" pull "*) cat >/dev/null ;;
  esac
  exit 0
fi
case "$1 $2" in
  "inspect -f")
    svc="${4#cid-}"
    case "$3" in
      *Config.Image*) if [ "${STUB_WRONG_REF:-}" = "$svc" ]; then echo 'other:1@sha256:bad'; else cat "$STATE/$svc.img"; fi ;;
      *) if [ "${STUB_WRONG_ID:-}" = "$svc" ]; then echo 'id-wrong'; else echo "id-of-$(cat "$STATE/$svc.img")"; fi ;;
    esac ;;
  "image inspect") echo "id-of-$5" ;;
esac
STUB
chmod +x "$TMP/docker"

px() { printf 'sha256:%064d' "$1"; }
R="$TMP/repo"
git init -q "$R"
for kv in user.email=t@example.invalid user.name=t commit.gpgSign=false core.autocrlf=false; do git -C "$R" config "${kv%%=*}" "${kv#*=}"; done
mkdir -p "$R/infrastructure"
printf 'x=1\n' >"$R/infrastructure/.env"
cmp() { # <redis n> <garage n> [extra]
  printf 'name: canari\nservices:\n  redis:\n    image: redis:8@%s\n  core:\n    image: ${REGISTRY}/core:${TAG}\n    build:\n      context: .\n  garage:\n    image: dxflrs/garage:2@%s\n%b' "$(px "$1")" "$(px "$2")" "${3:-}"
}
commit() { cmp "$@" >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add -A; git -C "$R" commit -qm c; git -C "$R" rev-parse HEAD; }
BASE="$(commit 1 2)"
T_TWO="$(commit 3 4)"
T_ONE="$(commit 1 5)"
T_BUILT="$(git -C "$R" show "$T_ONE:infrastructure/docker-compose.prod.yml" | sed 's#^    image: ${REGISTRY}/core:${TAG}#    image: ${REGISTRY}/core:${TAG}@sha256:'"$(printf '9%.0s' $(seq 64))"'#' >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add -A; git -C "$R" commit -qm built; git -C "$R" rev-parse HEAD)"
T_NEW="$(commit 3 5 '  extra:\n    image: x:1@'"$(px 7)"'\n')"
T_NODIGEST="$(printf 'name: canari\nservices:\n  redis:\n    image: redis:9\n  core:\n    image: ${REGISTRY}/core:${TAG}\n    build:\n      context: .\n  garage:\n    image: dxflrs/garage:2@%s\n' "$(px 2)" >"$R/infrastructure/docker-compose.prod.yml"; git -C "$R" add -A; git -C "$R" commit -qm nodigest; git -C "$R" rev-parse HEAD)"
HEAD_BEFORE="$(git -C "$R" rev-parse HEAD)"

run() { # <base> <target> [env...]
  local b="$1" t="$2"; shift 2
  : >"$CALLS"; rm -f "$STATE"/*.img
  OUT="$(env DOCKER_CLI="$TMP/docker" "$@" bash "$SCRIPT" --path "$R" --base "$b" --target "$t" --tag v1.2.2 2>&1)"
  RC=$?
}

run "$BASE" "$T_TWO"
if [ "$RC" = 0 ] && grep -q 'allowlist.*garage redis' <<<"$OUT" && grep -q 'service redis: verified' <<<"$OUT" && grep -q 'service garage: verified' <<<"$OUT"; then ok 'the services whose pin changed are recreated and each one is verified'; else fail "two pins: rc $RC $OUT"; fi
if ! grep -qE ' (core|frontend)\b' "$CALLS"; then ok 'the source-built application service is never touched'; else fail "core was touched: $(cat "$CALLS")"; fi
[ "$(git -C "$R" rev-parse HEAD)" = "$HEAD_BEFORE" ] && [ -z "$(git -C "$R" status --porcelain)" ] && ok 'the deployment tree is neither moved nor written' || fail 'the tree changed'

run "$BASE" "$T_ONE"
if [ "$RC" = 0 ] && grep -q 'allowlist.*: garage$' <<<"$OUT" && ! grep -q 'redis' "$CALLS"; then ok 'one changed pin recreates exactly that one service (the allowlist comes from the diff)'; else fail "one pin: $OUT $(cat "$CALLS")"; fi

run "$BASE" "$T_BUILT"
if [ "$RC" = 1 ] && grep -q "built from source" <<<"$OUT" && [ ! -s "$CALLS" ]; then ok 'a service built from source is refused before any docker call'; else fail "built: rc $RC $OUT"; fi

run "$BASE" "$T_NEW"
if [ "$RC" = 1 ] && grep -q "is new in the target" <<<"$OUT" && [ ! -s "$CALLS" ]; then ok 'a new service is refused before any docker call'; else fail "new: rc $RC $OUT"; fi

run "$BASE" "$T_NODIGEST"
if [ "$RC" = 1 ] && grep -q 'no sha256 digest' <<<"$OUT" && [ ! -s "$CALLS" ]; then ok 'an image without a digest is refused'; else fail "nodigest: rc $RC $OUT"; fi

run "$BASE" "$BASE"
if [ "$RC" = 1 ] && grep -q 'nothing to deploy' <<<"$OUT"; then ok 'an empty diff deploys nothing and fails'; else fail "empty: rc $RC $OUT"; fi

run "$BASE" "$T_TWO" STUB_WRONG_REF=garage
if [ "$RC" = 1 ] && grep -q 'service garage: the container runs' <<<"$OUT"; then ok 'a container not running the expected reference fails loudly, naming the service'; else fail "wrong ref: rc $RC $OUT"; fi
run "$BASE" "$T_TWO" STUB_WRONG_ID=redis
if [ "$RC" = 1 ] && grep -q 'service redis: the container runs' <<<"$OUT"; then ok 'a container on another image id fails loudly too'; else fail "wrong id: rc $RC $OUT"; fi

rm "$R/infrastructure/.env"
run "$BASE" "$T_TWO"
if [ "$RC" = 1 ] && grep -q 'does not render one' <<<"$OUT"; then ok 'no rendered environment is a failure: this deploy never renders one'; else fail "no env: rc $RC $OUT"; fi

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
