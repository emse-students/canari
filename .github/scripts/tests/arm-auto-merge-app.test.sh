#!/usr/bin/env bash
# shellcheck disable=SC2016,SC2018,SC2019,SC2015,SC2209 # sed programs are literal on purpose; logins are ASCII
#
# Self-tests for the ONE pull request from the `canari-auto-merge` App that `arm-auto-merge.yml`
# arms: the lockfile refresh `cargo-lock-refresh.sh` opens (WP-RUST-LOCK-AUTOMERGE, 2026-10-18).
#
# WHAT THIS PINS IS THE ALLOWLIST'S EDGES, because the workflow arms a merge nobody reads: an App
# pull request from any other branch, touching any other file, carrying any commit that is not the
# original's signed Dependabot commit re-committed by the App (or the App's own lock commit), or
# whose manifest change is not the one Dependabot signed, must NOT be armed - and one that WAS armed
# is disarmed. Everything that was armed before (Dependabot, a collaborator) still is.
#
# The workflow checks nothing out, so its logic cannot be a script in the tree. This test therefore
# EXTRACTS the `run:` block of the `Decide whether this author may be armed` step from the YAML and
# runs that very text against a fake `gh` serving JSON fixtures shaped like the real API answers
# (read off #296, 2026-08-31), with every `--jq` the step passes run by the real jq. What is tested
# is what ships, not a copy of it.
#
# Usage: .github/scripts/tests/arm-auto-merge-app.test.sh   (no arguments, no network)
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
wf="$here/../../workflows/arm-auto-merge.yml"
ROOT="$(cd "$here/../../.." && pwd)"
work="$(mktemp -d)"
# A drive-style path where the shell has one (Git Bash on Windows): a native jq or bash child cannot
# read a /tmp path the MSYS layer would otherwise have to convert for it.
work="$(cd "$work" && { pwd -W 2>/dev/null || pwd; })"
trap 'rm -rf "$work"' EXIT
failures=0
passes=0

command -v jq >/dev/null 2>&1 || {
  echo "FAIL jq is required by the arming step and by this test"
  exit 1
}

pass() {
  echo "ok   $1"
  passes=$((passes + 1))
}
fail() {
  echo "FAIL $1"
  shift
  [ $# -gt 0 ] && printf '%s\n' "$*" | sed 's/^/     /'
  failures=$((failures + 1))
}

# The step's script: lines after its `- name:` ... `run: |`, up to the next step, de-indented.
awk '
  /^      - name: Decide whether this author may be armed/ { inside = 1; next }
  inside && /^      - name:/ { exit }
  inside && /^        run: \|/ { inrun = 1; next }
  inside && inrun { sub(/^          /, ""); print }
' "$wf" >"$work/step.raw"

if ! grep -q 'canari-auto-merge\[bot\]' "$work/step.raw"; then
  fail "the authz step's run block could not be extracted - the test and the workflow disagree"
  exit 1
fi

# THE BINDING ITSELF IS ASSERTED, because the cases below hand `IS_DEPENDABOT` to the script and so
# would pass whatever the workflow binds it to: there is one binding, and it is the author test.
# shellcheck disable=SC2016  # `${{ }}` is GitHub Actions syntax and is matched literally
want_binding='IS_DEPENDABOT: ${{ github.event.pull_request.user.login == '"'"'dependabot[bot]'"'"' }}'
bindings="$(grep -E '^ *IS_DEPENDABOT:' "$wf" | sed 's/^ *//')"
if [ "$bindings" = "$want_binding" ]; then
  pass "IS_DEPENDABOT is bound once, to the pull request author being dependabot[bot]"
else
  fail "IS_DEPENDABOT is not bound exactly once to the author test" "$bindings"
fi

# The step reads `$IS_DEPENDABOT`, which its `env:` sets from a GitHub expression; the run passes
# the value the case names. A script that still carries an expression would fail on it here.
make_script() {
  # shellcheck disable=SC2016  # `${{` is GitHub Actions syntax and is matched literally
  if grep -q '\${{' "$work/step.raw"; then
    fail "the authz step's run block carries a GitHub expression; it must read it from env"
    exit 1
  fi
  cp "${STEP_RAW:-$work/step.raw}" "$work/step.sh"
}

mkdir -p "$work/bin"
wbin="$(cd "$work/bin" && pwd)" # the POSIX form: a drive letter would split PATH at its colon
cat >"$work/bin/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_LOG"
[ "${FAKE_API_FAIL:-}" = 1 ] && [ "$1" = api ] && { echo "HTTP 500" >&2; exit 1; }
jqexpr=''
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && jqexpr="${args[$((i + 1))]}"
done
serve() { if [ -n "$jqexpr" ]; then jq -r "$jqexpr" "$1"; else cat "$1"; fi; }
case "$1 ${2:-}" in
  api*/permission)
    # FAKE_PERMS="login=perm login=perm" answers per login; FAKE_PERMISSION is the fallback.
    login="$(sed 's#.*/collaborators/\(.*\)/permission#\1#' <<<"$2")"
    for kv in ${FAKE_PERMS:-}; do [ "${kv%%=*}" = "$login" ] && { echo "${kv#*=}"; exit 0; }; done
    echo "${FAKE_PERMISSION:-read}"
    ;;
  api*)
    if [ "$2" = repos/o/r/pulls/5 ] && [ -n "${FAKE_HEAD_SEQ:-}" ]; then
      echo x >>"$FIX/.hc"; n="$(wc -l <"$FIX/.hc")"
      read -r -a seq <<<"$FAKE_HEAD_SEQ"; [ "$n" -gt "${#seq[@]}" ] && n="${#seq[@]}"
      echo "${seq[$((n - 1))]}"; exit 0
    fi
    key="$(printf '%s' "$2" | sed 's#^repos/o/r/##; s#[/?=&]#_#g')"
    [ -f "$FIX/$key.json" ] || { echo "HTTP 404 $2" >&2; exit 1; }
    serve "$FIX/$key.json"
    ;;
  "pr view") [ "${FAKE_VIEW_FAIL:-}" = 1 ] && { echo "HTTP 502" >&2; exit 1; }; serve "$FIX/armed.json" ;;
  "pr merge") ;;
esac
SH
chmod +x "$work/bin/gh"
# The runner's jq writes LF. A Windows jq writes CRLF, and the step would read every commit id as
# `<sha>\r` - a test-host artefact, so the shim gives the step the runner's line endings.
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

DEP_EMAIL='49699333+dependabot[bot]@users.noreply.github.com'
APP='canari-auto-merge[bot]'
# THE TWO NAMES THE WORKFLOW DECIDES ON are read from its own top-level env, so a login or a label
# edited there is what these cases run against (one place, asserted by B37a).
MAINT="$(sed -n 's/^  MAINTAINER_LOGIN: *//p' "$wf")"
READY="$(sed -n 's/^  READY_LABEL: *//p' "$wf")"
export READY_LABEL="$READY"
REF='deps/lock-refresh/cargo/dependabot-12'
MSG=$'chore(deps): bump serde\n\n---\nupdated-dependencies:\n- dependency-name: serde\n  dependency-version: 1.0.5\n...\n'

# A commit as the API answers it: login (or null), address, committer login, signature verdict.
commit() { # <sha> <author login|null> <address> <committer login> <verified> <message>
  jq -n --arg s "$1" --arg a "$2" --arg e "$3" --arg c "$4" --argjson v "$5" --arg m "$6" \
    '{sha: $s, author: (if $a == "null" then null else {login: $a} end), committer: {login: $c},
      commit: {message: $m, author: {email: $e}, verification: {verified: $v}}}'
}

O1="$(printf 'a%.0s' {1..40})"
M1="$(printf 'b%.0s' {1..40})"
M2="$(printf 'c%.0s' {1..40})"
CRATES='source = \"registry+https://github.com/rust-lang/crates.io-index\"'
# Dependabot's manifest change, as one commit carries it and as a cherry-pick onto a newer main
# carries it (other line numbers, other context, the same changed lines).
TOML_ORIG='@@ -3,2 +3,2 @@\n [dependencies]\n-serde = \"1.0.0\"\n+serde = \"1.0.5\"'
TOML_PICK='@@ -7,3 +7,3 @@\n [dependencies]\n-serde = \"1.0.0\"\n+serde = \"1.0.5\"\n tokio = \"1\"'
LOCK_WASM="@@ -10,3 +10,3 @@\n name = \\\"serde\\\"\n-version = \\\"1.0.0\\\"\n+version = \\\"1.0.5\\\"\n $CRATES"
LOCK_TAURI="@@ -10,3 +10,7 @@\n name = \\\"serde\\\"\n-version = \\\"1.0.0\\\"\n+version = \\\"1.0.5\\\"\n $CRATES\n+\n+[[package]]\n+name = \\\"itoa\\\"\n+version = \\\"1.0.0\\\"\n+$CRATES"

