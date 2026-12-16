#!/usr/bin/env bash
# shellcheck disable=SC2016,SC2018,SC2019,SC2015,SC2209 # sed programs are literal on purpose; logins are ASCII
#
# Self-tests for the `approval` job of `arm-auto-merge.yml` (owner, 2026-12-16, "Toujours"): a pull
# request from anyone but the owner's account, Dependabot and the App's refresh needs an approval by
# a MAINTAINER, other than its author, on its CURRENT head commit - posted as the commit status
# "Maintainer approval" that the ruleset requires, so it holds against a person pressing the merge
# button too. The status is `pending` (waiting), never red.
#
# The workflow checks nothing out, so its logic is not a script in the tree: this EXTRACTS the `run:`
# block of the judging step and runs that very text against a fake `gh` serving JSON fixtures, every
# `--jq` run by the real jq. Each GATE of the decision also has a MUTATION: the workflow text with that
# gate removed must flip the case that depends on it, or the case proves nothing.
#
# Usage: .github/scripts/tests/maintainer-approval.test.sh   (no arguments, no network)
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
wf="$here/../../workflows/arm-auto-merge.yml"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
passes=0
command -v jq >/dev/null 2>&1 || { echo "FAIL jq is required"; exit 1; }
pass() { echo "ok   $1"; passes=$((passes + 1)); }
fail() { echo "FAIL $1"; shift; [ $# -gt 0 ] && printf '%s\n' "$*" | sed 's/^/     /'; failures=$((failures + 1)); }

awk '
  /^      - name: Judge the approval of the current head/ { inside = 1; next }
  inside && /^      - name:/ { exit }
  inside && /^        run: \|/ { inrun = 1; next }
  inside && inrun { sub(/^          /, ""); print }
' "$wf" >"$work/step.raw"
grep -q 'Maintainer approval' "$work/step.raw" || { fail "the approval step could not be extracted - the test and the workflow disagree"; exit 1; }
MAINT="$(sed -n 's/^  MAINTAINER_LOGIN: *//p' "$wf")"
ROLES="$(sed -n 's/^  MAINTAINER_ROLES: *//p' "$wf")"

mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_LOG"
[ "${FAKE_API_FAIL:-}" = 1 ] && [ "$1" = api ] && { echo "HTTP 500" >&2; exit 1; }
jqexpr=''
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && jqexpr="${args[$((i + 1))]}"; done
serve() { if [ -n "$jqexpr" ]; then jq -r "$jqexpr" "$1"; else cat "$1"; fi; }
case "$2" in
  repos/o/r/pulls/5) serve "$FIX/pull.json" ;;
  repos/o/r/pulls/5/reviews*) serve "$FIX/reviews.json" ;;
  repos/o/r/collaborators/*/permission)
    login="$(sed 's#.*/collaborators/\(.*\)/permission#\1#' <<<"$2")"
    [ "${FAKE_ROLE_FAIL:-}" = "$login" ] && { echo "HTTP 502" >&2; exit 1; }
    for kv in ${FAKE_ROLES:-}; do [ "${kv%%=*}" = "$login" ] && { echo "${kv#*=}"; exit 0; }; done
    echo read
    ;;
  repos/o/r/statuses/*) ;;
  *) echo "unexpected $*" >&2; exit 1 ;;
esac
SH
chmod +x "$work/bin/gh"
real_jq="$(command -v jq)"
printf '#!/usr/bin/env bash\nset -o pipefail\n"%s" "$@" | tr -d '"'"'\\r'"'"'\n' "$real_jq" >"$work/bin/jq"
chmod +x "$work/bin/jq"

HEAD="$(printf 'a%.0s' {1..40})"
OLD="$(printf 'b%.0s' {1..40})"
review() { # <login> <state> <commit>
  jq -nc --arg l "$1" --arg s "$2" --arg c "$3" '{user: {login: $l}, state: $s, commit_id: $c}'
}
fixtures() { # <review lines...>
  rm -rf "$work/fix"; mkdir -p "$work/fix"
  echo "{\"head\": {\"sha\": \"$HEAD\"}}" >"$work/fix/pull.json"
  if [ $# -gt 0 ]; then printf '%s\n' "$@" | jq -s . >"$work/fix/reviews.json"; else echo '[]' >"$work/fix/reviews.json"; fi
}
run_case() { # <author> [<dependabot true|false>]  (FAKE_ROLES etc. in the environment; STEP_RAW to mutate)
  cp "${STEP_RAW:-$work/step.raw}" "$work/step.sh"
  : >"$work/gh.log"
  out="$(cd "$work" && PATH="$work/bin:$PATH" GITHUB_STEP_SUMMARY="$work/summary" REPO=o/r PR=5 AUTHOR="$1" \
    MAINTAINER_LOGIN="$MAINT" MAINTAINER_ROLES="$ROLES" GH_TOKEN=x FIX="$work/fix" FAKE_GH_LOG="$work/gh.log" bash "$work/step.sh" 2>&1)"
  st=$?
  state="$(sed -n 's/^api repos\/o\/r\/statuses\/[0-9a-f]* .*-f state=\([a-z]*\) .*/\1/p' "$work/gh.log" | tail -n 1)"
  posted_to="$(sed -n 's/^api repos\/o\/r\/statuses\/\([0-9a-f]*\) .*/\1/p' "$work/gh.log" | tail -n 1)"
}
expect() { # <name> <state> [<exit>]
  if [ "$state" = "$2" ] && [ "$st" = "${3:-0}" ]; then pass "$1"; else fail "$1 (state '$state', exit $st, wanted '$2')" "$out"; fi
}

