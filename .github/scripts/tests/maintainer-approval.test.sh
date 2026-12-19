#!/usr/bin/env bash
# shellcheck disable=SC2016,SC2018,SC2019,SC2015,SC2209 # sed programs are literal on purpose; logins are ASCII
#
# Self-tests for the `approval` step of `arm-auto-merge.yml` (owner, 2026-12-16, "Toujours"): a pull
# request from anyone but the owner's account, Dependabot and the App's refresh needs an approval by
# a MAINTAINER, other than its author, on its CURRENT head commit - posted as the commit status
# "Maintainer approval" that the ruleset requires, so it holds against a person pressing the merge
# button too. The status is `pending` (waiting), never red. The SAME step hands its verdict (`approved=`
# true / false / exempt / unknown, and the head it judged) to the arming step, so arming and status are
# one function; an unreadable answer is verdict unknown (fail closed), not a red run of its own.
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
# A drive-style path where the shell has one (Git Bash on Windows): a native jq or bash child cannot
# read a /tmp path when the MSYS conversion layer is off (MSYS_NO_PATHCONV=1).
work="$(cd "$work" && { pwd -W 2>/dev/null || pwd; })"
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
# NO LOGIN IS NAMED BY THE WORKFLOW (owner, 2026-12-19): MAINT is a fictional account, a maintainer by its ROLE.
MAINT=root-admin
mc() { printf '[{"author": {"login": "%s"}, "committer": {"login": "web-flow"}}]' "$1"; } # a branch of ONE author's commits
ROLES="$(sed -n 's/^  MAINTAINER_ROLES: *//p' "$wf")"