# fixtures: the well-formed case, which each case below then breaks in exactly one place.
fixtures() {
  rm -rf "$work/fix"
  mkdir -p "$work/fix"
  F="$work/fix"
  echo '{"user": {"login": "dependabot[bot]"}, "head": {"ref": "dependabot/cargo/frontend/mls-core/serde-1.0.5"}}' >"$F/pulls_12.json"
  commit "$O1" 'dependabot[bot]' "$DEP_EMAIL" web-flow true "$MSG" | jq -s . >"$F/pulls_12_commits_per_page_100.json"
  {
    commit "$M1" 'dependabot[bot]' "$DEP_EMAIL" "$APP" false "$MSG"
    commit "$M2" "$APP" '323531864+canari-auto-merge[bot]@users.noreply.github.com' "$APP" false 'chore(deps): refresh the committed lockfiles for #12'
  } | jq -s . >"$F/pulls_5_commits_per_page_100.json"
  echo "{\"files\": [{\"filename\": \"frontend/mls-core/Cargo.toml\", \"patch\": \"$TOML_ORIG\"}]}" >"$F/commits_$O1.json"
  echo "{\"files\": [{\"filename\": \"frontend/mls-core/Cargo.toml\", \"patch\": \"$TOML_PICK\"}]}" >"$F/commits_$M1.json"
  echo "{\"files\": [{\"filename\": \"frontend/mls-wasm/Cargo.lock\", \"patch\": \"$LOCK_WASM\"}, {\"filename\": \"frontend/src-tauri/Cargo.lock\", \"patch\": \"$LOCK_TAURI\"}]}" >"$F/commits_$M2.json"
  echo "[{\"filename\": \"frontend/mls-core/Cargo.toml\", \"patch\": \"$TOML_ORIG\"}]" >"$F/pulls_12_files_per_page_100.json"
  echo "[{\"filename\": \"frontend/mls-core/Cargo.toml\", \"patch\": \"$TOML_PICK\"},
         {\"filename\": \"frontend/mls-wasm/Cargo.lock\", \"patch\": \"$LOCK_WASM\"},
         {\"filename\": \"frontend/src-tauri/Cargo.lock\", \"patch\": \"$LOCK_TAURI\"}]" >"$F/pulls_5_files_per_page_100.json"
  for j in "$F"/*.json; do jq -e . "$j" >/dev/null || echo "FIXTURE BROKEN: $j"; done
  echo '{"autoMergeRequest": null}' >"$F/armed.json"
  echo '[]' >"$F/issues_5_events_per_page_100.json"
  echo "{\"head\": {\"sha\": \"$M2\"}}" >"$F/pulls_5.json"
}
edit() { # <fixture> <jq filter> - break the well-formed case in one place
  jq "$2" "$work/fix/$1.json" >"$work/fix/tmp" && mv "$work/fix/tmp" "$work/fix/$1.json"
}

# run_case <dependabot expr> <author> <head ref>  (FAKE_* in the environment) -> sets $out, $st
run_case() {
  make_script
  : >"$work/output"
  : >"$work/gh.log"
  : >"$work/summary"
  out="$(cd "$work" && PATH="$wbin:$PATH" GITHUB_OUTPUT="$work/output" IS_DEPENDABOT="$1" IS_FORK="${CASE_FORK:-false}" REPO=o/r PR=5 MAINTAINER_LOGIN="$MAINT" READY_LABEL="$READY" GITHUB_STEP_SUMMARY="$work/summary" AUTHOR="$2" HEAD_REF="$3" GH_TOKEN=x \
    HEAD_SHA="${CASE_HEAD:-$M2}" EVENT_ACTION="${CASE_ACTION:-synchronize}" APPROVED="${CASE_APPROVED-true}" APPROVED_HEAD="${CASE_APPROVED_HEAD:-${CASE_HEAD:-$M2}}" FIX="$work/fix" FAKE_GH_LOG="$work/gh.log" bash "$work/step.sh" 2>&1)"
  st=$?
}
# Armed: by the shared step (`armable=true`), or - the App's path - by the step itself, bound to the
# event's head commit.
armed() { grep -qx 'armable=true' "$work/output" || grep -q -- '^pr merge 5 --auto' "$work/gh.log"; }
# The App's refresh is handed to the ONE shared arming step (head-bound, B32; merges at once when
# already mergeable, B33), so "armed on the head" is the guard's verdict and no arming call of its own.
app_armed_on_head() { grep -qx 'armable=true' "$work/output" && ! grep -q -- '^pr merge' "$work/gh.log"; }
not_armed() { # <name>
  if [ "$st" = 0 ] && ! armed; then pass "$1"; else fail "$1 (exit $st)" "$out"; fi
}

# ── B1: the one thing that IS armed ───────────────────────────────────────────────────────────────
fixtures
run_case false "$APP" "$REF"
if [ "$st" = 0 ] && app_armed_on_head; then pass "B1 the App's lockfile refresh of a signed Dependabot pull request is armed, on the event's head commit only"; else fail "B1 the well-formed refresh was not armed on its head commit" "$out" "$(cat "$work/gh.log")"; fi

# ── B2-B3: the branch ─────────────────────────────────────────────────────────────────────────────
fixtures
run_case false "$APP" 'feat/anything'
not_armed "B2 the App from any other branch is not armed"
# shellcheck disable=SC2016 # the dollar sign is the payload, kept literal on purpose
for ref in 'deps/lock-refresh/cargo/dependabot-12;touch PWNED' 'deps/lock-refresh/cargo/dependabot-$(touch PWNED)' \
  $'deps/lock-refresh/cargo/dependabot-12\nx' 'deps/lock-refresh/cargo/dependabot-012' 'deps/lock-refresh/npm/dependabot-12'; do
  run_case false "$APP" "$ref"
  # The TWO calls before the branch is read are the owner's-files check and the head it describes,
  # by pull request number only (B32); nothing derived from the branch name reaches the API.
  if [ "$st" = 0 ] && ! armed && [ ! -e "$work/PWNED" ] && ! grep '^api' "$work/gh.log" |
    grep -vxF -e 'api repos/o/r/pulls/5/files?per_page=100 --paginate --jq .[] | [.filename, (.previous_filename // "")] | @tsv' \
      -e 'api repos/o/r/pulls/5 --jq .head.sha' | grep . >/dev/null; then
    pass "B3 a hostile or foreign refresh branch is refused before any API call it names: $(printf '%q' "$ref")"
  else
    fail "B3 the branch $(printf '%q' "$ref") was not refused cleanly (exit $st)" "$out"
  fi
done

# ── B4-B8: the original must be Dependabot's, every commit signed ─────────────────────────────────
fixtures
edit pulls_12 '.user.login = "someone"'
run_case false "$APP" "$REF"
not_armed "B4 an original that is not Dependabot's pull request is not armed"
fixtures
edit pulls_12_commits_per_page_100 '.[0].commit.verification.verified = false'
run_case false "$APP" "$REF"
not_armed "B5 an original commit GitHub did not sign is not armed"
fixtures
edit pulls_12_commits_per_page_100 '.[0].author = null | .[0].commit.author.email = "dependabot@lookalike.example"'
run_case false "$APP" "$REF"
not_armed "B6 a lookalike - the name without Dependabot's address and login - is not armed"
fixtures
edit pulls_12_commits_per_page_100 '.[0].committer.login = "someone"'
run_case false "$APP" "$REF"
not_armed "B7 an original commit committed by someone other than web-flow is not armed"
fixtures
edit pulls_12_commits_per_page_100 '. += [{sha: ("e" * 40), author: {login: "github-actions[bot]"}, committer: {login: "web-flow"}, commit: {message: "Merge branch main", author: {email: "41898282+github-actions[bot]@users.noreply.github.com"}, verification: {verified: true}}}]'
echo '{"files": []}' >"$work/fix/commits_$(printf 'e%.0s' {1..40}).json"
run_case false "$APP" "$REF"
not_armed "B8 the real #296 shape - a signed github-actions merge commit on the original - is not armed"

# ── B9-B12: this pull request must be the original's commits plus the App's one ───────────────────
fixtures
edit pulls_5_commits_per_page_100 '. += [{sha: ("d" * 40), author: {login: "a-person"}, committer: {login: "a-person"}, commit: {message: "tweak", author: {email: "p@x"}, verification: {verified: false}}}]'
echo '{"files": []}' >"$work/fix/commits_$(printf 'd%.0s' {1..40}).json"
run_case false "$APP" "$REF"
not_armed "B9 a person's commit pushed onto the refresh is not armed"
fixtures
edit pulls_5_commits_per_page_100 '.[0].commit.message = "chore(deps): bump serde, honest"'
run_case false "$APP" "$REF"
not_armed "B10 a carried commit whose message is not the original's is not armed"
fixtures
edit pulls_5_commits_per_page_100 '.[0].committer.login = "a-person"'
run_case false "$APP" "$REF"
not_armed "B11 a carried commit re-committed by anyone but the App is not armed"
fixtures
edit pulls_5_commits_per_page_100 '.[1].author = {login: "dependabot[bot]"}'
run_case false "$APP" "$REF"
not_armed "B12 a last commit that is not the App's own is not armed"

# ── B13-B16: the files ────────────────────────────────────────────────────────────────────────────
for f in 'frontend/src/app.ts' 'Cargo.lockx' 'notCargo.toml' 'frontend/Cargo.toml.bak' '.github/workflows/ci.yml' 'frontend/mls-core/build.rs'; do
  fixtures
  edit pulls_5_files_per_page_100 ". += [{filename: \"$f\"}]"
  run_case false "$APP" "$REF"
  not_armed "B13 '$f' is not a dependency file"
done
fixtures
edit pulls_5_files_per_page_100 '.[0].patch = "@@ -7,3 +7,3 @@\n-serde = \"1.0.0\"\n+serde = \"1.0.9\""'
run_case false "$APP" "$REF"
not_armed "B14 a manifest change that is not the one Dependabot signed is not armed"
fixtures
edit pulls_5_files_per_page_100 '. += [{filename: "apps/chat-gateway/Cargo.toml", patch: "@@ -1 +1 @@\n+evil = { git = \"https://example.invalid/x\" }"}]'
run_case false "$APP" "$REF"
not_armed "B15 a manifest the original never touched is not armed"
fixtures
edit pulls_5_files_per_page_100 'del(.[0].patch)'
run_case false "$APP" "$REF"
not_armed "B16 a manifest diff the API will not show is not armed (unknown is not equal)"

# ── B17-B18: an unreadable answer, and a refusal after the arming ─────────────────────────────────
fixtures
FAKE_API_FAIL=1 run_case false "$APP" "$REF"
if [ "$st" != 0 ] && ! armed; then pass "B17 an unreadable API answer FAILS the run and arms nothing"; else fail "B17 an API failure armed or passed (exit $st)" "$out"; fi
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
edit pulls_5_files_per_page_100 '. += [{filename: "frontend/src/app.ts"}]'
run_case false "$APP" "$REF"
if [ "$st" = 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B18 an ARMED refresh that no longer satisfies the allowlist is DISARMED"
else
  fail "B18 an armed refresh that fails the allowlist kept its arming (exit $st)" "$out" "$(cat "$work/gh.log")"
fi

# ── B21-B27: the review of #2135 ──────────────────────────────────────────────────────────────────
# F2: an answer that cannot be read on a `synchronize` must not leave the old arming standing.
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
FAKE_API_FAIL=1 run_case false "$APP" "$REF"
if [ "$st" != 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B21 an unreadable API answer DISARMS (best effort) and fails the run"
else
  fail "B21 an unreadable answer left the arming standing (exit $st)" "$out" "$(cat "$work/gh.log")"
fi
fixtures
edit pulls_5_files_per_page_100 '. += [{filename: "frontend/src/app.ts"}]'
FAKE_VIEW_FAIL=1 run_case false "$APP" "$REF"
if ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B22 a refusal whose arming state cannot be read disarms anyway"
else
  fail "B22 a refusal with an unreadable arming state did not disarm (exit $st)" "$out" "$(cat "$work/gh.log")"
fi

# F3: a carried commit is compared by PATCH with the original, not by message.
fixtures
jq '.files[0].patch = "@@ -7,3 +7,3 @@\n-serde = \"1.0.0\"\n+serde = \"1.0.9\""' "$work/fix/commits_$M1.json" >"$work/fix/tmp" && mv "$work/fix/tmp" "$work/fix/commits_$M1.json"
run_case false "$APP" "$REF"
not_armed "B23 a carried commit with the original's MESSAGE but another patch is not armed"
fixtures
edit pulls_5_files_per_page_100 '.[2].patch += "\n+source = \"git+https://example.invalid/evil#abc\""'
run_case false "$APP" "$REF"
not_armed "B24 a lockfile gaining a git source is not armed"
fixtures
edit pulls_5_files_per_page_100 '.[2].patch += "\n+source = \"registry+https://example.invalid/index\""'
run_case false "$APP" "$REF"
not_armed "B24b a lockfile gaining another registry is not armed"
fixtures
edit pulls_5_files_per_page_100 '.[1].patch = "@@ -40,3 +40,3 @@\n name = \"tauri\"\n-version = \"2.11.1\"\n+version = \"2.99.0\""'
run_case false "$APP" "$REF"
not_armed "B25 a lockfile moving tauri is not armed"
fixtures
edit pulls_5_files_per_page_100 '.[2].patch += "\n+[[package]]\n+name = \"wry\"\n+version = \"0.50.0\""'
run_case false "$APP" "$REF"
not_armed "B25b a lockfile adding wry is not armed"
fixtures
edit pulls_5_files_per_page_100 'del(.[2].patch)'
run_case false "$APP" "$REF"
not_armed "B26 a lockfile diff the API will not show is not armed"
fixtures
edit pulls_5_commits_per_page_100 '.[1].commit.author.email = "somebody@else.example"'
run_case false "$APP" "$REF"
if [ "$st" = 0 ] && app_armed_on_head; then
  pass "B27 the App commit's ADDRESS is not what is relied on: its content is (armed on content alone)"
else
  fail "B27 the arming depended on an address after all (exit $st)" "$out"
fi

# ── B28-B31: the second review of #2135 ───────────────────────────────────────────────────────────
# H2: the evaluation is of ONE head commit. An event whose head is not the one the commit list ends
# on (the branch moved between the event and the reads) is refused - the run for the new head decides.
fixtures
CASE_HEAD="$(printf 'f%.0s' {1..40})" run_case false "$APP" "$REF"
not_armed "B28 a head commit other than the event's is not armed"
fixtures
CASE_HEAD='not-a-sha' run_case false "$APP" "$REF"
not_armed "B28b an event without a well-formed head commit id is not armed"
# A commit list longer than this check reads is refused, not truncated.
fixtures
# shellcheck disable=SC2016 # `$i` is a jq variable, not a shell one
edit pulls_5_commits_per_page_100 '[range(19) as $i | .[0] | .sha = ("1" * 39 + ($i | tostring | .[-1:]))] + .'
run_case false "$APP" "$REF"
if [ "$st" = 0 ] && ! armed && grep -q 'longer than this check reads' <<<"$out"; then
  pass "B29 21 commits on the refresh is refused before any per-commit read"
else
  fail "B29 21 commits were not refused as too long (exit $st)" "$out"
fi
# The sparse index is crates.io too.
fixtures
edit pulls_5_files_per_page_100 '.[2].patch += "\n+\n+[[package]]\n+name = \"ryu\"\n+version = \"1.0.0\"\n+source = \"sparse+https://index.crates.io/\""'
run_case false "$APP" "$REF"
if [ "$st" = 0 ] && app_armed_on_head; then pass "B30 a lockfile gaining the SPARSE crates.io index is armed"; else fail "B30 the sparse crates.io index was refused (exit $st)" "$out"; fi
# H1: a TOML key is a key whatever its spacing or quoting.
for line in '+source=\"git+https://example.invalid/evil#abc\"' '+ source = \"git+https://example.invalid/evil#abc\"' \
  '+\"source\" = \"git+https://example.invalid/evil#abc\"'; do
  fixtures
  edit pulls_5_files_per_page_100 ".[2].patch += \"\\n$line\""
  run_case false "$APP" "$REF"
  if [ "$st" = 0 ] && ! armed && grep -q 'not crates.io' <<<"$out"; then
    pass "B31 a foreign source spelled $line is refused as one"
  else
    fail "B31 the foreign source $line was not refused as one (exit $st)" "$out"
  fi
done
for line in '+name=\"tauri\"' '+ name = \"wry\"' "+'name' = 'tao'"; do
  fixtures
  edit pulls_5_files_per_page_100 ".[2].patch += \"\\n+[[package]]\\n$line\\n+version = \\\"9.0.0\\\"\""
  run_case false "$APP" "$REF"
  if [ "$st" = 0 ] && ! armed && grep -q 'Tauri runtime' <<<"$out"; then
    pass "B31b a runtime crate spelled $line is refused as one"
  else
    fail "B31b the runtime crate $line was not refused as one (exit $st)" "$out"
  fi
done

# ── B19: everything that was armed before still is, and nothing else new is ───────────────────────
fixtures
run_case true 'dependabot[bot]' 'dependabot/cargo/x'
if [ "$st" = 0 ] && armed; then pass "B19 Dependabot is still armed"; else fail "B19 Dependabot is no longer armed" "$out"; fi
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && armed; then pass "B19 the maintainer's own pull request is still armed, label or not"; else fail "B19 the maintainer is no longer armed" "$out"; fi
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=read run_case false 'a-stranger' 'fix/x'
not_armed "B19 a login without write access is not armed"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=read run_case false 'some-other-app[bot]' "$REF"
not_armed "B19 another bot on the refresh branch name is not armed"

# ── B32: a pull request that approves a held migration is merged by the owner's hand, never armed ─
# infrastructure/migration-approvals.txt is the owner's yes to a migration the deploy would otherwise
# refuse; armed, it would merge itself on a green CI and the yes would be anybody's (review of #2873).
APPROVALS='infrastructure/migration-approvals.txt'
fixtures
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
run_case true 'dependabot[bot]' 'dependabot/cargo/x'
if [ "$st" = 0 ] && ! armed && grep -q 'merged by the OWNER' <<<"$out"; then pass "B32 Dependabot touching the approvals file is not armed, and the run says why"; else fail "B32 Dependabot touching the approvals file was armed (exit $st)" "$out"; fi
fixtures
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=admin run_case false 'an-admin' 'chore/approve-042'
not_armed "B32 even an admin's pull request touching the approvals file is not armed"
fixtures
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
run_case false "$APP" "$REF"
not_armed "B32 the App's refresh touching the approvals file is not armed"
fixtures
edit pulls_5_files_per_page_100 ". += [{filename: \"elsewhere.txt\", previous_filename: \"$APPROVALS\"}]"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
not_armed "B32 a pull request that RENAMES the approvals file away is not armed either"
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B32 a push that adds the approvals file to an ARMED pull request DISARMS it"
else
  fail "B32 an armed pull request kept its arming after the approvals file was added (exit $st)" "$out" "$(cat "$work/gh.log")"
fi
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_API_FAIL=1 FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" != 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B32 an unreadable file list fails the run, arms nothing and disarms"
else
  fail "B32 an unreadable file list armed or passed (exit $st)" "$out"
fi

# The judge and everything that decides what an approval means are the owner's files too (second
# review of #2873): a pull request weakening the classifier would otherwise merge itself.
for owned in infrastructure/lib/migration-hold.sh infrastructure/lib/migrations.sh infrastructure/deploy/deploy-environment.sh infrastructure/backup/dump-auth-db.sh .github/scripts/release-preflight.sh .github/scripts/lib/release-preconditions.sh .github/workflows/arm-auto-merge.yml CODEOWNERS .github/CODEOWNERS docs/CODEOWNERS; do
  fixtures
  edit pulls_5_files_per_page_100 ". += [{filename: \"$owned\"}]"
  # shellcheck disable=SC2209 # a per-call variable for a shell function
  FAKE_PERMISSION=admin run_case false 'an-admin' 'fix/x'
  if [ "$st" = 0 ] && ! armed && grep -qF "changes $owned" <<<"$out"; then pass "B32 a pull request touching $owned is not armed"; else fail "B32 a pull request touching $owned was armed (exit $st)" "$out"; fi
done
# AN ARMING MADE BY HAND is an event now (auto_merge_enabled): on the owner's files it is undone,
# anywhere else it is left alone and not repeated.
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
# shellcheck disable=SC2209 # a per-call variable for a shell function
CASE_ACTION=auto_merge_enabled FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; then
  pass "B32 a hand-made arming (auto_merge_enabled) of a pull request touching the approvals file is DISARMED"
else
  fail "B32 a hand-made arming of an approvals pull request stayed (exit $st)" "$out" "$(cat "$work/gh.log")"
fi
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
CASE_ACTION=auto_merge_enabled FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && ! grep -q '^pr merge' "$work/gh.log" && ! grep -q 'permission' "$work/gh.log"; then
  pass "B32 a hand-made arming elsewhere is neither undone nor repeated, and asks nothing more"
else
  fail "B32 auto_merge_enabled on an ordinary pull request did something (exit $st)" "$out" "$(cat "$work/gh.log")"
fi
# GITHUB LISTS AT MOST 3000 FILES: a list at the cap may have cut the owner's file off.
fixtures
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
jq -n '[range(3000) | {filename: "f\(.).txt"}]' >"$work/fix/pulls_5_files_per_page_100.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" != 0 ] && ! armed && grep -q '^pr merge 5 --disable-auto' "$work/gh.log" && grep -q 'its cap' <<<"$out"; then
  pass "B32 a file list at GitHub's 3000 cap refuses, arms nothing and disarms"
else
  fail "B32 a file list at the cap was trusted (exit $st)" "$out"
fi
fixtures
jq -n '[range(2999) | {filename: "f\(.).txt"}]' >"$work/fix/pulls_5_files_per_page_100.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && armed; then pass "B32 2999 files, none the owner's, is armed as before"; else fail "B32 a 2999-file pull request was not armed (exit $st)" "$out"; fi
# THE PROTECTED LIST IS EXACTLY THESE ELEVEN PATHS, as the workflow ships it - a path dropped from it
# would silently become armable again. The final review of #2873 added the deploy, the dump, the
# release gate and the two other places GitHub reads a CODEOWNERS from.
wf_list="$(awk -v q="'" '$0 ~ "^owner_files=" q { inside = 1; sub("^owner_files=" q, "") } inside { line = $0; done = sub(q "$", "", line); sub(/^[ \t]+/, "", line); print line; if (done) exit }' "$work/step.raw" | sort)"
want_list="$(printf '%s\n' infrastructure/migration-approvals.txt infrastructure/lib/migration-hold.sh infrastructure/lib/migrations.sh \
  infrastructure/deploy/deploy-environment.sh infrastructure/backup/dump-auth-db.sh .github/scripts/release-preflight.sh \
  .github/scripts/lib/release-preconditions.sh .github/workflows/arm-auto-merge.yml CODEOWNERS .github/CODEOWNERS docs/CODEOWNERS | sort)"
if [ "$wf_list" = "$want_list" ]; then
  pass "B32 the workflow protects exactly the 11 owner's paths"
else
  fail "B32 the workflow's protected list is not the 11 owner's paths" "workflow: $wf_list"
fi
# THE LIST DESCRIBES THE HEAD THAT IS ARMED: a head that moved after the event is not armed here.
fixtures
echo "{\"head\": {\"sha\": \"$O1\"}}" >"$work/fix/pulls_5.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q 'its head moved since this event' <<<"$out"; then
  pass "B32 a head that moved since the event is not armed - the run for the new head decides"
else
  fail "B32 a pull request whose head moved was armed on a file list of another head (exit $st)" "$out"
fi
# #4798: a push made while the pull request was a DRAFT skipped its run; `gh pr ready` then carried the
# PREVIOUS head. The ready event is the last one coming, so it judges the CURRENT head and arms on it.
fixtures
echo "{\"head\": {\"sha\": \"$M2\"}}" >"$work/fix/pulls_5.json"
# shellcheck disable=SC2209 # a per-call variable for a shell function
CASE_HEAD="$O1" CASE_ACTION=ready_for_review FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && armed && grep -qx "head_sha=$M2" "$work/output"; then
  pass "B32 a stale head on the ready event is judged as the current head and armed on it (#4798)"
else
  fail "B32 a ready event with a stale head left the pull request unarmed (exit $st)" "$out"
fi
# The same stale head on any other event keeps the handoff (a push to a ready pull request raises its own run).
CASE_HEAD="$O1" CASE_ACTION=opened FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && ! grep -q '^head_sha=' "$work/output"; then
  pass "B32 a stale head on a non-ready event still hands over to the run for the new head"
else
  fail "B32 a stale head on a non-ready event was judged here (exit $st)" "$out"
fi
# The head moves BETWEEN the two reads around the file list: the list may describe another head, so
# nothing is armed here (the run that push raised decides), whatever the event.
for act in synchronize ready_for_review; do
  fixtures
  # shellcheck disable=SC2209 # a per-call variable for a shell function
  CASE_HEAD="$M2" CASE_ACTION="$act" FAKE_HEAD_SEQ="$M2 $O1" FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
  if [ "$st" = 0 ] && ! armed && ! grep -q '^head_sha=' "$work/output" && grep -q 'its head moved while the file list was read' <<<"$out"; then
    pass "B32 a head that changes between the two reads is not armed, on $act"
  else
    fail "B32 a head that moved between the reads was judged ($act, exit $st)" "$out"
  fi
done
# An adopted head that is not a commit id fails closed, logged.
fixtures
CASE_HEAD="$O1" CASE_ACTION=ready_for_review FAKE_HEAD_SEQ="nothex nothex" FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" != 0 ] && ! armed && grep -q 'is not a commit id' <<<"$out"; then
  pass "B32 an adopted head that is not a commit id is refused, logged"
else
  fail "B32 a non-commit adopted head was not refused (exit $st)" "$out"
fi
# The App's refresh behind a stale ready event: the allowlist (commit list must end on the head) must
# see the ADOPTED head, so it is armed on it; judged on the stale one it would be refused.
fixtures
CASE_HEAD="$O1" CASE_ACTION=ready_for_review run_case false "$APP" "$REF"
if [ "$st" = 0 ] && app_armed_on_head && grep -qx "head_sha=$M2" "$work/output"; then
  pass "B32 the App's refresh behind a stale ready event is checked and armed on the adopted head"
else
  fail "B32 the App's refresh behind a stale ready event was not judged on the adopted head (exit $st)" "$out"
fi
# THE auto_merge_enabled RUN HAS ITS OWN CONCURRENCY GROUP: the arming this workflow makes raises that
# event, and a shared group would let the run it starts cancel the run that armed.
if grep -qE "^  group: arm-auto-merge-\\$\\{\\{ github.event.pull_request.number \\}\\}-\\$\\{\\{ github.event.pull_request.draft \\}\\}-\\$\\{\\{ github.event.action == 'auto_merge_enabled' \\}\\}" "$wf" &&
  grep -qE '^  cancel-in-progress: false$' "$wf"; then
  pass "B32 the auto_merge_enabled run has a concurrency group of its own"
else
  fail "B32 the auto_merge_enabled run shares the arming run's concurrency group - it would cancel the run that armed"
fi
if grep -qE '^ +types: \[[a-z_, ]*auto_merge_enabled[a-z_, ]*\]' "$wf"; then
  pass "B32 the workflow listens to auto_merge_enabled, so an arming made by hand is judged too"
else
  fail "B32 arm-auto-merge.yml does not listen to auto_merge_enabled"
fi
# THE ARMING NAMES THE HEAD THE GUARD JUDGED, AND IT CAN ONLY ARM: the mutation carries
# `expectedHeadOid` bound to HEAD_SHA, so a push between the guard and the merge step is refused
# instead of being armed on a file list read of another head. And NO `gh pr merge --auto` is left
# anywhere in the file: that command merges by itself when the pull request looks mergeable to it.
# shellcheck disable=SC2016 # the dollar signs are the workflow's own shell text, matched literally
{
  # Wherever the flag sits (first, last, before a `;`), and on a continued line too: the code is
  # read with its `\` continuations joined. `--disable-auto` is another flag and must not match.
  auto_re='gh pr merge( .*)? --auto([^-[:alnum:]]|$)'
  auto_lines="$(grep -vE '^ *#' "$wf" | sed -e ':a' -e '/\\$/N; s/\\\n */ /; ta' | grep -nE "$auto_re" || true)"
  spellings_ok=1
  for line in 'gh pr merge --auto --squash "$PR"' 'gh pr merge "$PR" --squash --auto;' 'x=$(gh pr merge "$PR" --auto)' 'if gh pr merge "$PR" --auto --squash; then'; do
    grep -qE "$auto_re" <<<"$line" || spellings_ok=0
  done
  grep -qE "$auto_re" <<<'gh pr merge "$PR" --disable-auto --repo "$REPO"' && spellings_ok=0
  if [ "$spellings_ok" = 1 ]; then
    pass "B32 the search for a leftover --auto finds it first, last, before a separator, and never takes --disable-auto for it"
  else
    fail "B32 the search for a leftover gh pr merge --auto misses a spelling, or matches --disable-auto"
  fi
  merge_step="$(awk '/^      - name: /{ step = $0 } step ~ /Ask GitHub to merge it/' "$wf")"
  if [ -z "$auto_lines" ]; then
    pass "B32 no gh pr merge --auto is left: nothing in the file lets gh choose between arming and merging"
  else
    fail "B32 a gh pr merge --auto call is back - gh merges by itself when the pull request looks mergeable to it" "$auto_lines"
  fi
  if grep -qF 'HEAD_SHA: ${{ steps.authz.outputs.head_sha || github.event.pull_request.head.sha }}' <<<"$merge_step" &&
    grep -qE '^          PR_NODE_ID: \$\{\{ github.event.pull_request.node_id \}\}$' <<<"$merge_step" &&
    grep -qF 'enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: SQUASH, expectedHeadOid: $oid})' <<<"$merge_step" &&
    grep -qF 'gh api graphql -f id="$PR_NODE_ID" -f oid="$HEAD_SHA" -f query=' <<<"$merge_step" &&
    grep -qE '^          if arm_only; then$' <<<"$merge_step"; then
    pass "B32 the arming is the mutation, squash, on the pull request and the head the guard judged (expectedHeadOid)"
  else
    fail "B32 the arming is not the enablePullRequestAutoMerge mutation pinned on the judged head"
  fi
}

# ── B33: a pull request that is ALREADY mergeable cannot be armed, so it is merged now ───────────
# GitHub refuses `--auto` on a clean or unstable pull request (#3202). The ordinary step must then
# read `mergeStateStatus` as data and merge on the judged head when `CI passed` is green on it.
awk '
  /^      - name: Ask GitHub to merge it/ { inside = 1; next }
  inside && /^      - name:/ { exit }
  inside && /^        run: \|/ { inrun = 1; next }
  inside && inrun { sub(/^          /, ""); print }
' "$wf" >"$work/merge.sh"
mkdir -p "$work/bin2"
# API-shaped answers, every `--jq` run by the real jq (through the CRLF shim in $work/bin).
cat >"$work/bin2/gh" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_LOG"
jqexpr=''
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [ "${args[$i]}" = --jq ] && jqexpr="${args[$((i + 1))]}"
done
# The <n>th call of one kind is answered by the <n>th word of its list; the last word repeats.
nth() { # <kind> <list>
  local n=0 words
  [ -f "$FAKE_DIR/$1.n" ] && n="$(cat "$FAKE_DIR/$1.n")"
  echo $((n + 1)) >"$FAKE_DIR/$1.n"
  read -ra words <<<"$2"
  [ "$n" -lt "${#words[@]}" ] || n=$((${#words[@]} - 1))
  printf '%s' "${words[$n]}"
}
case "$1 ${2:-}" in
  "api graphql")
    # The only mutation the step may send; anything else through GraphQL is a failure of the test.
    case "$*" in
      *enablePullRequestAutoMerge*) [ "$(nth auto "${FAKE_AUTO:-refused}")" = armed ] || { echo 'gh: a refusal whose prose decides nothing' >&2; exit 1; } ;;
      *) echo "UNEXPECTED graphql call" >&2; exit 97 ;;
    esac ;;
  "pr merge")
    case " $* " in
      # `gh pr merge --auto` would merge by itself here, as the real one does on a mergeable pull request.
      *" --auto "*) echo 'GH_CHOSE_TO_MERGE' >>"$FAKE_GH_LOG" ;;
      *) [ "$(nth now "${FAKE_NOW:-merged}")" = merged ] || { echo 'GraphQL: a refusal whose prose decides nothing' >&2; exit 1; } ;;
    esac ;;
  "pr view") case " $* " in
      *mergeStateStatus*)
        jq -n --arg p "$(nth state "${FAKE_PR_STATE:-OPEN}")" --arg s "$(nth mstate "${FAKE_STATES:-$FAKE_STATE}")" --argjson d "${FAKE_DRAFT:-false}" --arg h "${FAKE_HEAD:-$HEAD_SHA}" \
          '{state: $p, mergeStateStatus: $s, isDraft: $d, headRefOid: $h}' | jq -r "$jqexpr" ;;
      *) echo false ;;
    esac ;;
  api*git/ref/heads/main*) jq -n --arg s "$(nth base "${FAKE_BASES:-b0}")" '{object: {sha: $s}}' | jq -r "$jqexpr" ;;
  api*) printf '%s' "$FAKE_RUNS" | jq -r "$jqexpr" ;;
