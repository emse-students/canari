#!/usr/bin/env bash
# What the deploy's housekeeping removes, and - the point of it - what it never touches: another
# tenant's image or container, a release a container uses, the newest CANARI_RELEASE_KEEP stables
# and the newest CANARI_PRERELEASE_KEEP pre-releases of each repository, ranked apart. A fake docker
# records every call, so the filters are asserted as they are passed; and a failing step must never
# fail the deploy that sources it under `set -euo pipefail`.
# docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
LIB="$REPO/infrastructure/lib/canari-housekeeping.sh"
# shellcheck source-path=SCRIPTDIR source=../../../infrastructure/lib/canari-housekeeping.sh
. "$LIB"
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
SRC="https://github.com/emse-students/canari"
T="$(printf '\t')"
C="${P}core-service"

echo "the numbers agree with the daily pass:"
PRUNE_PY="$REPO/infrastructure/docker-prune/prune.py"
eq "prune.py DEFAULT_KEEP is CANARI_RELEASE_KEEP" \
  "$(sed -n 's/^DEFAULT_KEEP = \([0-9]*\)$/\1/p' "$PRUNE_PY")" "$CANARI_RELEASE_KEEP"
eq "prune.py DEFAULT_KEEP_PRERELEASES is CANARI_PRERELEASE_KEEP" \
  "$(sed -n 's/^DEFAULT_KEEP_PRERELEASES = \([0-9]*\)$/\1/p' "$PRUNE_PY")" "$CANARI_PRERELEASE_KEEP"

echo "the release ranking (pure):"
: >"$TMP/none"
rows() { printf '%s\n' "$@" | tr '|' "$T"; }
plan() {
  canari_release_removals "$P" "${2:-3}" "${3:-3}" "${4:-$TMP/none}" <<<"$1" | LC_ALL=C sort | tr '\n' ' '
}
# Four dev alphas, every one newer than production's newest stable: the case a single ranking got
# wrong, evicting every stable rollback.
ROWS="$(rows "s0|$C|v1.7.0" "s1|$C|v1.8.1" "s2|$C|v1.8.2" "s3|$C|v1.8.3" "s4|$C|v1.10.0" \
  "a1|$C|v1.10.1-alpha.1" "a2|$C|v1.10.1-alpha.2" "a3|$C|v1.10.1-alpha.10" "a4|$C|v1.11.0-alpha.1" \
  "d1|$C|dev" "l1|$C|latest" "h1|$C|0123abcd" \
  "c1|le-cercle|v9.9.9" "c2|ghcr.io/someone/else|v1.0.0" "x1|<none>|<none>")"
eq "stables and pre-releases are ranked apart, 3 each, in semver order; nothing else listed" \
  "$(plan "$ROWS")" \
  "keep $C:v1.10.0 keep $C:v1.10.1-alpha.10 keep $C:v1.10.1-alpha.2 keep $C:v1.11.0-alpha.1 keep $C:v1.8.2 keep $C:v1.8.3 remove $C:v1.10.1-alpha.1 remove $C:v1.7.0 remove $C:v1.8.1 "
echo s0 >"$TMP/used"
eq "an image a container uses is kept whatever its rank" \
  "$(plan "$ROWS" 3 3 "$TMP/used" | grep -o "remove [^ ]*" | tr '\n' ' ')" \
  "remove $C:v1.10.1-alpha.1 remove $C:v1.8.1 "
eq "repositories are ranked apart" \
  "$(plan "$(rows "a|${P}frontend|v1.0.0" "b|$C|v1.0.0")" 1 1)" \
  "keep $C:v1.0.0 keep ${P}frontend:v1.0.0 "
for counts in "0 3" "3 0" "x 3"; do
  # shellcheck disable=SC2086 # two counts, split on purpose
  if canari_release_removals "$P" $counts "$TMP/none" </dev/null >/dev/null 2>&1; then
    eq "counts $counts are refused" accepted refused
  else
    eq "counts $counts are refused: no rollback would be left" refused refused
  fi
done