mkdir -p "$work/bin"
wbin="$(cd "$work/bin" && pwd)" # the POSIX form: a drive letter would split PATH at its colon
cat >"$work/bin/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_LOG"
[ "${FAKE_API_FAIL:-}" = 1 ] && [ "$1" = api ] && { echo "HTTP 500" >&2; exit 1; }
jqexpr=''
[ "${2:-}" = --paginate ] && set -- "$1" "${@:3}"
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = --jq ] && jqexpr="${args[$((i + 1))]}"; done
serve() { if [ -n "$jqexpr" ]; then jq -r "$jqexpr" "$1"; else cat "$1"; fi; }
case "$2" in
  repos/o/r/pulls/5) serve "$FIX/pull.json" ;;
  repos/o/r/pulls/5/reviews*) serve "$FIX/reviews.json" ;;
  repos/o/r/pulls/5/commits*)
    [ "${FAKE_COMMITS_FAIL:-}" = 1 ] && { echo "HTTP 502" >&2; exit 1; }
    serve "$FIX/commits.json"
    ;;
  repos/o/r/collaborators/*/permission)
    login="$(sed 's#.*/collaborators/\(.*\)/permission#\1#' <<<"$2")"
    [ "${FAKE_ROLE_FAIL:-}" = "$login" ] && { echo "HTTP 502" >&2; exit 1; }
    for kv in ${FAKE_ROLES:-}; do [ "${kv%%=*}" = "$login" ] && { echo "${kv#*=}"; exit 0; }; done
    echo read
    ;;
  repos/o/r/commits/*/check-runs*)
    # Lineage markers are check runs; only a call made with the APP's token (apptok) sees what the App made.
    [ "${FAKE_STATUS_FAIL:-}" = 1 ] && { echo "HTTP 502" >&2; exit 1; }
    sha="$(sed 's#repos/o/r/commits/\([0-9a-f]*\)/check-runs.*#\1#' <<<"$2")"
    if [ "${GH_TOKEN:-}" = apptok ] && [ -f "$FIX/status_$sha.json" ]; then serve "$FIX/status_$sha.json"; else echo '{"check_runs": []}' | jq -r "${jqexpr:-.}"; fi
    ;;
  repos/o/r/check-runs)
    # Creating one needs the App's token: the job's token is refused, as the App-only rule demands.
    if [ "${GH_TOKEN:-}" != apptok ] || [ "${FAKE_POST_FAIL:-}" = 1 ]; then echo "HTTP 403" >&2; exit 1; fi
    desc=''; sha=''
    for ((i = 0; i < ${#args[@]}; i++)); do
      case "${args[$i]}" in 'output[summary]='*) desc="${args[$i]#output\[summary\]=}" ;; head_sha=*) sha="${args[$i]#head_sha=}" ;; esac
    done
    [ -f "$FIX/status_$sha.json" ] || echo '{"check_runs": []}' >"$FIX/status_$sha.json"
    jq --arg d "$desc" '.check_runs += [{id: ((.check_runs | map(.id) | max // 0) + 1), name: "Branch lineage", app: {slug: "canari-auto-merge"}, output: {summary: $d}}]' "$FIX/status_$sha.json" >"$FIX/tmp" && mv "$FIX/tmp" "$FIX/status_$sha.json"
    ;;
  repos/o/r/statuses/*)
    if [ "${FAKE_POST_FAIL:-}" = 1 ]; then echo "HTTP 403" >&2; exit 1; fi
    ;;
  *) echo "unexpected $*" >&2; exit 1 ;;
esac
SH
chmod +x "$work/bin/gh"
real_jq="$(command -v jq)"
# A native jq cannot open a /tmp path the MSYS layer did not convert (MSYS_NO_PATHCONV=1, or a step that
# makes its own `mktemp -d`): file arguments are mapped to the drive form where `cygpath` exists.
cat >"$work/bin/jq" <<SH
#!/usr/bin/env bash
set -o pipefail
args=()
for a in "\$@"; do
  case "\$a" in /*) if [ -e "\$a" ] && command -v cygpath >/dev/null 2>&1; then a="\$(cygpath -m "\$a")"; fi ;; esac
  args+=("\$a")
done
"$real_jq" "\${args[@]}" | tr -d '\\r'
SH
chmod +x "$work/bin/jq"

HEAD="$(printf 'a%.0s' {1..40})"
OLD="$(printf 'b%.0s' {1..40})"
review() { # <login> <state> <commit>
  jq -nc --arg l "$1" --arg s "$2" --arg c "$3" '{user: {login: $l}, state: $s, commit_id: $c}'
}
fixtures() { # <review lines...>
  rm -rf "$work/fix"; mkdir -p "$work/fix"
  if [ $# -gt 0 ]; then printf '%s\n' "$@" | jq -s . >"$work/fix/reviews.json"; else echo '[]' >"$work/fix/reviews.json"; fi
  echo '[{"author": {"login": "alice"}, "committer": {"login": "web-flow"}}]' >"$work/fix/commits.json"
  if [ -n "${FAKE_COMMITS_JSON:-}" ]; then echo "$FAKE_COMMITS_JSON" >"$work/fix/commits.json"; fi
  # The pull request's own commit count, which the step compares with the listed commits (GitHub stops at 250).
  echo "{\"head\": {\"sha\": \"$HEAD\"}, \"commits\": ${FAKE_COMMIT_COUNT:-$(jq length "$work/fix/commits.json")}}" >"$work/fix/pull.json"
}
# A lineage check run as the App (or, to forge one, as another app such as github-actions) leaves it on a commit.
marker() { # <sha> <description> [<app slug>]
  local f="$work/fix/status_$1.json"
  [ -f "$f" ] || echo '{"check_runs": []}' >"$f"
  jq --arg d "$2" --arg a "${3:-canari-auto-merge}" '.check_runs += [{id: ((.check_runs | map(.id) | max // 0) + 1), name: "Branch lineage", app: {slug: $a}, output: {summary: $d}}]' "$f" >"$work/fix/tmp" && mv "$work/fix/tmp" "$f"
}
vouched() { marker "$HEAD" "v1;m=1;p=$1"; } # the head's lineage as a maintainer left it
run_case() { # <author> [<dependabot true|false>]  (FAKE_ROLES etc. in the environment; STEP_RAW to mutate)
  cp "${STEP_RAW:-$work/step.raw}" "$work/step.sh"
  : >"$work/gh.log"
  : >"$work/output"
  out="$(cd "$work" && PATH="$wbin:$PATH" GITHUB_STEP_SUMMARY="$work/summary" GITHUB_OUTPUT="$work/output" REPO=o/r PR=5 AUTHOR="$1" IS_FORK="${CASE_FORK:-false}" EVENT_ACTION="${CASE_ACTION:-labeled}" SENDER="${CASE_SENDER:-}" EVENT_HEAD="${CASE_EVENT_HEAD:-$HEAD}" BEFORE_SHA="${CASE_BEFORE:-}" \
    MAINTAINER_ROLES="$ROLES" GH_TOKEN=x LINEAGE_TOKEN="${CASE_LINEAGE_TOKEN-apptok}" LINEAGE_APP=canari-auto-merge FIX="$work/fix" FAKE_GH_LOG="$work/gh.log" bash "$work/step.sh" 2>&1)"
  st=$?
  state="$(grep 'context=Maintainer approval' "$work/gh.log" | sed -n 's/^api repos\/o\/r\/statuses\/[0-9a-f]* .*-f state=\([a-z]*\) .*/\1/p' | tail -n 1)"
  verdict="$(sed -n 's/^approved=//p' "$work/output" | tail -n 1)"
  judged="$(sed -n 's/^head=//p' "$work/output" | tail -n 1)"
  posted_to="$(grep 'context=Maintainer approval' "$work/gh.log" | sed -n 's/^api repos\/o\/r\/statuses\/\([0-9a-f]*\) .*/\1/p' | tail -n 1)"
  lineage_posted="$(grep '^api repos/o/r/check-runs' "$work/gh.log" | sed -n 's/.*-f output\[summary\]=\(.*\)$/\1/p' | tail -n 1)"
}
expect() { # <name> <state> [<exit>]
  if [ "$state" = "$2" ] && [ "$st" = "${3:-0}" ]; then pass "$1"; else fail "$1 (state '$state', exit $st, wanted '$2')" "$out"; fi
}

