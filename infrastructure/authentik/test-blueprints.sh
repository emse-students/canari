#!/usr/bin/env bash
# Builds a FRESH MiConnect from this directory's compose.yml and proves the blueprints on it:
#   1. they apply to an empty authentik, every !Find and !Env resolving;
#   2. applying them a SECOND time changes nothing (0 change(s)) - a blueprint that keeps rewriting
#      a field would rewrite it on production at every release.
# With PREVIOUS_REF=<git ref>, step 1 starts from that ref's blueprints instead of an empty instance,
# so every RENAME entry actually runs, and the applier refuses one that leaves its old object; and
# when that ref pins another authentik image, the instance boots on it and is UPGRADED to this tree's
# image before these blueprints apply, so authentik's migrations run as production's will.
#
# Run by CI (job `test-miconnect-blueprints`) and runnable on any machine with Docker. It uses the
# real compose.yml under a throwaway project name, so the file production runs is what boots here,
# and it removes its containers and volume on exit.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"

# The terms-of-use version is one value in four files; checked before any container starts.
bash "$here/check-consent-version.sh"

# ONE INSTANCE PER CHECKOUT: two worktrees running this at once must never share a compose project,
# or one's `down -v` kills the other's database. The suffix is a hash of this checkout's path;
# MICONNECT_TEST_PROJECT overrides it.
project="${MICONNECT_TEST_PROJECT:-miconnect-blueprint-test-$(printf '%s' "$here" | cksum | cut -d' ' -f1)}"
work="$(mktemp -d)"

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
}
# The stack as production runs it, plus the CAS stand-in (written below). One place names both files.
compose() { docker compose -p "$project" --project-directory "$work" -f "$work/compose.yml" -f "$work/compose.cas-stub.yml" "$@"; }
trap cleanup EXIT

cp "$here/compose.yml" "$work/compose.yml"
# The gate's generated configuration, mounted by the `gate` service (compose.yml).
cp -R "$here/leave-in-app-browser" "$work/leave-in-app-browser"
# The server-rendered error pages' override (mounted on /templates): the 404 the layout check reads.
cp -R "$here/custom-templates" "$work/custom-templates"
# THE SCHOOL'S CAS IS NEVER REACHED (2026-12-19). Applying 30-sources.yaml makes authentik fetch the
# CAS source's discovery document (and trust its JWKS URL) from https://cas.emse.fr, so a CI runner
# that could not reach the school's server failed the gate with a connect timeout. The blueprint stays
# identical to production's; instead the name resolves, inside this project's network only, to a
# static nginx that serves fixed copies of the two documents under a throwaway certificate, which the
# worker is told to trust (REQUESTS_CA_BUNDLE). The fixtures carry exactly the URLs the blueprint
# names, so the second apply still changes nothing. docs/wiki/cicd.md, "the blueprint jobs never
# reach the school's CAS".
mkdir -p "$work/cas-stub"
cp "$here"/cas-stub/openid-configuration.json "$here"/cas-stub/jwks.json "$here"/cas-stub/nginx.conf "$work/cas-stub/"
echo "cas-stub: generating the throwaway certificate for cas.emse.fr"
# Relative output paths and no path conversion: a Windows openssl under Git Bash rewrites "/CN=" and
# cannot open a /tmp path, and neither matters on Linux.
(cd "$work/cas-stub" && MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=cas.emse.fr" \
  -addext "subjectAltName=DNS:cas.emse.fr" -keyout key.pem -out cert.pem >/dev/null 2>&1) ||
  { echo "::error::openssl could not make the CAS stand-in's certificate"; exit 1; }
chmod 644 "$work/cas-stub/key.pem"
stub_image="$(sed -n 's/^    image: \(nginx:[^ ]*\)$/\1/p' "$here/compose.yml" | sed -n 1p)"
[ -n "$stub_image" ] || { echo "::error::no nginx image in compose.yml for the CAS stand-in"; exit 1; }
cat >"$work/compose.cas-stub.yml" <<YML
services:
  cas-stub:
    image: $stub_image
    command: ["nginx", "-c", "/etc/stub/nginx.conf", "-g", "daemon off;"]
    volumes:
      - ./cas-stub:/etc/stub:ro
    networks:
      default:
        aliases:
          - cas.emse.fr
  worker:
    depends_on:
      - cas-stub
    environment:
      REQUESTS_CA_BUNDLE: /etc/stub/cert.pem
    volumes:
      - ./cas-stub/cert.pem:/etc/stub/cert.pem:ro
YML

# Throwaway values. The secret key only has to be long; the CAS secret only has to be SET, since
# this instance never talks to the CAS.
cat >"$work/.env" <<EOF
PG_PASS=blueprint-test
AUTHENTIK_SECRET_KEY=blueprint-test-$(date +%s)-0123456789abcdef0123456789abcdef
MIGALLERY_AVATAR_SIGNING_KEY=blueprint-test
MICONNECT_CAS_CONSUMER_SECRET=blueprint-test
MICONNECT_EDITOR_TOKEN=blueprint-test-editor-token-0123456789abcdef
MICONNECT_READER_TOKEN=blueprint-test-reader-token-0123456789abcdef
MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET=blueprint-test-alumni-merge-secret-0123456789abcdef
AUTHENTIK_PUBLISH=127.0.0.1:0
EOF

# THE VERSION UPGRADE PRODUCTION TAKES (review of #4228, 2026-12-05). When PREVIOUS_REF pins another
# authentik image, the instance boots on THAT image, is built from PREVIOUS_REF's blueprints by THIS
# tree's applier (so the applier is proven on the version production runs), and is then re-pinned and
# recreated on this tree's image - so authentik's own migrations run on a database the previous
# version wrote, as deploy-stack.sh's upgrade makes them run, before these blueprints are applied and
# every assertion below reads the result. Only the image line moves, as the release moves only it.
# shellcheck source-path=SCRIPTDIR
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"
current_image="$(ak_pin_image "$work/compose.yml")"
previous_image=""
if [ -n "${PREVIOUS_REF:-}" ]; then
  git -C "$(git -C "$here" rev-parse --show-toplevel)" show "$PREVIOUS_REF:infrastructure/authentik/compose.yml" >"$work/previous-compose.yml"
  previous_image="$(ak_pin_image "$work/previous-compose.yml")"
  if [ "$previous_image" = "$current_image" ]; then
    previous_image=""
    echo "$PREVIOUS_REF pins the same authentik image: no version upgrade to run"
  else
    sed -i "s|image: $current_image\$|image: $previous_image|" "$work/compose.yml"
    [ "$(ak_pin_image "$work/compose.yml")" = "$previous_image" ] ||
      { echo "::error::the compose file could not be re-pinned on $previous_image"; exit 1; }
  fi
fi

echo "starting a fresh MiConnect ($(ak_pin_image "$work/compose.yml"))"
compose up -d --quiet-pull

worker="${project}-worker-1"
# READY MEANS authentik's OWN blueprints have all applied - ours !Find its default flows, stages
# and mappings. What ends the wait (and what happens when one never applies) is in the sourced file.
echo "waiting for authentik's default blueprints"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=wait-default-blueprints.sh
. "$here/wait-default-blueprints.sh"
wait_for_default_blueprints "$worker"

if [ -n "${PREVIOUS_REF:-}" ]; then
  # The UPGRADE path, which is the one production takes: build the instance from the blueprints at
  # PREVIOUS_REF (CI passes the tested commit's first parent: the main it sits on, never a newer
  # one, whose blueprints may need what this tree's compose.yml does not give the worker), then apply
  # these over it. A fresh instance alone never runs a rename entry, since no old name exists on it.
  mkdir -p "$work/previous/blueprints"
  # From the repository ROOT: run inside a subdirectory, `git archive` prefixes even a `ref:path`
  # tree with that subdirectory and extracts nothing.
  root="$(git -C "$here" rev-parse --show-toplevel)"
  git -C "$root" archive "$PREVIOUS_REF:infrastructure/authentik/blueprints" | tar -x -C "$work/previous/blueprints"
  if ! compgen -G "$work/previous/blueprints/*.yaml" >/dev/null; then
    echo "::error::$PREVIOUS_REF has no infrastructure/authentik/blueprints/*.yaml to upgrade from"
    exit 1
  fi
  echo "previous apply: builds the instance from $PREVIOUS_REF's blueprints"
  BLUEPRINTS_DIR="$work/previous/blueprints" bash "$here/apply-blueprints.sh" apply "$worker"
  # PRODUCTION'S DAILY CHECK BEFORE THE STABLE THAT BRINGS THE WRITE FLOW: main's editor-reach.sh with
  # the RELEASED (here: previous) blueprint, on an instance built from it, must be green - a released
  # file that declares no write flow is not a finding, or the drift job would be red from the merge on.
  if [ -f "$work/previous/blueprints/80-profile-editor.yaml" ]; then
    echo "profile editor: the reach check, with the previous blueprint, on the previous instance"
    if ! bash "$here/editor-reach.sh" "$work/previous/blueprints/80-profile-editor.yaml" "$worker"; then
      echo "::error::editor-reach.sh is red on an instance built from $PREVIOUS_REF with its own blueprint - production's daily check would be red until the stable"
      exit 1
    fi
  fi
  if [ -n "$previous_image" ]; then
    # PRODUCTION'S SHAPE (read 2026-12-05): its embedded outpost names a public name that only
    # redirects. Planted here, so the assertion after the upgrade MEASURES that the rendered variable
    # wins over a stale outpost host, rather than filling an empty setting from the only source.
    planted="$(docker exec -i "${project}-postgresql-1" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL'
UPDATE authentik_outposts_outpost SET _config = jsonb_set(_config::jsonb, '{authentik_host}', '"https://stale.example.test"')
WHERE managed = 'goauthentik.io/outposts/embedded';
SQL
)"
    if [ "$planted" != "UPDATE 1" ]; then
      echo "::error::the embedded outpost's authentik_host could not be planted on $previous_image's database: '$planted'"
      exit 1
    fi
    # What deploy-stack.sh reads before an upgrade crosses 2026.11 (base-url-probe.sql), read here on
    # a database the previous version wrote: the probe must parse against its real schema, and see the
    # planted host as a valid outpost value.
    url_probe="$(docker exec -i "${project}-postgresql-1" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -v ON_ERROR_STOP=1' <"$here/base-url-probe.sql" | tr -d '[:space:]')"
    if ! [[ "$url_probe" =~ ^empty::valid:[0-9a-f]{32}$ ]]; then
      echo "::error::base-url-probe.sql does not read a database written by $previous_image: '${url_probe}'"
      exit 1
    fi
    echo "base URL probe on $previous_image's database: $url_probe"
    # The release writes the base URL with the version line, and recreates server and worker on it.
    rendered="http://localhost:9000"
    ak_env_set_base_url "$rendered" <"$work/.env" >"$work/.env.next" && mv "$work/.env.next" "$work/.env"
    sed -i "s|image: $previous_image\$|image: $current_image|" "$work/compose.yml"
    echo "version upgrade: $previous_image -> $current_image, server and worker recreated (postgres kept)"
    compose up -d --quiet-pull --no-deps --wait --wait-timeout 900 server worker
    wait_for_default_blueprints "$worker"
    # shellcheck source-path=SCRIPTDIR
    # shellcheck source=ak-shell.sh
    . "$here/ak-shell.sh"
    if ! run_ak_shell "$worker" 2>&1 <<PY | tee >(cat >&2) | grep -x 'BASE-URL-OK' >/dev/null; then
