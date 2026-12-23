#!/usr/bin/env bash
# DO THE LOCAL CHECKS DECIDE WHAT THEY CLAIM - and can a CI job arrive without a local tier?
#
# `.github/scripts/local-ci.sh` is what the pre-commit and pre-push hooks run (owner, 2026-12-16:
# one light behaviour for everyone, CI for the rest). Its decisions fail SILENTLY when wrong: a path
# rule that matches nothing runs no check and says nothing. So this runs the script's own decisions
# against scratch repositories - the push FOR REAL against stub checks (a dry push is refused: it
# would be a push nothing checked) and the push plan through `local-ci.sh push-plan` - and pins:
#   1. every job of ci.yml has a tier in JOB_TIERS, and every tier names a job that exists;
#   2. the inventory in docs/wiki/cicd.md names every job (it is the one copy of the table);
#   3. the push refuses a push to main, a dry run, a dirty tree and a ref that is not HEAD, names a
#      failing check, passes at once on a commit it already verified, checks a release branch or a
#      tag against its own base, and MERGES NOTHING; its plan follows the range, through the same
#      scopes as CI;
#   4. an unset DOCS_PRIVATE_DENYLIST_FILE is said, never a refusal;
#   5. the commit formats the staged files only, and the tracked hooks call this script.
#
# Usage: bash .github/scripts/tests/local-ci.test.sh   (no arguments, no network)
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../../.." && pwd)
# Run from a hook, GIT_DIR names the REAL repository and every `git -C "$scratch"` below would write
# into it (2026-11-15: two "base" commits and a test identity in the shared config). Dropped first.
# shellcheck disable=SC2046 # one variable name per word, by construction
unset $(git rev-parse --local-env-vars)
fail=0
# AND THE REAL REPOSITORY'S CONFIG IS THE SAME AFTER THE RUN. The leak above wrote user.*,
# commit.gpgsign, core.hooksPath and core.autocrlf (what `configure` sets) and core.bare (what
# `git init` re-initialising a work-tree-less GIT_DIR writes) into the shared .git/config, and the
# main checkout stopped working. Those keys are read before and compared after, byte for byte.
guarded_config() {
  git -C "$repo_root" config --local --list | grep -E '^(core\.bare|core\.hooksPath|user\.|commit\.gpgsign)=' || true
}
config_before=$(guarded_config)
ok() { echo "  ok    $1"; }
bad() {
  echo "  FAIL  $1"
  fail=1
}
# check <said when it holds> <said when it does not> <command...>
check() {
  local good="$1" wrong="$2"
  shift 2
  if "$@"; then ok "$good"; else bad "$wrong"; fi
}
has() { grep -qF -- "$1" <<<"$2"; }

# ── 1. every CI job has a tier ──────────────────────────────────────────────────────────────────
echo "every job of ci.yml has a local tier:"
ci_jobs=$(sed -n '/^jobs:/,$p' "$repo_root/.github/workflows/ci.yml" | grep -E '^  [a-z0-9-]+:$' | sed 's/^  //; s/:$//' | sort)
tiers=$(bash "$repo_root/.github/scripts/local-ci.sh" tiers)
tier_jobs=$(awk 'NF {print $1}' <<<"$tiers" | sort)
[ -n "$ci_jobs" ] || bad "read no job out of ci.yml - the parse is wrong, not the workflow"
missing=$(comm -23 <(echo "$ci_jobs") <(echo "$tier_jobs"))
stale=$(comm -13 <(echo "$ci_jobs") <(echo "$tier_jobs"))
check "$(grep -c . <<<"$ci_jobs") jobs, each with a tier" "jobs with no tier in JOB_TIERS: $(echo "$missing" | tr '\n' ' ')" test -z "$missing"
check "every tier names a job that exists" "JOB_TIERS names jobs ci.yml no longer has: $(echo "$stale" | tr '\n' ' ')" test -z "$stale"
bad_tiers=$(awk 'NF && $2 !~ /^(push|ci-only|split)$/ {print $1}' <<<"$tiers")
check "every tier is push, ci-only or split" "unknown tier for: $bad_tiers" test -z "$bad_tiers"

# ── 2. the inventory names every job ────────────────────────────────────────────────────────────
echo "docs/wiki/cicd.md's inventory names every job:"
inventory=$(sed -n '/^## Checks at commit, at push, and in CI only/,/^## [^C]/p' "$repo_root/docs/wiki/cicd.md")
unnamed=""
while IFS= read -r job; do
  has "\`$job\`" "$inventory" || unnamed="$unnamed $job"
