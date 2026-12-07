#!/usr/bin/env bash
#
# Does the deployed-image reporter keep ONE issue per image and finding, refresh it, and close it only
# on an ANSWER? Run against a `gh` stub holding issues as files (no network).
#
#  - a finding opens one issue; a second run with the same finding opens none, it refreshes the body;
#  - a finding that is gone closes its issue when the image was scanned, with a comment;
#  - a finding that is gone on an image that was NOT scanned (an outage) leaves the issue open;
#  - two findings on two images are two issues;
#  - a gh refusal or a missing input file is a failure of the reporter (exit 1);
#  - a dry run writes nothing;
#  - `image-scan.sh` in deployed mode reads the tree it is given and judges no allowlist retirement.
#
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2015,SC2016,SC2012,SC2086
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/deployed-image-issues.sh"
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

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export DB="$TMP/db"
mkdir -p "$DB"

cat >"$TMP/gh" <<'STUB'
#!/usr/bin/env bash
[ -z "${GH_FAIL:-}" ] || { echo 'HTTP 403' >&2; exit 1; }
cmd="$1 $2"
shift 2
arg() {
  local f="$1"
  shift
  while [ $# -gt 0 ]; do
    [ "$1" = "$f" ] && { printf '%s' "$2"; return; }
    shift
  done
}
case "$cmd" in
"issue list")
  for d in "$DB"/*/; do
    [ -f "$d/state" ] || continue
    [ "$(cat "$d/state")" = open ] && printf '%s\t%s\n' "$(basename "$d")" "$(cat "$d/title")"
  done
  exit 0
  ;;
"issue create")
  n=$(($(ls "$DB" | wc -l) + 1))
  mkdir -p "$DB/$n"
  arg --title "$@" >"$DB/$n/title"
  arg --body "$@" >"$DB/$n/body"
  echo open >"$DB/$n/state"
  echo "https://github.com/x/y/issues/$n"
  ;;
"issue edit") arg --body "$@" >"$DB/$1/body" ;;
"issue comment") arg --body "$@" >>"$DB/$1/comments" ;;
"issue close") echo closed >"$DB/$1/state" ;;
esac
STUB
chmod +x "$TMP/gh"

PG='docker.io/library/postgres:18@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
GA='ghcr.io/goauthentik/server:2026.8.5@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
reset() {
  rm -rf "$DB"
  mkdir -p "$DB"
}
# run <scanned targets, space separated> <findings, as TSV lines separated by ;>
run() {
  printf '%s\n' $1 >"$TMP/scanned"
  printf '%s\n' "$2" | tr ';' '\n' >"$TMP/findings"
  OUT="$(GH="$TMP/gh" REPO=x/y IMAGE_SCAN_SCANNED_FILE="$TMP/scanned" IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" NOW=2026-12-07T04:00:00Z bash "$SCRIPT" 2>&1)"
  RC=$?
}
count_open() {
  local n=0 d
  for d in "$DB"/*/; do
    [ -f "$d/state" ] && [ "$(cat "$d/state")" = open ] && n=$((n + 1))
  done
  echo "$n"
}
F1="$(printf '%s\tCVE-2026-1\tlibssl3\t3.0.1\t3.0.2' "$PG")"

reset
run "$PG" "$F1"
[ "$RC" = 0 ] && [ "$(count_open)" = 1 ] && ok 'a finding opens ONE issue' || fail "exit $RC, open $(count_open): $OUT"
grep -qx 'Deployed image docker.io/library/postgres:18@sha256:aaaaaaaaaaaa carries CVE-2026-1' "$DB/1/title" && ok 'the title names the short image and the advisory' || fail "title: $(cat "$DB/1/title")"
grep -q 'fixed in: `3.0.2`' "$DB/1/body" && ok 'the body carries the fixed version' || fail 'no fixed version in the body'

F1b="$(printf '%s\tCVE-2026-1\tlibssl3\t3.0.1\t3.0.3' "$PG")"
run "$PG" "$F1b"
[ "$(count_open)" = 1 ] && grep -q 'fixed in: `3.0.3`' "$DB/1/body" && ok 'the same finding again refreshes the body and opens no second issue' || fail "open $(count_open)"

F2="$(printf '%s\tCVE-2026-2\tbusybox\t1\t2' "$GA")"
run "$PG $GA" "$F1b;$F2"
[ "$(count_open)" = 2 ] && ok 'a second image and finding is a second issue' || fail "open $(count_open)"

run "$PG $GA" "$F2"
[ "$(count_open)" = 1 ] && grep -q closed "$DB/1/state" && ok 'a finding gone on a scanned image closes its issue' || fail "open $(count_open)"
grep -q 'no longer reports' "$DB/1/comments" && ok 'and says why' || fail 'no comment on the closed issue'

run "$PG" ""
[ "$(count_open)" = 1 ] && grep -q open "$DB/2/state" && ok 'a finding gone on an image NOT scanned leaves the issue open (an outage proves no recovery)' || fail "open $(count_open)"

run "$PG $GA" ""
[ "$(count_open)" = 0 ] && ok 'once the image answers clean, the last issue closes' || fail "open $(count_open)"