echo "the pass, against a fake docker:"
# shellcheck disable=SC2016 # expanded by the fake, not here
fake() {
  cat >"$TMP/docker" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$TMP/calls"
case "\$1 \$2" in
"container prune") printf 'Deleted Containers:\n%s\n\nTotal reclaimed space: 1kB\n' "\$(printf 'a%.0s' \$(seq 64))" ;;
"image prune") printf 'Deleted Images:\ndeleted: sha256:aa\ndeleted: sha256:bb\n${1-}' ;;
"ps -aq") echo c1 ;;
"inspect --format") echo s0 ;;
"image ls") ${2:-cat "$TMP/rows"} ;;
"image rm") [ "\$3" = "$C:v1.8.1" ] || { echo "conflict: in use" >&2; exit 1; } ;;
esac
EOF
  chmod +x "$TMP/docker"
}
fake '\nTotal reclaimed space: 12MB\n'
printf '%s\n' "$ROWS" >"$TMP/rows"
: >"$TMP/calls"
out="$(canari_housekeeping "$TMP/docker" canari-prod "$P" "$SRC" 2>&1)"
calls="$(cat "$TMP/calls")"
eq "the container prune is filtered by this estate's project" \
  "$(grep -c '^container prune -f --filter label=com.docker.compose.project=canari-prod$' <<<"$calls")" 1
eq "the image prune is dangling-only and filtered by Canari's source label" \
  "$(grep -c "^image prune -f --filter label=org.opencontainers.image.source=$SRC --filter until=24h$" <<<"$calls")" 1
eq "no other prune, no volume, network or builder call, no -a, no -f removal" \
  "$(grep -E 'prune|volume|network|builder|rm -f|rmi' <<<"$calls" | grep -vcE '^(container|image) prune -f --filter label=')" 0
eq "only the planned refs are asked for, by name" \
  "$(grep '^image rm' <<<"$calls" | LC_ALL=C sort | tr '\n' ' ')" \
  "image rm $C:v1.10.1-alpha.1 image rm $C:v1.8.1 "
eq "each count is logged at INFO, and a refusal at WARN" \
  "$(grep -cE '^INFO housekeeping: (removed 1 stopped container|removed 2 dangling Canari image layer\(s\) older than 24h \(12MB\)$|removed release image |release images removed 1, refused 1, kept 7 )' <<<"$out")/$(grep -c '^WARN housekeeping: docker refused to remove' <<<"$out")" \
  "4/1"

fake ''
out="$(canari_housekeeping "$TMP/docker" canari-prod "$P" "$SRC" 2>&1)"
eq "no reclaimed line, no empty parentheses" \
  "$(grep -c '^INFO housekeeping: removed 2 dangling Canari image layer(s) older than 24h$' <<<"$out")" 1

: >"$TMP/calls"
canari_housekeeping "$TMP/docker" "" "$P" "$SRC" >/dev/null 2>&1
eq "without a project it touches nothing" "$(wc -l <"$TMP/calls" | tr -d ' ')" 0
for bad in "ghcr.io//" "ghcr.io/emse-students/" "" "ghcr.io/emse-students/canari"; do
  : >"$TMP/calls"
  canari_housekeeping "$TMP/docker" canari-prod "$bad" "$SRC" >/dev/null 2>&1
  eq "an image prefix \"$bad\" that is not <registry>/<owner>/<repo>/ touches nothing" \
    "$(wc -l <"$TMP/calls" | tr -d ' ')" 0
done

echo "nothing here fails a deploy that runs under set -euo pipefail:"
fake '' 'false'
# shellcheck disable=SC2016 # expanded by the child shell
eq "image ls failing: the pass ends with a WARN, the caller carries on" \
  "$(bash -c 'set -euo pipefail; . "$1"; canari_housekeeping "$2" canari-prod "$3" "$4" 2>&1 | grep -c "^WARN housekeeping: could not list or rank"; echo after' _ \
    "$LIB" "$TMP/docker" "$P" "$SRC" | tr '\n' ' ')" "1 after "
fake ''
# shellcheck disable=SC2016
eq "mktemp failing: the pass ends with a WARN, the caller carries on" \
  "$(bash -c 'set -euo pipefail; . "$1"; mktemp() { return 1; }; canari_housekeeping "$2" canari-prod "$3" "$4" 2>&1 | grep -c "^WARN housekeeping: no temporary file"; echo after' _ \
    "$LIB" "$TMP/docker" "$P" "$SRC" | tr '\n' ' ')" "1 after "

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
