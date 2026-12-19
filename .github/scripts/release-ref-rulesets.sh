#!/bin/bash
# =================================================================================================
# THE RELEASE REFS ARE CREATABLE ONLY BY ADMINS AND THE ARMING APP - ASSERTED, NOT JUST DESCRIBED.
#
# The `automerge-app` environment releases the App's key to `main`, `release/v*` and `v*` runs, which
# is only a restriction while nobody else can create those names. That rests on TWO rulesets (a branch
# ruleset on `release/v*` and a tag ruleset on `v*`), repository settings changed in a browser with no
# commit, so only a clock re-reads them (the morning `arming-bypass` job). It FAILS, naming what is
# missing, when:
#   * no ACTIVE ruleset of the right target covers the ref pattern with `creation`, `update` and
#     `deletion` all restricted (the three rule types), or
#   * a ruleset's bypass actors include anything beyond the admin role and the arming App.
# Until the owner creates the rulesets it fails on purpose: that is the reminder.
#
# It also checks the `automerge-app` environment's deployment policy is exactly: branch `main`,
# branch `release/v*`, tag `v*` (custom policies on). That read needs the App's "Environments: read"
# permission; without it GitHub answers 403/404 and that half is SKIPPED with a ::warning:: naming the
# permission (the rulesets half still decides). The App id is a default (4791068), overridable with
# ARMING_APP_ID: an installation token cannot ask `GET /app` (that takes the App's JWT), and the
# token-mint step outputs no numeric id, so the literal is the honest source.
#
# Env: GH_TOKEN (the App's), REPO (owner/name); ARMING_APP_ID defaults to the installed App's id.
# If a ruleset's detail carries no `bypass_actors` field (a token that may not see it), the bypass
# half is reported as NOT CHECKED with a ::warning:: and the rule half still decides.
# =================================================================================================
set -euo pipefail

REPO="${REPO:?REPO is required}"
APP_ID="${ARMING_APP_ID:-4791068}"
ADMIN_ROLE_ID=5
RULES='["creation","update","deletion"]'
bad=0

problem() { printf '::error title=%s::%s\n' "$1" "$2"; bad=$((bad + 1)); }
log() { printf 'release-ref-rulesets: %s\n' "$*"; }

log "reading the rulesets of $REPO"
if ! list="$(gh api "repos/$REPO/rulesets?per_page=100" --paginate)"; then
  problem 'Ruleset unreadable' "GitHub did not answer for $REPO's rulesets - the release refs' protection was not read."
  exit 1
fi
# One array per page: jq reads each of them. `tr -d '\r'` for a jq built for Windows.
details=()
while read -r id; do
  [ -n "$id" ] || continue
  if ! one="$(gh api "repos/$REPO/rulesets/$id")"; then
    problem 'Ruleset unreadable' "ruleset $id of $REPO could not be read."
    continue
  fi
  details+=("$one")
done < <(jq -r '.[] | select(.enforcement == "active") | .id' <<<"$list" | tr -d '\r')

# check <target> <ref pattern> <label>
check() {
  local target="$1" ref="$2" label="$3" d found=0
  for d in "${details[@]+"${details[@]}"}"; do
    jq -e --arg t "$target" --arg ref "$ref" --argjson need "$RULES" '
      .target == $t
      and ((.conditions.ref_name.include // []) | any(. == $ref or . == "~ALL"))
      and (((.conditions.ref_name.exclude // []) | any(. == $ref)) | not)
      and (([.rules[]?.type] | . as $have | $need | all(. as $n | $have | index($n) != null)))' <<<"$d" >/dev/null 2>&1 || continue
    found=1
    if jq -e 'has("bypass_actors")' <<<"$d" >/dev/null; then
      if ! jq -e --argjson app "$APP_ID" --argjson admin "$ADMIN_ROLE_ID" '
          [.bypass_actors[]? | select((.actor_type == "RepositoryRole" and .actor_id == $admin)
                                      or (.actor_type == "Integration" and .actor_id == $app) | not)] | length == 0' <<<"$d" >/dev/null; then
        problem 'Release ref ruleset bypass' "the ruleset covering $label lists a bypass actor beyond the admin role and the arming App - anyone else bypassing it can create the ref the environment trusts."
      else
        log "$label: covered, bypass actors are the admin role and the App only"
      fi
    else
      printf '::warning title=Bypass actors not visible::the ruleset covering %s shows no bypass_actors to this token - its bypass list was NOT checked.\n' "$label"
    fi
  done
  [ "$found" = 1 ] || problem 'Release ref ruleset missing' "no ACTIVE $target ruleset covers $label with creation, update and deletion all restricted - the automerge-app environment's policy is only a restriction while only admins and the App can create those refs (docs/wiki/decisions/2026-12-19/admins-arm-their-own-pull-requests.md)."
}

check branch 'refs/heads/release/v*' 'release/v* (branches)'
check tag 'refs/tags/v*' 'v* (tags)'

# The environment's deployment policy: exactly main, release/v* (branches) and v* (tag).
ENV_NAME="${ARMING_ENVIRONMENT:-automerge-app}"
log "reading the deployment policy of environment $ENV_NAME"
if ! env_json="$(gh api "repos/$REPO/environments/$ENV_NAME" 2>/dev/null)" ||
  ! pol_json="$(gh api "repos/$REPO/environments/$ENV_NAME/deployment-branch-policies?per_page=100" 2>/dev/null)"; then
  printf '::warning title=Environment policy not checked::the token cannot read environment %s (needs the "Environments: read" permission on the arming App) - its deployment policy was NOT checked.\n' "$ENV_NAME"
else
  if ! jq -e '.deployment_branch_policy.custom_branch_policies == true' <<<"$env_json" >/dev/null 2>&1; then
    problem 'Environment policy' "environment $ENV_NAME does not restrict deployments to custom branch and tag policies - any branch could read the App key."
  fi
  got="$(jq -r '[.branch_policies[]? | "\(.type // "branch"):\(.name)"] | sort | join(",")' <<<"$pol_json" | tr -d '\r')"
  want='branch:main,branch:release/v*,tag:v*'
  if [ "$got" != "$want" ]; then
    problem 'Environment policy' "environment $ENV_NAME deploys from [$got], expected exactly [$want]."
  else
    log "environment $ENV_NAME: policy is exactly $want"
  fi
fi

[ "$bad" = 0 ] || { log "$bad problem(s)"; exit 1; }
log "both release ref rulesets hold"
