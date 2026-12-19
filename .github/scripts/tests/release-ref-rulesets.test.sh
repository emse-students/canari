#!/bin/bash
# =================================================================================================
# THE RELEASE-REF RULESET GUARD, AGAINST A FAKE `gh`: present, missing, wrong target, an extra bypass
# actor, a restriction left out, an inactive ruleset, a refused read, and the mutation that proves
# each verdict comes from the code and not from the fixtures.
# =================================================================================================
# shellcheck disable=SC2016
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$HERE/../release-ref-rulesets.sh"
PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }
command -v jq >/dev/null 2>&1 || { echo 'jq is required'; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"
cat >"$WORK/bin/gh" <<'FAKE'
#!/bin/bash
[ "$1" = api ] || { echo "fake gh: unexpected call: $*" >&2; exit 2; }
key="$(printf '%s' "$2" | tr '/?=&' '____')"
[ -f "$FIXTURES/$key" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
cat "$FIXTURES/$key"
FAKE
chmod +x "$WORK/bin/gh"

REPO='o/r'
BASE="repos_o_r_rulesets"
ADMIN='{"actor_type":"RepositoryRole","actor_id":5,"bypass_mode":"always"}'
APP='{"actor_type":"Integration","actor_id":4791068,"bypass_mode":"always"}'

# ruleset <dir> <id> <target> <enforcement> <ref> <rules csv> <bypass json array | ->
ruleset() {
  local dir="$1" id="$2" target="$3" enf="$4" ref="$5" rules="$6" bypass="$7"
  local list="$dir/${BASE}_per_page_100"
  [ -f "$list" ] || printf '[]' >"$list"
  jq --argjson id "$id" --arg t "$target" --arg e "$enf" '. + [{id: $id, target: $t, enforcement: $e}]' "$list" >"$list.new" && mv "$list.new" "$list"
  jq -n --argjson id "$id" --arg t "$target" --arg ref "$ref" --arg rules "$rules" --arg bypass "$bypass" '
    {id: $id, target: $t, conditions: {ref_name: {include: [$ref], exclude: []}},
     rules: ($rules | split(",") | map({type: .}))}
    + (if $bypass == "-" then {} else {bypass_actors: ($bypass | fromjson)} end)' >"$dir/${BASE}_$id"
}
# envpol <dir> <custom true|false> <type:name,...>
envpol() {
  local dir="$1" custom="$2" pols="$3"
  jq -n --argjson c "$custom" '{deployment_branch_policy: {protected_branches: false, custom_branch_policies: $c}}' >"$dir/repos_o_r_environments_automerge-app"
  jq -n --arg p "$pols" '{branch_policies: ($p | split(",") | map(split(":") | {type: .[0], name: .[1]}))}' >"$dir/repos_o_r_environments_automerge-app_deployment-branch-policies_per_page_100"
}
# A sound fixture: both rulesets present, admin and App only.
sound() {
  local d="$WORK/$1"
  mkdir -p "$d"
  ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,$APP]"
  ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"
  envpol "$d" true 'branch:main,branch:release/v*,tag:v*'
  printf '%s' "$d"
}
run() { # <dir> [script]
  OUT="$(FIXTURES="$1" PATH="$WORK/bin:$PATH" GH_TOKEN=x REPO="$REPO" bash "${2:-$GUARD}" 2>&1)"
  CODE=$?
}
expect() { # <name> <code> <text>
  if [ "$CODE" = "$2" ] && grep -qF -- "$3" <<<"$OUT"; then pass "$1"; else fail "$1 (exit $CODE, wanted $2 with '$3')"; printf '%s\n' "$OUT" | sed 's/^/        /'; fi
}

d="$(sound present)"; run "$d"
expect 'both rulesets present, admin and App only: passes' 0 'both release ref rulesets hold'

d="$WORK/none"; mkdir -p "$d"; printf '[]' >"$d/${BASE}_per_page_100"; run "$d"
expect 'no ruleset at all: fails naming the branch ref' 1 'covers release/v* (branches)'
expect 'no ruleset at all: fails naming the tag ref' 1 'covers v* (tags)'

d="$WORK/notag"; mkdir -p "$d"; ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'the tag ruleset missing: fails, only the tags named' 1 'covers v* (tags)'
if grep -qF 'covers release/v* (branches)' <<<"$OUT"; then fail 'the branch ruleset was wrongly reported missing'; else pass 'the branch ruleset is not reported missing'; fi

d="$WORK/wrongtarget"; mkdir -p "$d"
ruleset "$d" 1 tag active 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,$APP]"
ruleset "$d" 2 branch active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'rulesets of the wrong target: fails' 1 'Release ref ruleset missing'

