#!/usr/bin/env bash
#
# Does the "Server-only release due" issue follow the release: closed when a server-only release reaches
# production, reopened (or opened) when one fails? Durable state, not a queue nobody drains.
# A `gh` stub keeps a tiny issue table in a file. Run by `make test-ci-scripts`.
# shellcheck disable=SC2015
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/server-release-issue.sh"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
fail() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export TABLE="$TMP/table" CALLS="$TMP/calls"
cat >"$TMP/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
state=''
for ((i = 1; i <= $#; i++)); do [ "${!i}" = '--state' ] && { j=$((i + 1)); state="${!j}"; }; done
case "$1 $2" in
"issue list")
  while IFS='|' read -r n s title; do
    [ -n "$n" ] || continue
    case "$title" in "Server-only release due: "*) ;; *) continue ;; esac # the stub applies the script's --jq filter
    [ "$state" = all ] || [ "$state" = "$s" ] || continue
    printf '%s\t%s\n' "$n" "$title"
  done <"$TABLE" ;;
"issue close") sed -i "s/^$3|open|/$3|closed|/" "$TABLE" ;;
"issue reopen") sed -i "s/^$3|closed|/$3|open|/" "$TABLE" ;;
"issue create") n=$(($(wc -l <"$TABLE") + 1)); title=''; for ((i = 1; i <= $#; i++)); do [ "${!i}" = '--title' ] && { j=$((i + 1)); title="${!j}"; }; done; echo "$n|open|$title" >>"$TABLE" ;;
esac
STUB
chmod +x "$TMP/gh"
run() { OUT="$(GH="$TMP/gh" REPO=x/y bash "$SCRIPT" "$@" 2>&1)"; RC=$?; }
P='Server-only release due: '

printf '1|open|%sv1.2.2-server.1\n2|open|Something else\n' "$P" >"$TABLE"; : >"$CALLS"
run success v1.2.2-server.1
[ "$RC" = 0 ] && grep -q '^1|closed|' "$TABLE" && grep -q '^2|open|' "$TABLE" && ok 'a success closes the server-only issue and nothing else' || fail "success: $OUT $(cat "$TABLE")"

: >"$CALLS"
run failure v1.2.2-server.1
[ "$RC" = 0 ] && grep -q '^1|open|' "$TABLE" && grep -q 'issue reopen 1' "$CALLS" && ok 'a failure REOPENS the closed issue of that tag' || fail "failure reopen: $OUT $(cat "$TABLE")"

printf '' >"$TABLE"; : >"$CALLS"
run failure v1.2.2-server.2
[ "$RC" = 0 ] && grep -q "^1|open|${P}v1.2.2-server.2\$" "$TABLE" && ok 'a failure with no issue (the automatic path made none) OPENS one' || fail "failure create: $OUT $(cat "$TABLE")"

run bogus v1.2.2-server.2
[ "$RC" = 1 ] && ok 'an unknown outcome is refused' || fail "bogus: rc $RC"
run success v1.2.3
[ "$RC" = 1 ] && ok 'a tag that is not a server-only tag is refused' || fail "bad tag: rc $RC"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