from authentik.admin.utils import get_system_settings
got = get_system_settings().base_url
assert got == "$rendered", f"the Base URL setting after the upgrade is {got!r}, not the rendered variable (the outpost names https://stale.example.test)"
ak_marker("BASE-URL-OK")
PY
      echo "::error::the upgrade to $current_image did not fill the Base URL setting from AUTHENTIK_WEB__BASE_URL"
      exit 1
    fi
    echo "the upgrade ran $current_image's migrations on $previous_image's database and filled the Base URL from the variable, not the stale outpost"
  fi
  echo "first apply: upgrades it to these blueprints"
else
  echo "first apply: builds everything"
fi
bash "$here/apply-blueprints.sh" apply "$worker"

# The discovery document came from the stand-in, never from the school: the gate depends on no third
# party only if the name really resolved to it. Without this line a lost alias would fall back to the
# real CAS and stay green until the day that server is down.
stub_log="$(compose logs cas-stub 2>&1 || true)"
if ! grep -q '"GET /cas/oidc/.well-known/openid-configuration HTTP/1.1" 200' <<<"$stub_log"; then
  echo "::error::authentik did not read the CAS discovery from the stand-in (cas-stub) - the apply is depending on the real cas.emse.fr"
  tail -20 <<<"$stub_log" >&2
  exit 1
fi
echo "cas-stub: the CAS discovery was served by the stand-in, the school's server was not asked"