done <<<"$ci_jobs"
check "the section exists" "no '## Checks at commit, at push, and in CI only' section in docs/wiki/cicd.md" test -n "$inventory"
check "every job appears in the inventory" "jobs the inventory does not name:$unnamed" test -z "$unnamed"

# ── scratch repositories ────────────────────────────────────────────────────────────────────────
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
ZERO=0000000000000000000000000000000000000000

# A repository carrying the scripts under test and the files the rules look for. Its own config
# names an identity and disables signing and hooks, because the push tier MERGES in it.
make_repo() {
  local dir="$1"
  mkdir -p "$dir/.github/scripts" "$dir/.github/workflows" "$dir/frontend/src/lib/x" "$dir/docs/wiki/backlog.d" \
    "$dir/apps/core-service/src/a"
  cp "$repo_root/.github/scripts/local-ci.sh" "$repo_root/.github/scripts/ci-scopes.sh" \
    "$repo_root/.github/scripts/checks.sh" "$repo_root/.github/scripts/machine-slot.mjs" "$dir/.github/scripts/"
  echo "name: CI" >"$dir/.github/workflows/ci.yml"
  echo "export const a = 1;" >"$dir/frontend/src/lib/x/mod.ts"
  echo "test" >"$dir/frontend/src/lib/x/mod.test.ts"
  echo "test" >"$dir/frontend/src/lib/x/mod.edge.test.ts"
  # A scan of the source tree, and a test that reads a file's text: the import graph sees neither.
  echo "import { sourceFiles } from '../../test/sourceTree';" >"$dir/frontend/src/lib/scan.test.ts"
  echo "readFileSync('x/mod.ts');" >"$dir/frontend/src/lib/reads.test.ts"
  echo "readFileSync('other.ts');" >"$dir/frontend/src/lib/unrelated.test.ts"
  echo "export const b = 1;" >"$dir/apps/core-service/src/a/svc.ts"
  echo "spec" >"$dir/apps/core-service/src/a/svc.spec.ts"
  echo "spec" >"$dir/apps/core-service/src/a/svc.integration.spec.ts"
  echo "# Page" >"$dir/docs/wiki/page.md"
  printf 'a\n' >"$dir/shared.txt"
  git -C "$dir" init -q -b main .
  configure "$dir"
  git -C "$dir" add -A
  git -C "$dir" commit -qm base
}
configure() {
  git -C "$1" config user.name t
  git -C "$1" config user.email t@t.invalid
  git -C "$1" config commit.gpgsign false
  # The value local-ci.sh insists on; a scratch repository has no `.husky/`, so git runs nothing.
  git -C "$1" config core.hooksPath .husky
  git -C "$1" config core.autocrlf false
}

# ── 4. the push ─────────────────────────────────────────────────────────────────────────────────
# RUN FOR REAL, never dry: a dry push would be a push nothing checked, so the push tier refuses one.
# The fixture's checks are stubs at the paths the plan names, each failing when FAIL_ME exists.
echo "the push tier merges origin/main into a feature branch, and refuses what it cannot vouch for:"
stub_checks() { # <dir>: every check the push plans for this fixture, as a stub, committed
  local dir="$1" name
  mkdir -p "$dir/.github/scripts/tests"
  local stub="import { existsSync } from 'node:fs';
if (existsSync('FAIL_ME')) { console.log('stub: FAIL_ME is present'); process.exit(1); }"
  for name in wiki-links docs-merge-artefacts backlog-plan backlog-fragments decisions-one-file-each backlog-closed claude-md-cap \
    docs-private-guard executable-bit pipefail-early-reader migration-numbers image-scan-allowlist \
    control-characters no-nul-in-source line-endings; do
    printf '%s\n' "$stub" >"$dir/.github/scripts/tests/$name.test.mjs"
  done
  printf '#!/usr/bin/env bash\necho "stub checks.sh $*"\n' >"$dir/.github/scripts/checks.sh"
  git -C "$dir" add -A
  git -C "$dir" commit -qm stubs
}
origin="$scratch/origin.git"
git init -q --bare -b main "$origin"
p="$scratch/push"
other="$scratch/other"
make_repo "$p"
stub_checks "$p"
git -C "$p" remote add origin "$origin"
git -C "$p" push -q origin main
git -C "$p" switch -q -c feature
git clone -q "$origin" "$other"
configure "$other"