# ── who needs no approval ─────────────────────────────────────────────────────────────────────────
fixtures; vouched "$MAINT"; FAKE_ROLES="$MAINT=admin" run_case "$MAINT"; expect "an admin's own pull request, whose head carries a vouched lineage, passes by itself" success
fixtures; vouched someone; FAKE_ROLES="someone=maintain" run_case someone; expect "a maintain-role author's own pull request passes by itself" success
# THE EXEMPTION FOLLOWS WHO PUSHED, read from the event's sender and kept in a status the Actions bot made
# (review of #5041): commit metadata is forgeable, so it proves nothing.
fixtures; FAKE_ROLES="someone=admin" run_case someone; expect "a maintainer's head with no lineage marker is NOT exempt (pending: no proof)" pending
[ "$(sed -n 's/^lineage_lost=//p' "$work/output" | tail -n 1)" = 1 ] && pass "and the run hands lineage_lost to the arming step" || fail "lineage_lost was not handed on"
fixtures; marker "$HEAD" "v1;m=0;p=someone,zed"; FAKE_ROLES="someone=admin zed=write" run_case someone; expect "a marker saying a non-maintainer pushed (m=0) ends the exemption" pending
fixtures; marker "$HEAD" "v1;m=1;p=someone" github-actions; FAKE_ROLES="someone=admin" run_case someone; expect "a lineage check run made by the ACTIONS bot (any workflow's GITHUB_TOKEN, a write user's included) is not read" pending
fixtures; marker "$HEAD" "v1;m=1;p=someone" some-other-app; FAKE_ROLES="someone=admin" run_case someone; expect "nor one made by any other app" pending
fixtures; marker "$HEAD" "v1;m=1;p=someone"; CASE_LINEAGE_TOKEN='' FAKE_ROLES="someone=admin" run_case someone; expect "without the App's token nothing can be read or written (fail closed: pending)" pending
if grep -q "::error::.*App's token is missing" <<<"$out"; then pass "and it is logged at error level"; else fail "the missing token was swallowed" "$out"; fi
fixtures; marker "$HEAD" "v1;m=1;p=someone"; FAKE_STATUS_FAIL=1 FAKE_ROLES="someone=admin" run_case someone; expect "an unreadable marker is absent proof (fail closed: pending)" pending
if grep -q '::error::.*lineage marker.*could not be read' <<<"$out"; then pass "and it is logged at error level"; else fail "the unreadable marker was swallowed" "$out"; fi
fixtures; marker "$HEAD" 'v2;m=1;p=x'; FAKE_ROLES="someone=admin" run_case someone; expect "a marker that is not the v1 shape proves nothing" pending
# A PUSH: the sender decides, the parent's marker is the chain. Commit metadata claims the admin in every case below.
FWD='[{"author": {"login": "someone"}, "committer": {"login": "someone"}}]'
fixtures; marker "$OLD" "v1;m=1;p=someone"
CASE_ACTION=synchronize CASE_SENDER=zed CASE_BEFORE="$OLD" FAKE_COMMITS_JSON="$FWD" fixtures; marker "$OLD" "v1;m=1;p=someone"
CASE_ACTION=synchronize CASE_SENDER=zed CASE_BEFORE="$OLD" FAKE_ROLES="someone=admin zed=write" run_case someone
expect "a write-role user's push to an admin's pull request, with commits CLAIMING the admin, ends the exemption" pending
[ "$lineage_posted" = "v1;m=0;p=someone,zed" ] && pass "and the marker recorded on the new head says so (m=0, the sender zed)" || fail "the marker posted was '$lineage_posted'"
# DURABLE: a later push by the maintainer on top of that head does not restore it.
fixtures; marker "$OLD" "v1;m=0;p=someone,zed"
CASE_ACTION=synchronize CASE_SENDER=someone CASE_BEFORE="$OLD" FAKE_ROLES="someone=admin zed=write" run_case someone
expect "a maintainer's later push on top of a non-maintainer's push stays not exempt (durable)" pending
[ "$lineage_posted" = "v1;m=0;p=alice,someone,zed" ] && pass "and the chain keeps m=0 and both pushers" || fail "the chain marker was '$lineage_posted'"
fixtures; marker "$OLD" "v1;m=1;p=someone"
CASE_ACTION=synchronize CASE_SENDER=someone CASE_BEFORE="$OLD" FAKE_ROLES="someone=admin" run_case someone
expect "a maintainer's push on top of a vouched head keeps the exemption" success
[ "$lineage_posted" = "v1;m=1;p=alice,someone" ] && pass "and records m=1" || fail "the marker posted was '$lineage_posted'"
fixtures
CASE_ACTION=synchronize CASE_SENDER=someone CASE_BEFORE="$OLD" FAKE_ROLES="someone=admin" run_case someone
expect "a maintainer's push whose parent carries NO marker cannot be vouched (pending)" pending
fixtures
CASE_ACTION=synchronize CASE_SENDER=someone FAKE_ROLES="someone=admin" run_case someone
expect "a push event with no usable 'before' cannot be vouched (pending)" pending
# VOUCHING: a maintainer's opened, reopened or ready_for_review is their own gesture on the head as it stands.
for act in opened reopened ready_for_review; do
  fixtures; CASE_ACTION=$act CASE_SENDER=someone FAKE_ROLES="someone=admin" run_case someone
  expect "a maintainer's $act vouches for the head and the pull request is exempt" success