esac
SH
chmod +x "$work/bin2/gh"
wbin2="$(cd "$work/bin2" && pwd)"
# A check run as the API answers it: <id> <name> <app slug> <head sha> <conclusion|null>.
check_run() { jq -nc --argjson i "$1" --arg n "$2" --arg a "$3" --arg h "$4" --arg c "$5" \
  '{id: $i, name: $n, app: {slug: $a}, head_sha: $h, conclusion: (if $c == "null" then null else $c end)}'; }
runs() { jq -sc '{check_runs: .}'; }
GREEN="$(check_run 7 'CI passed' github-actions "$M2" success | runs)"
merge_case() { # <state> <check runs json> -> $out, $st
  : >"$work/gh.log"
  rm -rf "$work/fake" && mkdir "$work/fake"
  out="$(cd "$work" && PATH="$wbin2:$wbin:$PATH" GH_TOKEN=x REPO=o/r PR=5 PR_NODE_ID=NODE5 HEAD_SHA="$M2" BASE_REF=main FAKE_STATE="$1" FAKE_RUNS="$2" FAKE_DIR="$work/fake" FAKE_GH_LOG="$work/gh.log" bash "$work/merge.sh" 2>&1)"
  st=$?
  # Every call of every case, kept: B36 reads it whole.
  cat "$work/gh.log" >>"$work/gh.all"
}
merged_now() { grep -qxF "pr merge 5 --squash --match-head-commit $M2 --repo o/r" "$work/gh.log"; }
# A refusal is the step's own VERDICT, not any way of ending red: a crash before the gate (a read
# that failed, a broken fake) also exits non-zero and merges nothing, and would pass for one.
refused() { # <name>
  if [ "$st" != 0 ] && ! merged_now && grep -qF 'Could not arm auto-merge on #5 after 1 attempt(s), and it is not armed: state ' <<<"$out"; then
    pass "$1"
  else
    fail "$1 (merged, or the step passed, or it never reached its verdict)" "$out"
  fi
}
for state in CLEAN UNSTABLE; do
  merge_case "$state" "$GREEN"
  if [ "$st" = 0 ] && merged_now; then pass "B33 a $state pull request with CI passed green on its head is merged now, on that head"; else fail "B33 $state was not merged now" "$out"; fi