# shellcheck source-path=SCRIPTDIR
# shellcheck source=ak-shell.sh
. "$here/ak-shell.sh"
# Every provider's client secret is set to one no apply could write, so the second apply also proves it
# never rotates or blanks a live one (infrastructure/authentik/test-secrets-kept.py).
if ! { echo 'MODE = "set"'; cat "$here/test-secrets-kept.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'SECRETS-SET' >/dev/null; then
  echo "::error::the providers' client secrets could not be set before the second apply"
  exit 1
fi
echo "second apply: must change nothing"
second="$(bash "$here/apply-blueprints.sh" apply "$worker" 2>&1 | tee >(cat >&2) | grep -E '^\[miconnect-blueprints\] [0-9]+ change\(s\)$')"
if [ "$second" != "[miconnect-blueprints] 0 change(s)" ]; then
  echo "::error::the blueprints are not idempotent - a second apply reported: ${second:-no change count at all}"
  exit 1
fi
if ! { echo 'MODE = "check"'; cat "$here/test-secrets-kept.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'SECRETS-KEPT' >/dev/null; then
  echo "::error::an apply rewrote a provider's client secret - a live client would be locked out"
  exit 1
fi
echo "blueprints apply to a fresh instance and are idempotent"

# THE UNUSED DOCKER CONNECTION GOES (owner, 2026-10-31). Production kept a connection from the days the
# socket was mounted, and its monitor fails every few minutes. A fresh instance has none, so one unused
# and one an outpost uses are planted; the next apply (apply-blueprints.py, retire_unused_docker_connections)
# must delete exactly the unused one and say so, and the apply after it must change nothing again.
echo "docker connection: an apply retires the unused one and keeps the one an outpost uses"
if ! { echo 'MODE = "plant"'; cat "$here/test-docker-connection.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'DOCKER-PLANTED' >/dev/null; then
  echo "::error::the Docker connections could not be planted"
  exit 1
fi
if ! { echo 'MODE = "drain"'; cat "$here/test-docker-connection.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'DOCKER-DRAINED' >/dev/null; then
  echo "::error::the worker never settled its tasks for the planted Docker connections (see the drain polls above for the tasks still queued or running)"
  exit 1
fi
third="$(bash "$here/apply-blueprints.sh" apply "$worker" 2>&1 | tee >(cat >&2) | grep -E '^\[miconnect-blueprints\] (DELETED  docker connection .*|[0-9]+ change\(s\))$')"
if [ "$third" != "[miconnect-blueprints] DELETED  docker connection 'rig-docker-unused' (no outpost uses it)
[miconnect-blueprints] 1 change(s)" ]; then
  echo "::error::the apply did not retire exactly the unused Docker connection - it reported: ${third:-nothing}"
  exit 1
fi
if ! { echo 'MODE = "check"'; cat "$here/test-docker-connection.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'DOCKER-RETIRED' >/dev/null; then
  echo "::error::the apply left the unused Docker connection or took the one an outpost uses"
  exit 1
fi
if ! { echo 'MODE = "clean"'; cat "$here/test-docker-connection.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'DOCKER-CLEAN' >/dev/null; then
  echo "::error::the planted Docker connections could not be removed (the worker never settled their tasks, or a delete failed: see above)"
  exit 1
fi
echo "the apply deletes an unused Docker connection and keeps a used one"

# ARCHIVES MINO IS RETIRED (owner, 2026-11-27), and an entry dropped from a file deletes nothing: the
# `state: absent` entries must remove the application and its provider, and MinoWiki's sign-out
# redirect, renamed in place, must point at the wiki and be the flow's ONE stage. Proven on the
# UPGRADE leg, whose previous tree still built them (a fresh instance never had them, so there it only
# shows nothing brings them back and the redirect is built under its new name).
echo "archives retired: the application and its provider are gone, MinoWiki's sign-out returns to the wiki"
if ! run_ak_shell "$worker" 2>&1 <<'PY' | tee >(cat >&2) | grep -x 'ARCHIVES-RETIRED-OK' >/dev/null; then
from authentik.core.models import Application
from authentik.flows.models import FlowStageBinding
from authentik.providers.oauth2.models import OAuth2Provider
from authentik.stages.redirect.models import RedirectStage

assert not Application.objects.filter(slug="archives").exists(), "the archives application is still there"
assert not OAuth2Provider.objects.filter(name="miconnect-archives").exists(), "the archives provider is still there"
assert not RedirectStage.objects.filter(name="miconnect-logout-redirect-archives").exists(), "the redirect still carries the archives name"
bound = [(b.order, b.stage.name) for b in FlowStageBinding.objects.filter(target__slug="miconnect-invalidation-mino")]
assert bound == [(10, "miconnect-logout-redirect-mino")], f"MinoWiki's sign-out runs {bound}"
stage = RedirectStage.objects.get(name="miconnect-logout-redirect-mino")
assert (stage.mode, stage.target_static) == ("static", "https://mino.emse.fr/"), (stage.mode, stage.target_static)
ak_marker("ARCHIVES-RETIRED-OK")
PY
  echo "::error::Archives MINO is not fully retired by the blueprints - read the assertion above"
  exit 1
fi
echo "nothing of Archives MINO is left${PREVIOUS_REF:+ after the upgrade from $PREVIOUS_REF}"

# THE ENROLMENT FLOW, DRIVEN. Applying its blueprint proves the objects exist; only the flow
# executor shows what a person gets - the pages, the refusals, the profile written. The script
# prints ENROLLMENT-OK or raises (infrastructure/authentik/test-enrollment-flow.py).
echo "enrolment flow: driving it through the executor"
if ! run_ak_shell "$worker" <"$here/test-enrollment-flow.py" 2>&1 | tee >(cat >&2) | grep -x 'ENROLLMENT-OK' >/dev/null; then
  echo "::error::the enrolment flow did not behave - read the assertion above"
  exit 1
fi
echo "the enrolment flow lets the right people in, refuses the others, and writes the profile"

# THE WAYS IN THAT ARE NOT THE CAS, DRIVEN. A password sign-in refuses a superuser, asks for a second
# factor that exists, and stops after five wrong passwords; the enrolment flow does not plan without a
# source (infrastructure/authentik/test-password-guard.py).
echo "password sign-in and direct enrolment: driving them through the executor"
if ! run_ak_shell "$worker" <"$here/test-password-guard.py" 2>&1 | tee >(cat >&2) | grep -x 'PASSWORD-GUARD-OK' >/dev/null; then
  echo "::error::a way into MiConnect that is not the CAS is not guarded - read the assertion above"
  exit 1
fi
echo "password sign-in is guarded and enrolment starts only from a source"

# IMPERSONATION IS OFF. apply-blueprints.py (exact_instance_settings) turns it off; only reading the row back
# shows it reached the instance (infrastructure/authentik/test-system-settings.py).
echo "system settings: impersonation must be disabled"
if ! run_ak_shell "$worker" <"$here/test-system-settings.py" 2>&1 | tee >(cat >&2) | grep -x 'SYSTEM-SETTINGS-OK' >/dev/null; then
  echo "::error::the instance still allows impersonation - read the assertion above"
  exit 1
fi
echo "the instance refuses impersonation"

# THE PROFILE EDITOR, USED. Applying 80-profile-editor.yaml proves the account, role and token exist;
# only calling the API with the token shows what a holder of it can DO - read and change users, and
# nothing else (infrastructure/authentik/test-profile-editor.py).
echo "profile editor: calling the API with its token"
if ! run_ak_shell "$worker" <"$here/test-profile-editor.py" 2>&1 | tee >(cat >&2) | grep -x 'PROFILE-EDITOR-OK' >/dev/null; then
  echo "::error::the profile editor's token does not behave - read the assertion above"
  exit 1
fi
echo "the profile editor reads users and writes through its one flow, and nothing else"

# THE CAMPUS GRID DRIFT CHECK, SEEN GREEN AND RED (WP-D1b, campus-grid-drift.sh): MiConnect holds no grid until
# Canari pushes it (the group is empty here), holds the grid Canari publishes, or holds an older one. Each state
# must give its own verdict, or the daily check would say nothing the day the enrolment offers a stale grid.
echo "campus grid: the drift check against a public grid"
grid_public="$work/campus-grid-public.json"
cat >"$grid_public" <<'JSON'
{"campuses":[{"slug":"saint-etienne","label":"Saint-Étienne"},{"slug":"gardanne","label":"Gardanne"}],"formations":[{"slug":"ICM","label":"ICM","campuses":["saint-etienne"]},{"slug":"ISMIN","label":"ISMIN","campuses":["gardanne"]}]}
JSON
set_grid() { # <json or empty>: what MiConnect holds, as Canari's push leaves it
  run_ak_shell "$worker" >/dev/null 2>&1 <<PY
import json
from authentik.core.models import Group
group = Group.objects.get(name="canari-campus-grid")
group.attributes = {"grid": json.loads('$1')} if '$1' else {}
group.save(update_fields=["attributes"])
PY
}
set_grid ''
if drift_output="$(bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" 2>&1)" || ! grep -q 'holds NO grid' <<<"$drift_output"; then
  printf '%s\n' "$drift_output"
  echo "::error::campus-grid-drift.sh did not report a MiConnect that holds no grid"
  exit 1
fi
set_grid "$(tr -d '\n' <"$grid_public")"
if ! bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" >/dev/null 2>&1; then
  echo "::error::campus-grid-drift.sh is red on a MiConnect that holds exactly the grid Canari publishes"
  exit 1
fi
# A RELEASE NEVER BLANKS THE GRID: the blueprint declares no `attributes` for the group, so re-applying every
# blueprint (what each stable does) must leave the grid Canari pushed exactly as it was.
if ! bash "$here/apply-blueprints.sh" apply "$worker" >/dev/null 2>&1; then
  echo "::error::re-applying the blueprints over a MiConnect holding the grid failed"
  exit 1
fi
if ! bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" >/dev/null 2>&1; then
  echo "::error::re-applying the blueprints blanked or changed the campus grid Canari had pushed"
  exit 1
fi
echo "the grid survives a re-apply of the blueprints"
# THE ENROLMENT'S STORED EXPRESSIONS ARE EVALUATED BY THIS AUTHENTIK: green above means the three answered the
# grid; a policy that accepts every couple (a hand edit) must turn it red, and the blueprints restore it.
drift_output="$(bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" 2>&1)" || true
if ! grep -q '^Enrolment expressions answer the grid: 2 campus choice(s), 2 couple(s) accepted, 2 refused' <<<"$drift_output"; then
  printf '%s\n' "$drift_output"
  echo "::error::campus-grid-drift.sh did not evaluate the enrolment's expressions against the grid"
  exit 1
fi
run_ak_shell "$worker" >/dev/null 2>&1 <<'PY'
from authentik.policies.expression.models import ExpressionPolicy
policy = ExpressionPolicy.objects.get(name="miconnect-enrollment-validate-couple")
policy.expression = "return True"
policy.save()
PY
if drift_output="$(bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" 2>&1)" || ! grep -q 'accepts ISMIN on saint-etienne' <<<"$drift_output"; then
  printf '%s\n' "$drift_output"
  echo "::error::campus-grid-drift.sh did not report a policy that accepts an unattached couple"
  exit 1
fi
if ! bash "$here/apply-blueprints.sh" apply "$worker" >/dev/null 2>&1 || ! bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" >/dev/null 2>&1; then
  echo "::error::re-applying the blueprints did not restore the enrolment's couple policy"
  exit 1
fi
# AN EXPRESSION THAT RAISES IS REPORTED WITH ITS CAUSE: authentik wraps it in an exception that prints as "", so
# a choice prompt and the policy each get a planted failure whose text must reach the finding.
plant_raise() { # <model import> <object name> <field> <cause>
  run_ak_shell "$worker" >/dev/null 2>&1 <<PY
$1 as Model
planted = Model.objects.get(name="$2")
planted.$3 = 'raise ValueError("$4")'
planted.save()
PY
}
for planted in \
  "from authentik.stages.prompt.models import Prompt|miconnect-enrollment-prompt-formation|placeholder|planted choice failure" \
  "from authentik.policies.expression.models import ExpressionPolicy|miconnect-enrollment-validate-couple|expression|planted policy failure"; do
  IFS='|' read -r model name field cause <<<"$planted"
  plant_raise "$model" "$name" "$field" "$cause"
  if drift_output="$(bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" 2>&1)" || ! grep -q "could not be evaluated (ValueError: $cause" <<<"$drift_output"; then
    printf '%s\n' "$drift_output"
    echo "::error::campus-grid-drift.sh did not report a raising expression with its cause ($cause)"
    exit 1
  fi
  if ! bash "$here/apply-blueprints.sh" apply "$worker" >/dev/null 2>&1 || ! bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" >/dev/null 2>&1; then
    echo "::error::re-applying the blueprints did not restore $name"
    exit 1
  fi
done
echo "the enrolment's stored expressions answer the grid; a lax one and a raising one are caught"
set_grid '{"campuses":[{"slug":"saint-etienne","label":"Saint-Étienne"}],"formations":[{"slug":"ICM","label":"ICM","campuses":["saint-etienne"]}]}'
if drift_output="$(bash "$here/campus-grid-drift.sh" "$grid_public" "$worker" 2>&1)" || ! grep -q 'stale grid' <<<"$drift_output"; then
  printf '%s\n' "$drift_output"
  echo "::error::campus-grid-drift.sh did not report a MiConnect that holds an older grid"
  exit 1
fi
set_grid ''
echo "the drift check is red on a missing and on an older grid, green on the published one"

# THE SCHOOL ADDRESS, EVALUATED. The mapping is code that decides who Canari's mail client is offered
# to; it is run on accounts made for the test - CAS, Alumni, Alumni then CAS - and its bindings read
# (infrastructure/authentik/test-school-mail-claim.py).
echo "school_mail claim: evaluating the mapping on CAS and Alumni accounts"
if ! run_ak_shell "$worker" <"$here/test-school-mail-claim.py" 2>&1 | tee >(cat >&2) | grep -x 'SCHOOL-MAIL-OK' >/dev/null; then
  echo "::error::the school_mail claim does not go to exactly the accounts it is meant for - read the assertion above"
  exit 1
fi
echo "the school address goes to CAS-created accounts on a school domain, on Canari's providers only"

# WHICH SOURCE A SIGN-IN CAME THROUGH. The Alumni flows stamp the browser session and a scope mapping
# reads the stamp from the token's session, so a passing leave can end on the source's own logout
# (infrastructure/authentik/test-signin-source-claim.py).
echo "signin_via_alumni claim: stamping the session and reading it on the real endpoints"
if ! run_ak_shell "$worker" <"$here/test-signin-source-claim.py" 2>&1 | tee >(cat >&2) | grep -x 'SIGNIN-SOURCE-OK' >/dev/null; then
  echo "::error::the signin_via_alumni claim does not say which source a sign-in came through - read the assertion above"
  exit 1
fi
echo "an Alumni sign-in says true, any other false, and the id_token carries neither"

# THE EDITOR'S REACH, REPORTED as production's daily job reports it (editor-reach.sh): after the token
# test above wrote through the flow and was refused everything else, the account holds exactly the
# blueprint's grant and every write it authored is an expected one.
echo "profile editor: its grant and the writes it authored"
if ! bash "$here/editor-reach.sh" "$here/blueprints/80-profile-editor.yaml" "$worker"; then
  echo "::error::the profile editor's reach is not what its blueprint grants - read the FINDING lines above"
  exit 1
fi
# A CHECK NEVER SEEN RED PROVES NOTHING. Each of these, planted and then removed, must turn it red: a
# grant the applier would not revoke (an object permission on one user), a write through another path
# (a deletion recorded as the account's), a PATCH of a user made after the older path closed (a write
# whose path was once expected, past its cutoff), a second token for the account, a second
# policy binding on the write flow, and on a gated provider the refresh grant or an offline_access
# mapping (part 4, the read-only form of test-refresh-gate.py's check).
# It tests the DETECTOR, which an upgrade does not change, so it runs on a fresh instance only (the
# CI job's fresh leg); the upgraded leg runs the cutoff's own checks below.
if [ -z "${PREVIOUS_REF:-}" ]; then
for plant in grant write patch token binding refresh offline sky-enabled; do
  run_ak_shell "$worker" >/dev/null 2>&1 <<PY
from authentik.core.models import Token, TokenIntents, User
from authentik.events.models import Event
from authentik.flows.models import Flow
from authentik.policies.models import PolicyBinding
from authentik.providers.oauth2.models import OAuth2Provider, ScopeMapping
editor = User.objects.get(username="miconnect-canari-editor")
other = User.objects.exclude(pk=editor.pk).exclude(type="internal_service_account").first()
def planted(method, path, action):
    Event.objects.create(action=action, app="test", user={"pk": editor.pk, "username": editor.username}, context={"model": {"app": "authentik_core", "model_name": "user"}, "http_request": {"path": path, "method": method}}, client_ip="127.0.0.1")
if "$plant" == "grant":
    editor.get_managed_role(create=True).assign_perms("authentik_core.change_user", other)
elif "$plant" == "write":
    planted("DELETE", "/api/v3/core/users/1/", "model_deleted")
elif "$plant" == "patch":
    planted("PATCH", "/api/v3/core/users/1/", "model_updated")
elif "$plant" == "token":
    Token.objects.create(identifier="editor-reach-planted", user=editor, intent=TokenIntents.INTENT_API, expiring=False)
elif "$plant" == "refresh":
    provider = OAuth2Provider.objects.get(name="miconnect-migallery")
    provider.grant_types = [*provider.grant_types, "refresh_token"]
    provider.save()
elif "$plant" == "sky-enabled":
    # WP5: Sky's bindings are written disabled with its provider still granting refresh_token (no finding);
    # enabling them without closing the refresh grant must be reported.
    PolicyBinding.objects.filter(target__application__slug="sky").update(enabled=True)
elif "$plant" == "offline":
    OAuth2Provider.objects.get(name="miconnect-migallery").property_mappings.add(ScopeMapping.objects.get(managed="goauthentik.io/providers/oauth2/scope-offline_access"))
else:
    PolicyBinding.objects.create(target=Flow.objects.get(slug="miconnect-profile-write"), user=other, order=99)
PY
  # RED FOR THE RIGHT REASON: the plant's own FINDING line, never a bare non-zero exit, which a crash
  # (a no-verdict) would also give.
  case "$plant" in
    grant) expected='FINDING  role .* holds the object permission authentik_core.change_user on one object' ;;
    write) expected='FINDING  event .*: model_deleted of authentik_core.user through DELETE ' ;;
    patch) expected='FINDING  event .*: model_updated of authentik_core.user through PATCH ' ;;
    token) expected='FINDING  the account holds 2 token\(s\), not exactly its own one' ;;
    binding) expected='FINDING  the write flow carries 2 policy binding\(s\), not exactly the editors. group' ;;
    refresh) expected='FINDING  provider miconnect-migallery of gated application migallery allows the refresh_token grant' ;;
    sky-enabled) expected='FINDING  provider miconnect-sky of gated application sky allows the refresh_token grant' ;;
    offline) expected='FINDING  provider miconnect-migallery of gated application migallery carries an offline_access scope mapping' ;;
  esac
  reach_status=0
  reach_output="$(bash "$here/editor-reach.sh" "$here/blueprints/80-profile-editor.yaml" "$worker" 2>&1)" || reach_status=$?
  if [ "$reach_status" -eq 0 ] || ! grep -Eq "$expected" <<<"$reach_output"; then
    printf '%s\n' "$reach_output"
    echo "::error::editor-reach.sh did not report a planted $plant by its own FINDING (exit $reach_status) - the daily check would miss one"
    exit 1
  fi
  echo "planted $plant: reported ($(grep -Eo -m 1 "$expected" <<<"$reach_output"))"
  run_ak_shell "$worker" >/dev/null 2>&1 <<PY