# push_hook <local sha> [remote ref] [remote sha]: what git hands .husky/pre-push.
push_hook() {
  (cd "$p" && printf 'refs/heads/x %s %s %s\n' "$1" "${2:-refs/heads/feature}" "${3:-$ZERO}" |
    DOCS_PRIVATE_DENYLIST_FILE=none bash .github/scripts/local-ci.sh push origin 2>&1)
}
# shellcheck disable=SC2317,SC2329 # called through `check` (0.10 names it SC2317, 0.11 SC2329)
ran() { grep -qE "^\[push [0-9]+/[0-9]+\] $1 ok" <<<"$2"; }
stamp_file="$(cd "$p" && realpath "$(git rev-parse --git-path canari-local-ci)")/verified-head"

echo "feature" >"$p/feature.txt"
git -C "$p" add feature.txt
git -C "$p" commit -qm feature
head=$(git -C "$p" rev-parse HEAD)
rc=0
out=$(cd "$p" && printf 'refs/heads/feature %s refs/heads/feature %s\n' "$head" "$ZERO" |
  LOCAL_CI_DRY_RUN=1 DOCS_PRIVATE_DENYLIST_FILE=none bash .github/scripts/local-ci.sh push origin 2>&1) || rc=$?
check "a dry push is refused" "LOCAL_CI_DRY_RUN=1 let a push through (rc=$rc): $out" \
  test "$rc" -ne 0 -a -n "$(grep -F 'would let a push through' <<<"$out" || true)"
check "and stamps nothing" "a dry push wrote the stamp" test ! -s "$stamp_file"
rc=0
out=$(push_hook "$head") || rc=$?
check "a branch on top of origin/main runs its checks and passes" "a clean push was refused or ran nothing (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(ran control-characters "$out" && echo y)"
check "and stamps the commit it checked" "the verified commit was not stamped" test "$(cat "$stamp_file" 2>/dev/null)" = "$head"
rc=0
out=$(push_hook "$head") || rc=$?
check "the same commit pushed again is not re-checked (the stamp)" "a verified commit was checked again or refused (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F 'already passed every local check' <<<"$out" || true)" -a -z "$(grep -F '] control-characters' <<<"$out" || true)"

# A remote head PAST the stamp (the branch updated with main on GitHub) is the base, not the stamp:
# the range from the older stamp would carry every file the update brought in.
git -C "$p" switch -q -c updated
echo "merged" >"$p/merged.txt"
git -C "$p" add merged.txt
git -C "$p" commit -qm "remote update"
remote_head=$(git -C "$p" rev-parse HEAD)
echo "next" >"$p/next.txt"
git -C "$p" add next.txt
git -C "$p" commit -qm next
rc=0
out=$(push_hook "$(git -C "$p" rev-parse HEAD)" refs/heads/updated "$remote_head") || rc=$?
check "a stamp older than the remote head is not the base" "the older stamp was taken as the base (rc=$rc): $out" \
  test "$rc" -eq 0 -a -z "$(grep -F 'was verified; checking only' <<<"$out" || true)" -a -n "$(grep -F "against ${remote_head:0:12}" <<<"$out" || true)"
git -C "$p" switch -q feature
printf '%s\n' "$head" >"$stamp_file"

rc=0
out=$(push_hook "$head" refs/heads/main "$ZERO") || rc=$?
check "a push to main is refused by name" "a push to main was let through (rc=$rc): $out" \
  test "$rc" -ne 0 -a -n "$(grep -F 'this push goes to main' <<<"$out" || true)"

echo "dirty" >>"$p/feature.txt"
rc=0
out=$(push_hook "$head") || rc=$?
check "a dirty tree is refused" "a dirty tree was not refused (rc=$rc): $out" test "$rc" -ne 0 -a -n "$(grep -F 'uncommitted changes' <<<"$out" || true)"
git -C "$p" checkout -q -- feature.txt

rc=0
out=$(push_hook "$(git -C "$p" rev-parse HEAD~1)") || rc=$?
check "a pushed ref that is not HEAD is refused" "a ref other than HEAD was not refused (rc=$rc): $out" \
  test "$rc" -ne 0 -a -n "$(grep -F 'not the checked-out commit' <<<"$out" || true)"

rc=0
out=$(cd "$p" && printf 'refs/heads/gone %s refs/heads/gone %s\n' "$ZERO" "$head" |
  DOCS_PRIVATE_DENYLIST_FILE=none bash .github/scripts/local-ci.sh push origin 2>&1) || rc=$?
check "a deletion-only push passes without checks" "a deletion-only push (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F 'nothing but deletions' <<<"$out" || true)"

# A check that fails refuses, with the end of its log.
git -C "$p" switch -q -c failing main
echo "x" >"$p/FAIL_ME"
git -C "$p" add FAIL_ME
git -C "$p" commit -qm failing
rc=0
out=$(push_hook "$(git -C "$p" rev-parse HEAD)" refs/heads/failing) || rc=$?
check "a failing check refuses the push, naming itself" "a failing check did not refuse (rc=$rc): $out" \
  test "$rc" -ne 0 -a -n "$(grep -F 'FAILED' <<<"$out" || true)" -a -n "$(grep -F 'stub: FAIL_ME is present' <<<"$out" || true)"