done
# UNKNOWN is "not computed yet": under the same reads it is merged on, and GitHub answers a real conflict itself.
merge_case UNKNOWN "$GREEN"
if [ "$st" = 0 ] && merged_now; then pass "B33 an UNKNOWN pull request with CI passed green on its head is merged now, on that head"; else fail "B33 UNKNOWN was not merged now" "$out"; fi
merge_case UNKNOWN '{"check_runs": []}'
refused "B33 an UNKNOWN pull request with no CI passed on the head is not merged"
merge_case UNKNOWN "$(check_run 7 'CI passed' github-actions "$M2" failure | runs)"
refused "B33 an UNKNOWN pull request with a red CI passed is not merged"
merge_case UNKNOWN "$(check_run 7 'CI passed' github-actions "$M2" null | runs)"
refused "B33 an UNKNOWN pull request with CI passed still running is not merged"
FAKE_DRAFT=true merge_case UNKNOWN "$GREEN"
refused "B33 an UNKNOWN pull request that is a draft is not merged"
FAKE_HEAD="$M1" merge_case UNKNOWN "$GREEN"
refused "B33 an UNKNOWN pull request whose head moved is not merged"
FAKE_NOW=refused merge_case UNKNOWN "$GREEN"
if [ "$st" != 0 ] && grep -qF 'GitHub refused to merge it now' <<<"$out"; then
  pass "B33 an UNKNOWN pull request GitHub refuses to merge (a real conflict) fails loudly, naming the refusal"
else
  fail "B33 a merge GitHub refused on an UNKNOWN pull request did not fail the step" "$out"
fi
merge_case UNSTABLE '{"check_runs": []}'
refused "B33 an UNSTABLE pull request with no CI passed on the head is not merged, and fails"
for state in BLOCKED BEHIND DIRTY HAS_HOOKS; do
  merge_case "$state" "$GREEN"
  refused "B33 a $state pull request is not merged now, and the step fails loudly"
done
# THE APP BYPASSES THE RULESET, so these reads are the gate (review of #3244).
FAKE_DRAFT=true merge_case CLEAN "$GREEN"
refused "B33 a pull request that is a draft again is never merged, even CLEAN and green"
merge_case CLEAN "$(check_run 7 'CI passed' some-other-app "$M2" success | runs)"
refused "B33 a CI passed from another app than GitHub Actions does not merge"
merge_case CLEAN "$({ check_run 7 'CI passed' github-actions "$M2" success; check_run 9 'CI passed' github-actions "$M2" failure; } | runs)"
refused "B33 an older green CI passed beside a newer red one does not merge"
merge_case CLEAN "$({ check_run 9 'CI passed' github-actions "$M2" null; check_run 7 'CI passed' github-actions "$M2" success; } | runs)"
refused "B33 a newer CI passed still running beside an older green one does not merge"
merge_case CLEAN "$(check_run 7 'CI passed' github-actions "$M1" success | runs)"
refused "B33 a CI passed on another commit than the judged head does not merge"
merge_case CLEAN "$(check_run 7 'CI passedx' github-actions "$M2" success | runs)"
refused "B33 a check run whose name only resembles CI passed does not merge"

# ── B35: a base that moved under the arming is a reason to ask again, and the only one ───────────
# `main` took a merge while the step ran (#3519): GitHub refused, and the pull request stayed ready,
# green and unarmed. The step reads the tip of the base before and after each attempt; the fake's
# refusal carries the same prose every time, so nothing here can be decided by reading it.
NONE='{"check_runs": []}'
armings() { grep -c -- 'enablePullRequestAutoMerge' "$work/gh.log" || true; }
merges_now() { grep -cxF "pr merge 5 --squash --match-head-commit $M2 --repo o/r" "$work/gh.log" || true; }
says() { grep -qF -- "$1" <<<"$out"; }

FAKE_BASES='b0 b1 b1' FAKE_AUTO='refused armed' merge_case BLOCKED "$NONE"
if [ "$st" = 0 ] && [ "$(armings)" = 2 ] && says 'main moved during attempt 1 (b0 -> b1)'; then
  pass "B35 the base moved under the first arming: it is asked again, and armed"
else
  fail "B35 a base that moved under the arming did not get a second attempt" "$out"
fi

FAKE_BASES='b0 b1 b1' FAKE_NOW='refused merged' merge_case CLEAN "$GREEN"
if [ "$st" = 0 ] && [ "$(merges_now)" = 2 ]; then
  pass "B35 the base moved under the merge of an already-mergeable pull request: it is asked again, and merged"
else
  fail "B35 a base that moved under the immediate merge did not get a second attempt" "$out"
fi

# THE SEQUENCE OF #3945: attempt 1 UNSTABLE, the merge refused (the base moved); attempt 2 refused to arm
# again and the state read UNKNOWN (GitHub recomputing) - merged on, not failed.
FAKE_STATES='UNSTABLE UNKNOWN' FAKE_BASES='b0 b1 b1' FAKE_NOW='refused merged' merge_case UNSTABLE "$GREEN"
if [ "$st" = 0 ] && [ "$(armings)" = 2 ] && [ "$(merges_now)" = 2 ]; then
  pass "B35 UNSTABLE then a moved base then UNKNOWN (#3945): merged on the second attempt"
else
  fail "B35 the #3945 sequence did not end merged" "$out"
fi
FAKE_STATES='UNSTABLE UNKNOWN' FAKE_BASES='b0 b1 b1' FAKE_NOW='refused merged' merge_case UNSTABLE "$(check_run 7 'CI passed' github-actions "$M2" failure | runs)"
if [ "$st" != 0 ] && [ "$(merges_now)" = 0 ]; then
  pass "B35 the #3945 sequence with CI passed not green merges nothing"
else
  fail "B35 UNKNOWN with a red CI passed was merged" "$out"
fi