done
fixtures; CASE_ACTION=ready_for_review CASE_SENDER=zed FAKE_ROLES="someone=admin zed=write" run_case someone
expect "a write-role user's ready_for_review vouches for nothing (pending)" pending
fixtures; marker "$HEAD" "v1;m=1;p=someone"; CASE_ACTION=ready_for_review CASE_SENDER=zed FAKE_ROLES="someone=admin zed=write" run_case someone
expect "and never withdraws a vouch already recorded" success
fixtures; CASE_ACTION=opened CASE_SENDER=someone FAKE_ROLE_FAIL=someone FAKE_ROLES="someone=admin" run_case someone
expect "a sender whose role cannot be read vouches for nothing (fail closed: pending)" pending
# THE 250-COMMIT CAP: the list stops at 250 even with --paginate.
FAKE_COMMIT_COUNT=300 fixtures; CASE_ACTION=opened CASE_SENDER=someone FAKE_ROLES="someone=admin" run_case someone
if [ "$lineage_posted" = "v1;m=1;p=+" ] && grep -q '::error::.*cannot be trusted' <<<"$out"; then pass "a commit list shorter than the pull request's count records the pushers as unknown (+) and logs an error"; else fail "the truncated list was trusted ('$lineage_posted')" "$out"; fi
BIG="$(jq -nc '[range(250) | {author: {login: "someone"}, committer: {login: "web-flow"}}]')"
FAKE_COMMITS_JSON="$BIG" fixtures; CASE_ACTION=opened CASE_SENDER=someone FAKE_ROLES="someone=admin" run_case someone
if [ "$lineage_posted" = "v1;m=1;p=+" ]; then pass "250 commits is the cap itself: the pushers are unknown (+)"; else fail "a list at the cap was trusted ('$lineage_posted')" "$out"; fi
fixtures; FAKE_ROLES="someone=write" run_case someone; expect "a write-role author's own pull request waits (pending)" pending
fixtures; FAKE_ROLES="someone=triage" run_case someone; expect "a triage-role author's own pull request waits (pending)" pending
fixtures; FAKE_ROLE_FAIL=someone run_case someone
expect "an author whose role cannot be read is NOT a maintainer (fail closed: pending)" pending
if grep -q 'treated as NOT a maintainer' <<<"$out" && grep -q '::error::' <<<"$out"; then pass "and the unreadable role is logged at error level"; else fail "an unreadable author role was swallowed silently" "$out"; fi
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
fixtures "$(review alice APPROVED "$HEAD")"; CASE_FORK=true FAKE_ROLES="alice=admin" run_case alice
expect "the author's own approval does not count, whatever the author's role (a fork is never exempt, so the approval is judged)" pending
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
# ── the verdict handed to the arming step ─────────────────────────────────────────────────────────
verdict_is() { # <name> <wanted verdict>
  if [ "$verdict" = "$2" ] && [ "$judged" = "$HEAD" ]; then pass "$1"; else fail "$1 (verdict '$verdict', judged '$judged', wanted '$2')" "$out"; fi
}
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_ROLES="alice=write boss=admin" run_case alice
verdict_is "an approved pull request hands 'true' and the head it judged to the arming step" true
fixtures; FAKE_ROLES="alice=write" run_case alice
verdict_is "an unapproved one hands 'false'" false
fixtures; vouched "$MAINT"; FAKE_ROLES="$MAINT=admin" run_case "$MAINT"
verdict_is "an admin's pull request hands 'exempt'" exempt
# ── unreadable answers never pass: verdict unknown, status pending, the step itself does not go red ──
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_API_FAIL=1 FAKE_ROLES="boss=admin" run_case alice
if [ "$verdict" = unknown ] && [ "$state" != success ]; then pass "an unreadable API answer is verdict unknown and posts no success"; else fail "an unreadable answer passed (verdict '$verdict', state '$state')" "$out"; fi
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_ROLE_FAIL=boss run_case alice
if [ "$verdict" = unknown ] && [ "$state" = pending ]; then pass "an unreadable role is verdict unknown and leaves the status pending"; else fail "an unreadable role passed (verdict '$verdict', state '$state')" "$out"; fi
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_COMMITS_FAIL=1 FAKE_ROLES="alice=write boss=admin" run_case alice
if [ "$verdict" = unknown ] && [ "$state" = pending ]; then pass "unreadable commits (who pushed) are verdict unknown, pending"; else fail "unreadable commits passed (verdict '$verdict', state '$state')" "$out"; fi
# One unreadable approver must not hide another valid one (reviews are read in login order).
fixtures "$(review aflaky APPROVED "$HEAD")" "$(review boss APPROVED "$HEAD")"; FAKE_ROLE_FAIL=aflaky FAKE_ROLES="alice=write boss=admin" run_case alice
if [ "$verdict" = true ] && [ "$state" = success ]; then pass "an approver whose role cannot be read does not block another valid approver"; else fail "one unreadable approver blocked a valid one (verdict '$verdict', state '$state')" "$out"; fi
# A maintainer who pushed to the branch is not its approver (author and committer of every commit).
fixtures "$(review boss APPROVED "$HEAD")"; echo '[{"author": {"login": "alice"}, "committer": {"login": "web-flow"}}, {"author": {"login": "Boss"}, "committer": {"login": "web-flow"}}]' >"$work/fix/commits.json"
FAKE_ROLES="alice=write boss=maintain" run_case alice
expect "a maintainer who pushed commits to the branch does not count as its approver (case-insensitive; only an admin is excepted)" pending
fixtures "$(review boss APPROVED "$HEAD")"; echo '[{"author": {"login": "alice"}, "committer": {"login": "boss"}}]' >"$work/fix/commits.json"
FAKE_ROLES="alice=write boss=maintain" run_case alice
expect "and neither does one who only committed them" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review other APPROVED "$HEAD")"; echo '[{"author": {"login": "alice"}, "committer": {"login": "boss"}}]' >"$work/fix/commits.json"
FAKE_ROLES="alice=write boss=admin other=maintain" run_case alice
expect "another maintainer's approval still counts when the pusher's does not" success
# An admin is the exception: they may fix a contributor's branch AND approve it, on the head only.
fixtures "$(review "$MAINT" APPROVED "$HEAD")"; echo "[{\"author\": {\"login\": \"alice\"}, \"committer\": {\"login\": \"$MAINT\"}}]" >"$work/fix/commits.json"
FAKE_ROLES="alice=write $MAINT=admin" run_case alice
expect "an admin's approval counts on a contributor's branch the admin also pushed to" success
fixtures "$(review "$MAINT" APPROVED "$OLD")"; echo "[{\"author\": {\"login\": \"$MAINT\"}, \"committer\": {\"login\": \"$MAINT\"}}]" >"$work/fix/commits.json"
FAKE_ROLES="alice=write $MAINT=admin" run_case alice
expect "but a push by the admin after the admin's approval still asks again" pending
fixtures "$(review "$MAINT" APPROVED "$HEAD")"; echo "[{\"author\": {\"login\": \"alice\"}, \"committer\": {\"login\": \"$MAINT\"}}]" >"$work/fix/commits.json"
FAKE_ROLES="alice=write $MAINT=maintain" run_case alice
expect "a maintain-role approver who pushed to the branch still does not count (only an admin is excepted)" pending
# A status that cannot be posted is not a verdict: unknown for a contributor (the guard fails closed),
# a red step for an automatic author.
fixtures "$(review boss APPROVED "$HEAD")"; FAKE_POST_FAIL=1 FAKE_ROLES="alice=write boss=admin" run_case alice
if [ "$verdict" = unknown ]; then pass "a status that cannot be posted turns even an approval into verdict unknown"; else fail "a failed post kept the verdict '$verdict'" "$out"; fi
fixtures; vouched "$MAINT"; FAKE_POST_FAIL=1 FAKE_ROLES="$MAINT=admin" run_case "$MAINT"
if [ "$st" != 0 ]; then pass "an automatic author whose status cannot be posted fails the step"; else fail "an unposted exempt status passed" "$out"; fi
# ── the roles are configuration, written once ─────────────────────────────────────────────────────
if [ "$ROLES" = "admin maintain" ] && [ "$(grep -c '^  MAINTAINER_ROLES:' "$wf")" = 1 ]; then pass "the maintainer roles are 'admin maintain', written once in the workflow env"; else fail "MAINTAINER_ROLES is '$ROLES' or repeated"; fi
# The only job is the arming one, named unlike the status it posts (a green job named like a required
# check would satisfy it, whatever it judged), and the approval step comes BEFORE the guard that reads it.
jobs="$(grep -cE '^  [a-z-]+:$' <(sed -n '/^jobs:/,$p' "$wf"))"
job_name="$(sed -n '/^jobs:/,/^    runs-on/{s/^    name: //p}' "$wf")"
if [ "$jobs" = 1 ] && [ "$job_name" != 'Maintainer approval' ]; then pass "one job, not named like the status it posts"; else fail "the jobs are $jobs, named '$job_name'"; fi
# The approval step follows ONLY the App-token mint that its lineage marker needs.
first_step="$(grep -nE '^      - name: ' "$wf" | sed -n 2p)"
if grep -q 'Mint the identity that records who pushed' <<<"$(grep -nE '^      - name: ' "$wf" | sed -n 1p)" && grep -q 'Judge the approval' <<<"$first_step" && grep -q 'steps.approval.outputs.approved' "$wf" && grep -q 'steps.approval.outputs.head' "$wf"; then pass "the approval step comes first and the guard reads its two outputs"; else fail "the approval step is not first or the guard does not read it"; fi
if grep -E '^\s*-?\s*uses:\s*actions/checkout' "$wf" >/dev/null; then fail "the workflow checks out code"; else pass "the workflow checks nothing out"; fi
# NO `pull_request_review` TRIGGER (2026-12-17): a run of this file raised by it ended in `startup_failure`
# with no job, whatever the content (proved on #5005: a minimal file at this path failed, the identical
# copy at another path ran). A trigger that always fails leaves a red run per approval and refreshes
# nothing, so it must stay out, and no step may still branch on the event it would have raised.
if grep -qE '^\s*pull_request_review\s*:' "$wf" || grep -qE '^\s*on:.*pull_request_review' "$wf" || grep -qE '^\s*-\s*pull_request_review\s*$' "$wf" || grep -q "github.event_name == 'pull_request_review'" "$wf"; then fail "the workflow listens to pull_request_review again (it always ends in startup_failure)"; else pass "no pull_request_review trigger and no step branching on it"; fi
# Taking the label off re-judges the approval from the live reviews (a dismissed approval then posts
# pending): the four steps (the lineage mint included) still run on an `unlabeled` event of the ready label.
if [ "$(grep -c "github.event.action != 'labeled' && github.event.action != 'unlabeled' || github.event.label.name == env.READY_LABEL" "$wf")" = 4 ]; then pass "an unlabel of the ready label runs the approval step, the mint step and the guard"; else fail "the label conditions of the steps are not the four expected"; fi
# The approval step has the permissions it needs, and the App token does not post the status.
approval_block="$(sed -n '/Judge the approval/,/^      - name: Mint/p' "$wf")"
if grep -qE '^      statuses: write' "$wf" && grep -q 'GH_TOKEN: ${{ github.token }}' <<<"$approval_block"; then pass "the status is posted with the workflow's own token (statuses: write)"; else fail "the approval step's token or permission is not the workflow's own"; fi