from authentik.core.models import Token, User
from authentik.events.models import Event
from authentik.policies.models import PolicyBinding
editor = User.objects.get(username="miconnect-canari-editor")
role = editor.get_managed_role()
if role is not None:
    role.delete()
Event.objects.filter(app="test", user__username=editor.username).delete()
Token.objects.filter(identifier="editor-reach-planted").delete()
PolicyBinding.objects.filter(target__flow__slug="miconnect-profile-write", order=99).delete()
PolicyBinding.objects.filter(target__application__slug="sky").update(enabled=False)
from authentik.providers.oauth2.models import OAuth2Provider, ScopeMapping
provider = OAuth2Provider.objects.get(name="miconnect-migallery")
provider.grant_types = [g for g in provider.grant_types if g != "refresh_token"]
provider.save()
provider.property_mappings.remove(*ScopeMapping.objects.filter(scope_name="offline_access"))
PY
done
if ! bash "$here/editor-reach.sh" "$here/blueprints/80-profile-editor.yaml" "$worker" >/dev/null 2>&1; then
  echo "::error::editor-reach.sh stays red after every planted fault was removed"
  exit 1
fi
echo "the profile editor holds exactly its grant, and the check sees each planted fault"
else
  echo "the planted-fault self-test of the reach check runs in the fresh leg (it tests the detector, which an upgrade does not change)"