git -C "$p" rm -q -f FAIL_ME
git -C "$p" commit -qm unfail

# A release branch is not headed for main: checked as it is, against its own base, never merged.
git -C "$p" switch -q -c release/v1 main
echo "fix" >"$p/release.txt"
git -C "$p" add release.txt
git -C "$p" commit -qm release-fix
rel_head=$(git -C "$p" rev-parse HEAD)
rc=0
out=$(push_hook "$rel_head" refs/heads/release/v1) || rc=$?
check "a new release branch is checked without a merge of main" "a release push merged main or failed (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F 'nothing is merged' <<<"$out" || true)"
check "its checks ran" "a release push ran no check: $out" ran control-characters "$out"
check "and the release branch was left as committed" "the release branch moved" test "$(git -C "$p" rev-parse HEAD)" = "$rel_head"
git -C "$p" push -q origin release/v1
echo "fix 2" >>"$p/release.txt"
git -C "$p" commit -qam release-fix-2
rc=0
out=$(push_hook "$(git -C "$p" rev-parse HEAD)" refs/heads/release/v1 "$rel_head") || rc=$?
check "an existing release branch is checked against what the remote holds" "a release update was not based on its remote sha (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F "against ${rel_head:0:12}, nothing is merged" <<<"$out" || true)"
# A tag, annotated: the commit under it is what is checked, and nothing is merged.
echo "fix 3" >>"$p/release.txt"
git -C "$p" commit -qam release-fix-3
git -C "$p" tag -a v1.0.0 -m v1.0.0
tag_head=$(git -C "$p" rev-parse HEAD)
rc=0
out=$(push_hook "$(git -C "$p" rev-parse v1.0.0)" refs/tags/v1.0.0) || rc=$?
check "an annotated tag is checked as its commit, without a merge" "a tag push merged main, failed, or was refused (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F 'nothing is merged' <<<"$out" || true)" -a "$(git -C "$p" rev-parse HEAD)" = "$tag_head"

# ── 4b. the push runs what CI would run for its range, and nothing more ─────────────────────────
echo "the push plan follows the range, through the same scopes as CI:"
s_origin="$scratch/scope-origin.git"
git init -q --bare -b main "$s_origin"
s="$scratch/scope"
make_repo "$s"
git -C "$s" remote add origin "$s_origin"
git -C "$s" push -q origin main
git -C "$s" switch -q -c feature
scope_push() { # <message>: commit what is staged, and print the push plan of that one commit
  git -C "$s" commit -qm "$1"
  (cd "$s" && bash .github/scripts/local-ci.sh push-plan HEAD~1 2>&1) || true
}
# shellcheck disable=SC2317,SC2329 # called through `check` (0.10 names it SC2317, 0.11 SC2329)
planned() { grep -F "PLAN $1:" <<<"$2" >/dev/null; }
echo "# Changed" >>"$s/docs/wiki/page.md"
git -C "$s" add docs/wiki/page.md
out=$(scope_push docs)
check "a docs-only push runs the docs gates" "a docs-only push planned no wiki-links: $out" planned wiki-links "$out"
check "a docs-only push runs no frontend suite" "a docs-only push planned the frontend suite" \
  test -z "$(grep -F 'PLAN frontend-test:' <<<"$out" || true)"
check "a docs-only push runs no Rust suite" "a docs-only push planned a Rust crate" \
  test -z "$(grep -F 'PLAN rust ' <<<"$out" || true)"
check "a docs-only push does not run make test-ci-scripts" "a docs-only push planned test-ci-scripts" \
  test -z "$(grep -F 'PLAN test-ci-scripts:' <<<"$out" || true)"
check "and says the rest of that suite is CI's" "a skipped test-ci-scripts was not named" \
  test -n "$(grep -F 'CI only: test-ci-scripts' <<<"$out" || true)"
echo "export const a = 2;" >"$s/frontend/src/lib/x/mod.ts"
git -C "$s" add frontend/src/lib/x/mod.ts
out=$(scope_push frontend)
check "a frontend change runs the frontend suite" "a frontend change planned no frontend-test: $out" planned frontend-test "$out"
check "a frontend change does not run make test-ci-scripts" "a frontend change planned test-ci-scripts" \
  test -z "$(grep -F 'PLAN test-ci-scripts:' <<<"$out" || true)"