d="$WORK/wrongref"; mkdir -p "$d"
ruleset "$d" 1 branch active 'refs/heads/main' creation,update,deletion "[$ADMIN,$APP]"
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'a ruleset on another ref does not count' 1 'covers release/v* (branches)'

d="$WORK/norule"; mkdir -p "$d"
ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,deletion "[$ADMIN,$APP]"
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'update left unrestricted: fails' 1 'covers release/v* (branches)'

d="$WORK/inactive"; mkdir -p "$d"
ruleset "$d" 1 branch evaluate 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,$APP]"
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'a ruleset that is not active does not count' 1 'covers release/v* (branches)'

d="$WORK/extra"; mkdir -p "$d"
ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,$APP,{\"actor_type\":\"RepositoryRole\",\"actor_id\":4,\"bypass_mode\":\"always\"}]"
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'an extra bypass actor (the write role): fails' 1 'bypass actor beyond the admin role and the arming App'

d="$WORK/otherapp"; mkdir -p "$d"
ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,update,deletion "[$ADMIN,{\"actor_type\":\"Integration\",\"actor_id\":1,\"bypass_mode\":\"always\"}]"
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion "[$ADMIN,$APP]"; run "$d"
expect 'another App as bypass actor: fails' 1 'bypass actor beyond'

d="$WORK/blind"; mkdir -p "$d"
ruleset "$d" 1 branch active 'refs/heads/release/v*' creation,update,deletion -
ruleset "$d" 2 tag active 'refs/tags/v*' creation,update,deletion -; run "$d"
expect 'bypass actors not visible: warns and the rule half still passes' 0 'bypass list was NOT checked'

d="$WORK/refused"; mkdir -p "$d"; run "$d"
expect 'a refused read fails loudly' 1 'Ruleset unreadable'

d="$(sound envok)"; run "$d"
expect 'environment policy exactly main, release/v*, v*: reported' 0 'policy is exactly branch:main,branch:release/v*,tag:v*'

d="$(sound envextra)"; envpol "$d" true 'branch:main,branch:release/v*,tag:v*,branch:*'; run "$d"
expect 'an extra environment policy: fails' 1 'deploys from ['

d="$(sound envmissing)"; envpol "$d" true 'branch:main,tag:v*'; run "$d"
expect 'a missing environment policy: fails' 1 'expected exactly'

d="$(sound envopen)"; envpol "$d" false 'branch:main,branch:release/v*,tag:v*'; run "$d"
expect 'custom policies off: fails' 1 'does not restrict deployments'

d="$(sound envblind)"; rm "$d/repos_o_r_environments_automerge-app"; run "$d"
expect 'environment unreadable: warns naming the permission, the rest still passes' 0 'Environments: read'

# MUTATIONS: each gate removed must flip its case, or the case proved nothing.
mutant() { # <name> <sed expr> <fixture dir> <expected verdict code>
  sed "$2" "$GUARD" >"$WORK/mutant.sh"
  if cmp -s "$GUARD" "$WORK/mutant.sh"; then fail "mutation '$1' changed nothing - the gate was not found"; return; fi
  run "$3" "$WORK/mutant.sh"
  if [ "$CODE" = "$4" ]; then pass "mutation: without the $1 gate the case flips"; else fail "mutation '$1' did not flip (exit $CODE)"; fi
}
mutant 'update-rule' 's/RULES=.*/RULES='"'"'["creation","deletion"]'"'"'/' "$WORK/norule" 0
mutant 'bypass-allowlist' 's/or (.actor_type == "Integration" and .actor_id == \$app) | not)\] | length == 0/or true | not)] | length == 0/' "$WORK/extra" 0
mutant 'target' 's/\.target == \$t/true/' "$WORK/wrongtarget" 0
mutant 'environment-policy' 's/want=.*/want="$got"/' "$WORK/envextra" 0
mutant 'enforcement' 's/select(.enforcement == "active")/select(true)/' "$WORK/inactive" 0

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