fi
# THE CUTOFF, PROVEN ON THE UPGRADE: the applier recorded exactly one revocation of the old user-change
# permission on the editor role, and a PATCH Event dated before it is accepted (an older write on the
# path that was open then) - the green half of the `patch` plant above. Only on an upgrade FROM a
# blueprint that still granted it: once main carries this file, there is nothing left to revoke.
if [ -n "${PREVIOUS_REF:-}" ] && grep -q 'authentik_core.change_user' "$work/previous/blueprints/80-profile-editor.yaml" 2>/dev/null; then
  if ! run_ak_shell "$worker" 2>&1 <<'PY' | grep -x 'CUTOFF-PLANTED' >/dev/null; then
from datetime import timedelta
from authentik.core.models import User
from authentik.events.models import Event
editor = User.objects.get(username="miconnect-canari-editor")
revoked = list(Event.objects.filter(action="custom_role_permission_revoked", context__role="miconnect-profile-editor", context__permission="authentik_core.change_user"))
if len(revoked) != 1:
    raise SystemExit(f"{len(revoked)} revocation Event(s), not exactly one")
older = Event.objects.create(action="model_updated", app="test", user={"pk": editor.pk, "username": editor.username}, context={"model": {"app": "authentik_core", "model_name": "user"}, "http_request": {"path": "/api/v3/core/users/1/", "method": "PATCH"}}, client_ip="127.0.0.1")
Event.objects.filter(pk=older.pk).update(created=revoked[0].created - timedelta(seconds=1))
ak_marker("CUTOFF-PLANTED")
PY
    echo "::error::the upgrade did not record exactly one revocation Event, or the pre-cutoff PATCH could not be planted"
    exit 1
  fi
  if ! bash "$here/editor-reach.sh" "$here/blueprints/80-profile-editor.yaml" "$worker"; then
    echo "::error::editor-reach.sh reports a PATCH made before the recorded revocation - the cutoff is not honoured"
    exit 1
  fi
  run_ak_shell "$worker" >/dev/null 2>&1 <<'PY'
from authentik.events.models import Event
Event.objects.filter(app="test").delete()
PY
  echo "the upgrade recorded its revocation once, and a PATCH older than it is accepted"
fi

# THE HANDOFF READER, USED. What core-service's mint reads (a user by uuid, the three handoff
# applications, their bindings, the default-access flag) and nothing else: no other application, no
# write (infrastructure/authentik/test-handoff-reader.py).
echo "handoff reader: calling the API with its token"
if ! run_ak_shell "$worker" <"$here/test-handoff-reader.py" 2>&1 | tee >(cat >&2) | grep -x 'HANDOFF-READER-OK' >/dev/null; then
  echo "::error::the handoff reader's token does not behave - read the assertion above"
  exit 1
fi
echo "the handoff reader reads what the mint needs, and nothing else"

# PKCE, REDEEMED. Canari's sign-in sends an S256 challenge and core-service redeems the code with its
# verifier; what makes a captured code worthless is MiConnect REFUSING it without the verifier. Only
# the real token endpoint shows that (infrastructure/authentik/test-pkce.py).
echo "PKCE: authorizing with a challenge and redeeming with and without the verifier"
if ! run_ak_shell "$worker" <"$here/test-pkce.py" 2>&1 | tee >(cat >&2) | grep -x 'PKCE-OK' >/dev/null; then
  echo "::error::MiConnect did not enforce PKCE as the sign-in relies on - read the assertion above"
  exit 1
fi
echo "a challenged code is redeemed with its verifier only, and a verifier is never ignored"

# THE REFRESH GRANT, CLOSED ON GATED PROVIDERS. authentik's refresh_token grant evaluates no binding,
# so a provider whose application carries policy bindings (the D43 gate) must offer no refresh: read
# from the instance, then probed live with a planted refresh token, with a control that refreshes once
# the grant type is put back (infrastructure/authentik/test-refresh-gate.py).
echo "refresh grant: asserting it closed on every gated provider, and probing the token endpoint"
if ! run_ak_shell "$worker" <"$here/test-refresh-gate.py" 2>&1 | tee >(cat >&2) | grep -x 'REFRESH-GATE-OK' >/dev/null; then
  echo "::error::a provider whose application carries policy bindings accepts a refresh - read the assertion above"
  exit 1
fi
echo "no gated provider refreshes a token, and the probe is seen red with the grant put back"

# THE PASSING LEAVE'S TWO AUTHENTIK BEHAVIOURS. A passing-computer sign-out sends an id_token hint that
# may be hours old and reads the `state` authentik appends to the return as the proof MiConnect's leg
# ran (docs/wiki/visitor-sign-in.md): an expired hint must be accepted with the state appended, and a
# forged one refused; and its no-return path, the `canari-passing-leave` flow, must sign out and go on
# to the school CAS's logout with no interactive stage (infrastructure/authentik/test-end-session.py).
echo "end-session: an expired hint comes back with its state, a forged one is refused, the passing-leave flow reaches the CAS"
if ! run_ak_shell "$worker" <"$here/test-end-session.py" 2>&1 | tee >(cat >&2) | grep -x 'END-SESSION-OK' >/dev/null; then
  echo "::error::authentik's end-session no longer answers a passing leave as the client expects - read the assertion above"
  exit 1
fi
echo "end-session accepts an expired hint and appends the state; the passing-leave flow signs out and reaches the CAS"

# THE TERMS OF USE, DRIVEN. 45-consent.yaml builds the flow on every instance; which providers ask
# for it is declared in 50-providers.yaml: all of them since the hold on production was lifted
# (2026-11-20), eight since Archives MINO was retired (2026-11-27). The driven test asserts that exact set, walks the page on a bound provider, and
# proves production's provider stops a person who never accepted on it (test-consent-flow.py).
echo "terms of use: driving the stage, and asserting which providers ask for it"
# It also runs every case of libs/contracts/alumni-access.json, the table core-service's handoff gate
# runs too: handed in base64 ahead of the program, since the container holds no repository.
alumni_access="$(base64 <"$here/../../libs/contracts/alumni-access.json" | tr -d '\n')"
app_access="$(base64 <"$here/../../libs/contracts/app-access.json" | tr -d '\n')"
if ! { printf 'ALUMNI_ACCESS_B64 = "%s"\n' "$alumni_access"; printf 'APP_ACCESS_B64 = "%s"\n' "$app_access"; cat "$here/test-consent-flow.py"; } | run_ak_shell "$worker" 2>&1 | tee >(cat >&2) | grep -x 'CONSENT-OK' >/dev/null; then
  echo "::error::the terms-of-use stage did not behave, or a provider outside the declared set asks for it - read the assertion above"
  exit 1
fi
echo "the terms stage asks on every provider, once per version"

# EVERY SAML SOURCE IS SIGNED AND GATED. A SAML source with no verification key pair verifies no
# signature (authentik's ResponseProcessor.parse checks signatures only `if source.verification_kp`),
# so if such a source is ENABLED a forged, unsigned assertion is accepted and enrols an account. This
# asserts, on the instance just built, that the configuration can never be in that shape: no source
# is enabled without a verification key pair, every source demands a signed response AND a signed
# assertion, no source runs a weak (SHA-1/MD5) signature or digest algorithm, none allows
# IdP-initiated SSO (which skips request-ID validation), and each uses an expected NameID format.
echo "SAML sources: signed on both levels, no weak algorithm, and none enabled without a certificate"
if ! run_ak_shell "$worker" 2>&1 <<'PY' | tee >(cat >&2) | grep -x 'SAML-SOURCES-OK' >/dev/null; then
from authentik.sources.saml.models import SAMLSource

ALLOWED_NAME_ID = {
    "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
    "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    "urn:oasis:names:tc:SAML:2.0:nameid-format:transient",
}
WEAK = ("sha1", "md5", "#rsa-sha1", "#dsa-sha1")

problems = []
for s in SAMLSource.objects.all():
    tag = f"saml source '{s.slug}'"
    if not s.signed_assertion:
        problems.append(f"{tag}: signed_assertion is False (unsigned assertions would be accepted)")
    if not s.signed_response:
        problems.append(f"{tag}: signed_response is False (unsigned responses would be accepted)")
    if s.allow_idp_initiated:
        problems.append(f"{tag}: allow_idp_initiated is True (request-ID validation is skipped)")
    for field in ("signature_algorithm", "digest_algorithm"):
        val = (getattr(s, field, "") or "").lower()
        if not val:
            problems.append(f"{tag}: {field} is empty")
        elif any(w in val for w in WEAK):
            problems.append(f"{tag}: {field} is weak ({getattr(s, field)})")
    if s.name_id_policy not in ALLOWED_NAME_ID:
        problems.append(f"{tag}: name_id_policy {s.name_id_policy!r} is not in the allowlist")
    # The invariant: the IdP's certificate is what makes verification possible, so it is required the
    # instant a source is enabled. A source that lacks it must stay disabled.
    if s.enabled and s.verification_kp is None:
        problems.append(f"{tag}: ENABLED with no verification_kp (signatures are not verified)")