check "and its vitest is the related run, not the whole suite" "the push planned the whole vitest suite: $out" \
  test -n "$(grep -F 'checks.sh frontend-test-related ' <<<"$out" || true)"
related() { (cd "$s" && CHECKS_DRY_RUN=1 bash .github/scripts/checks.sh frontend-test-related HEAD~1 2>&1) || true; }
out=$(related)
check "the related run takes the changed file" "the changed file was not handed to vitest related: $out" \
  test -n "$(grep -Fx 'related: src/lib/x/mod.ts' <<<"$out" || true)"
check "plus every scan of the source tree" "a source-tree scan was left out of the related run: $out" \
  test -n "$(grep -Fx 'related: src/lib/scan.test.ts' <<<"$out" || true)"
check "plus a test that reads the changed file's text" "a test reading the changed file was left out: $out" \
  test -n "$(grep -Fx 'related: src/lib/reads.test.ts' <<<"$out" || true)"
check "and not a test about another file" "a test unrelated to the change was planned: $out" \
  test -z "$(grep -F 'unrelated.test.ts' <<<"$out" || true)"
check "and it does not run the whole suite" "a source change ran the whole suite: $out" \
  test -z "$(grep -F 'the whole suite is CI'"'"'s' <<<"$out" || true)"
echo "export default {};" >"$s/frontend/vitest.config.ts"
git -C "$s" add frontend/vitest.config.ts
git -C "$s" commit -qm vitest-config
out=$(related)
check "a change to the test setup leaves the whole suite to CI, by a named line" "a vitest config change did not name the whole suite as CI's: $out" \
  test -n "$(grep -F 'the test setup changed (vitest.config.ts) - the whole suite is CI'"'"'s' <<<"$out" || true)"
printf '#!/usr/bin/env bash\necho hi\n' >"$s/.github/scripts/new.sh"
git -C "$s" add .github/scripts/new.sh
out=$(scope_push script)
check "a CI script change leaves make test-ci-scripts to CI (owner, 2026-11-16)" "a script change planned test-ci-scripts: $out" \
  test -z "$(grep -F 'PLAN test-ci-scripts:' <<<"$out" || true)"
check "and lints the pushed script" "the pushed script was not handed to shellcheck" \
  test -n "$(grep -F 'shellcheck .github/scripts/new.sh' <<<"$out" || true)"
# A crate change: its suite is CI's (owner, 2026-11-16), and the push says so by name.
mkdir -p "$s/apps/call-service/src"
echo "fn main() {}" >"$s/apps/call-service/src/main.rs"
git -C "$s" add apps/call-service/src/main.rs
out=$(scope_push rust)
check "a crate change leaves that crate's suite to CI, by a named line" "a call-service change planned a Rust job or named none: $out" \
  test -z "$(grep -F 'PLAN rust ' <<<"$out" || true)" -a -n "$(grep -F 'CI only: the Rust crates' <<<"$out" || true)"
check "and not the frontend suite" "a Rust change planned the frontend suite" \
  test -z "$(grep -F 'PLAN frontend-test:' <<<"$out" || true)"
check "a range with no Nest service plans no service typecheck" "a Rust-only change planned a typecheck: $out" \
  test -z "$(grep -F 'PLAN typecheck-' <<<"$out" || true)"
# A service change runs ITS typecheck (specs included, which ts-jest's isolatedModules never types),
# and only its own: 2026-11-23, #3989 shipped TS2345 in a scheduler and its spec.
mkdir -p "$s/apps/social-service/src"
echo "export const c = 1;" >"$s/apps/social-service/src/c.ts"
git -C "$s" add apps/social-service/src/c.ts
out=$(scope_push service)
check "a service change plans that service's typecheck" "a social-service change planned no typecheck-social-service: $out" planned typecheck-social-service "$out"
check "and no other service's" "a social-service change planned another service's typecheck: $out" \
  test -z "$(grep -E 'PLAN typecheck-(core|media|chat-delivery)-service' <<<"$out" || true)"
check "and it is the typecheck step through checks.sh" "the typecheck was not run through checks.sh ts: $out" \
  test -n "$(grep -F 'checks.sh ts apps/social-service install typecheck' <<<"$out" || true)"
mkdir -p "$s/libs/contracts"
echo '{}' >"$s/libs/contracts/rule.json"
git -C "$s" add libs/contracts/rule.json
out=$(scope_push contract)
for svc in core-service social-service chat-delivery-service; do
  check "a libs/contracts change plans typecheck-$svc" "a contracts change planned no typecheck-$svc: $out" planned "typecheck-$svc" "$out"