# ── a fork is never exempt, and its approval is judged exactly like any other (owner, 2026-12-17) ─
# The status goes on the head the reviews were read for, so a push after the verdict leaves the new
# head without one (pending from its own run) and never inherits it.
fixtures; CASE_FORK=true FAKE_ROLES="$MAINT=admin" run_case "$MAINT"; expect "a fork whose author is an admin is NOT exempt: pending" pending
fixtures; CASE_FORK=true run_case 'dependabot[bot]'; expect "a fork carrying Dependabot's login is NOT exempt: pending" pending
fixtures "$(review boss APPROVED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin" run_case stranger
expect "a fork approved by a maintainer on its head passes" success
if [ "$posted_to" = "$HEAD" ] && [ "$judged" = "$HEAD" ]; then pass "a fork's verdict is posted on, and handed out for, the head it was read for"; else fail "a fork's verdict is bound to '$posted_to' / '$judged', not $HEAD"; fi
fixtures "$(review boss APPROVED "$OLD")"; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin" run_case stranger
expect "a fork approved on an older commit stays pending" pending
fixtures "$(review peer APPROVED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=read peer=write" run_case stranger
expect "a fork approved by a plain writer stays pending" pending
fixtures "$(review triager APPROVED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=read triager=triage" run_case stranger
expect "a fork approved by a triage account stays pending" pending
fixtures "$(review stranger APPROVED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=admin" run_case stranger
expect "a fork author's approval of their own pull request stays pending" pending
fixtures "$(review boss APPROVED "$HEAD")"; CASE_FORK=true FAKE_API_FAIL=1 FAKE_ROLES="boss=admin" run_case stranger
expect "a fork with an unreadable API is never a success (no status: the ruleset keeps it blocked)" '' 0
if [ "$verdict" = unknown ]; then pass "a fork with an unreadable API has the verdict unknown"; else fail "a fork's unreadable API gave '$verdict'"; fi