# ── who needs no approval ─────────────────────────────────────────────────────────────────────────
fixtures; run_case "$MAINT"; expect "the maintainer's own pull request passes by itself" success
fixtures; run_case "$(tr a-z A-Z <<<"$MAINT")"; expect "the maintainer's login is compared without regard to case" success
fixtures; run_case 'dependabot[bot]'; expect "Dependabot's pull request passes by itself" success
fixtures; run_case 'canari-auto-merge[bot]'; expect "the App's lockfile refresh passes by itself" success
# ── who needs one ─────────────────────────────────────────────────────────────────────────────────
fixtures; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "a contributor with no review at all waits (pending, never red)" pending
if grep -q 'Waits for an approval by a maintainer' "$work/summary"; then pass "and the run summary says what it waits for"; else fail "the summary does not say what it waits for"; fi
[ "$posted_to" = "$HEAD" ] && pass "and the status goes to the current head commit" || fail "the status went to '$posted_to'"
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "an approval by a maintainer (role admin) on the current head passes" success
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_ROLES="alice=write boss=maintain" run_case alice
expect "an approval by a login with the maintain role passes" success
fixtures "$(review alice APPROVED "$HEAD")"; FAKE_ROLES="alice=admin" run_case alice
expect "the author's own approval does not count, whatever the author's role" pending
fixtures "$(review boss APPROVED "$OLD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "an approval of an OLDER head is stale: a later push asks again" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review boss DISMISSED "$HEAD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "a dismissed approval no longer counts" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review boss CHANGES_REQUESTED "$HEAD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "an approval followed by a change request of the same maintainer is not an approval" pending
fixtures "$(review boss DISMISSED "$HEAD")" "$(review boss APPROVED "$HEAD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "an approval given AFTER a dismissal counts" success
fixtures "$(review reader APPROVED "$HEAD")"; FAKE_ROLES="alice=write reader=read" run_case alice
expect "an approval by a reader (or triage) does not count" pending
fixtures "$(review peer APPROVED "$HEAD")"; FAKE_ROLES="alice=write peer=write" run_case alice
expect "an approval by another contributor with only write access does not count" pending
fixtures "$(review reader APPROVED "$HEAD")" "$(review boss APPROVED "$HEAD")"; FAKE_ROLES="alice=write reader=read boss=admin" run_case alice
expect "a reader's approval beside a maintainer's: the maintainer's counts" success
# ── unreadable answers never pass ─────────────────────────────────────────────────────────────────
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_API_FAIL=1 FAKE_ROLES="boss=admin" run_case alice
if [ "$st" != 0 ] && [ "$state" != success ]; then pass "an unreadable answer fails the run and posts no success"; else fail "an unreadable answer passed (state '$state', exit $st)" "$out"; fi
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_ROLE_FAIL=boss run_case alice
if [ "$st" != 0 ] && [ "$state" = pending ]; then pass "an unreadable role fails the run and leaves the status pending"; else fail "an unreadable role passed (state '$state', exit $st)" "$out"; fi
# ── the roles are configuration, written once ─────────────────────────────────────────────────────
if [ "$ROLES" = "admin maintain" ] && [ "$(grep -c '^  MAINTAINER_ROLES:' "$wf")" = 1 ]; then pass "the maintainer roles are 'admin maintain', written once in the workflow env"; else fail "MAINTAINER_ROLES is '$ROLES' or repeated"; fi
# The job's name must differ from the status context: a green job named like the required check would satisfy it.
job_name="$(sed -n '/^  approval:/,/^    runs-on/{s/^    name: //p}' "$wf")"
if [ -n "$job_name" ] && [ "$job_name" != 'Maintainer approval' ]; then pass "the job is not named like the status it posts"; else fail "the job is named '$job_name'"; fi
# Never a checkout under pull_request_target.
if sed -n '/^  approval:/,$p' "$wf" | grep -E '^\s*-?\s*uses:\s*actions/checkout' >/dev/null; then fail "the approval job checks out code"; else pass "the approval job checks nothing out"; fi
# The arming steps skip a review event, so a review never runs the arming guard.
if [ "$(grep -c "github.event_name == 'pull_request_target' && (github.event.action" "$wf")" = 2 ]; then pass "a review event skips the mint and arming-guard steps"; else fail "a review event may reach the arming steps"; fi
if grep -qF "github.event_name == 'pull_request_review' }}" "$wf"; then pass "a review has a concurrency group of its own: it cannot cancel an arming"; else fail "a review shares the arming group"; fi

# ── a MUTATION for every gate: the gate removed, the case that depends on it must flip ────────────
flips() { # <name> <sed expression> <expected state once removed> <author> <roles> <review lines...>
  local name="$1" expr="$2" want="$3" author="$4" roles="$5"
  shift 5
  sed -E "$expr" "$work/step.raw" >"$work/mutant.raw"
  if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "mutation '$name' changed nothing - the gate was not found"; return; fi
  fixtures "$@"
  STEP_RAW="$work/mutant.raw" FAKE_ROLES="$roles" run_case "$author"
  if [ "$state" = "$want" ]; then pass "mutation: without the $name gate the case flips to $want"; else fail "mutation '$name' did not flip (state '$state', wanted $want)" "$out"; fi
}
flips "current-head" 's/\[ "\$commit" = "\$head" \] \|\| continue/true/' success alice "alice=write boss=admin" "$(review boss APPROVED "$OLD")"
flips "not-the-author" 's/\[ "\$\{login,,\} " != "\$\{AUTHOR,,\}" \] \|\| continue/true/; s/\[ "\$\{login,,\}" != "\$\{AUTHOR,,\}" \] \|\| continue/true/' success alice "alice=admin" "$(review alice APPROVED "$HEAD")"
flips "maintainer-role" 's/\[ "\$role" = "\$allowed" \]/true/' success alice "alice=write reader=read" "$(review reader APPROVED "$HEAD")"
flips "latest-review" 's/last\[\$1\] = \$0/last[NR] = $0/' success alice "alice=write boss=admin" "$(review boss APPROVED "$HEAD")" "$(review boss DISMISSED "$HEAD")"
flips "exempt-author" 's/\[ "\$\{AUTHOR,,\}" = "\$\{MAINTAINER_LOGIN,,\}" \]/false/' pending "$MAINT" "$MAINT=admin"
flips "approved-state" 's/\[ "\$state" = .APPROVED. \] \|\| continue/true/' success alice "alice=write boss=admin" "$(review boss CHANGES_REQUESTED "$HEAD")"

echo
if [ "$failures" -gt 0 ]; then echo "$failures of $((passes + failures)) maintainer-approval assertion(s) FAILED"; exit 1; fi
echo "all $passes maintainer-approval assertions passed"