if problems:
    for p in problems:
        print("  -", p)
    raise SystemExit("a SAML source is unsigned, weakly signed, or enabled without a certificate")
ak_marker("SAML-SOURCES-OK")
PY
  echo "::error::a SAML source is unsigned, weakly signed, or enabled without a verification certificate - read the assertion above"
  exit 1
fi
echo "every SAML source is signed, strongly, and none is enabled without a verification certificate"

# THE LOGIN BUTTON'S NAME, AND THE TWO DEV TILES. The CAS source is identified by its slug, so its
# display name ("Continue with <name>") is renamed in place: one source, not a second one. The dev and
# local applications are hidden from the application library WITHOUT a policy binding (a binding would
# gate sign-in to dev and to the local estate); every other application stays listed.
echo "login polish: the CAS button name, and the dev tiles hidden but not gated"
if ! run_ak_shell "$worker" 2>&1 <<'PY' | tee >(cat >&2) | grep -x 'LOGIN-POLISH-OK' >/dev/null; then
from authentik.core.models import Application
from authentik.policies.models import PolicyBinding
from authentik.sources.oauth.models import OAuthSource

cas = OAuthSource.objects.filter(slug="cas-emse")
assert cas.count() == 1 and cas.first().name == "Élève ou personnel (compte de l'École)", [(s.slug, s.name) for s in cas]
assert not OAuthSource.objects.filter(name="Cas EMSE").exists(), "the old-named source is still there"
for slug in ("canari-dev", "canari-local"):
    app = Application.objects.get(slug=slug)
    assert app.meta_hide is True, f"{slug} is listed on the dashboard"
    assert not PolicyBinding.objects.filter(target=app).exists(), f"{slug} is gated by a binding"
for slug in ("canari", "mino-wiki", "sky"):
    assert Application.objects.get(slug=slug).meta_hide is False, f"{slug} must stay listed"

# BEHAVIOUR, NOT THE FIELD: as an ordinary signed-in person, the library the dashboard lists omits the
# dev tiles and keeps `canari`, and an authorization against the dev provider is still granted.
import json, secrets
from urllib.parse import parse_qs, urlencode, urlparse

from django.conf import settings
from django.test import Client

from authentik.core.models import User
from authentik.providers.oauth2.models import OAuth2Provider
from authentik.root.middleware import SessionMiddleware
from authentik.stages.prompt.models import Prompt

person, _ = User.objects.get_or_create(username="login-polish-probe", defaults={"name": "Login polish probe"})
person.attributes["cgu_version"] = Prompt.objects.get(name="miconnect-consent-prompt-version").initial_value
person.save()
assert not person.is_superuser


def client_for(u):
    c = Client(HTTP_HOST="localhost")
    c.force_login(u)
    c.cookies[settings.SESSION_COOKIE_NAME] = SessionMiddleware.encode_session(c.session.session_key, u)
    return c


listing = client_for(person).get("/api/v3/core/applications/@accessible/?page_size=200")
assert listing.status_code == 200, listing.status_code
listed = {a["slug"] for a in listing.json()["results"]}
assert "canari" in listed, f"canari must stay listed: {sorted(listed)}"
assert not listed & {"canari-dev", "canari-local"}, f"hidden tiles are listed: {sorted(listed)}"

dev = OAuth2Provider.objects.get(name="miconnect-canari-dev")
redirect = "https://dev.canari-emse.fr/auth/callback"
query = urlencode({"client_id": dev.client_id, "redirect_uri": redirect, "response_type": "code",
                   "scope": "openid profile", "state": secrets.token_urlsafe(8)})
c = client_for(person)
resp = c.get(f"/application/o/authorize/?{query}")
target = resp.get("Location", "") if resp.status_code in (301, 302) else ""
if not target.startswith(redirect):
    body = c.get(f"/api/v3/flows/executor/{dev.authorization_flow.slug}/?{urlencode({'query': query})}").json()
    target = body.get("to", "")
    assert target.startswith(redirect), f"authorizing on dev was refused: {json.dumps(body)[:400]}"
assert "code" in parse_qs(urlparse(target).query), target
ak_marker("LOGIN-POLISH-OK")
PY
  echo "::error::the CAS button name or the hidden dev tiles are wrong - read the assertion above"
  exit 1
fi
echo "the CAS button reads Élève ou personnel and the dev tiles are hidden, not gated"

# THE RESEAU CONSOLE (owner, 2026-11-25): the Rootz association's supervision console of the MDE
# network. The configuration as declared - a confidential client with the code grant only (the group
# gate would be outlived by a refresh), one strict redirect, the name and identity scopes, the terms
# flow, a pinned subject, its own `profile` mapping - and TWO bindings, the groups `acces-reseau` (admin)
# and `acces-reseau-lecture` (read-only, 2026-12-01), under engine mode `any`. Then BEHAVIOUR: a person
# in neither group is shown authentik's access-denied page
# and no tile; a member sees the tile, gets a code with an S256 challenge, and redeems it with the
# secret and the verifier only, into an id_token whose issuer is the application's, whose subject is
# the hashed user id, and whose `groups` is `acces-reseau` alone though the member holds another group;
# a read-only member gets a code too, and `groups` is `acces-reseau-lecture` alone.
# Last, the daily drift dry run is shown to SEE the binding deleted or disabled by hand.
echo "reseau console: its provider, its two group bindings, and who gets a code"
if ! run_ak_shell "$worker" 2>&1 <<'PY' | tee >(cat >&2) | grep -x 'RESEAU-APP-OK' >/dev/null; then
import base64, hashlib, json, secrets
from urllib.parse import parse_qs, urlencode, urlparse

from django.conf import settings
from django.test import Client

from authentik.core.models import Application, Group, User
from authentik.policies.denied import AccessDeniedResponse
from authentik.policies.models import PolicyBinding
from authentik.providers.oauth2.models import OAuth2Provider, ScopeMapping
from authentik.root.middleware import SessionMiddleware
from authentik.stages.prompt.models import Prompt

REDIRECT = "https://reseau.rootz-emse.fr/auth/callback"
provider = OAuth2Provider.objects.get(name="miconnect-reseau")
assert provider.client_type == "confidential", provider.client_type
assert provider.client_secret, "no client secret was generated"
assert provider.grant_types == ["authorization_code"], provider.grant_types
assert provider.sub_mode == "hashed_user_id", provider.sub_mode
assert provider.authorization_flow.slug == "miconnect-authorization", provider.authorization_flow.slug
value = lambda v: str(getattr(v, "value", v))
uris = [(value(u.matching_mode), u.url, value(u.redirect_uri_type)) for u in provider.redirect_uris]
assert uris == [("strict", REDIRECT, "authorization")], uris
scopes = sorted(ScopeMapping.objects.filter(provider=provider).values_list("scope_name", flat=True))
assert scopes == ["name", "openid", "profile"], scopes
mappings = sorted(m.managed or m.name for m in ScopeMapping.objects.filter(provider=provider))
assert mappings == ["goauthentik.io/providers/oauth2/scope-openid", "miconnect-claim-name", "miconnect-claim-reseau-profile"], mappings

app = Application.objects.get(slug="reseau")
assert app.provider_id == provider.pk and app.name == "Réseau MDE", (app.provider_id, app.name)
assert app.meta_launch_url == "https://reseau.rootz-emse.fr/", app.meta_launch_url
assert app.policy_engine_mode == "any", app.policy_engine_mode
bindings = list(PolicyBinding.objects.including_expired().filter(target=app).order_by("order"))
assert [(b.group.name if b.group else None, b.policy_id, b.user_id, b.order, b.enabled, b.negate) for b in bindings] == [
    ("acces-reseau", None, None, 0, True, False),
    ("acces-reseau-lecture", None, None, 1, True, False),
], bindings
group = Group.objects.get(name="acces-reseau")
reader_group = Group.objects.get(name="acces-reseau-lecture")


def b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def client_for(u):
    c = Client(HTTP_HOST="localhost")
    c.force_login(u)
    c.cookies[settings.SESSION_COOKIE_NAME] = SessionMiddleware.encode_session(c.session.session_key, u)
    return c