# The label gesture (a fork's review cannot post; the `labeled` run is the one that re-reads the reviews):
# approval of the head -> success; none -> pending; an older commit -> pending; and after a dismissal or a
# change request the same run puts it back to pending.
fixtures; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin" run_case stranger; expect "a fork with no review at all: the label run leaves it pending" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review boss DISMISSED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin" run_case stranger
expect "a fork whose approval was dismissed: the label run puts it back to pending" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review boss CHANGES_REQUESTED "$HEAD")"; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin" run_case stranger
expect "a fork with changes requested after the approval: the label run puts it back to pending" pending
fixtures "$(review boss APPROVED "$HEAD")" "$(review other APPROVED "$OLD")"; CASE_FORK=true FAKE_ROLES="stranger=read boss=admin other=admin" run_case stranger
expect "a fork approved on its head by one maintainer (another's older approval ignored): success" success
if grep -q "^approved=true" "$work/output"; then pass "a fork's label run hands the verdict 'true' to the guard, which says 'you can merge now'"; else fail "a fork's approved verdict was not handed out"; fi

# ── a MUTATION for every gate: the gate removed, the case that depends on it must flip ────────────
flips() { # <name> <sed expression> <expected state once removed> <author> <roles> <review lines...>
  local name="$1" expr="$2" want="$3" author="$4" roles="$5"
  shift 5
  sed -E "$expr" "$work/step.raw" >"$work/mutant.raw"
  if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "mutation '$name' changed nothing - the gate was not found"; return; fi
  fixtures "$@"
  if [ -n "${CASE_SETUP:-}" ]; then eval "$CASE_SETUP"; fi
  STEP_RAW="$work/mutant.raw" FAKE_ROLES="$roles" run_case "$author"
  if [ "$state" = "$want" ]; then pass "mutation: without the $name gate the case flips to $want"; else fail "mutation '$name' did not flip (state '$state', wanted $want)" "$out"; fi
}
flips "current-head" 's/\[ "\$commit" = "\$head" \]/true/' success alice "alice=write boss=admin" "$(review boss APPROVED "$OLD")"
CASE_FORK=true FAKE_COMMITS_JSON='[{"author": {"login": "zed"}, "committer": {"login": "web-flow"}}]' flips "not-the-author" 's/\[ "\$\{login,,\} " != "\$\{AUTHOR,,\}" \] \|\| continue/true/; s/\[ "\$\{login,,\}" != "\$\{AUTHOR,,\}" \] \|\| continue/true/' success alice "alice=admin" "$(review alice APPROVED "$HEAD")"
flips "maintainer-role" 's/\[ "\$1" = "\$allowed" \]/true/' success alice "alice=write reader=read" "$(review reader APPROVED "$HEAD")"
flips "latest-review" 's/last\[\$1\] = \$0/last[NR] = $0/' success alice "alice=write boss=admin" "$(review boss APPROVED "$HEAD")" "$(review boss DISMISSED "$HEAD")"
CASE_SETUP='vouched "$MAINT"' CASE_FORK=true flips "fork-not-exempt" 's/if \[ "\$\{IS_FORK:\?\}" != .true. \]; then/if true; then/' success "$MAINT" "$MAINT=admin"
CASE_SETUP='vouched "$MAINT"' flips "exempt-author" 's/elif role_is_maintainer "\$AUTHOR"; then/elif false; then/' pending "$MAINT" "$MAINT=admin"
CASE_SETUP='marker "$HEAD" "v1;m=0;p=someone"' flips "lineage-flag" 's/\[ "\$M_FLAG" = 1 \]; then$/true; then/' success someone "someone=admin"
CASE_SETUP='marker "$HEAD" "v1;m=1;p=someone" github-actions' flips "app-made-marker" 's/ and \.app\.slug == \$ENV\.LINEAGE_APP//' success someone "someone=admin"
CASE_SETUP='marker "$HEAD" "v1;m=1;p=someone"' flips "app-token-read" 's/GH_TOKEN="\$LINEAGE_TOKEN" gh api --paginate "repos\/\$REPO\/commits/gh api --paginate "repos\/$REPO\/commits/' pending someone "someone=admin"
CASE_ACTION=opened CASE_SENDER=someone flips "app-token-write" 's/GH_TOKEN="\$LINEAGE_TOKEN" gh api "repos\/\$REPO\/check-runs"/gh api "repos\/$REPO\/check-runs"/' pending someone "someone=admin"
CASE_ACTION=synchronize CASE_SENDER=zed CASE_BEFORE="$OLD" CASE_SETUP='marker "$OLD" "v1;m=1;p=someone"; marker "$HEAD" "v1;m=1;p=someone"' flips "sender-is-maintainer" 's/if \[ "\$M_FLAG" = 1 \] && \[ "\$sender_m" = 1 \]; then m=1; fi/if [ "$M_FLAG" = 1 ]; then m=1; fi/' success someone "someone=admin zed=write"
CASE_ACTION=ready_for_review CASE_SENDER=zed flips "vouch-needs-a-maintainer" 's/^( *)m=\$sender_m$/\1m=1/' success someone "someone=admin zed=write"
CASE_ACTION=synchronize CASE_SENDER=someone CASE_BEFORE="$OLD" flips "parent-must-be-marked" 's/m=0$/m=1/' success someone "someone=admin"
CASE_ACTION=opened CASE_SENDER=someone FAKE_COMMIT_COUNT=300 CASE_SETUP='true' flips "commit-count-guard" 's/\[ "\$listed" != "\$cnt" \]/false/' success someone "someone=admin"
# THE APPROVER'S PUSHES ARE THE RECORDED SENDERS TOO (same class: a forged identity). The commits below name only the author.
fixtures "$(review pal APPROVED "$HEAD")"; marker "$HEAD" "v1;m=0;p=alice,pal"; FAKE_ROLES="alice=write pal=maintain" run_case alice
expect "a maintainer the marker records as a pusher is not counted as approver, whatever the commit metadata says" pending
fixtures "$(review pal APPROVED "$HEAD")"; marker "$HEAD" "v1;m=0;p=+"; FAKE_ROLES="alice=write pal=maintain" run_case alice
expect "a marker with unknown pushers (+) excludes every non-admin approver" pending
fixtures "$(review boss APPROVED "$HEAD")"; marker "$HEAD" "v1;m=0;p=+"; FAKE_ROLES="alice=write boss=admin" run_case alice
expect "but an admin approver still counts when the pushers are unknown" success
fixtures "$(review pal APPROVED "$HEAD")"; marker "$HEAD" "v1;m=0;p=alice"; FAKE_ROLES="alice=write pal=maintain" run_case alice
expect "a maintainer who did not push counts" success
FAKE_COMMIT_COUNT=300 fixtures "$(review pal APPROVED "$HEAD")"; FAKE_ROLES="alice=write pal=maintain" run_case alice
expect "a commit list that overflows excludes every non-admin approver too" pending
CASE_SETUP='marker "$HEAD" "v1;m=0;p=alice,pal"' flips "recorded-pushers" 's/^ *pushers="\$pushers".*$/:/' success alice "alice=write pal=maintain" "$(review pal APPROVED "$HEAD")"
CASE_SETUP='marker "$HEAD" "v1;m=0;p=+"' flips "unknown-pushers" 's/pushed="\$pushers_all"/pushed=""/' success alice "alice=write pal=maintain" "$(review pal APPROVED "$HEAD")"
# A DELETED FORK reads as a fork: `head.repo` is null, and null != the repository name is true in the expression, never an exemption.
if [ "$(grep -c 'IS_FORK: ${{ github.event.pull_request.head.repo.full_name != github.repository }}' "$wf")" = 2 ]; then pass "both steps derive IS_FORK from 'head.repo.full_name != repository', so a deleted fork (null) is a fork"; else fail "IS_FORK is not derived by that comparison in both steps"; fi
if ! grep -q 'MAINTAINER_LOGIN' "$wf"; then pass "the workflow carries no MAINTAINER_LOGIN"; else fail "MAINTAINER_LOGIN is back in the workflow"; fi
FAKE_COMMITS_JSON='[{"author": {"login": "boss"}, "committer": {"login": "web-flow"}}]' flips "not-a-pusher" 's/if \[ -n "\$pushed" \]; then/if false; then/' success alice "alice=write boss=maintain" "$(review boss APPROVED "$HEAD")"
FAKE_COMMITS_JSON="[{\"author\": {\"login\": \"$MAINT\"}, \"committer\": {\"login\": \"web-flow\"}}]" flips "admin-may-approve-after-a-push" 's/\|\| pushed=..$/|| true/' pending alice "alice=write $MAINT=admin" "$(review "$MAINT" APPROVED "$HEAD")"
FAKE_ROLE_FAIL=aflaky flips "unreadable-approver-skips" 's/unreadable="\$login"/unreadable="$login"; break/' pending alice "alice=write boss=admin" "$(review aflaky APPROVED "$HEAD")" "$(review boss APPROVED "$HEAD")"
flips "approved-state" 's/\[ "\$state" = .APPROVED. \] \|\| continue/true/' success alice "alice=write boss=admin" "$(review boss CHANGES_REQUESTED "$HEAD")"

echo
if [ "$failures" -gt 0 ]; then echo "$failures of $((passes + failures)) maintainer-approval assertion(s) FAILED"; exit 1; fi
echo "all $passes maintainer-approval assertions passed"