done
check "but not media-service's, which does not read it" "a contracts change planned typecheck-media-service: $out" \
  test -z "$(grep -F 'PLAN typecheck-media-service' <<<"$out" || true)"
# A top-level frontend config file, ALONE, owes the frontend jobs (2026-11-16: `kit.config.js` did not).
for cfg in kit.config.js oxvelte.config.json project.inlang/settings.json; do
  mkdir -p "$s/frontend/$(dirname "$cfg")"
  echo "// $cfg" >"$s/frontend/$cfg"
  git -C "$s" add "frontend/$cfg"
  out=$(scope_push "cfg-$cfg")
  check "a change to frontend/$cfg alone plans the frontend suite" "frontend/$cfg alone planned no frontend-test: $out" planned frontend-test "$out"
  scopes=$(cd "$s" && CI_WORKFLOW=.github/workflows/ci.yml bash .github/scripts/ci-scopes.sh HEAD~1 HEAD 2>/dev/null)
  check "and CI's scope script says frontend=true" "ci-scopes.sh said frontend=false for frontend/$cfg: $scopes"     test -n "$(grep -Fx 'frontend=true' <<<"$scopes" || true)"
done
git -C "$s" rm -q frontend/src/lib/unrelated.test.ts
git -C "$s" commit -qm delete-a-test
out=$(related)
check "a deletion under frontend/src leaves the whole suite to CI, by a named line" "a deleted frontend/src file did not name the whole suite as CI's: $out" \
  test -n "$(grep -F 'a file under frontend/src was deleted (src/lib/unrelated.test.ts) - the whole suite is CI'"'"'s' <<<"$out" || true)"
mkdir -p "$s/libs/proto"
echo 'syntax = "proto3";' >"$s/libs/proto/canari.proto"
git -C "$s" add libs/proto/canari.proto
git -C "$s" commit -qm proto
out=$(related)
check "a change to libs/proto (generated into src) leaves the whole suite to CI" "a libs/proto change did not name the whole suite as CI's: $out" \
  test -n "$(grep -F 'the test setup changed (libs/proto/canari.proto) - the whole suite is CI'"'"'s' <<<"$out" || true)"

# ── 5. the hooks ────────────────────────────────────────────────────────────────────────────────
echo "the machine cache never serves what the working tree changed:"
mkdir -p "$s/frontend/mls-core"
check "clean inputs may use the cache" "clean inputs were called dirty" \
  bash -c "cd '$s' && ! bash .github/scripts/local-ci.sh wasm-dirty"
echo "// edited" >"$s/frontend/mls-core/lib.rs"
check "an uncommitted crate file bypasses it" "a dirty crate was not detected" \
  bash -c "cd '$s' && bash .github/scripts/local-ci.sh wasm-dirty"
rm -rf "$s/frontend/mls-core"

echo "the tracked hooks call the script:"
check ".husky/pre-commit runs the commit tier" ".husky/pre-commit does not run local-ci.sh commit" \
  grep -q 'local-ci.sh commit' "$repo_root/.husky/pre-commit"
check ".husky/pre-push runs the push tier" ".husky/pre-push does not run local-ci.sh push" \
  grep -q 'local-ci.sh push' "$repo_root/.husky/pre-push"
run_ci=$(sed -n '/^run-ci:/,/^$/p' "$repo_root/Makefile")
check "make run-ci runs the same plan" "make run-ci does not call local-ci.sh all" has "local-ci.sh all" "$run_ci"
# core.hooksPath: the shell and the JS copies agree, and a wrong value refuses both tiers.
js_path=$(sed -n "s/^export const HOOKS_PATH = '\(.*\)';$/\1/p" "$repo_root/frontend/scripts/hooks-path.js")
sh_path=$(sed -n 's/^HOOKS_PATH=//p' "$repo_root/.github/scripts/local-ci.sh")
check "local-ci.sh and hooks-path.js name the same hooks path ($sh_path)" \
  "local-ci.sh says '$sh_path', hooks-path.js says '$js_path'" test -n "$sh_path" -a "$sh_path" = "$js_path"