def authorize(u, challenge):
    """The target the authorization ends on, followed through the flow executor."""
    c = client_for(u)
    query = urlencode({"client_id": provider.client_id, "redirect_uri": REDIRECT, "response_type": "code",
                       "scope": "openid profile name", "state": "reseau-probe",
                       "code_challenge": challenge, "code_challenge_method": "S256"})
    resp = c.get(f"/application/o/authorize/?{query}")
    target = resp.get("Location", "") if resp.status_code in (301, 302) else ""
    if target.startswith(REDIRECT) or isinstance(resp, AccessDeniedResponse):
        return target, None, resp
    body = c.get(f"/api/v3/flows/executor/{provider.authorization_flow.slug}/?{urlencode({'query': query})}").json()
    return body.get("to", ""), body, resp


def listed(u):
    listing = client_for(u).get("/api/v3/core/applications/@accessible/?page_size=200")
    assert listing.status_code == 200, listing.status_code
    return {a["slug"] for a in listing.json()["results"]}


def probe(username):
    """A signed-in person who accepted the current terms; no cursus, so no Alumni step."""
    u, _ = User.objects.get_or_create(username=username, defaults={"name": "Reseau Probe"})
    u.attributes["profile"] = {"version": 1, "firstName": "Reseau", "lastName": "Probe", "cursus": [], "posts": []}
    u.attributes["cgu_version"] = Prompt.objects.get(name="miconnect-consent-prompt-version").initial_value
    u.save()
    return u


# THREE PEOPLE, never one moved into a group: authentik caches a person's application library, so a
# listing taken before a membership change would be read back after it.
outsider = probe("reseau-probe-outsider")
member = probe("reseau-probe-member")
reader = probe("reseau-probe-reader")
member.groups.add(group)
reader.groups.add(reader_group)
member.groups.add(Group.objects.get(name="acces-migallery"))
try:
    verifier = b64url(secrets.token_bytes(32))
    challenge = b64url(hashlib.sha256(verifier.encode()).digest())

    # Outside the group: no tile, and authentik's own access-denied answer at the authorization -
    # the application's policy refusing, not a flow that merely ended elsewhere.
    assert "reseau" not in listed(outsider), "the tile is listed to a person outside acces-reseau"
    target, body, resp = authorize(outsider, challenge)
    assert isinstance(resp, AccessDeniedResponse), f"the outsider was not refused by the access check: {resp.status_code} {type(resp).__name__} {target} {json.dumps(body)[:300]}"
    assert not target.startswith(REDIRECT), f"a person outside acces-reseau got a code: {target}"
    print(f"  outside the group: {type(resp).__name__} {resp.status_code}")

    # A member: the tile, a code, and a redeem that needs the verifier.
    assert "reseau" in listed(member), "the tile is not listed to a member"
    target, body, _ = authorize(member, challenge)
    assert target.startswith(REDIRECT), f"a member got no code: {json.dumps(body)[:400]}"
    code = parse_qs(urlparse(target).query)["code"][0]

    def redeem(extra):
        form = {"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT,
                "client_id": provider.client_id, "client_secret": provider.client_secret, **extra}
        r = Client(HTTP_HOST="localhost").post("/application/o/token/", data=urlencode(form),
                                               content_type="application/x-www-form-urlencoded")
        return r.status_code, r.json()

    status, answer = redeem({})
    assert status == 400 and answer.get("error") == "invalid_grant", f"a challenged code was redeemed without its verifier: {status} {answer}"
    target, _, _ = authorize(member, challenge)
    code = parse_qs(urlparse(target).query)["code"][0]
    status, answer = redeem({"code_verifier": verifier})
    assert status == 200 and answer.get("id_token"), f"the member's code was refused: {status} {answer}"
    assert "refresh_token" not in answer, "a refresh token was minted"
    payload = answer["id_token"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    assert claims["iss"].endswith("/application/o/reseau/"), claims["iss"]
    assert claims["aud"] == provider.client_id, claims["aud"]
    assert claims["sub"] == member.uid, "the subject is not the hashed user id"
    assert claims.get("name") == "Reseau Probe", claims.get("name")
    assert (claims.get("firstName"), claims.get("lastName")) == ("Reseau", "Probe"), sorted(claims)
    assert claims.get("groups") == ["acces-reseau"], f"groups beyond the console's own: {claims.get('groups')}"
    assert claims.get("preferred_username") == member.username, claims.get("preferred_username")
    assert not {"promo", "formation", "profile", "school_status", "email"} & set(claims), sorted(claims)
    print(f"  a member: code redeemed with the verifier, iss {claims['iss']}, claims {sorted(claims)}")

    # A read-only member: admitted by the second binding, and told apart by the claim alone.
    assert "reseau" in listed(reader), "the tile is not listed to a read-only member"
    target, body, _ = authorize(reader, challenge)
    assert target.startswith(REDIRECT), f"a read-only member got no code: {json.dumps(body)[:400]}"
    code = parse_qs(urlparse(target).query)["code"][0]
    status, answer = redeem({"code_verifier": verifier})
    assert status == 200 and answer.get("id_token"), f"the read-only member's code was refused: {status} {answer}"
    payload = answer["id_token"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    assert claims.get("groups") == ["acces-reseau-lecture"], f"the read-only member's groups: {claims.get('groups')}"
    print("  a read-only member: code redeemed, groups ['acces-reseau-lecture']")
finally:
    outsider.delete()
    member.delete()
    reader.delete()
ak_marker("RESEAU-APP-OK")
PY
  echo "::error::the Reseau console's provider or its group gate is wrong - read the assertion above"
  exit 1
fi
echo "the Reseau console admits acces-reseau and acces-reseau-lecture only, by a confidential code grant with PKCE"

# THE DAILY DRIFT JOB SEES THE GATE TAMPERED WITH. An application with no enabled binding admits every
# account, so the binding deleted, or disabled, by hand must show in the dry run blueprint-drift.sh
# makes - each planted, read in the dry run's change list, then put back by an apply.
for plant in deleted disabled; do
  run_ak_shell "$worker" >/dev/null 2>&1 <<PY
from authentik.policies.models import PolicyBinding
binding = PolicyBinding.objects.get(target__application__slug="reseau", group__name="acces-reseau")
if "$plant" == "deleted":
    binding.delete()
else:
    binding.enabled = False
    binding.save()
PY
  case "$plant" in
    deleted) expected='^\[miconnect-blueprints\] CREATED  60-applications\.yaml#[0-9]+ authentik_policies\.policybinding$' ;;
    disabled) expected='^\[miconnect-blueprints\] CHANGED  60-applications\.yaml#[0-9]+ authentik_policies\.policybinding \.enabled: false -> true$' ;;
  esac
  dry="$(bash "$here/apply-blueprints.sh" dry-run "$worker" 2>&1 || true)"
  if ! grep -Eq "$expected" <<<"$dry"; then
    grep -E '^\[miconnect-blueprints\] (CREATED|CHANGED|DELETED|[0-9]+ change)' <<<"$dry" || true
    echo "::error::the drift dry run does not report the reseau binding $plant by hand - the daily job would miss it"
    exit 1
  fi
  echo "reseau binding $plant by hand: the drift dry run reports it"
  bash "$here/apply-blueprints.sh" apply "$worker" >/dev/null 2>&1
done
after="$(bash "$here/apply-blueprints.sh" dry-run "$worker" 2>&1 || true)"
if [ "$(grep -E '^\[miconnect-blueprints\] [0-9]+ change\(s\)$' <<<"$after")" != "[miconnect-blueprints] 0 change(s)" ]; then
  # The changes the dry run still sees: the evidence that tells a binding left out from another drift.
  grep -E '^\[miconnect-blueprints\] (CREATED|CHANGED|DELETED|[0-9]+ change)' <<<"$after" || true
  echo "::error::the apply did not put the reseau binding back"
  exit 1
fi
echo "the drift dry run sees the reseau gate deleted or disabled, and an apply puts it back"