# The immediate merge is the one the App makes past the ruleset: what it adds to its gate is pinned.
FAKE_HEAD="$M1" merge_case CLEAN "$GREEN"
refused "B35 a pull request whose head moved is never merged now, even CLEAN and green on the judged head"
FAKE_PR_STATE=CLOSED merge_case CLEAN "$GREEN"
refused "B35 a pull request that is closed is never merged now, even CLEAN and green"

FAKE_BASES='b0 b1 b1 b1' merge_case BLOCKED "$NONE"
if [ "$st" != 0 ] && [ "$(armings)" = 2 ] && says 'after 2 attempt(s)' && says 'did not move during the last attempt (b1), after moving under the earlier one(s): b0->b1'; then
  pass "B35 a base that moved once and then stood still is asked twice, and the failure keeps the move"
else
  fail "B35 the failure after a single move does not say it, or the attempts are not two" "$out"
fi

merge_case BLOCKED "$NONE"
if [ "$st" != 0 ] && [ "$(armings)" = 1 ] && says 'after 1 attempt(s)' && says 'merge state BLOCKED' && says 'its base main did not move during the last attempt (b0).'; then
  pass "B35 a refusal with the base where it was is asked once, and the failure names what was read"
else
  fail "B35 a refusal with an unmoved base was retried, or its failure names no observed cause" "$out"
fi

FAKE_BASES='b0 b1 b2 b3 b4 b5 b6' merge_case BLOCKED "$NONE"
if [ "$st" != 0 ] && [ "$(armings)" = 4 ] && says 'after 4 attempt(s)' && says 'moved under every one of 4 attempt(s) (b0->b1, b1->b2, b2->b3, b3->b4)'; then
  pass "B35 a base that moves under every attempt ends after four, and the failure names each move"
else
  fail "B35 the attempts are not bounded at four, or the failure does not name the moves" "$out"
fi

FAKE_BASES='b0 b1' FAKE_HEAD="$M1" merge_case BLOCKED "$NONE"
if [ "$st" != 0 ] && [ "$(armings)" = 1 ] && says "its head moved from the judged $M2 to $M1"; then
  pass "B35 a head that moved is not asked again, whatever the base did, and the failure names it"
else
  fail "B35 a moved head was retried, or the failure does not name it" "$out"
fi

FAKE_BASES='b0 b1' FAKE_DRAFT=true merge_case BLOCKED "$NONE"
if [ "$st" != 0 ] && [ "$(armings)" = 1 ] && says 'draft true'; then
  pass "B35 a pull request that is a draft again is not asked again, whatever the base did"
else
  fail "B35 a draft was retried, or the failure does not name it" "$out"
fi

FAKE_PR_STATE=MERGED merge_case UNKNOWN "$NONE"
if [ "$st" = 0 ] && [ "$(armings)" = 1 ] && [ "$(merges_now)" = 0 ]; then
  pass "B35 a pull request found merged after the refusal ends the step green, with nothing more asked"
else
  fail "B35 a merged pull request failed the step, or was asked again" "$out"
fi

merge_case UNSTABLE "$NONE"
if [ "$st" != 0 ] && says "newest CI passed on $M2 reads 'absent'"; then
  pass "B35 the failure of a mergeable pull request without a green CI passed names that reading"
else
  fail "B35 the failure does not name the CI passed reading" "$out"
fi

# ── B36: the step never lets gh choose between arming and merging ────────────────────────────────
# Over every case above and these, no `gh pr merge --auto` was sent; the arming is the mutation, on
# the pull request's node id and the judged head; and a merge is only ever the explicit one.
FAKE_AUTO=armed merge_case BLOCKED "$NONE"
if [ "$st" = 0 ] && [ "$(armings)" = 1 ] && [ "$(merges_now)" = 0 ] &&
  grep -qF -- "api graphql -f id=NODE5 -f oid=$M2 -f query=" "$work/gh.log"; then
  pass "B36 a pull request that is not mergeable yet is armed by the mutation, on its node id and judged head, and nothing is merged"
else
  fail "B36 the arming is not the mutation on the node id and the judged head" "$(cat "$work/gh.log")"
fi
FAKE_AUTO=armed merge_case CLEAN "$GREEN"
if [ "$st" = 0 ] && [ "$(armings)" = 1 ] && [ "$(merges_now)" = 0 ]; then
  pass "B36 when GitHub accepts the arming, the step merges nothing itself, even CLEAN and green"
else
  fail "B36 the step merged after an accepted arming" "$out"
fi
merge_case CLEAN "$GREEN"
if [ "$st" = 0 ] && [ "$(armings)" = 1 ] && [ "$(merges_now)" = 1 ]; then
  pass "B36 an arming GitHub refuses on a CLEAN, green pull request is followed by ONE explicit merge on the judged head"
else
  fail "B36 the refused arming of a mergeable pull request was not followed by exactly one explicit merge" "$out"
fi
if [ ! -s "$work/gh.all" ]; then
  fail "B36 the record of every case's calls is empty - nothing was read"
elif grep -qF 'GH_CHOSE_TO_MERGE' "$work/gh.all"; then
  fail "B36 a gh pr merge --auto was sent in one of the cases - gh would have chosen to merge by itself"
else
  pass "B36 across every case of the merge step, no gh pr merge --auto was ever sent"
fi

# ── B34: ONE arming implementation - the guard step never arms or merges by itself ───────────────
# shellcheck disable=SC2016 # the dollar sign is the workflow's own shell text, matched literally
if ! grep -qE 'gh pr merge "\$PR" (--auto|--squash)' "$work/step.raw"; then
  pass "B34 the guard step (the App's refresh path included) holds no arming or merge call: the shared step is the only one"
else
  fail "B34 the guard step arms or merges on its own - a second implementation to keep in step"
fi

# ── B37: A CONTRIBUTOR WITH WRITE ACCESS IS ARMED BY THEIR OWN LABEL (owner, 2026-12-16) ──────────
# The truth table, one assertion per row; each GATE has a mutation in the workflow it would fail on
# (the sed lines of the commit that added them are in docs/wiki/decisions/2026-12-16/contributors-arm-their-own-pull-request-and-the-hooks-are-light.md).
if [ -n "$MAINT" ] && [ -n "$READY" ] && [ "$(grep -c '^  MAINTAINER_LOGIN:' "$wf")" = 1 ] && [ "$(grep -c "DeMASKe" "$wf")" = 1 ]; then
  pass "B37a the maintainer's login is written once in the workflow, and the label once in its env"
else
  fail "B37a the maintainer's login or the label is missing from the env block, or the login is repeated"
fi
# The concurrency group spells the label too (it cannot read env): the two spellings must agree.
if grep -qF "github.event.label.name != '$READY'" "$wf" && [ "$(grep -c "'$READY'" "$wf")" = 1 ]; then
  pass "B37b the concurrency group spells the same label as the env"
else
  fail "B37b the label spelled in the concurrency group is not the env's"
fi
# The label name must not be a gate by event filter alone: the step conditions skip other labels.
if [ "$(grep -c "github.event.label.name == env.READY_LABEL" "$wf")" = 3 ]; then
  pass "B37c the approval step, the mint step and the guard step all skip a label event for any other label"
else
  fail "B37c an unrelated label would mint a token or run the guard"
fi