h="$scratch/hooks"
make_repo "$h"
for wrong in /abs/hooks ""; do
  if [ -n "$wrong" ]; then git -C "$h" config core.hooksPath "$wrong"; else git -C "$h" config --unset core.hooksPath; fi
  rc=0
  out=$(cd "$h" && echo x >>shared.txt && git add shared.txt && LOCAL_CI_DRY_RUN=1 bash .github/scripts/local-ci.sh commit 2>&1) || rc=$?
  check "commit refuses core.hooksPath='${wrong:-<unset>}'" "commit ran with core.hooksPath='${wrong:-<unset>}'" \
    test "$rc" -ne 0 -a -n "$(grep -F 'Run bun install in frontend/' <<<"$out" || true)"
  rc=0
  out=$(cd "$h" && git reset -q --hard && printf 'refs/heads/feature %s refs/heads/feature %s\n' "$(git rev-parse HEAD)" "$ZERO" |
    bash .github/scripts/local-ci.sh push origin 2>&1) || rc=$?
  check "push refuses core.hooksPath='${wrong:-<unset>}'" "push ran with core.hooksPath='${wrong:-<unset>}'" \
    test "$rc" -ne 0 -a -n "$(grep -F 'Run bun install in frontend/' <<<"$out" || true)"
done
# An older branch's install writes `.husky/_` into the shared config: said, not refused.
git -C "$h" config core.hooksPath .husky/_
git -C "$h" reset -q --hard
rc=0
out=$(cd "$h" && echo y >>shared.txt && git add shared.txt && LOCAL_CI_DRY_RUN=1 bash .github/scripts/local-ci.sh commit 2>&1) || rc=$?
check "core.hooksPath='.husky/_' (an older install) runs the commit tier, saying so" \
  "core.hooksPath='.husky/_' was refused or not named (rc=$rc): $out" \
  test "$rc" -eq 0 -a -n "$(grep -F 'written by an older branch' <<<"$out" || true)"
git -C "$h" reset -q --hard

# The commit tier lints only the staged scripts, and only those of the set CI lints.
narrowed=$(make -s -n -C "$repo_root" lint-ci-scripts FILES=".github/scripts/local-ci.sh frontend/not-linted.sh")
check "FILES narrows shellcheck to the staged scripts CI lints" "FILES does not narrow the shellcheck run" \
  test -n "$(grep -F 'set -- .github/scripts/local-ci.sh;' <<<"$narrowed" || true)"
everything=$(make -s -n -C "$repo_root" lint-ci-scripts)
check "without FILES, shellcheck lints the whole set" "without FILES, the set is not linted whole" \
  has "scripts/*.sh" "$everything"

# A shellcheck other than the pinned one is refused, naming both versions.
fake_bin="$scratch/fake-bin"
mkdir -p "$fake_bin"
printf '#!/bin/sh\necho "ShellCheck - shell script analysis tool"\necho "version: 9.9.9"\n' >"$fake_bin/shellcheck"
chmod +x "$fake_bin/shellcheck"
out=$(cd "$repo_root" && PATH="$fake_bin:$PATH" bash .github/scripts/local-ci.sh shellcheck .github/scripts/local-ci.sh 2>&1) || true
check "a shellcheck at another version than .shellcheck-version is refused" \
  "a shellcheck at another version was used: $out" \
  test -n "$(grep -F 'this machine has v9.9.9' <<<"$out" || true)"

# ── 9. one behaviour for everyone (owner, 2026-12-16) ───────────────────────────────────────────
echo "the push merges nothing, and needs nothing a contributor lacks:"
git -C "$p" fetch -q origin
git -C "$p" switch -q -c nomerge origin/main
echo "mine" >"$p/mine.txt"
git -C "$p" add mine.txt
git -C "$p" commit -qm mine
nm_head=$(git -C "$p" rev-parse HEAD)
echo "main side" >"$other/main-side.txt"
git -C "$other" add main-side.txt
git -C "$other" commit -qm main-side
git -C "$other" push -q origin main
rc=0
out=$(push_hook "$nm_head" refs/heads/nomerge) || rc=$?
check "origin/main moved: the push passes at once, with no refusal to push again" "a push behind origin/main was refused or merged (rc=$rc): $out" \
  test "$rc" -eq 0 -a -z "$(grep -F 'push again' <<<"$out" || true)" -a -z "$(grep -F 'merging origin/main' <<<"$out" || true)"
check "and the branch is exactly as committed" "the push changed the branch" test "$(git -C "$p" rev-parse HEAD)" = "$nm_head"
check "the range is the branch's own commits since it left main" "the range was not the merge base: $out" has "to find where this branch leaves it (nothing is merged)" "$out"

push_unset() { # the hook as git runs it, DOCS_PRIVATE_DENYLIST_FILE unset
  (cd "$p" && printf 'refs/heads/x %s refs/heads/nomerge2 %s\n' "$1" "$ZERO" |
    env -u DOCS_PRIVATE_DENYLIST_FILE bash .github/scripts/local-ci.sh push origin 2>&1)
}
echo "more" >>"$p/mine.txt"
git -C "$p" commit -qam mine-2
rc=0
out=$(push_unset "$(git -C "$p" rev-parse HEAD)") || rc=$?
check "an unset DOCS_PRIVATE_DENYLIST_FILE does not stop a push" "the push was refused for the unset variable (rc=$rc): $out" test "$rc" -eq 0 -a -z "$(grep -F 'REFUSED' <<<"$out" || true)"
check "and says the named half of the private-data scan did not run" "the push did not say the names half was skipped: $out" has "DID NOT RUN" "$out"