# A DRY RUN SEES IT SWITCHED BACK ON, AND WRITES NOTHING: impersonation turned on by hand is reported as
# exactly one change (the instance is at 0 here), the row is still true afterwards (rolled back), and an apply puts it off again.
sql_settings() { docker exec -i "${project}-postgresql-1" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -v ON_ERROR_STOP=1' <<<"$1" | tr -d '[:space:]'; }
sql_settings "UPDATE authentik_admin_systemsettings SET impersonation = true" >/dev/null
dry="$(bash "$here/apply-blueprints.sh" dry-run "$worker" 2>&1 || true)"
if [ "$(grep -cE '^\[miconnect-blueprints\] (CREATED|CHANGED|DELETED) ' <<<"$dry")" != 1 ] ||
  ! grep -Fq '[miconnect-blueprints] CHANGED  system settings .impersonation: true -> false' <<<"$dry" ||
  ! grep -Fqx '[miconnect-blueprints] 1 change(s)' <<<"$dry"; then
  grep -E '^\[miconnect-blueprints\] (CREATED|CHANGED|DELETED|[0-9]+ change)' <<<"$dry" || true
  echo "::error::the dry run does not report impersonation switched back on by hand as its one change"
  exit 1
fi
if [ "$(sql_settings "SELECT impersonation FROM authentik_admin_systemsettings")" != t ]; then
  echo "::error::the dry run wrote the impersonation setting - it must roll back"
  exit 1
fi
bash "$here/apply-blueprints.sh" apply "$worker" >/dev/null 2>&1
if [ "$(sql_settings "SELECT impersonation FROM authentik_admin_systemsettings")" != f ]; then
  echo "::error::an apply did not put impersonation off again"
  exit 1
fi
echo "impersonation switched on by hand: the dry run reports it and writes nothing, an apply reverts it"

# THE GATE IN FRONT OF EVERY PAGE, DRIVEN (owner decision of 2026-11-25). The real nginx, with the
# generated configuration, in front of this real authentik: every user agent of the shared fixtures
# gets the interstitial for a page request when it is a Meta in-app browser and authentik's own
# answer otherwise; a fetch, an API path and a crawler always reach authentik; and a recreated
# `server` - which is what a release does - is reached again with no gate restart.
echo "the in-app browser gate: driving it with every fixture"
gate_port="$(docker port "${project}-gate-1" 8080/tcp | awk -F: '!/^\[/ && !seen++ {print $NF}')"
[ -n "$gate_port" ] || { echo "::error::the gate publishes no port"; exit 1; }
gate="http://127.0.0.1:$gate_port"
page_accept='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
fixtures="$(git -C "$here" rev-parse --show-toplevel)/libs/leave-in-app-browser/fixtures.json"
# One line per case: "gated|let" TAB user agent. Python reads the JSON, so this gate needs no bun
# (the layout check at the end does); the runner's interpreter is `python3` (PYTHON overrides it on a machine that names it otherwise);
# the shell only drives curl.
cases="$("${PYTHON:-python3}" -c 'import json, sys
for c in json.load(open(sys.argv[1], encoding="utf-8"))["cases"]:
    print(("gated" if c["expect"] else "let") + chr(9) + c["userAgent"])' "$fixtures")"
[ "$(grep -c . <<<"$cases")" -ge 20 ] || { echo "::error::the fixtures did not load"; exit 1; }
marker='<meta name="leave-iab-app"'
gated=0
while IFS=$'\t' read -r verdict ua; do
  body="$(curl -sS --max-time 20 -A "$ua" -H "Accept: $page_accept" "$gate/if/flow/default-authentication-flow/")"
  if [ "$verdict" = gated ]; then
    grep -qF "$marker" <<<"$body" || { echo "::error::the gate let an in-app browser through: $ua"; exit 1; }
    gated=$((gated + 1))
  else
    if grep -qF "$marker" <<<"$body"; then echo "::error::the gate blocked a client it must not: ${ua:-<no user agent>}"; exit 1; fi
  fi
done <<<"$cases"
messenger="$(awk -F'\t' '$1 == "gated" {print $2; exit}' <<<"$cases")"
# The CRs stripped: a header line ends in CRLF, and the comparison is on the text. Exact case - nginx
# writes each name as gate's nginx.conf spells it.
headers="$(curl -sS --max-time 20 -o /dev/null -D - -A "$messenger" -H 'Sec-Fetch-Dest: document' -H "Accept: $page_accept" "$gate/" | tr -d '\r')"
for expected in 'HTTP/1.1 200' 'Cache-Control: no-store' 'Vary: User-Agent' 'X-Robots-Tag: noindex, nofollow' "Content-Security-Policy: default-src 'none'; script-src 'sha256-"; do
  grep -qF "$expected" <<<"$headers" || { echo "::error::the interstitial lacks '$expected'"; printf '%s\n' "$headers" >&2; exit 1; }
done
# A fetch, an API path and an OUTPOST path from the same in-app browser reach authentik - the outpost
# asked AS a page included: a forward-auth check reads the status, and a 200 from the interstitial there
# would read as "authenticated". (A health path asked as a page IS a page: the deploy's front-door probe
# asks it with an ordinary user agent.)
for probe in "-H Sec-Fetch-Dest:empty $gate/if/flow/default-authentication-flow/" "$gate/api/v3/root/config/" "$gate/outpost.goauthentik.io/auth/nginx"; do
  # shellcheck disable=SC2086 # the probe is a word list on purpose
  probe_body="$(curl -sS --max-time 20 -A "$messenger" -H "Accept: $page_accept" $probe)"
  if grep -qF "$marker" <<<"$probe_body"; then
    echo "::error::the gate answered a request that is not a page: $probe"; exit 1
  fi
done
echo "the gate sent $gated in-app browser(s) away and let every other client, fetch, API and outpost call through"
compose up -d --no-deps --force-recreate --wait server >/dev/null
status="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "$gate/-/health/live/")"
[ "$status" = 200 ] || { echo "::error::after recreating server, the gate answers $status on /-/health/live/ (stale upstream address?)"; exit 1; }
echo "a recreated server is reached through the gate with no restart of it"

# OUR COPY OF AN AUTHENTIK TEMPLATE IS ONLY RIGHT WHILE AUTHENTIK'S DOES NOT CHANGE. custom-templates/if/error.html
# is upstream's with French titles; a version bump that changes upstream's file fails here, so the copy is
# redone rather than quietly shadowing a page that moved on.
UPSTREAM_ERROR_SHA256=90ed2ab52b27301f5ed61f54cb238e4b0793f5363f3e35cd38b696683d62fac4
upstream_now="$(docker exec "${project}-server-1" sha256sum //authentik/core/templates/if/error.html | awk '{print $1}')"
if [ "$upstream_now" != "$UPSTREAM_ERROR_SHA256" ]; then
  echo "::error::authentik's if/error.html changed (sha256 ${upstream_now:-unreadable}): redo custom-templates/if/error.html from it, then record the new hash here"
  exit 1
fi

# THE FOUR ERROR TITLES, IN FRENCH: the template is rendered as a French browser gets it.
echo "error pages: rendering the four titles in French"
if ! run_ak_shell "$worker" 2>&1 <<'PY' | tee >(cat >&2) | grep -x 'ERROR-TITLES-OK' >/dev/null; then
from django.template.loader import render_to_string
from django.utils import translation

for title, french in {"Not Found": "Page introuvable", "Bad Request": "Requête invalide", "Forbidden": "Accès interdit", "Server Error": "Erreur du serveur"}.items():
    with translation.override("fr-fr"):
        page = render_to_string("if/error.html", {"title": title, "message": ""})
    heading = " ".join(page.split('data-test-id="card-title">', 1)[1].split("</h1>", 1)[0].split())
    assert heading == french, f"the {title!r} page is headed {heading!r}, not {french!r}"
ak_marker("ERROR-TITLES-OK")
PY
  echo "::error::an error page's title is not French - read the assertion above"
  exit 1
fi

# THE LAYOUT OF EVERY SIGN-IN STAGE, READ IN A BROWSER (owner, 2026-12-13): the public pages and the ones
# behind a sign-in (second factor, terms, refusal, TOTP setup), at 360, 768 and 1280 px, through the gate
# (tools/miconnect-layout). Needs bun and a Chrome; MICONNECT_LAYOUT_OUT keeps the screenshots.
echo "layout: reading every stage in a browser"
states="$work/layout-states.log"
if ! run_ak_shell "$worker" <"$here/test-layout-states.py" >"$states" 2>&1 || ! grep -qx 'LAYOUT-STATES-OK' "$states"; then
  grep -v '^{' "$states" | tail -20
  echo "::error::the layout states could not be made - read the assertion above"
  exit 1
fi
root="$(git -C "$here" rev-parse --show-toplevel)"
out_args=()
[ -z "${MICONNECT_LAYOUT_OUT:-}" ] || out_args=(--out "$MICONNECT_LAYOUT_OUT")
if ! bun "$root/tools/miconnect-layout/check.mjs" --base "$gate" --states "$states" "${out_args[@]}"; then
  echo "::error::a sign-in stage does not hold its layout - read the FAIL lines above"
  exit 1
fi
echo "every sign-in stage holds its layout at 360, 768 and 1280 px"