events() { # <event> <actor> [<event> <actor>]... -> the issue events fixture
  local json='[]'
  while [ $# -ge 2 ]; do
    json="$(jq -c --arg e "$1" --arg a "$2" --arg l "$READY" '. += [{event: $e, label: {name: $l}, actor: {login: $a}}]' <<<"$json")"
    shift 2
  done
  echo "$json" >"$work/fix/issues_5_events_per_page_100.json"
}
note_unrelated() { # an event about ANOTHER label must be ignored
  jq -c '. += [{event: "labeled", label: {name: "bug"}, actor: {login: "somebody-else"}}]' "$work/fix/issues_5_events_per_page_100.json" >"$work/fix/tmp" && mv "$work/fix/tmp" "$work/fix/issues_5_events_per_page_100.json"
}
armed_on_label() { grep -qx 'armable=true' "$work/output" && ! grep -q -- '^pr merge' "$work/gh.log"; }
disarmed() { grep -q '^pr merge 5 --disable-auto' "$work/gh.log"; }

fixtures # no label at all
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q "waits for the $READY label" <<<"$out" && grep -q "Not armed: this pull request waits for the $READY label" "$work/summary"; then
  pass "B37 a contributor with write access and NO label is not armed, and the run summary says why"
else fail "B37 an unlabeled contributor pull request was armed, or the run does not say why (exit $st)" "$out"; fi
fixtures; events labeled alice
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 the author's own label arms a contributor's pull request"; else fail "B37 a labeled contributor pull request was not armed (exit $st)" "$out"; fi
fixtures; events labeled alice unlabeled alice
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
not_armed "B37 a label that was put and taken off is not armed"
fixtures; events labeled alice unlabeled alice labeled alice
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 a label put back after being taken off arms again"; else fail "B37 a relabeled pull request was not armed (exit $st)" "$out"; fi
fixtures; events labeled alice; note_unrelated
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 another label's event does not hide the ready label"; else fail "B37 an unrelated label event broke the reading (exit $st)" "$out"; fi
fixtures; note_unrelated
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
not_armed "B37 another label is not the ready label"

# Label added / removed events.
fixtures; events labeled alice
CASE_ACTION=labeled FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 the labeled event arms"; else fail "B37 the labeled event did not arm (exit $st)" "$out"; fi
fixtures; events labeled alice unlabeled alice
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
CASE_ACTION=unlabeled FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed && grep -q "Disarmed" "$work/summary"; then pass "B37 removing the label DISARMS an armed pull request, and says so"; else fail "B37 the unlabeled event left the pull request armed (exit $st)" "$out" "$(cat "$work/gh.log")"; fi
fixtures; events labeled alice unlabeled alice
CASE_ACTION=unlabeled FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && ! disarmed; then pass "B37 removing the label from a pull request that was not armed disarms nothing"; else fail "B37 an unarmed pull request was disarmed (exit $st)" "$out"; fi
fixtures # never labelled
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
CASE_ACTION=synchronize FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && ! disarmed; then pass "B37 a push without the label leaves a hand-made arming alone (its own explicit gesture)"; else fail "B37 a push disarmed a hand-made arming (exit $st)" "$out"; fi

# A push after the label stays armed ONLY while the new head is approved too: the label is read live
# (a standing yes), the approval is bound to a commit (B39).
fixtures; events labeled alice
CASE_ACTION=synchronize FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 a push AFTER the label keeps an APPROVED pull request armed (the label is a standing yes)"; else fail "B37 a push after the label disarmed an approved pull request (exit $st)" "$out"; fi
# Ready after draft: judged on the label live.
fixtures; events labeled alice
CASE_ACTION=ready_for_review FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 a labeled draft taken out of draft is armed by the ready event"; else fail "B37 a labeled draft was not armed when made ready (exit $st)" "$out"; fi

# A triage user (the API answers 'read') cannot arm anything.
fixtures; events labeled triager
FAKE_PERMS="alice=write triager=read" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q 'only write access counts' <<<"$out" && grep -q "'read' access" "$work/summary"; then pass "B37 a label put by a TRIAGE user on a write author's pull request arms nothing, and says so"; else fail "B37 a triage user's label armed a pull request (exit $st)" "$out"; fi
fixtures; events labeled triager
FAKE_PERMS="triager=read" run_case false triager 'fix/x'
not_armed "B37 a triage author, labelling their own pull request, is not armed"
fixtures; events labeled alice unlabeled alice labeled triager
FAKE_PERMS="alice=write triager=read" run_case false alice 'fix/x'
not_armed "B37 the LATEST label event decides: a triage relabel after the author's label is not believed"
fixtures; events labeled bob
FAKE_PERMS="alice=write bob=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B37 a label from another account with write access counts (they could arm by hand)"; else fail "B37 a writer's label was refused (exit $st)" "$out"; fi
fixtures; events labeled ''
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" != 0 ] && ! armed; then pass "B37 a label with no recorded actor is refused (fails closed)"; else fail "B37 an actor-less label armed (exit $st)" "$out"; fi

# Unreadable answers fail closed.
fixtures; events labeled alice
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
rm "$work/fix/issues_5_events_per_page_100.json"
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" != 0 ] && ! armed && disarmed; then pass "B37 an unreadable label history fails the run, arms nothing and disarms"; else fail "B37 an unreadable label history was trusted (exit $st)" "$out"; fi

# Not the gate's business: the maintainer, Dependabot and the App arm as before, and a label event on
# their pull requests is a no-op (taking the label off must not undo an automatic arming).
for who in "$MAINT" 'dependabot[bot]'; do
  fixtures
  dep=false; [ "$who" = 'dependabot[bot]' ] && dep=true
  CASE_ACTION=unlabeled FAKE_PERMISSION=write run_case "$dep" "$who" 'dependabot/cargo/x'
  if [ "$st" = 0 ] && ! armed && ! disarmed && grep -q 'nothing to do' <<<"$out"; then pass "B37 a label event on $who's pull request does nothing"; else fail "B37 a label event touched $who's pull request (exit $st)" "$out"; fi
done
fixtures
CASE_ACTION=labeled run_case false "$APP" "$REF"
if [ "$st" = 0 ] && ! armed && grep -q 'nothing to do' <<<"$out"; then pass "B37 a label event on the App's pull request does nothing"; else fail "B37 a label event touched the App's pull request (exit $st)" "$out"; fi
fixtures
FAKE_PERMISSION=write run_case false "$(tr a-z A-Z <<<"$MAINT")" 'fix/x'
if [ "$st" = 0 ] && armed; then pass "B37 the maintainer's login is compared without regard to case"; else fail "B37 the maintainer's login is case-sensitive (exit $st)" "$out"; fi

# The job-level condition is `D && (T || R)` (draft, target event, same repository), written `T && D || D && R`
# so the siblings' two lines stay as they are (B41 pins what it means for a fork).
if grep -qE "^    if: github.event_name == 'pull_request_target' && github.event.pull_request.draft == false \|\|$" "$wf" && grep -qE "^      github.event.pull_request.head.repo.full_name == github.repository" "$wf" && grep -qE "^      github.event.pull_request.draft == false &&" "$wf"; then
  pass "B37 the job still skips drafts, and a review from a fork (a fork's pull_request_target event is judged by the steps)"
else fail "B37 the job-level condition (draft, fork) changed"; fi
# The owner's files stay out of reach of a label.
fixtures; events labeled alice
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
FAKE_PERMS="alice=write" run_case false alice 'fix/x'
not_armed "B37 a LABELED pull request touching the owner's files is still not armed"


# ── B39: THE LABEL IS NOT ENOUGH, A MAINTAINER'S APPROVAL OF THE CURRENT HEAD IS THE SECOND KEY ───
# (owner, 2026-12-16, "Toujours"). The verdict is the `approval` step's (maintainer-approval.test.sh
# pins its judgement); here the arming step must wait for it on EVERY way of arming, and re-judge
# when a review arrives, whichever of the label and the approval came first.
fixtures; events labeled alice
CASE_ACTION=labeled CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q 'no maintainer approval' <<<"$out" && grep -q 'has not approved the CURRENT commit' "$work/summary"; then pass "B39 label then approval: the label alone arms nothing, and the summary says what is missing"; else fail "B39 a label alone armed a contributor (exit $st)" "$out"; fi
fixtures; events labeled alice
CASE_ACTION=submitted CASE_APPROVED=true FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B39 label then approval: the review that approves arms it"; else fail "B39 the approving review did not arm (exit $st)" "$out"; fi
fixtures; events labeled alice
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && armed_on_label; then pass "B39 approval then label: the label that completes the pair arms it"; else fail "B39 the label after an approval did not arm (exit $st)" "$out"; fi
fixtures
CASE_ACTION=submitted CASE_APPROVED=true FAKE_PERMS="alice=write" run_case false alice 'fix/x'
not_armed "B39 an approval with no label arms nothing"
# A push after the approval: the verdict is for the NEW head, which nobody approved.
fixtures; events labeled alice
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
CASE_ACTION=synchronize CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B39 approval then a push: the new head is not approved, so the arming is withdrawn"; else fail "B39 a push after the approval left the pull request armed (exit $st)" "$out"; fi
fixtures; events labeled alice
CASE_APPROVED=true CASE_APPROVED_HEAD="$M1" FAKE_PERMS="alice=write" run_case false alice 'fix/x'
not_armed "B39 a verdict about another commit than the one this run arms counts for nothing"
fixtures; events labeled alice
echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
CASE_ACTION=dismissed CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B39 a dismissed approval disarms"; else fail "B39 a dismissed approval left the pull request armed (exit $st)" "$out"; fi
# UNKNOWN and API errors fail closed: not armed, disarmed, the run red.
for verdict in unknown ''; do
  fixtures; events labeled alice
  echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
  CASE_APPROVED="$verdict" FAKE_PERMS="alice=write" run_case false alice 'fix/x'
  if [ "$st" != 0 ] && ! armed && disarmed; then pass "B39 an approval verdict of '${verdict:-missing}' fails closed (not armed, disarmed, the run fails)"; else fail "B39 an unreadable approval verdict was trusted (exit $st)" "$out"; fi
done
# The direct merge of an already mergeable pull request is behind the same verdict: the merge step only
# runs on armable=true, and the unapproved contributor never gets it (UNKNOWN merge state included).
fixtures; events labeled alice
CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if ! grep -qx 'armable=true' "$work/output" && ! grep -q -- '^pr merge' "$work/gh.log"; then pass "B39 an unapproved contributor is handed nothing to merge, directly or by arming"; else fail "B39 an unapproved contributor reached the merge step" "$out"; fi
# The owner's own, Dependabot's and the App's pull requests do not wait for any approval.
fixtures
CASE_APPROVED=false FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && armed; then pass "B39 the owner's pull request arms with no approval"; else fail "B39 the owner's pull request waited for an approval (exit $st)" "$out"; fi
fixtures
CASE_APPROVED=false run_case true 'dependabot[bot]' 'dependabot/cargo/x'
if [ "$st" = 0 ] && armed; then pass "B39 Dependabot's pull request arms with no approval"; else fail "B39 Dependabot's pull request waited for an approval (exit $st)" "$out"; fi

# ── B38: a MUTATION for every gate of the label: the gate removed, the case that needs it must flip ─
# A case that still passes with its gate cut out proves nothing about the gate.
mutant_flips() { # <name> <sed -E expression> <runner function> <wanted verdict: armed|not>
  sed -E "$2" "$work/step.raw" >"$work/mutant.raw"
  if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "B38 mutation '$1' changed nothing - the gate was not found"; return; fi
  STEP_RAW="$work/mutant.raw" "$3"
  local got=not
  { [ "$st" = 0 ] && armed; } && got=armed
  if [ "$got" = "$4" ]; then pass "B38 without the $1 gate the case flips to $4"; else fail "B38 mutation '$1' did not flip ($got, wanted $4)" "$out"; fi
}
case_no_label() { fixtures; FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
case_triage_label() { fixtures; events labeled triager; FAKE_PERMS="alice=write triager=read" run_case false alice 'fix/x'; }
case_relabeled_off() { fixtures; events labeled alice unlabeled alice; FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
case_unlabeled_armed() {
  fixtures; events labeled alice unlabeled alice
  echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"
  CASE_ACTION=unlabeled FAKE_PERMS="alice=write" run_case false alice 'fix/x'
}
case_label_event_maintainer() { fixtures; CASE_ACTION=unlabeled FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'; }
mutant_flips "label-required" 's/if \[ "\$permission" = .fork. \] \|\| \[ "\$\{AUTHOR,,\}" != "\$\{MAINTAINER_LOGIN,,\}" \]; then/if false; then/' case_no_label armed
mutant_flips "labeler-write-access" '/case "\$lperm" in/{n;s/admin \| maintain \| write\)/*)/}' case_triage_label armed
mutant_flips "latest-label-event" 's/tail -n 1\)"; then/head -n 1)"; then/' case_relabeled_off armed
# The disarm mutation must show as 'still armed': read the log instead of the arming verdict.
sed -E "s/'unlabeled '\*\) disarm_if_armed/never) disarm_if_armed/" "$work/step.raw" >"$work/mutant.raw"
STEP_RAW="$work/mutant.raw" case_unlabeled_armed
if ! disarmed; then pass "B38 without the disarm gate an unlabeled armed pull request is NOT disarmed"; else fail "B38 the disarm mutation still disarmed" "$out"; fi
sed -E 's/\[ "\$IS_DEPENDABOT" = .true. \] \|\| \[ "\$AUTHOR" = .canari-auto-merge\[bot\]. \] \|\| \[ "\$\{AUTHOR,,\}" = "\$\{MAINTAINER_LOGIN,,\}" \]/false/' "$work/step.raw" >"$work/mutant.raw"
if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "B38 the no-op gate was not found"; else
  fixtures; STEP_RAW="$work/mutant.raw" CASE_ACTION=unlabeled FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
  if ! grep -q 'nothing to do' <<<"$out"; then pass "B38 without the automatic-author gate a label event is no longer ignored"; else fail "B38 the no-op mutation changed nothing" "$out"; fi
fi

# ── B40: THE DECISION IS A FUNCTION OF THE STATE, NEVER OF THE EVENT (nothing is cancelled, so the run that
# finally reads the state may have been raised by anything: a review, a push, another label) ───────
armed_pr() { echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"; }
fixtures; events labeled alice unlabeled alice; armed_pr
CASE_ACTION=submitted CASE_APPROVED=true FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B40 unlabel, then a stranger's review: the run raised by the review still disarms"; else fail "B40 a review hid the unlabel (exit $st)" "$out"; fi
fixtures; events labeled alice unlabeled alice labeled alice; armed_pr
CASE_ACTION=labeled CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B40 dismissal, then the label toggled: the labeled run disarms what no approval covers"; else fail "B40 a labeled run left an unapproved pull request armed (exit $st)" "$out"; fi
fixtures; events labeled alice unlabeled alice; armed_pr
CASE_ACTION=synchronize FAKE_PERMS="alice=write" run_case false alice 'fix/x'
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B40 a push run disarms a pull request whose label is gone"; else fail "B40 a push run left an unlabelled pull request armed (exit $st)" "$out"; fi
# A stale review (an old head) after the owner's push: judged on the current head, arms nothing on the old one.
fixtures
CASE_ACTION=submitted CASE_HEAD="$O1" FAKE_PERMISSION=write run_case false "$MAINT" 'fix/x'
if [ "$st" = 0 ] && ! armed && grep -q 'head moved' <<<"$out"; then pass "B40 a stale review run neither arms the old head nor fails"; else fail "B40 a stale-head run armed or failed (exit $st)" "$out"; fi
if grep -qE '^  cancel-in-progress: false$' "$wf" && grep -qF '# canari-only:shared cancel-in-progress: true' "$wf"; then pass "B40 nothing is cancelled, and the siblings' line stays declared"; else fail "B40 the concurrency no longer says nothing is cancelled"; fi

# The approval gates (B39): each one cut out must flip the case that depends on it.
case_label_no_approval() { fixtures; events labeled alice; CASE_ACTION=labeled CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
case_approval_other_head() { fixtures; events labeled alice; CASE_APPROVED=true CASE_APPROVED_HEAD="$M1" FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
case_unknown_verdict() { fixtures; events labeled alice; echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"; CASE_APPROVED=unknown FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
case_push_unapproved() { fixtures; events labeled alice; echo '{"autoMergeRequest": {"mergeMethod": "SQUASH"}}' >"$work/fix/armed.json"; CASE_ACTION=synchronize CASE_APPROVED=false FAKE_PERMS="alice=write" run_case false alice 'fix/x'; }
mutant_flips "approval-required" 's/if \[ "\$APPROVED" = .true. \] && \[ "\$APPROVED_HEAD" = "\$HEAD_SHA" \]; then/if true; then/' case_label_no_approval armed
mutant_flips "approval-bound-to-the-head" 's/ && \[ "\$APPROVED_HEAD" = "\$HEAD_SHA" \]; then/; then/' case_approval_other_head armed
sed -E 's/disarm_if_armed "its approval could not be judged"/true/' "$work/step.raw" >"$work/mutant.raw"
if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "B38 the fail-closed disarm was not found"; else
  STEP_RAW="$work/mutant.raw" case_unknown_verdict
  if ! disarmed; then pass "B38 without the fail-closed gate an unreadable verdict leaves the pull request armed"; else fail "B38 the fail-closed mutation still disarmed" "$out"; fi
fi
sed -E 's/disarm_if_armed "its approval does not cover the current commit"/true/' "$work/step.raw" >"$work/mutant.raw"
if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "B38 the withdraw-on-push gate was not found"; else
  STEP_RAW="$work/mutant.raw" case_push_unapproved
  if ! disarmed; then pass "B38 without the withdraw gate a push after the approval stays armed"; else fail "B38 the withdraw mutation still disarmed" "$out"; fi
fi

# ── B41: A FORK'S PULL REQUEST (owner, 2026-12-17) ───────────────────────────────────────────────
# Same two keys as a contributor's - a label put on by somebody with write access (the author has
# none, so a maintainer) and a maintainer's approval of THIS head - and a fork that changes .github/
# is never armed. CASE_FORK=true is what the workflow binds IS_FORK to (head repo is not this repo).
# The fork's files: `ffix` is the well-formed fork (one allowed file), `ffiles` replaces its list, and
# `fork_case` serves the head's tree for it (every changed file a regular one) before the run.
# An argument is `path` (status modified) or `path#status` (`#` is not a path character).
ffiles() { jq -n '$ARGS.positional | map(split("#") | {filename: .[0], status: (.[1] // "modified")})' --args "$@" >"$work/fix/pulls_5_files_per_page_100.json"; }
ffix() { fixtures; ffiles frontend/src/lib/a.ts; }
fork_case() {
  if [ -z "${CASE_NO_TREE:-}" ]; then
    jq -c --arg modes "${CASE_MODE:-}" --arg drop "${CASE_DROP_FROM_TREE:-}" --argjson trunc "$([ -n "${CASE_TRUNCATED:-}" ] && echo true || echo false)" \
      '{truncated: $trunc, tree: [.[] | select(.status != "removed") | select(.filename != $drop)
        | {path: .filename, mode: ((($modes | split("=")) as $m | if $m[0] == .filename then $m[1] else null end) // "100644")}]}' \
      "$work/fix/pulls_5_files_per_page_100.json" >"$work/fix/git_trees_${M2}_recursive_1.json"
  fi
  CASE_FORK=true run_case false "${1:-stranger}" 'patch-1'
}
fork_wf_env="$(grep -c 'IS_FORK: \${{ github.event.pull_request.head.repo.full_name != github.repository }}' "$wf")"
if [ "$fork_wf_env" = 2 ]; then pass "B41 IS_FORK is bound twice (approval, guard), each to head repo != this repo, a boolean and no pull request text"; else fail "B41 IS_FORK is not bound as expected ($fork_wf_env)"; fi
ffix
FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && grep -q "waits for the $READY label" <<<"$out"; then pass "B41 a fork with no label is not armed"; else fail "B41 an unlabeled fork was armed (exit $st)" "$out"; fi
if ! grep -q 'collaborators/stranger/permission' "$work/gh.log"; then pass "B41 the fork author's own permission is never asked"; else fail "B41 the guard asked the fork author's permission"; fi
ffix; events labeled boss
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && armed_on_label; then pass "B41 a fork: maintainer's label + approval of the head arms it"; else fail "B41 a labeled and approved fork was not armed (exit $st)" "$out"; fi
ffix; events labeled boss
CASE_ACTION=labeled CASE_APPROVED=false FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed; then pass "B41 a fork: the label without an approval arms nothing"; else fail "B41 a labeled, unapproved fork was armed (exit $st)" "$out"; fi
ffix; events labeled stranger
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="stranger=read" fork_case
if [ "$st" = 0 ] && ! armed && grep -q 'only write access counts' <<<"$out"; then pass "B41 a fork author's own label (no write access) counts for nothing, approval or not"; else fail "B41 a fork author armed their own pull request (exit $st)" "$out"; fi
ffix; events labeled triager
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="triager=read" fork_case
not_armed "B41 a label put by a triage user never suffices, even with an approval verdict"
ffix; events labeled boss unlabeled boss labeled triager
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin triager=read" fork_case
not_armed "B41 the LATEST label event decides: a triage relabel after the maintainer's is not believed"
ffix; events labeled boss
armed_pr
CASE_ACTION=synchronize CASE_APPROVED=false FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B41 a push to a fork after the approval disarms it: the new head has no approval"; else fail "B41 a fork stayed armed after a push (exit $st)" "$out"; fi
ffix; events labeled boss
CASE_APPROVED=true CASE_APPROVED_HEAD="$M1" FAKE_PERMS="boss=admin" fork_case
not_armed "B41 a fork: an approval of another commit than the head this run arms counts for nothing"
ffix; events labeled boss; armed_pr
CASE_APPROVED=unknown FAKE_PERMS="boss=admin" fork_case
if [ "$st" != 0 ] && ! armed && disarmed; then pass "B41 a fork: an unreadable approval verdict fails closed (disarmed, run red)"; else fail "B41 a fork with an unreadable verdict was trusted (exit $st)" "$out"; fi
ffix; events labeled boss unlabeled boss; armed_pr
CASE_ACTION=unlabeled FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B41 a fork: taking the label off disarms it"; else fail "B41 an unlabeled fork stayed armed (exit $st)" "$out"; fi
# The owner's login is no exemption for a fork, and a label on it is read, not ignored.
ffix; events labeled boss
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case "$MAINT"
if [ "$st" = 0 ] && armed_on_label; then pass "B41 a fork carrying the owner's login is judged like any other (label read, not ignored)"; else fail "B41 the owner's login made a fork exempt (exit $st)" "$out"; fi
ffix
FAKE_PERMS="boss=admin" fork_case "$MAINT"
not_armed "B41 a fork carrying the owner's login does not arm itself without the label"
# THE ALLOWLIST (owner, 2026-12-17; lead's decision after the security review): one case per allowed
# family, one per refused family, the look-alikes, renames, modes. Each refusal says which path.
allowed_fork() { # <name> <file>... : label + approval + only these files -> armed
  local name="$1"; shift
  ffix; events labeled boss; ffiles "$@"
  CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
  if [ "$st" = 0 ] && armed_on_label; then pass "B41 allowed: $name"; else fail "B41 $name was not armed (exit $st)" "$out"; fi
}
refused_fork() { # <name> <file>... : the same, but outside the list -> not armed, said in the summary
  local name="$1"; shift
  ffix; events labeled boss; ffiles "$@"
  CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
  if [ "$st" = 0 ] && ! armed && grep -q 'outside what a fork may have armed' <<<"$out" && grep -q 'approval authorizes code that will run on trusted machines\|Approving it authorizes code' "$work/summary"; then pass "B41 refused: $name"; else fail "B41 $name was armed or not explained (exit $st)" "$out"; fi
}
allowed_fork "frontend/src .ts" frontend/src/lib/utils/a.ts
allowed_fork "frontend/src .svelte route with brackets and parentheses" 'frontend/src/routes/(app)/[id]/+page.svelte'
allowed_fork "frontend/src .css, .json and an image" frontend/src/app.css frontend/src/lib/utils/emojiSvgNames.json frontend/src/lib/a.png
allowed_fork "frontend/messages json" frontend/messages/fr.json
allowed_fork "apps/<name>/src .ts" apps/core-service/src/auth/x.ts
allowed_fork "docs markdown and an image" docs/wiki/cicd.md docs/user-guide/a.png
allowed_fork "changelog.d fragment" changelog.d/my-fix.md
refused_fork "a workflow" .github/workflows/ci.yml
refused_fork "a script of .github" .github/scripts/x.sh
refused_fork "infrastructure" infrastructure/local/nginx.conf
refused_fork "scripts/" scripts/bump-app-version.sh
refused_fork "tools/" tools/backlog-plan/plan.mjs
refused_fork "the Makefile" Makefile
refused_fork "a husky hook" .husky/pre-commit
refused_fork "a Dockerfile" infrastructure/local/Dockerfile.frontend
refused_fork "package.json" frontend/package.json
refused_fork "a package.json inside an allowed prefix family" apps/core-service/package.json
refused_fork "build.rs" frontend/src-tauri/build.rs
refused_fork "a migration" apps/core-service/src/migrations/1700000000000-x.ts
refused_fork "a migration directory deeper" apps/core-service/src/db/migrations/x.ts
refused_fork "an unknown top-level file" SOMETHING.md
refused_fork "an app Rust file" apps/core-service/src/main.rs
refused_fork "a security module of the frontend (imported by the build config)" frontend/src/lib/security/cspPolicy.js
refused_fork "a .js under frontend/src" frontend/src/lib/a.js
refused_fork "a .mjs under frontend/src" frontend/src/lib/a.mjs
refused_fork "a generated wasm directory" frontend/src/lib/wasm/x.ts
refused_fork "a backlog entry (a release gate reads them)" docs/wiki/backlog.d/x.md
refused_fork "the changelog README" changelog.d/README.md
refused_fork "a docs script" docs/x.sh
refused_fork "the Tauri crate, which only resembles frontend/src" frontend/src-tauri/src/main.rs
refused_fork "docs.sh, which only resembles docs/" docs.sh
refused_fork "frontend/src2, which only resembles frontend/src/" frontend/src2/a.ts
refused_fork "a path with a space" 'frontend/src/lib/a b.ts'
refused_fork "a path with a dot-dot" 'frontend/src/../../x.ts'
refused_fork "an uppercase extension" frontend/src/lib/A.TS
refused_fork "one refused file among allowed ones" frontend/src/lib/a.ts docs/a.md infrastructure/x.yml
# THE SECOND SECURITY REVIEW (2026-12-17): the gates themselves, tests only ADDED, lowercase, tool imports.
allowed_fork "an ADDED frontend test" 'frontend/src/lib/utils/x.test.ts#added'
allowed_fork "an ADDED frontend spec" 'frontend/src/lib/utils/x.spec.ts#added'
allowed_fork "an ADDED app spec (it runs on the self-hosted runner only after the merge, so after the approval)" 'apps/core-service/src/auth/x.spec.ts#added'
allowed_fork "an ADDED app e2e spec" 'apps/core-service/src/auth/x.e2e-spec.ts#added'
refused_fork "a MODIFIED frontend test" 'frontend/src/lib/utils/x.test.ts#modified'
refused_fork "a DELETED frontend test" 'frontend/src/lib/utils/x.test.ts#removed'
refused_fork "a RENAMED frontend test" 'frontend/src/lib/utils/y.test.ts#renamed'
refused_fork "a MODIFIED app spec" 'apps/core-service/src/auth/x.spec.ts#modified'
refused_fork "a modified app e2e spec" 'apps/core-service/src/auth/x.e2e-spec.ts#modified'
refused_fork "a test with no status at all" 'frontend/src/lib/utils/x.test.ts#'
refused_fork "an added test inside frontend/src/test/ (the vitest setup and the source walk)" 'frontend/src/test/setup.ts#added'
refused_fork "an added test deeper in frontend/src/test/" 'frontend/src/test/guards/x.test.ts#added'
refused_fork "a ratchet file" frontend/src/lib/utils/ratchet.json
refused_fork "a file named for a ratchet" frontend/src/lib/utils/zratchetz.ts
refused_fork "an allowlist file" frontend/src/lib/utils/dead-code-allowlist.json
refused_fork "a baseline file" frontend/src/lib/utils/baseline.json
refused_fork "markupSources.ts (imported by the harness and a guard)" frontend/src/lib/styles/markupSources.ts
refused_fork "a package.json under frontend/src" frontend/src/lib/package.json
refused_fork "a tsconfig.json under frontend/src" frontend/src/lib/tsconfig.json
refused_fork "a tsconfig.app.json under frontend/src" frontend/src/lib/tsconfig.app.json
refused_fork "an .oxlintrc.json under frontend/src" frontend/src/.oxlintrc.json
refused_fork "docs/wiki/decisions" docs/wiki/decisions/2026-12-17/x.md
refused_fork "docs/wiki/durable-rules.md" docs/wiki/durable-rules.md
refused_fork "an svg" frontend/src/lib/a.svg
refused_fork "a tool-imported file: lib/live/constants.ts" frontend/src/lib/live/constants.ts
refused_fork "a tool-imported file: lib/utils/soundPalette.ts" frontend/src/lib/utils/soundPalette.ts
refused_fork "a row with no status" frontend/src/lib/utils/x.ts#
# Every exclusion is matched on the LOWERCASED path: another spelling of an excluded path is refused.
refused_fork "Security in another case" frontend/src/lib/Security/x.ts
refused_fork "Test in another case" frontend/src/Test/setup.ts
refused_fork "Decisions in another case" docs/Wiki/Decisions/x.md
refused_fork "Migrations in another case" apps/core-service/src/Migrations/x.ts
refused_fork "SoundPalette in another case" frontend/src/lib/utils/SoundPalette.ts
refused_fork "MarkupSources in another case" frontend/src/lib/styles/MarkupSources.ts
refused_fork "a RATCHET in capitals" frontend/src/lib/utils/RATCHET.json
refused_fork "a Package.json in another case" frontend/src/lib/Package.json
# Renames: BOTH names are judged.
ffix; events labeled boss
edit pulls_5_files_per_page_100 '. = [{filename: "frontend/src/lib/new.ts", previous_filename: "infrastructure/old.sh", status: "renamed"}]'
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && grep -q 'infrastructure/old.sh' <<<"$out"; then pass "B41 refused: a rename from a refused path to an allowed one"; else fail "B41 a rename out of infrastructure/ passed (exit $st)" "$out"; fi
ffix; events labeled boss
edit pulls_5_files_per_page_100 '. = [{filename: "scripts/new.sh", previous_filename: "frontend/src/lib/old.ts", status: "renamed"}]'
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && grep -q 'scripts/new.sh' <<<"$out"; then pass "B41 refused: a rename from an allowed path to a refused one"; else fail "B41 a rename into scripts/ passed (exit $st)" "$out"; fi
ffix; events labeled boss
edit pulls_5_files_per_page_100 '. = [{filename: "frontend/src/lib/new.ts", previous_filename: "frontend/src/lib/old.ts", status: "renamed"}]'
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && armed_on_label; then pass "B41 allowed: a rename inside the allowlist"; else fail "B41 an allowed rename was refused (exit $st)" "$out"; fi
# A deleted file is not in the head's tree, and is not asked to be.
ffix; events labeled boss
edit pulls_5_files_per_page_100 '. = [{filename: "frontend/src/lib/gone.ts", status: "removed"}, {filename: "frontend/src/lib/a.ts", status: "modified"}]'
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && armed_on_label; then pass "B41 allowed: a deleted file under an allowed prefix (no mode to read)"; else fail "B41 a deletion was refused (exit $st)" "$out"; fi
# A refused path disarms an armed pull request, except on a maintainer's own hand-made arming event.
ffix; events labeled boss; ffiles infrastructure/local/x.sh; armed_pr
CASE_ACTION=synchronize CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && disarmed; then pass "B41 a push bringing a refused path to an armed fork disarms it"; else fail "B41 a refused push left the fork armed (exit $st)" "$out"; fi
ffix; events labeled boss; ffiles infrastructure/local/x.sh; armed_pr
CASE_ACTION=auto_merge_enabled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && ! disarmed; then pass "B41 a maintainer's own arming of a refused fork is left alone (their explicit gesture)"; else fail "B41 the maintainer's own arming was undone (exit $st)" "$out"; fi
# Modes: a symlink or a submodule in the head's tree is never armed; an unreadable, truncated or incomplete tree fails closed.
for mode in 120000 160000 040000 100664; do
  ffix; events labeled boss
  CASE_MODE="frontend/src/lib/a.ts=$mode" CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
  if [ "$st" = 0 ] && ! armed && grep -q 'not a regular file' <<<"$out"; then pass "B41 refused: an allowed path whose mode is $mode"; else fail "B41 mode $mode was armed (exit $st)" "$out"; fi
done
ffix; events labeled boss; armed_pr
rm -f "$work/fix/git_trees_${M2}_recursive_1.json"
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" CASE_NO_TREE=1 fork_case
if [ "$st" != 0 ] && ! armed && disarmed && grep -q 'could not be read' <<<"$out"; then pass "B41 an unreadable tree fails closed (disarmed, run red)"; else fail "B41 an unreadable tree was trusted (exit $st)" "$out"; fi
ffix; events labeled boss
CASE_TRUNCATED=1 CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" != 0 ] && ! armed && grep -q 'TRUNCATED' <<<"$out"; then pass "B41 a truncated tree fails closed"; else fail "B41 a truncated tree was trusted (exit $st)" "$out"; fi
ffix; events labeled boss
CASE_DROP_FROM_TREE=frontend/src/lib/a.ts CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
if [ "$st" != 0 ] && ! armed && grep -q 'MISSING' <<<"$out"; then pass "B41 a changed file absent from the tree fails closed"; else fail "B41 a file missing from the tree was trusted (exit $st)" "$out"; fi
# The owner's files stay out of reach for a fork too (the guard reads them first, for every author).
ffix; events labeled boss
edit pulls_5_files_per_page_100 ". += [{filename: \"$APPROVALS\"}]"
CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
not_armed "B41 a fork touching the owner's files is not armed either"
# The race: the head moves between the event and the reads - nothing is armed here, whatever the verdict.
ffix; events labeled boss
CASE_ACTION=labeled CASE_APPROVED=true CASE_HEAD="$O1" FAKE_PERMS="boss=admin" fork_case
if [ "$st" = 0 ] && ! armed && grep -q 'head moved' <<<"$out"; then pass "B41 a fork whose head moved after the event is not armed on the stale one"; else fail "B41 a stale fork head was armed (exit $st)" "$out"; fi

case_fork_ready() { ffix; events labeled boss; CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
case_fork_owner_login() { ffix; events labeled boss; CASE_ACTION=labeled CASE_APPROVED=false FAKE_PERMS="boss=admin" fork_case "$MAINT"; }
mutant_flips "fork-road" 's/admin \| maintain \| write \| fork\)/admin | maintain | write)/' case_fork_ready not
mutant_flips "fork-author-not-asked" 's/if \[ "\$\{IS_FORK:\?\}" = .true. \]; then echo fork; else/if false; then echo fork; else/' case_fork_ready not
# A fork by the owner's login must reach the label read: with the no-op gate for automatic authors
# applied to it, the label event is ignored and a fork armed on its approval is not armed.
sed -E 's/if \[ "\$\{IS_FORK:\?\}" != .true. \]; then/if true; then/' "$work/step.raw" >"$work/mutant.raw"
if cmp -s "$work/step.raw" "$work/mutant.raw"; then fail "B38 the fork-not-exempt gate was not found"; else
  ffix; events labeled boss; STEP_RAW="$work/mutant.raw" CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case "$MAINT"
  if ! armed; then pass "B38 without the fork-not-exempt gate the owner's login would hide a fork's label"; else fail "B38 the fork-exempt mutation changed nothing" "$out"; fi
fi

# Mutations of the allowlist: each gate cut out must flip the case that needs it.
case_refused_infra() { ffix; events labeled boss; ffiles infrastructure/local/x.sh; CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
case_refused_migration() { ffix; events labeled boss; ffiles apps/core-service/src/migrations/x.ts; CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
case_refused_lookalike() { ffix; events labeled boss; ffiles frontend/src-tauri/src/x.ts; CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
case_refused_rename_out() {
  ffix; events labeled boss
  edit pulls_5_files_per_page_100 '. = [{filename: "frontend/src/lib/new.ts", previous_filename: "infrastructure/old.sh", status: "renamed"}]'
  CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case
}
case_symlink() { ffix; events labeled boss; CASE_MODE="frontend/src/lib/a.ts=120000" CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
mutant_flips "fork-allowlist" 's#fork_allowed "\$f" "\$st" \|\| fork_refusal#true || fork_refusal#' case_refused_infra armed
mutant_flips "fork-migrations" 's#\*/migrations/\* \| migrations/\*\) return 1 ;;#NEVER) return 1 ;;#' case_refused_migration armed
mutant_flips "fork-prefix-anchor" 's#frontend/src/\*\) \[\[#frontend/src*) [[#' case_refused_lookalike armed
mutant_flips "fork-previous-name" 's#if \[ -n "\$prev" \]; then fork_allowed#if false; then fork_allowed#' case_refused_rename_out armed
mutant_flips "fork-file-mode" 's#select\(\.mode != "100644" and \.mode != "100755"\)#select(false)#' case_symlink armed

# The new gates, each cut out must flip its case (a case that still passes without its gate proves nothing).
case_files() { ffix; events labeled boss; ffiles "${FILES[@]}"; CASE_ACTION=labeled CASE_APPROVED=true FAKE_PERMS="boss=admin" fork_case; }
FILES=('frontend/src/lib/x.test.ts#modified'); mutant_flips "fork-tests-added-only" 's#if \[ "\$st" != .added. \]; then fork_why=#if false; then fork_why=#' case_files armed
FILES=('frontend/src/test/setup.ts#added'); mutant_flips "fork-test-directory" 's#frontend/src/test/\* \| ##' case_files armed
FILES=(frontend/src/lib/ratchet.json); mutant_flips "fork-ratchet" 's#\*ratchet\* \| ##' case_files armed
FILES=(frontend/src/lib/y-allowlist.json); mutant_flips "fork-allowlist-name" 's#\*allowlist\* \| ##' case_files armed
FILES=(frontend/src/lib/baseline.json); mutant_flips "fork-baseline" 's#\| \*baseline\*\) return 1#) return 1#' case_files armed
FILES=(frontend/src/lib/styles/markupSources.ts); mutant_flips "fork-markup-sources" 's# \| frontend/src/lib/styles/markupsources\.ts##; /^frontend\/src\/lib\/styles\/markupsources\.ts$/d' case_files armed
FILES=(frontend/src/lib/package.json); mutant_flips "fork-package-json" 's#package\.json \| ##' case_files armed
FILES=(frontend/src/lib/tsconfig.json); mutant_flips "fork-tsconfig" 's#tsconfig\*\.json \| ##' case_files armed
FILES=(frontend/src/.oxlintrc.json); mutant_flips "fork-oxlintrc" 's# \| \.oxlintrc\*##' case_files armed
FILES=(docs/wiki/decisions/x.md); mutant_flips "fork-decisions" 's#docs/wiki/decisions/\* \| ##' case_files armed
FILES=(docs/wiki/durable-rules.md); mutant_flips "fork-durable-rules" 's# \| docs/wiki/durable-rules\.md##' case_files armed
FILES=(frontend/src/lib/a.svg); mutant_flips "fork-no-svg" 's#css\|json\|png#css|json|svg|png#' case_files armed
FILES=(frontend/src/lib/Security/x.ts); mutant_flips "fork-lowercase" 's#lp="\$\{1,,\}"#lp="$1"#' case_files armed
FILES=(frontend/src/lib/live/constants.ts); mutant_flips "fork-tool-imports" 's#grep -qxF -- "\$lp" <<<"\$fork_tool_imports" && return 1#false#' case_files armed
FILES=(frontend/src/lib/utils/x.ts#); mutant_flips "fork-row-status" 's#\|\| \[\[ ! "\$st" =~ \^\[a-z\]\+\$ \]\]; then#|| false; then#' case_files armed

# ── B42: NO FILE A TOOL IMPORTS CAN BE ARMED FROM A FORK (second security review of #4986) ─────────
# fork-tool-imports.mjs recomputes, from the tracked tools, scripts, e2e pages and build configs, every
# frontend/src file they import; the allowlist function (extracted from the workflow, the very text that
# ships) must refuse each of them whatever its status. A tool that starts importing another file fails here,
# and the fix is to add it to `fork_tool_imports` in arm-auto-merge.yml.
sed -n "/^fork_tool_imports='/,/^fork_refusal() {/p" "$work/step.raw" | sed '$d' >"$work/fork-allowed.sh"
imported_gaps() { # <script defining fork_allowed> -> the imported files it would accept
  local f gaps=''
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    # shellcheck source=/dev/null
    if (. "$1"; fork_allowed "$f" added); then gaps="$gaps $f"; fi
  done < <(cd "$ROOT" && bun .github/scripts/tests/fork-tool-imports.mjs)
  echo "$gaps"
}
gaps="$(imported_gaps "$work/fork-allowed.sh")"
if [ -z "${gaps// /}" ]; then pass "B42 every frontend/src file a tool imports is refused for a fork"; else fail "B42 an allowlist entry is missing for:$gaps"; fi
n_imports="$(cd "$ROOT" && bun .github/scripts/tests/fork-tool-imports.mjs | grep -c .)"
if [ "$n_imports" -ge 15 ]; then pass "B42 the scan finds the tools' imports ($n_imports files), so an empty result cannot pass for a clean one"; else fail "B42 the scan found only $n_imports files"; fi
sed '/^frontend\/src\/lib\/utils\/soundpalette\.ts$/d' "$work/fork-allowed.sh" >"$work/fork-allowed-mutant.sh"
if cmp -s "$work/fork-allowed.sh" "$work/fork-allowed-mutant.sh"; then fail "B42 mutation changed nothing"; else
  gaps="$(imported_gaps "$work/fork-allowed-mutant.sh")"
  if grep -q soundPalette <<<"$gaps"; then pass "B42 without its list entry a tool-imported file is accepted, and the check says which"; else fail "B42 the missing entry was not noticed" "$gaps"; fi
fi

# ── B20: `pull_request_target` runs with the base repository's secrets: it never checks out ───────
if grep -qE '^\s*-?\s*uses:\s*actions/checkout' "$wf"; then
  fail "B20 arm-auto-merge.yml checks out code under pull_request_target"
else
  pass "B20 arm-auto-merge.yml still checks nothing out"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures of $((passes + failures)) arm-auto-merge App assertion(s) FAILED"
  exit 1
fi
echo "all $passes arm-auto-merge App assertions passed"