echo "docs-private-guard declares the absence instead of refusing:"
guard="$repo_root/.github/scripts/tests/docs-private-guard.test.mjs"
gs="$scratch/guard"
git init -q -b main "$gs"
rc=0
out=$(cd "$gs" && env -u DOCS_PRIVATE_DENYLIST_FILE bun "$guard" "$gs" 2>&1) || rc=$?
check "variable unset: passes, saying the names half did not run" "an unset variable was refused (rc=$rc): $out" test "$rc" -eq 0 -a -n "$(grep -F 'DID NOT RUN' <<<"$out" || true)"
# THE MAINTAINER'S MACHINE KEEPS THE REFUSAL: where the private notes folder exists (../../canari-private-docs,
# relative to the repository), an unset variable is refused with the exact line to type, and `none` passes.
mkdir -p "$scratch/maint/work/guard" "$scratch/maint/canari-private-docs"
git init -q -b main "$scratch/maint/work/guard"
rc=0
out=$(cd "$scratch/maint/work/guard" && env -u DOCS_PRIVATE_DENYLIST_FILE bun "$guard" "$scratch/maint/work/guard" 2>&1) || rc=$?
check "a machine holding the private notes is refused when the variable is unset, with the exact none line" "an unset variable passed on a maintainer machine (rc=$rc): $out" test "$rc" -ne 0 -a -n "$(grep -F 'export DOCS_PRIVATE_DENYLIST_FILE=none' <<<"$out" || true)"
# A worktree at ANOTHER depth resolves the notes from the main checkout, so it still refuses.
git -C "$scratch/maint/work/guard" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m init
git -C "$scratch/maint/work/guard" worktree add -q "$scratch/elsewhere/deep/er/wt" -b wt-branch
rc=0
out=$(cd "$scratch/elsewhere/deep/er/wt" && env -u DOCS_PRIVATE_DENYLIST_FILE bun "$guard" "$scratch/elsewhere/deep/er/wt" 2>&1) || rc=$?
check "a worktree at another depth still finds the private notes through the main checkout" "a worktree escaped the refusal (rc=$rc): $out" test "$rc" -ne 0
rc=0
out=$(cd "$scratch/maint/work/guard" && DOCS_PRIVATE_DENYLIST_FILE=none bun "$guard" "$scratch/maint/work/guard" 2>&1) || rc=$?
check "and the same machine passes when it says none on purpose" "none was refused on a maintainer machine (rc=$rc): $out" test "$rc" -eq 0
rc=0
out=$(cd "$gs" && DOCS_PRIVATE_DENYLIST_FILE="$scratch/missing-list" bun "$guard" "$gs" 2>&1) || rc=$?
check "a variable naming a missing file is still refused" "a missing denylist file was accepted (rc=$rc): $out" test "$rc" -ne 0

echo "the commit formats and lints the staged files only:"
mc="$scratch/mincommit"
make_repo "$mc"
echo "more" >>"$mc/docs/wiki/page.md"
git -C "$mc" add docs/wiki/page.md
rc=0
out=$(cd "$mc" && bash .github/scripts/local-ci.sh commit 2>&1) || rc=$?
check "a staged page (nothing to format or lint) passes, naming the staged-files scope" "commit failed on a page (rc=$rc): $out" test "$rc" -eq 0 -a -n "$(grep -F 'the staged files only' <<<"$out" || true)"
check "and starts no package-wide run" "the commit named a whole-package script" test -z "$(grep -E 'lint:fix|run format' <<<"$out" || true)"
check "the hook holds no whole-package loop any more" "the pre-commit hook still sweeps packages" test -z "$(grep -E 'lint:fix|BUN_PACKAGES' "$repo_root/.husky/pre-commit" || true)"
check "no hook calls the full plan" "a hook calls local-ci.sh all" test -z "$(grep -E 'local-ci.sh (all|ready)' "$repo_root/.husky/pre-commit" "$repo_root/.husky/pre-push" || true)"

echo "the real repository is untouched:"
config_after=$(guarded_config)
check "core.bare, core.hooksPath, user.* and commit.gpgsign are as before the run" \
  "this run changed the real repository's config: before [$config_before] after [$config_after]" \
  test "$config_before" = "$config_after"

exit "$fail"
