#!/usr/bin/env bash
# What the deploy's housekeeping removes, and - the point of it - what it never touches: another
# tenant's image or container, a release a container uses, and the newest CANARI_RELEASE_KEEP of
# each repository. A fake docker records every call, so the filters are asserted as they are passed.
# docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
# shellcheck source-path=SCRIPTDIR source=../../../infrastructure/lib/canari-housekeeping.sh
. "$REPO/infrastructure/lib/canari-housekeeping.sh"
PASS=0
FAIL=0
eq() {
  if [ "$2" = "$3" ]; then
    printf '  ok   %s\n' "$1"
    PASS=$((PASS + 1))
  else
    printf '  FAIL %s\n       got:  %s\n       want: %s\n' "$1" "$2" "$3"
    FAIL=$((FAIL + 1))
  fi
}
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
P="ghcr.io/emse-students/canari/"
T="$(printf '\t')"

echo "the release ranking (pure):"
: >"$TMP/none"
rows() { printf '%s\n' "$@" | tr '|' "$T"; }
plan() { canari_release_removals "$P" "${2:-3}" "${3:-$TMP/none}" <<<"$1" | LC_ALL=C sort | tr '\n' ' '; }
ROWS="$(rows "s1|${P}core-service|v1.8.1" "s2|${P}core-service|v1.8.2" "s3|${P}core-service|v1.8.3-alpha.2" \
  "s4|${P}core-service|v1.8.3" "s5|${P}core-service|v1.8.3-alpha.10" "s6|${P}core-service|v1.10.0" \
  "d1|${P}core-service|dev" "l1|${P}core-service|latest" "h1|${P}core-service|0123abcd" \
  "c1|le-cercle|v9.9.9" "c2|ghcr.io/someone/else|v1.0.0" "x1|<none>|<none>")"
eq "newest 3 kept per repository, semver order, a pre-release below its stable; nothing else listed" \
  "$(plan "$ROWS")" \
  "keep ${P}core-service:v1.10.0 keep ${P}core-service:v1.8.3 keep ${P}core-service:v1.8.3-alpha.10 remove ${P}core-service:v1.8.1 remove ${P}core-service:v1.8.2 remove ${P}core-service:v1.8.3-alpha.2 "
echo s2 >"$TMP/used"
eq "an image a container uses is kept whatever its rank" \
  "$(plan "$ROWS" 3 "$TMP/used" | grep -o "remove [^ ]*" | tr '\n' ' ')" \
  "remove ${P}core-service:v1.8.1 remove ${P}core-service:v1.8.3-alpha.2 "
eq "repositories are ranked apart" \
  "$(plan "$(rows "a|${P}frontend|v1.0.0" "b|${P}core-service|v1.0.0")" 1)" \
  "keep ${P}core-service:v1.0.0 keep ${P}frontend:v1.0.0 "
if canari_release_removals "$P" 0 "$TMP/none" </dev/null >/dev/null 2>&1; then
  eq "keep 0 is refused" accepted refused
else
  eq "keep 0 is refused: no rollback would be left" refused refused
fi

echo "the pass, against a fake docker:"
cat >"$TMP/docker" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$TMP/calls"
case "\$1 \$2" in
"container prune") printf 'Deleted Containers:\n%s\n\nTotal reclaimed space: 1kB\n' "\$(printf 'a%.0s' \$(seq 64))" ;;
"image prune") printf 'Deleted Images:\ndeleted: sha256:aa\ndeleted: sha256:bb\n\nTotal reclaimed space: 12MB\n' ;;
"ps -aq") echo c1 ;;
"inspect --format") echo s2 ;;
"image ls") cat "$TMP/rows" ;;
"image rm") [ "\$3" = "${P}core-service:v1.8.1" ] || { echo "conflict: in use" >&2; exit 1; } ;;
esac
EOF
chmod +x "$TMP/docker"
printf '%s\n' "$ROWS" >"$TMP/rows"
: >"$TMP/calls"
out="$(canari_housekeeping "$TMP/docker" canari-prod "$P" "https://github.com/emse-students/canari" 2>&1)"
calls="$(cat "$TMP/calls")"
eq "the container prune is filtered by this estate's project" \
  "$(grep -c '^container prune -f --filter label=com.docker.compose.project=canari-prod$' <<<"$calls")" 1
eq "the image prune is dangling-only and filtered by Canari's source label" \
  "$(grep -c '^image prune -f --filter label=org.opencontainers.image.source=https://github.com/emse-students/canari --filter until=24h$' <<<"$calls")" 1
eq "no other prune, no volume, network or builder call, no -a, no -f removal" \
  "$(grep -E 'prune|volume|network|builder|rm -f|rmi' <<<"$calls" | grep -vcE '^(container|image) prune -f --filter label=')" 0
eq "only the planned refs are asked for, by name" \
  "$(grep '^image rm' <<<"$calls" | LC_ALL=C sort | tr '\n' ' ')" \
  "image rm ${P}core-service:v1.8.1 image rm ${P}core-service:v1.8.3-alpha.2 "
eq "each count is logged at INFO, and a refusal at WARN" \
  "$(grep -cE '^INFO housekeeping: (removed 1 stopped container|removed 2 dangling Canari image layer\(s\) older than 24h \(12MB\)|removed release image |release images removed 1, refused 1, kept 4 )' <<<"$out")/$(grep -c '^WARN housekeeping: docker refused to remove' <<<"$out")" \
  "4/1"
: >"$TMP/calls"
canari_housekeeping "$TMP/docker" "" "$P" "https://github.com/emse-students/canari" >/dev/null 2>&1
eq "without a project it touches nothing" "$(wc -l <"$TMP/calls" | tr -d ' ')" 0

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