reset
printf '%s\n' "$PG" >"$TMP/scanned"
printf '%s\n' "$F1" >"$TMP/findings"
OUT="$(GH="$TMP/gh" REPO=x/y DEPLOYED_IMAGE_DRY_RUN=1 IMAGE_SCAN_SCANNED_FILE="$TMP/scanned" IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" bash "$SCRIPT" 2>&1)"
[ "$(ls "$DB" | wc -l)" = 0 ] && grep -q 'dry-run: would open' <<<"$OUT" && ok 'a dry run says what it would open and writes nothing' || fail "dry run wrote: $OUT"

OUT="$(GH="$TMP/gh" GH_FAIL=1 REPO=x/y IMAGE_SCAN_SCANNED_FILE="$TMP/scanned" IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" bash "$SCRIPT" 2>&1)"
RC=$?
[ "$RC" = 1 ] && [ "$(ls "$DB" | wc -l)" = 0 ] && ok 'a refused issue list is exit 1 and opens nothing' || fail "refusal exit $RC"

OUT="$(GH="$TMP/gh" REPO=x/y IMAGE_SCAN_SCANNED_FILE="$TMP/none" IMAGE_SCAN_FINDINGS_FILE="$TMP/findings" bash "$SCRIPT" 2>&1)"
[ "$?" = 1 ] && ok 'a missing scan file is exit 1: nothing was judged' || fail 'a missing scan file passed'

# --- image-scan.sh in deployed mode, with a fake trivy over a tiny tree --------------------------
printf '\nimage-scan.sh in deployed mode\n'
TREE="$TMP/tree"
mkdir -p "$TREE/infrastructure/local" "$TREE/infrastructure/authentik"
BIN="$TMP/bin"
mkdir -p "$BIN"
for f in docker-compose.prod.yml docker-compose.dev.yml; do
  printf 'services:\n  db:\n    image: docker.io/library/postgres:18@sha256:%s\n' "$(printf 'a%.0s' $(seq 64))" >"$TREE/infrastructure/$f"
done
printf 'services:\n  server:\n    image: ghcr.io/goauthentik/server:2026.8.5\n' >"$TREE/infrastructure/authentik/compose.yml"
printf 'FROM alpine:3.20\n' >"$TREE/infrastructure/local/Dockerfile.x"
cat >"$BIN/trivy" <<'FAKE'
#!/usr/bin/env bash
case "$*" in
*download-db-only*) exit 0 ;;
*"version"*) echo '{}'; exit 0 ;;
esac
out=''
prev=''
for a in "$@"; do [ "$prev" = --output ] && out="$a"; prev="$a"; done
if [ -n "$out" ]; then
  [ -z "${FAKE_JSON_FAIL:-}" ] || case "$*" in *--ignorefile*) exit 1 ;; esac
  echo '{"Results":[{"Vulnerabilities":[{"VulnerabilityID":"CVE-2026-9","PkgName":"zlib","InstalledVersion":"1","FixedVersion":"2"}]}]}' >"$out"
  exit 0
fi
case "$*" in *postgres*) exit 3 ;; esac
exit 0
FAKE
chmod +x "$BIN/trivy"
PATH="$BIN:$PATH" IMAGE_SCAN_ROOT="$TREE" IMAGE_SCAN_SCANNED_FILE="$TMP/s2" IMAGE_SCAN_FINDINGS_FILE="$TMP/f2" \
  bash "$REPO_ROOT/.github/scripts/image-scan.sh" >"$TMP/scan.out" 2>&1
RC=$?
[ "$RC" = 1 ] && ok 'a finding in the given tree is exit 1' || fail "scan exit $RC: $(tail -5 "$TMP/scan.out")"
grep -q 'postgres:18@sha256:' "$TMP/f2" && grep -q 'CVE-2026-9' "$TMP/f2" && ok 'the finding is written as a TSV line for the reporter' || fail "findings: $(cat "$TMP/f2" 2>/dev/null)"
grep -q 'alpine:3.20' "$TMP/s2" && ok 'a clean image is in the scanned file' || fail "scanned: $(cat "$TMP/s2" 2>/dev/null)"
grep -q 'deployed mode: true' "$TMP/scan.out" && grep -q "retirement is judged on main's images" "$TMP/scan.out" && ok 'the allowlist retirement is not judged on the released tree' || fail 'retirement judged in deployed mode'

# A findings run that fails leaves the image UNREAD: it must not reach the scanned file, or the
# reporter would close the issues of an image that is still vulnerable.
FAKE_JSON_FAIL=1 PATH="$BIN:$PATH" IMAGE_SCAN_ROOT="$TREE" IMAGE_SCAN_SCANNED_FILE="$TMP/s3" IMAGE_SCAN_FINDINGS_FILE="$TMP/f3" \
  bash "$REPO_ROOT/.github/scripts/image-scan.sh" >"$TMP/scan3.out" 2>&1
grep -q 'postgres:18@sha256:' "$TMP/s3" && fail 'an image whose findings could not be read is in the scanned file' || ok 'an image whose findings could not be read is NOT in the scanned file'
grep -q 'alpine:3.20' "$TMP/s3" && ok 'a clean image still is' || fail 'the clean image vanished from the scanned file'

printf '\none advisory on two packages\n'
reset
two="$(printf '%s\tCVE-2026-7\tlibssl3\t3.0.1\t3.0.2;%s\tCVE-2026-7\tlibcrypto3\t3.0.1\t3.0.2' "$PG" "$PG")"
run "$PG" "$two"
[ "$(count_open)" = 1 ] && ok 'one advisory on two packages is ONE issue' || fail "open $(count_open)"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
