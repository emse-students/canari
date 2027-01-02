#!/usr/bin/env bash
#
# Asserts the release's MiConnect deploy (`infrastructure/authentik/deploy-stack.sh`), its decisions
# (`release-lib.sh`) and the daily drift reports (`infrastructure/deploy/image-drift-report.sh`,
# `infrastructure/authentik/blueprint-drift.sh`).
#
# THE DECISIONS ARE PURE FUNCTIONS AND ARE ASSERTED AS SUCH: restart or not (from the running images
# and the `.env` line, never a clock), refuse a downgrade, retag or restore on a rollback, Docker's
# health verdict, the drift verdicts. THE DEPLOY IS DRIVEN AGAINST A FAKE `docker` AND `curl` that
# play a stack: a no-op, a recorded tag, a refused `.env`, an upgrade that passes, one that fails
# before migrating (retag only), one that fails after Django's migrations or after authentik's own
# system migrations alone (the dump restored), a `.env` put back by its backup during a rollback,
# compose messages that name host paths, the retention of the copies, the read-only preflight and
# rehearsal, an anonymous pull past a stale login, the root disk's ceiling and probes asked a bounded
# number of times before a rollback. No host, no network, no
# clock: "now" is injected (AK_NOW).
#
# Run by `make test-ci-scripts` and by CI.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 1
root="$(pwd)"

failures=0
checks=0
pass() { checks=$((checks + 1)); echo "  ok   $1"; }
fail() { checks=$((checks + 1)); failures=$((failures + 1)); echo "  FAIL  $1"; }
eq() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (got '$2', want '$3')"; fi; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../../infrastructure/authentik/release-lib.sh
. infrastructure/authentik/release-lib.sh
# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../../infrastructure/deploy/image-drift-report.sh
. infrastructure/deploy/image-drift-report.sh
# The report sets `-e` for itself; a test counts failures instead of stopping at the first.
set +e

P=ghcr.io/goauthentik/server:2026.8.5
O=ghcr.io/goauthentik/server:2026.8.0

echo "the pin is read from the repository's compose file, and must be one literal image:"
eq "the repository pins one literal authentik image, by version and digest" "$(ak_pin_image infrastructure/authentik/compose.yml | grep -cE '^ghcr\.io/goauthentik/server:[0-9]+(\.[0-9]+)+@sha256:[0-9a-f]{64}$')" 1
# shellcheck disable=SC2016 # a compose file's own `${...}` is the fixture, written literally.
printf 'services:\n  server:\n    image: ${IMG:-x}:${TAG:-1}\n  worker:\n    image: ${IMG:-x}:${TAG:-1}\n' >"$tmp/interp.yml"
if ak_pin_image "$tmp/interp.yml" >/dev/null 2>&1; then fail "an interpolated pin is accepted"; else pass "an interpolated pin is refused (Dependabot cannot read it)"; fi
printf 'services:\n  server:\n    image: a:1\n  worker:\n    image: a:2\n' >"$tmp/split.yml"
if ak_pin_image "$tmp/split.yml" >/dev/null 2>&1; then fail "server and worker on different pins are accepted"; else pass "server and worker on different pins are refused"; fi
da="sha256:$(printf '%064d' 1)"
db="sha256:$(printf '%064d' 2)"
# pin_of <reference> - ak_pin_image on a compose file naming it for both services.
pin_of() {
  printf 'services:\n  server:\n    image: %s\n  worker:\n    image: %s\n' "$1" "$1" >"$tmp/digest.yml"
  ak_pin_image "$tmp/digest.yml" 2>/dev/null
}
eq "a version with its digest is a pin" "$(pin_of "g/s:2026.8.5@$da")" "g/s:2026.8.5@$da"
for bad in "g/s@$da" "g/s:2026.8.5@sha256:ab" "reg:5000/g/s@$da" "g/s:1@junk@$da"; do
  if pin_of "$bad" >/dev/null; then fail "$bad is accepted as a pin"; else pass "a pin without a version, or with no whole digest, is refused ($bad)"; fi
done
eq "what follows the ':' is read through a registry port, digest included" "$(ak_tag_of "reg:5000/a/b:2026.8.5@$da")" "2026.8.5@$da"
eq "a digest alone is no tag" "$(ak_tag_of "reg:5000/a/b@$da")" ""
if ak_is_version "2026.8.5@$da" && ! ak_is_version "latest@$da"; then pass "a digest is not part of the version"; else fail "the version is not read apart from the digest"; fi
if ak_version_gt "2026.8.6@$da" "2026.8.5@$db" && ! ak_version_gt "2026.8.5@$da" "2026.8.5@$db" && ! ak_version_gt "2026.8.5@$db" "2026.8.5@$da"; then pass "versions are ordered, never digests"; else fail "a digest changes the order"; fi
D="$P@$da"
eq "running the version without the digest: upgrade, so the digest is what runs" "$(ak_decide "$D" "$P" "$P" 2026.8.5)" upgrade
eq "another digest of the same version: upgrade, never a downgrade" "$(ak_decide "$D" "$P@$db" "$P@$db" "2026.8.5@$db")" upgrade
eq "on the pinned digest, .env agreeing: nothing" "$(ak_decide "$D" "$D" "$D" "2026.8.5@$da")" noop
eq "on the pinned digest, .env naming the version alone: the line is recorded" "$(ak_decide "$D" "$D" "$D" 2026.8.5)" record
eq "a newer version with its digest, kept under --newer keep with the digest it runs" "$(ak_decide "$O@$da" "$D" "$D" "2026.8.5@$da" keep)" "keep-newer:2026.8.5@$da"
eq "the rehearsal compares versions: a digest the test stack alone carries changes nothing" "$(ak_rehearsal_verdict 2026.8.5 "2026.8.5@$da" "2026.8.5@$da")" ok
if ak_base_url_crosses "2026.8.5@$da" "2026.11.1@$db"; then pass "the 2026.11 crossing is read through digests"; else fail "a digest hides the 2026.11 crossing"; fi
eq "an untagged reference has no tag" "$(ak_tag_of 'reg:5000/a/b')" ""

echo "what the release does is decided from what RUNS and what .env says:"
eq "both on the pin, .env agrees: nothing" "$(ak_decide "$P" "$P" "$P" 2026.8.5)" noop
eq "both on the pin, .env says another tag: record the line, restart nothing" "$(ak_decide "$P" "$P" "$P" 2026.8.0)" record
eq "older running: upgrade" "$(ak_decide "$P" "$O" "$O" 2026.8.0)" upgrade
eq "one of two behind: upgrade" "$(ak_decide "$P" "$P" "$O" 2026.8.5)" upgrade
eq "another registry, same version: upgrade (the reference is the pin's)" "$(ak_decide "$P" docker.io/authentik/server:2026.8.5 "$P" 2026.8.5)" upgrade
eq "both on one version NEWER than the pin, --newer keep (production): kept (a rerun of an older release must pass)" "$(ak_decide "$O" "$P" "$P" 2026.8.5 keep)" keep-newer:2026.8.5
case "$(ak_decide "$O" "$P" "$P" 2026.8.5 refuse)" in refuse:DOWNGRADE*) pass "  the same under --newer refuse (the pre-release): refused, so the upgrade is always rehearsed" ;; *) fail "  a pre-release keeps a newer version" ;; esac
case "$(ak_decide "$O" "$P" "$P" 2026.8.5)" in refuse:DOWNGRADE*) pass "  and refuse is the default" ;; *) fail "  keep is the default" ;; esac
case "$(ak_decide "$O" docker.io/authentik/server:2026.8.5 docker.io/authentik/server:2026.8.5 2026.8.5 keep)" in refuse:*) pass "  a newer image of ANOTHER repository than the pin's: refused, even under keep" ;; *) fail "  another repository's newer image is kept" ;; esac
eq "the repository of a reference: tag and digest dropped, a registry port kept" "$(ak_repo_of 'reg:5000/a/b:2026.8.5@sha256:ab')" reg:5000/a/b
case "$(ak_decide "$P" ghcr.io/goauthentik/server:2099.1.0 "$O" 2026.8.0 keep)" in refuse:*) pass "one newer and one older than the pin: refused" ;; *) fail "a split newer/older stack is not refused" ;; esac
case "$(ak_decide "$O" ghcr.io/goauthentik/server:2099.1.0 "$P" 2026.8.0 keep)" in refuse:*) pass "both newer but on two versions: refused" ;; *) fail "two newer versions are kept as one" ;; esac
case "$(ak_decide "$P" "" "" "")" in refuse:*) pass "a stack that is not running is refused, never created" ;; *) fail "an absent stack is not refused" ;; esac
case "$(ak_decide "$P" ghcr.io/goauthentik/server:latest "$P" "")" in refuse:*) pass "a running tag that is not a version is refused" ;; *) fail "an unorderable running tag is not refused" ;; esac
eq "versions order numerically, not as text" "$(ak_version_gt 2026.10.0 2026.8.5 && echo y)" y

echo "the front door is read from AUTHENTIK_PUBLISH as compose reads it, or refused by name:"
eq "absent: compose's own default, 9000 on the loopback" "$(printf 'A=1\n' | ak_front_door)" 127.0.0.1:9000
eq "empty: the same default (compose's :-)" "$(printf 'AUTHENTIK_PUBLISH=\n' | ak_front_door)" 127.0.0.1:9000
eq "a bare port" "$(printf 'AUTHENTIK_PUBLISH=9100\n' | ak_front_door)" 127.0.0.1:9100
eq "an IPv4 and a port" "$(printf 'AUTHENTIK_PUBLISH=127.0.0.1:9101\n' | ak_front_door)" 127.0.0.1:9101
eq "0.0.0.0 is asked on the loopback" "$(printf 'AUTHENTIK_PUBLISH=0.0.0.0:9102\n' | ak_front_door)" 127.0.0.1:9102
eq "an export prefix" "$(printf 'export AUTHENTIK_PUBLISH=127.0.0.1:9103\n' | ak_front_door)" 127.0.0.1:9103
eq "a CRLF line end" "$(printf 'AUTHENTIK_PUBLISH=127.0.0.1:9104\r\n' | ak_front_door)" 127.0.0.1:9104
eq "an inline comment after an unquoted value" "$(printf 'AUTHENTIK_PUBLISH=127.0.0.1:9105 # the vhost targets this\n' | ak_front_door)" 127.0.0.1:9105
eq "double quotes" "$(printf 'AUTHENTIK_PUBLISH="127.0.0.1:9106"\n' | ak_front_door)" 127.0.0.1:9106
eq "single quotes, a comment after them" "$(printf "AUTHENTIK_PUBLISH='9107' # x\n" | ak_front_door)" 127.0.0.1:9107
eq "the LAST assignment wins" "$(printf 'AUTHENTIK_PUBLISH=9108\nX=1\nAUTHENTIK_PUBLISH=127.0.0.1:9109\n' | ak_front_door)" 127.0.0.1:9109
eq "a variable merely ending in AUTHENTIK_PUBLISH is not the line" "$(printf 'OLD_AUTHENTIK_PUBLISH=1\n' | ak_front_door)" 127.0.0.1:9000
eq "port 0 is refused, by name" "$(printf 'AUTHENTIK_PUBLISH=127.0.0.1:0\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH names port 0, an ephemeral port no proxy can be pointed at"
eq "a port range is refused" "$(printf 'AUTHENTIK_PUBLISH=9000-9001\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH names no numeric port"
eq "a port above 65535 is refused" "$(printf 'AUTHENTIK_PUBLISH=70000\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH names a port above 65535"
eq "a host name is refused" "$(printf 'AUTHENTIK_PUBLISH=localhost:9000\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH names a host that is not an IPv4 address"
eq "an IPv6 address is refused" "$(printf 'AUTHENTIK_PUBLISH=[::1]:9000\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH is neither <port> nor <IPv4>:<port>"
eq "an unclosed quote is refused" "$(printf 'AUTHENTIK_PUBLISH="9000\n' | ak_front_door)" "refuse:AUTHENTIK_PUBLISH opens a double quote it never closes"

echo "the .env line is the release's and nothing else in the file is:"
printf 'PG_PASS=s3cret\nAUTHENTIK_TAG=2026.8.0\nX=1\nAUTHENTIK_TAG="2026.7.0"\n' >"$tmp/env"
eq "the last AUTHENTIK_TAG wins, quotes stripped" "$(ak_env_tag <"$tmp/env")" 2026.7.0
eq "set: one line rewritten in place, duplicates dropped, the rest untouched" "$(ak_env_set_tag 2026.8.5 <"$tmp/env" | tr '\n' '|')" "PG_PASS=s3cret|AUTHENTIK_TAG=2026.8.5|X=1|"
eq "set: appended when absent" "$(printf 'A=1\n' | ak_env_set_tag 2026.8.5 | tr '\n' '|')" "A=1|AUTHENTIK_TAG=2026.8.5|"
eq "an 'export AUTHENTIK_TAG=' line is read" "$(printf 'A=1\nexport AUTHENTIK_TAG=2026.8.0\n' | ak_env_tag)" 2026.8.0
eq "  and rewritten in place, its export kept, never duplicated" "$(printf 'A=1\nexport AUTHENTIK_TAG=2026.8.0\n' | ak_env_set_tag 2026.8.5 | tr '\n' '|')" "A=1|export AUTHENTIK_TAG=2026.8.5|"
eq "a variable merely ending in AUTHENTIK_TAG is not the line" "$(printf 'OLD_AUTHENTIK_TAG=1\n' | ak_env_set_tag 2026.8.5 | tr '\n' '|')" "OLD_AUTHENTIK_TAG=1|AUTHENTIK_TAG=2026.8.5|"

echo "the cache timeouts: two lines of the .env, read back from each container:"
eq "set: both appended when absent, the rest untouched" "$(printf 'PG_PASS=s3cret\nAUTHENTIK_TAG=2026.8.6\n' | ak_env_set_caches | tr '\n' '|')" "PG_PASS=s3cret|AUTHENTIK_TAG=2026.8.6|AUTHENTIK_CACHE__TIMEOUT_FLOWS=0|AUTHENTIK_CACHE__TIMEOUT_POLICIES=0|"
eq "set: a 300 rewritten in place, its export kept, a duplicate dropped" "$(printf 'export AUTHENTIK_CACHE__TIMEOUT_FLOWS=300\nA=1\nAUTHENTIK_CACHE__TIMEOUT_FLOWS=5\nAUTHENTIK_CACHE__TIMEOUT_POLICIES = "300"\n' | ak_env_set_caches | tr '\n' '|')" "export AUTHENTIK_CACHE__TIMEOUT_FLOWS=0|A=1|AUTHENTIK_CACHE__TIMEOUT_POLICIES=0|"
eq "set: already right, the file comes back identical" "$(printf 'A=1\nAUTHENTIK_CACHE__TIMEOUT_FLOWS=0\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=0\n' | ak_env_set_caches | tr '\n' '|')" "A=1|AUTHENTIK_CACHE__TIMEOUT_FLOWS=0|AUTHENTIK_CACHE__TIMEOUT_POLICIES=0|"
eq "a name merely ending like one is not the line" "$(printf 'X_AUTHENTIK_CACHE__TIMEOUT_FLOWS=9\n' | ak_env_set_caches | sed -n 1p)" "X_AUTHENTIK_CACHE__TIMEOUT_FLOWS=9"
eq "verdict: both at 0" "$(printf 'AUTHENTIK_CACHE__TIMEOUT_FLOWS=0\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=0\n' | ak_cache_verdict)" ok
eq "verdict: none set names both" "$(ak_cache_verdict </dev/null)" "missing:AUTHENTIK_CACHE__TIMEOUT_FLOWS unset, AUTHENTIK_CACHE__TIMEOUT_POLICIES unset"
eq "verdict: a 300 is named with its value" "$(printf 'AUTHENTIK_CACHE__TIMEOUT_FLOWS=300\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=0\n' | ak_cache_verdict)" "missing:AUTHENTIK_CACHE__TIMEOUT_FLOWS=300"
eq "verdict: '00' or an empty value is not 0" "$(printf 'AUTHENTIK_CACHE__TIMEOUT_FLOWS=00\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=\n' | ak_cache_verdict)" "missing:AUTHENTIK_CACHE__TIMEOUT_FLOWS=00, AUTHENTIK_CACHE__TIMEOUT_POLICIES="

echo "a rollback restores the database only when it MOVED, and never on a guess:"
eq "no migration ran: retag" "$(ak_rollback_plan 774:12 774:12)" retag
eq "Django migrations ran: restore" "$(ak_rollback_plan 774:12 777:13)" restore
eq "only authentik's system migrations ran (a new version row): restore" "$(ak_rollback_plan 774:12 774:13)" restore
eq "the state after is unreadable: unknown, never restore" "$(ak_rollback_plan 774:12 '')" unknown
eq "the state before is unreadable: unknown" "$(ak_rollback_plan '' 774:12)" unknown
eq "a state that is not two numbers: unknown" "$(ak_rollback_plan 774:12 'ERROR')" unknown
eq "a bare Django count is not a state: unknown" "$(ak_rollback_plan 774 774)" unknown

echo "the rollback copies: three of each kind and none older than 30 days, from the stamp in the name:"
now=20261119T120000Z
copies="$(printf '%s\n' \
  20261119T110000Z-2026.8.0-to-2026.8.5.dump 20261115T000000Z-2026.8.0-to-2026.8.5.dump \
  20261110T000000Z-2026.8.0-to-2026.8.5.dump 20261101T000000Z-2026.7.0-to-2026.8.0.dump \
  20261020T120000Z-miconnect.env 20261020T115959Z-miconnect.env \
  20260901T000000Z-pg.log 20261118T000000Z-pg.log 20260901T000000Z-compose.log \
  notes.txt 20260901T000000Z-other.txt .env-next.abc123 20260901T000000Z-miconnect.env.keep)"
eq "  the 4th newest dump goes, and every copy older than 30 days; nothing else is a candidate" \
  "$(ak_prune_select "$now" 3 30 <<<"$copies" | LC_ALL=C sort | tr '\n' ' ')" \
  "20260901T000000Z-compose.log 20260901T000000Z-pg.log 20261020T115959Z-miconnect.env 20261101T000000Z-2026.7.0-to-2026.8.0.dump "
eq "  exactly 30 days old is kept, one second more is not" \
  "$(printf '20261020T120000Z-a.dump\n20261020T115959Z-b.dump\n' | ak_prune_select "$now" 3 30)" 20261020T115959Z-b.dump
eq "  the age crosses a month and a leap day correctly" \
  "$(printf '20280130T000000Z-a.dump\n20280131T000000Z-b.dump\n' | ak_prune_select 20280301T000000Z 3 30)" 20280130T000000Z-a.dump
eq "  even the only copy expires (the bound is the owner's, not the release's)" \
  "$(printf '20260101T000000Z-a.dump\n' | ak_prune_select "$now" 3 30)" 20260101T000000Z-a.dump
eq "  a temporary .env copy a killed run left (every secret in it) always goes, however new" \
  "$(printf '20261119T115900Z-env-next.Ab12Cd\n.env-next.Ab12Cd\n20261119T115900Z-env-next.short\n' | ak_prune_select "$now" 3 30)" 20261119T115900Z-env-next.Ab12Cd
if ak_prune_select 2026-11-19 3 30 </dev/null >/dev/null 2>&1; then fail "  a malformed now is accepted"; else pass "  a malformed now is refused, nothing selected"; fi

echo "Docker's verdict decides health, and a crash loop is a failure, not a wait:"
eq "healthy" "$(ak_health_verdict running healthy 0)" healthy
eq "starting is a wait" "$(ak_health_verdict running starting 0)" waiting
case "$(ak_health_verdict running starting 2)" in failed:*) pass "a restart while starting fails" ;; *) fail "a crash loop waits for ever" ;; esac
case "$(ak_health_verdict running unhealthy 0)" in failed:*) pass "unhealthy fails" ;; *) fail "unhealthy does not fail" ;; esac
case "$(ak_health_verdict running unhealthy 0 no)" in failed:*) pass "unhealthy with the migrations still fails" ;; *) fail "unhealthy waits with no migration running" ;; esac
eq "unhealthy while the migrations still rise is a wait" "$(ak_health_verdict running unhealthy 0 yes)" waiting
case "$(ak_health_verdict running unhealthy 1 yes)" in failed:*) pass "  but not once it restarted" ;; *) fail "a restart during migrations waits" ;; esac
case "$(ak_health_verdict exited '' 0)" in failed:*) pass "an exited container fails" ;; *) fail "an exited container waits" ;; esac
case "$(ak_health_verdict running '' 0)" in failed:*) pass "no healthcheck at all fails rather than waiting" ;; *) fail "no healthcheck waits" ;; esac
eq "a count that grew is rising" "$(ak_migrations_rising 774 775 && echo y)" y
eq "a flat count is not" "$(ak_migrations_rising 775 775 || echo n)" n
eq "an unreadable count is not" "$(ak_migrations_rising '' 775 || echo n)" n

echo "the dump has room, and compose's dry run says whether the up changes more than the tag:"
eq "twice the database fits: room" "$(ak_space_ok 1048576 2048 && echo y)" y
eq "less than twice: no room" "$(ak_space_ok 1048577 2048 || echo n)" n
eq "an unreadable size: no room" "$(ak_space_ok '' 2048 || echo n)" n
eq "a stack left running: no recreate" "$(printf ' DRY-RUN MODE -  Container m-server-1  Running\n' | ak_dry_run_recreates || echo n)" n
eq "a recreate is seen" "$(printf ' DRY-RUN MODE -  Container m-server-1  Recreate\n DRY-RUN MODE -  Container m-server-1  Recreated\n' | ak_dry_run_recreates && echo y)" y

echo "the public log names what drifted and never its values:"
redacted="$(printf '%s\n' \
  '[miconnect-blueprints] applied 50-providers.yaml' \
  '[miconnect-blueprints] CHANGED  50-providers.yaml#03 authentik_providers_oauth2.oauth2provider .redirect_uris: ["https://secret.example/cb"] -> []' \
  '[miconnect-blueprints] FAILED to apply 60-x.yaml' \
  '[miconnect-blueprints]   field value "private-thing" is invalid' \
  'Traceback: value=private-thing' \
  '[miconnect-blueprints] 1 change(s)' | ak_redact_blueprint_output)"
eq "  the object and field of a change are kept" "$(grep -cxF '[miconnect-blueprints] CHANGED  50-providers.yaml#03 authentik_providers_oauth2.oauth2provider .redirect_uris' <<<"$redacted")" 1
eq "  its values are not" "$(grep -c 'secret.example' <<<"$redacted")" 0
eq "  validation lines and foreign lines are withheld and counted" "$(grep -c 'private-thing' <<<"$redacted")/$(grep -c '2 other line(s) withheld' <<<"$redacted")" 0/1
eq "  the change count still reaches the verdict" "$(ak_blueprint_drift_verdict <<<"$redacted")" drift:1
echo "apply-blueprints.py reports WHY an entry failed, and never a secret (pure helpers, run without authentik):"
PYTHON_BIN=""
for cand in python3 python; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys' >/dev/null 2>&1; then PYTHON_BIN="$cand"; break; fi
done
if [ -n "$PYTHON_BIN" ]; then
  if "$PYTHON_BIN" "$root/.github/scripts/tests/blueprint-failure-reason.py" "$root/infrastructure/authentik/apply-blueprints.py"; then
    pass "the failure reason is printed per entry, scrubbed and bounded"
    dump="$("$PYTHON_BIN" "$root/.github/scripts/tests/blueprint-failure-reason.py" "$root/infrastructure/authentik/apply-blueprints.py" --dump | tr -d '\r')"
    public="$(ak_redact_blueprint_output <<<"$dump")"
    eq "  through the real public filter, the REASON lines stay" "$(grep -c '^\[miconnect-blueprints\] REASON .*oauthsource keys=name,password,slug' <<<"$public")" 1
    leaked=0
    for v in "pa'ss-word" "abc def ghi" "def ghi" "hunter2-token" "callback.example" "Object-Named-Zed" "slug-value-77" "key-data-material" "p@ss=w0rd"; do
      grep -qF -- "$v" <<<"$public" && { leaked=$((leaked + 1)); echo "    leaked: $v"; }
    done
    eq "  no adversarial value survives the filter" "$leaked" 0
    eq "  the indented DETAIL lines are withheld and counted" "$(grep -c 'DETAIL' <<<"$public")/$(grep -c 'other line(s) withheld' <<<"$public")" 0/1
  else
    fail "the failure reason helpers"
  fi
else
  if [ -n "${CI:-}${GITHUB_ACTIONS:-}" ]; then
    fail "no usable python in CI: the failure-report test cannot run"
  else
    echo "  (no python here: the failure-report test is skipped locally, it fails in CI)"
  fi
fi

echo "the blueprint drift verdict reads the dry run's change count:"
eq "0 changes: clean" "$(printf '[miconnect-blueprints] applied 50-providers.yaml\n[miconnect-blueprints] 0 change(s)\n' | ak_blueprint_drift_verdict)" clean
eq "2 changes: drift" "$(printf '[miconnect-blueprints] CHANGED x\n[miconnect-blueprints] 2 change(s)\n' | ak_blueprint_drift_verdict)" drift:2
eq "no count: unknown, never clean" "$(printf '[miconnect-blueprints] ERROR boom\n' | ak_blueprint_drift_verdict)" unknown

echo "the image drift report compares the released pins with what runs:"
cat >"$tmp/c.yml" <<'EOF'
services:
  postgres:
    image: postgres:18-alpine@sha256:aa
  garage:
    image: "dxflrs/garage:v2.5.0"
  core-service:
    image: ${REGISTRY:-ghcr.io}/${IMAGE_PREFIX:-emse-students/canari}/core-service:${TAG:-latest}
  server:
    image: ${AUTHENTIK_IMAGE:-ghcr.io/goauthentik/server}:${AUTHENTIK_TAG:-2026.8.5}
volumes:
  data:
    image: not-a-service
EOF
eq "third-party pins only, defaults resolved, the repository's own images left out" \
  "$(drift_pins "$tmp/c.yml" | tr '\n' '|')" "postgres postgres:18-alpine@sha256:aa|garage dxflrs/garage:v2.5.0|server ghcr.io/goauthentik/server:2026.8.5|"
drift_pins "$tmp/c.yml" >"$tmp/pins"
printf 'postgres postgres:18-alpine@sha256:aa\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\ncore-service x\n' >"$tmp/run-ok"
if drift_compare "$tmp/pins" "$tmp/run-ok" >/dev/null; then pass "everything on its pin: no drift"; else fail "a matching estate is reported"; fi
printf 'postgres postgres:16-alpine\ngarage dxflrs/garage:v2.5.0\n' >"$tmp/run-bad"
out="$(drift_compare "$tmp/pins" "$tmp/run-bad")"
st=$?
eq "a drift and an absence fail the report" "$st" 1
eq "the drift names running and pinned" "$(grep -c '^DRIFT postgres running=postgres:16-alpine pinned=postgres:18-alpine@sha256:aa$' <<<"$out")" 1
eq "a pinned service not running is ABSENT" "$(grep -c '^ABSENT server' <<<"$out")" 1

echo "a known drift, with a date, is a warning until that date and red after it:"
printf '# comment\nstack postgres docker.io/library/postgres:16-alpine 2026-12-31 backlog/x.md\n' >"$tmp/known"
# The running reference as the host's `.Config.Image` reports it (run 44672863082, 2026-11-20).
printf 'postgres docker.io/library/postgres:16-alpine\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\n' >"$tmp/run-known"
out="$(drift_compare "$tmp/pins" "$tmp/run-known" stack "$tmp/known" 2026-12-31)"
eq "  on its last day: passes" "$?" 0
eq "  printed KNOWN with its date and its reason" "$(grep -c '^KNOWN postgres running=docker.io/library/postgres:16-alpine pinned=postgres:18-alpine@sha256:aa until 2026-12-31 (backlog/x.md)$' <<<"$out")" 1
# Docker Hub's two spellings of one image: the row and the host may each use either.
for row_ref in postgres:16-alpine library/postgres:16-alpine docker.io/postgres:16-alpine docker.io/library/postgres:16-alpine; do
  for run_ref in postgres:16-alpine docker.io/library/postgres:16-alpine; do
    printf 'stack postgres %s 2026-12-31 backlog/x.md\n' "$row_ref" >"$tmp/known-spelling"
    printf 'postgres %s\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\n' "$run_ref" >"$tmp/run-spelling"
    drift_compare "$tmp/pins" "$tmp/run-spelling" stack "$tmp/known-spelling" 2026-12-01 >/dev/null
    eq "  the row says $row_ref, the host runs $run_ref: one image, KNOWN" "$?" 0
  done
done
printf 'stack postgres postgres:16-alpine 2026-12-31 backlog/x.md\n' >"$tmp/known-spelling"
printf 'postgres docker.io/library/postgres:16\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\n' >"$tmp/run-spelling"
drift_compare "$tmp/pins" "$tmp/run-spelling" stack "$tmp/known-spelling" 2026-12-01 >/dev/null
eq "  the normalising folds the registry only, never the tag: another tag is red" "$?" 1
printf 'stack postgres postgres:16-alpine 2026-12-31 backlog/x.md\n' >"$tmp/known-spelling"
printf 'postgres ghcr.io/library/postgres:16-alpine\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\n' >"$tmp/run-spelling"
drift_compare "$tmp/pins" "$tmp/run-spelling" stack "$tmp/known-spelling" 2026-12-01 >/dev/null
eq "  another registry is never folded into Docker Hub: red" "$?" 1
out="$(drift_compare "$tmp/pins" "$tmp/run-known" stack "$tmp/known" 2027-01-01)"
eq "  the day after: red" "$?" 1
eq "  saying the exemption expired" "$(grep -c '^DRIFT postgres .*has expired' <<<"$out")" 1
drift_compare "$tmp/pins" "$tmp/run-known" other-stack "$tmp/known" 2026-12-01 >/dev/null
eq "  another project's same drift: red" "$?" 1
printf 'postgres postgres:15-alpine\ngarage dxflrs/garage:v2.5.0\nserver ghcr.io/goauthentik/server:2026.8.5\n' >"$tmp/run-other"
drift_compare "$tmp/pins" "$tmp/run-other" stack "$tmp/known" 2026-12-01 >/dev/null
eq "  another running image of the same service: red" "$?" 1

echo "a pinned service deliberately not running yet, with a date, is a warning until that date:"
printf 'stack server absent 2026-12-31 backlog/gate.md
' >"$tmp/known-absent"
printf 'postgres postgres:18-alpine@sha256:aa
garage dxflrs/garage:v2.5.0
' >"$tmp/run-absent"
out="$(drift_compare "$tmp/pins" "$tmp/run-absent" stack "$tmp/known-absent" 2026-12-31)"
eq "  on its last day: passes" "$?" 0
eq "  printed KNOWN absent with its date and its reason" "$(grep -c '^KNOWN server absent pinned=ghcr.io/goauthentik/server:2026.8.5 until 2026-12-31 (backlog/gate.md)$' <<<"$out")" 1
out="$(drift_compare "$tmp/pins" "$tmp/run-absent" stack "$tmp/known-absent" 2027-01-01)"
eq "  the day after: red" "$?" 1
eq "  saying the exemption expired" "$(grep -c '^ABSENT server .*has expired' <<<"$out")" 1
drift_compare "$tmp/pins" "$tmp/run-absent" other-stack "$tmp/known-absent" 2026-12-01 >/dev/null
eq "  another project's same absence: red" "$?" 1
printf 'postgres postgres:18-alpine@sha256:aa
garage dxflrs/garage:v2.5.0
server ghcr.io/goauthentik/server:2026.8.4
' >"$tmp/run-absent-wrong"
drift_compare "$tmp/pins" "$tmp/run-absent-wrong" stack "$tmp/known-absent" 2026-12-01 >/dev/null
eq "  once the service runs, it is compared again: a wrong image is red" "$?" 1
printf 'postgres postgres:18-alpine@sha256:aa
garage dxflrs/garage:v2.5.0
server ghcr.io/goauthentik/server:2026.8.5
' >"$tmp/run-absent-ok"
drift_compare "$tmp/pins" "$tmp/run-absent-ok" stack "$tmp/known-absent" 2026-12-01 >/dev/null
eq "  once it runs its pin: ok" "$?" 0
eq "  the repository's own exemption file names a date on every row" \
  "$(grep -vE '^[[:space:]]*(#|$)' infrastructure/deploy/image-drift-known.txt | awk '$4 !~ /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/ || NF < 5' | wc -l | tr -d ' ')" 0

# =================================================================================================
echo "the deploy, against a fake stack:"
# THE FAKES ARE PROGRAMS ON PATH, not exported functions: the deploy runs compose under `env -i`,
# which drops every exported function - and every exported variable, which is the point. So the
# stack's state directory is written INTO the fake, and the fake records what compose was handed.
S="$tmp/stack"
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'EOF'
#!/usr/bin/env bash
S=__STATE__
echo "$*" >>"$S/calls"
envtag="$(sed -n 's/^AUTHENTIK_TAG=//p' "$S/dir/.env" | tail -n 1)"
# compose lets its caller's AUTHENTIK_TAG override the .env line, as the real one does.
tag="${AUTHENTIK_TAG:-$envtag}"
# the .env's variables as a container created now would get them, none when compose does not hand
# the .env to the containers (`env-ignored`)
envfile_lines() { [ -f "$S/env-ignored" ] || sed -n 's/^\(export \)\{0,1\}\([A-Za-z_][A-Za-z0-9_]*\)=/\2=/p' "$S/dir/.env"; }
if [ "${1:-}" = compose ]; then env | grep -E '^(PG_|POSTGRES_)' | cut -d= -f1 >>"$S/leak"; fi
# the gate's image as the HOST's compose file names it, when the test wrote one, else `pin-gate`
host_gate() {
  local v=""
  if [ -f "$S/dir/compose.yml" ]; then v="$(sed -n '/^  gate:$/,/image:/s/^    image: //p' "$S/dir/compose.yml")"; fi
  if [ -n "$v" ]; then echo "$v"; else cat "$S/pin-gate"; fi
}
# the test's own "send a signal to the deploy while this call runs"
if [ -f "$S/signal-on" ] && grep -qF -- "$(cat "$S/signal-on")" <<<"$*"; then rm -f "$S/signal-on"; kill -TERM "$PPID"; fi
# the test's own "hold this call while I signal the deploy from outside" (a call inside a command
# substitution, whose parent is the subshell and not the deploy)
if [ -f "$S/pause-on" ] && grep -qF -- "$(cat "$S/pause-on")" <<<"$*"; then rm -f "$S/pause-on"; touch "$S/paused"; sleep 2; fi
case "$*" in
  "ps -q --filter label=com.docker.compose.project=miconnect --filter label=com.docker.compose.service=server") [ -s "$S/server" ] && [ ! -f "$S/stopped" ] && echo server-id ;;
  "ps -q --filter label=com.docker.compose.project=miconnect --filter label=com.docker.compose.service=worker") [ -s "$S/worker" ] && [ ! -f "$S/stopped" ] && echo worker-id ;;
  "ps -q --filter label=com.docker.compose.project=miconnect --filter label=com.docker.compose.service=postgresql") echo pg-id ;;
  "ps -q --filter label=com.docker.compose.project=miconnect --filter label=com.docker.compose.service=gate") [ -s "$S/gate" ] && [ ! -f "$S/gate-down" ] && echo gate-id ;;
  "start gate-id") echo "start gate-id" >>"$S/starts"; [ -f "$S/start-fails" ] && exit 1; rm -f "$S/gate-down" ;;
  # a second stack, production's, for the rehearsal: `prod` holds the image its server runs
  "ps -q --filter label=com.docker.compose.project=miconnect-prod --filter label=com.docker.compose.service=server") [ -s "$S/prod" ] && echo prod-id ;;
  *"{{.Config.Image}}"*) id="${*: -1}"; cat "$S/${id%-id}" ;;
  # each container's environment: a secret beside the cache lines, which must never be printed
  *"{{range .Config.Env}}"*) id="${*: -1}"; echo "AUTHENTIK_SECRET_KEY=private-secret"; cat "$S/cenv-${id%-id}" 2>/dev/null ;;
  # THE ENVIRONMENT, as JSON: the container's (PATH from its image, the fixed secret its compose block
  # gives it, its .env lines as they were when it was created), its image's, and compose's rendering
  # of the files as they are now
  *"inspect -f {{.Image}} "*) echo "sha256:image-${*: -1}" ;;
  "image inspect -f {{json .Config.Env}} "*) echo '["PATH=/bin"]' ;;
  "inspect -f {{json .Config.Env}} "*)
    id="${*: -1}"
    { echo "PATH=/bin"; echo "AUTHENTIK_SECRET_KEY=private-secret"; cat "$S/cenv-${id%-id}" 2>/dev/null; } | jq -R -s -c 'split("\n") | map(select(length > 0))'
    ;;
  *"compose"*"config --format json"*)
    envfile_lines | jq -R -s -c '(split("\n") | map(select(length > 0) | index("=") as $n | {key: .[:$n], value: .[$n + 1:]}) | from_entries) as $env
      | {services: {server: {environment: ({AUTHENTIK_SECRET_KEY: "private-secret"} + $env)}, worker: {environment: ({AUTHENTIK_SECRET_KEY: "private-secret"} + $env)}, gate: {image: $gate}, postgresql: {image: $pg}}}' --arg gate "$(host_gate)" --arg pg "$(cat "$S/pin-pg")"
    ;;
  *working_dir*) if [ -f "$S/labelfail" ]; then echo "Error: template: $S/dir" >&2; exit 1; fi; echo "$S/dir" ;;
  *config_files*) echo "$S/dir/compose.yml" ;;
  *State.Status*) echo running ;;
  *State.Health*)
    if [ "${*: -1}" = server-id ] && [ -s "$S/slow" ] && [ "$(cat "$S/slow")" -gt 0 ]; then
      n="$(cat "$S/slow")"; echo $((n - 1)) >"$S/slow"
      echo $(($(cat "$S/migrations") + 1)) >"$S/migrations"
      if [ "$n" = 3 ]; then echo starting; else echo unhealthy; fi
    elif grep -qx "$(sed 's#.*/[^/:]*:##' "$S/server")" "$S/broken"; then echo unhealthy
    else echo healthy; fi
    ;;
  *RestartCount*)
    # Docker's count is cumulative: `restarts-<id>` is the count the container already had; with
    # `crashloop` it grows on every read, as a crash-looping container's does.
    id="${*: -1}"
    # `restart-unreadable-once`: the first read fails (the baseline the run takes at its start)
    if [ -f "$S/restart-unreadable-once" ]; then rm -f "$S/restart-unreadable-once"; echo "Error: no such object" >&2; exit 1; fi
    if [ -f "$S/restarts-$id" ]; then
      n="$(cat "$S/restarts-$id")"
      if [ -f "$S/crashloop" ]; then echo $((n + 1)) >"$S/restarts-$id"; fi
      echo "$n"
    else echo 0; fi
    ;;
  "port server-id 9000/tcp") echo 127.0.0.1:9000 ;;
  # THE PULL MEETS A STALE ghcr.io LOGIN with `stale-login`, as the runner's own docker config would
  # after an estate deploy: only a private DOCKER_CONFIG with no credential in it gets through.
  pull*)
    if [ -f "$S/stale-login" ] && { [ -z "${DOCKER_CONFIG:-}" ] || [ -s "$DOCKER_CONFIG/config.json" ]; }; then
      echo 'Error response from daemon: Head "https://ghcr.io/v2/goauthentik/server/manifests/x": denied: denied' >&2; exit 1
    fi
    echo "${DOCKER_CONFIG:-}" >"$S/pull-config"
    ;;
  "image inspect -f {{.Size}} "*) cat "$S/imagesize" 2>/dev/null || echo 1000 ;;
  "image inspect "*) [ -f "$S/pin-present" ] ;;
  *"compose"*"config --images"*)
    if [ -f "$S/configfail" ]; then echo "open $S/dir/compose.yml: no such file or directory" >&2; exit 1; fi
    echo "ghcr.io/goauthentik/server:$tag"; echo postgres:18
    ;;
  *"compose"*"--dry-run up"*)
    svc="${*: -1}"
    # compose recreates what its files no longer describe: a staged change of the compose file
    # (`confdrift`), or an environment the container does not run - the .env's lines as they are now,
    # or, with an environment OVERRIDE (`!override`, the file after a second -f), exactly what that
    # override gives it. Without the .env handed to the containers (`env-ignored`), none of it counts.
    ov=""; prev=""
    for a in "$@"; do if [ "$prev" = -f ] && [ -f "$a" ] && grep -q '!override' "$a"; then ov="$a"; fi; prev="$a"; done
    if [ -n "$ov" ]; then
      cp "$ov" "$S/override-seen"
      want="$(sed -n 's/^      \([A-Za-z0-9_]*\): "\(.*\)"$/\1=\2/p' "$ov" | grep -v '^AUTHENTIK_SECRET_KEY=' | sort)"
    else want="$(envfile_lines | sort)"; fi
    if [ -f "$S/confdrift" ] || { [ ! -f "$S/env-ignored" ] && [ "$want" != "$(sort "$S/cenv-$svc" 2>/dev/null)" ]; }; then
      echo " DRY-RUN MODE -  Container miconnect-$svc-1  Recreate"
    else echo " DRY-RUN MODE -  Container miconnect-$svc-1  Running"; fi
    ;;
  *"compose"*"up -d --no-deps server worker"*)
    # compose's own words name the stack's files by their host path
    if [ -f "$S/upfail-once" ]; then rm -f "$S/upfail-once"; echo "error while interpolating $S/dir/compose.yml" >&2; exit 1; fi
    rm -f "$S/stopped"
    old="$(sed 's#.*/[^/:]*:##' "$S/server")"
    echo "ghcr.io/goauthentik/server:$tag" >"$S/server"
    echo "ghcr.io/goauthentik/server:$tag" >"$S/worker"
    # the recreated containers run with the .env's cache lines, unless the host's compose does not
    # hand them the .env (`env-ignored`)
    # `sick-after-up-once`: the first recreate starts containers that never get healthy, the next is fine
    if [ -f "$S/sick-after-up-once" ]; then
      rm -f "$S/sick-after-up-once"; echo "$tag" >"$S/broken"; touch "$S/heal-next-up"
    elif [ -f "$S/heal-next-up" ]; then rm -f "$S/heal-next-up"; : >"$S/broken"; fi
    for c in server worker; do
      if [ -f "$S/env-ignored" ]; then : >"$S/cenv-$c"; else envfile_lines >"$S/cenv-$c"; fi
    done
    if [ -f "$S/migrate" ] && [ "$old" != "$tag" ] && [ "$tag" != 2026.8.0 ]; then echo 777 >"$S/migrations"; fi
    # authentik's system migrations: a new version adds its row before any Django migration runs
    if [ -f "$S/sysmigrate" ] && [ "$old" != "$tag" ] && [ "$tag" != 2026.8.0 ]; then echo $(($(cat "$S/vh") + 1)) >"$S/vh"; fi
    ;;
  *"compose"*"up -d --no-deps --pull never gate"*)
    [ -f "$S/gate-up-fail" ] && { touch "$S/gate-down"; echo "error creating $S/dir/compose.yml" >&2; exit 1; }
    # compose takes the LAST -f that names the image: the deploy's override, else the host's files.
    img="$(host_gate)"; prev=""
    for a in "$@"; do
      if [ "$prev" = -f ]; then o="$(sed -n 's/^    image: \(nginx:.*\)$/\1/p' "$a" 2>/dev/null)"; [ -z "$o" ] || img="$o"; fi
      prev="$a"
    done
    printf '%s\n' "$img" >"$S/gate"
    ;;
  *"compose"*"stop server worker"*)
    [ -f "$S/stopfail" ] && { echo "cannot stop" >&2; exit 1; }
    echo stopped >>"$S/events"; touch "$S/stopped"
    # from here on, the rollback cannot write a temporary copy of the .env (the fake mktemp)
    if [ -f "$S/envwritefail" ]; then touch "$S/mktemp-fails"; fi
    ;;
  *"exec pg-id"*authentik_version_history*)
    if [ -f "$S/unreadable-after-stop" ] && [ -f "$S/events" ]; then exit 1; fi
    echo "$(cat "$S/migrations"):$(cat "$S/vh")"
    ;;
  *"exec pg-id"*"django_migrations"*)
    if [ -f "$S/unreadable-after-stop" ] && [ -f "$S/events" ]; then exit 1; fi
    cat "$S/migrations"
    ;;
  # A SQL FILE RUN BY deploy-stack.sh (run_sql_file), told apart by what it reads, not by an argument:
  # base-url-probe.sql (2026.8's tenant row) answers `base-url` (`<setting>:<md5>:<outpost>:<md5>`, or
  # `unreadable` to fail the read; by default neither holds one, the test stack's state read on
  # 2026-12-05); base-url-setting.sql (2026.11's system settings) answers `base-url-setting`
  # (`<state>:<md5>`, by default the default secret's), or fails with `setting-unreadable`.
  *"exec -i pg-id sh -c psql"*"ON_ERROR_STOP=1"*)
    sql="$(cat)"
    case "$sql" in
      *authentik_tenants_tenant*)
        echo probed >>"$S/base-url-probes"
        case "$(cat "$S/base-url" 2>/dev/null)" in unreadable) echo "ERROR: relation does not exist" >&2; exit 2 ;; "") echo "empty::empty:" ;; *) cat "$S/base-url" ;; esac
        ;;
      *authentik_admin_systemsettings*)
        echo setting >>"$S/base-url-setting-reads"
        if [ -f "$S/setting-unreadable" ]; then echo "ERROR: relation does not exist" >&2; exit 2; fi
        if [ -f "$S/base-url-setting" ]; then cat "$S/base-url-setting"; else echo "valid:$(printf '%s' https://id.example.test | md5sum | cut -c1-32)"; fi
        ;;
      *) echo "unexpected SQL on stdin" >&2; exit 1 ;;
    esac
    ;;
  *"exec pg-id"*pg_database_size*) if [ -f "$S/hugedb" ]; then echo 1000000000000000; else echo 1000; fi ;;
  *"exec pg-id"*pg_dump*) echo DUMPDATA ;;
  *"exec -i pg-id pg_restore --list"*) cat >/dev/null; printf ';\n1; TABLE a\n2; TABLE b\n' ;;
  *"exec -i pg-id pg_restore -f /dev/null"*)
    cat >/dev/null
    if [ -f "$S/baddump" ]; then echo "pg_restore: error: COPY failed near row (secret-row)" >&2; exit 1; fi
    ;;
  *"exec -i pg-id"*dropdb*)
    if [ -f "$S/restorefail" ]; then cat >/dev/null; echo "ERROR: duplicate key (secret-row)" >&2; exit 1; fi
    cat >"$S/restored"; echo 774 >"$S/migrations"; echo 12 >"$S/vh"
    ;;
  *) echo "unexpected docker $*" >&2; exit 1 ;;
esac
EOF
sed -i "s|__STATE__|'$S'|" "$tmp/bin/docker"
# curl, a command the deploy runs directly (not in a subshell): `signal-on` = `curl` signals the
# deploy while it runs, which is how a test interrupts the after-checks.
cat >"$tmp/bin/curl" <<EOF
#!/usr/bin/env bash
echo "\$*" >>'$S/curl-calls'
if [ "\$(cat '$S/signal-on' 2>/dev/null)" = curl ]; then rm -f '$S/signal-on'; kill -TERM "\$PPID"; fi
# \`probe-fails\` = how many of the next probes fail (a server still warming its workers)
if [ -s '$S/probe-fails' ] && [ "\$(cat '$S/probe-fails')" -gt 0 ]; then echo \$((\$(cat '$S/probe-fails') - 1)) >'$S/probe-fails'; echo "curl: (7) Failed to connect" >&2; exit 7; fi
case "\$*" in *openid-configuration*) echo '{"issuer":"i","authorization_endpoint":"a"}' ;; esac
EOF
# mktemp fails for the .env's temporary copy once the fake stack says so, and says where (as the
# real one does), so the test also proves that path stays out of the public log.
cat >"$tmp/bin/mktemp" <<EOF
#!/usr/bin/env bash
case "\$*" in *env-next.*) [ -f '$S/mktemp-fails' ] && { echo "mktemp: failed to create file via template '\$1'" >&2; exit 1; } ;; esac
exec '$(command -v mktemp)' "\$@"
EOF
# cp and df fail on demand, saying where, as the real ones do - their host path must stay private.
for tool in cp df; do
  cat >"$tmp/bin/$tool" <<EOF
#!/usr/bin/env bash
[ -f '$S/$tool-fails' ] && { echo "$tool: cannot access '\${*: -1}': Permission denied" >&2; exit 1; }
exec '$(command -v "$tool")' "\$@"
EOF
done
# df plays the ROOT filesystem from `rootdf` (the shared host's disk, never this machine's), and
# `df-dir-fails` fails it for the dump directory alone.
cat >"$tmp/bin/df" <<EOF
#!/usr/bin/env bash
[ -f '$S/df-fails' ] && { echo "df: cannot access '\${*: -1}': Permission denied" >&2; exit 1; }
if [ "\${*: -1}" = / ]; then printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'; cat '$S/rootdf'; exit 0; fi
[ -f '$S/df-dir-fails' ] && { echo "df: cannot access '\${*: -1}': Permission denied" >&2; exit 1; }
exec '$(command -v df)' "\$@"
EOF
chmod +x "$tmp/bin/docker" "$tmp/bin/curl" "$tmp/bin/mktemp" "$tmp/bin/cp" "$tmp/bin/df"

fake_reset() {
  rm -rf "$S"
  mkdir -p "$S/dir"
  printf 'PG_PASS=s3cret\nAUTHENTIK_TAG=%s\n' "$2" >"$S/dir/.env"
  # server and worker run what the .env says: they were created from it
  cp "$S/dir/.env" "$S/cenv-server"
  cp "$S/dir/.env" "$S/cenv-worker"
  echo "$1" >"$S/server"
  echo "$1" >"$S/worker"
  echo nginx:1.31.11-alpine >"$S/gate"
  echo nginx:1.31.11-alpine >"$S/pin-gate"
  echo postgres:18 >"$S/pg"
  echo postgres:18 >"$S/pin-pg"
  echo 774 >"$S/migrations"
  echo 12 >"$S/vh"
  : >"$S/calls"
  : >"$S/curl-calls"
  : >"$S/broken"
  : >"$S/leak"
  echo '/dev/root 1000000 500000 500000 50% /' >"$S/rootdf"
  rm -rf "$tmp/dumps" "$tmp/tmpdir"
  mkdir -p "$tmp/tmpdir"
  rm -f "$tmp/gh-output"
}

# run_deploy [mode] - the real script, the fakes first on PATH, an ambient PG_*/POSTGRES_* that must
# never reach compose. `timeout` bounds a test whose fake would otherwise wait for ever. `newer`
# (keep|refuse) is passed when set; `compose_file` replaces the repository's compose file; the step
# output lands in $tmp/gh-output, as under GitHub Actions.
# run_deploy [mode] - the deploy, its output in $tmp/out. With `as_process=1` the call EXECs into
# `timeout`, so a `run_deploy &` leaves `$!` naming the deploy's own parent (timeout forwards a TERM to
# it) rather than a subshell that would die of the signal itself.
# The repository's compose file, reduced to the authentik pin: every other service is the fake host's.
printf 'services:\n  server:\n    image: %s\n  worker:\n    image: %s\n' "$(ak_pin_image infrastructure/authentik/compose.yml)" "$(ak_pin_image infrastructure/authentik/compose.yml)" >"$tmp/pins.yml"
run_deploy() {
  local extra=() run=()
  if [ -n "${as_process:-}" ]; then run=(exec); fi
  if [ -n "${newer:-}" ]; then extra=(--newer "$newer"); fi
  if [ -n "${production:-}" ]; then extra+=(--production "$production"); fi
  PATH="$tmp/bin:$PATH" PG_PASS=ambient POSTGRES_PASSWORD=ambient GITHUB_OUTPUT="$tmp/gh-output" TMPDIR="$tmp/tmpdir" \
    AK_POLL_SECONDS=0 AK_HEALTH_DEADLINE_SECONDS="${deadline:-0}" AK_DUMP_DIR="$tmp/dumps" AK_NOW="${now:-}" \
    AK_BASE_URL="${base_url_secret-https://id.example.test/}" \
    "${run[@]}" timeout 120 bash infrastructure/authentik/deploy-stack.sh "${1:-deploy}" --project miconnect \
    --compose "${compose_file:-$tmp/pins.yml}" "${extra[@]}" >"$tmp/out" 2>&1
}
overrides_left() { find "$tmp/dumps" -name '*-env-override.*' 2>/dev/null | wc -l | tr -d ' '; }
# outcome - the step output the run wrote, empty when none.
outcome() { sed -n 's/^outcome=//p' "$tmp/gh-output" 2>/dev/null | tr '\n' ' ' | sed 's/ $//'; }
# changed - how many calls changed or dumped anything (reads of the migration count do not count).
# The scratch directory's own name is stripped first: mktemp names it at random, compose is handed
# files under it, and a name holding "up" or "stop" would read as a recreate or a stop. The patterns
# are also anchored to the subcommand token, so the check does not depend on the path at all.
changed() { grep -vF -- '--dry-run' "$S/calls" | sed "s|$tmp||g" | grep -cE '^pull( |$)|^compose( .*)? (up|stop)( |$)|pg_dump|dropdb'; }

pin="$(ak_pin_image infrastructure/authentik/compose.yml)"
pin_tag="$(ak_tag_of "$pin")"

fake_reset "$pin" "$pin_tag"
run_deploy; st=$?
eq "on the pin with .env agreeing: exit 0" "$st" 0
eq "  and nothing is pulled, dumped or recreated" "$(changed)" 0
eq "  but the checks still ran" "$(grep -c 'checks passed' "$tmp/out")" 1

fake_reset "$pin" "$pin_tag"; echo "$pin_tag" >"$S/broken"
run_deploy; st=$?
eq "on the pin but unhealthy: exit 1, not a silent success" "$st" 1

# THE FIRST DEPLOY OF A DIGEST PIN: the stack runs the same version by tag alone.
bare="${pin%@*}"
fake_reset "$bare" "$(ak_tag_of "$bare")"
run_deploy; st=$?
eq "the pinned version running by tag alone: upgraded onto the digest, exit 0" "$st" 0
eq "  the .env line carries version and digest" "$(ak_env_tag <"$S/dir/.env")" "$pin_tag"
eq "  server runs the pinned reference" "$(cat "$S/server")" "$pin"

fake_reset "$pin" 2026.1.0
run_deploy; st=$?
eq "on the pin with a stale .env line: exit 0" "$st" 0
eq "  the line now names the pin" "$(ak_env_tag <"$S/dir/.env")" "$pin_tag"
eq "  the secrets beside it are untouched" "$(grep -c '^PG_PASS=s3cret$' "$S/dir/.env")" 1
eq "  and nothing restarted" "$(sed "s|$tmp||g" "$S/calls" | grep -cE '^compose( .*)? up( |$)')" 0
eq "  the .env was backed up first, byte for byte" "$(find "$tmp/dumps/miconnect" -name '*.env' -exec grep -c '^AUTHENTIK_TAG=2026.1.0$' {} + 2>/dev/null)" 1
eq "  and the checks ran" "$(grep -c 'checks passed' "$tmp/out")" 1

fake_reset "$pin" 2026.1.0; echo "$pin_tag" >"$S/broken"
run_deploy; st=$?
eq "a stale line on a stack that fails its checks: exit 1" "$st" 1

fake_reset "$O" 2026.8.0
chmod 0400 "$S/dir/.env"
if [ -w "$S/dir/.env" ]; then
  pass "(skipped: this account can write a 0400 file, so the refused-.env case cannot be played here)"
else
  run_deploy; st=$?
  eq "a .env the runner cannot write: refused, exit 1" "$st" 1
  eq "  naming the one-off command" "$(grep -c 'chmod 0660' "$tmp/out")" 1
  eq "  and nothing touched" "$(changed)" 0
  run_deploy access; st=$?
  eq "  the drift job's read-only probe says so too, exit 1" "$st" 1
fi
chmod 0600 "$S/dir/.env"
run_deploy access; st=$?
eq "a .env the runner reads and writes: the probe passes" "$st" 0

# THE BASE URL (review of #4228, 2026-12-05): the release writes AUTHENTIK_WEB__BASE_URL from the
# estate's secret, refuses without one, and refuses an upgrade to 2026.11 that would start with none.
# shellcheck disable=SC2016 # a literal $ is the shape refused
for secret in "" "   " "id.example.test" "ftp://id.example.test" "https://" 'https://id.example.test/$x'; do
  for m in preflight deploy; do
    fake_reset "$O" 2026.8.0; touch "$S/migrate"
    base_url_secret="$secret" run_deploy "$m"; st=$?
    eq "the secret '$secret' in $m: refused, exit 1" "$st" 1
    eq "  saying AK_BASE_URL is the problem" "$(grep -c 'AK_BASE_URL is' "$tmp/out")" 1
    eq "  before anything is pulled, dumped or recreated" "$(changed)" 0
  done
done
for answer in unreadable garbage "invalid:0123:empty:" "invalid:0123:valid:4567"; do
  for m in preflight deploy; do
    fake_reset "$O" 2026.8.0; touch "$S/migrate"; echo "$answer" >"$S/base-url"
    run_deploy "$m"; st=$?
    eq "an upgrade to $pin_tag with the probe answering '$answer', in $m: refused, exit 1" "$st" 1
    eq "  naming the base URL" "$(grep -ci 'base URL' "$tmp/out")" 1
    eq "  before anything is pulled, dumped or recreated" "$(changed)" 0
  done
done
fake_reset "$O" 2026.8.0; echo "empty::invalid:4567" >"$S/base-url"
run_deploy preflight; st=$?
eq "an invalid outpost host with the secret rendered: passes, exit 0 (2026.11 takes the variable and never reads the outpost)" "$st" 0
rendered_md5="$(printf '%s' https://id.example.test | md5sum | cut -c1-32)"
fake_reset "$O" 2026.8.0; touch "$S/migrate"
base_url_secret="https://planted-7f3a.example.test/" run_deploy; st=$?
eq "neither a setting nor an outpost, the secret rendered (the env source): the upgrade passes, exit 0" "$st" 0
eq "  the .env carries it, normalized, once" "$(grep -cx 'AUTHENTIK_WEB__BASE_URL=https://planted-7f3a.example.test' "$S/dir/.env")" 1
eq "  and the containers were recreated with it" "$(grep -cx 'AUTHENTIK_WEB__BASE_URL=https://planted-7f3a.example.test' "$S/cenv-server")" 1
eq "  the value is never printed" "$(grep -c 'planted-7f3a' "$tmp/out")" 0
eq "  the database was probed once" "$(grep -c . "$S/base-url-probes")" 1
eq "  and no note: nothing differs from it" "$(grep -c 'not the base URL rendered' "$tmp/out")" 0
fake_reset "$O" 2026.8.0; echo "empty::valid:0123456789abcdef0123456789abcdef" >"$S/base-url"
run_deploy preflight; st=$?
eq "the outpost names another URL (production on 2026-12-05): the preflight passes, exit 0" "$st" 0
eq "  with a warning naming the outpost" "$(grep -c "::warning.*embedded outpost's authentik_host is not the base URL rendered" "$tmp/out")" 1
fake_reset "$O" 2026.8.0; echo "empty::valid:$rendered_md5" >"$S/base-url"
run_deploy preflight; st=$?
eq "the outpost names the rendered URL: passes, exit 0, and no warning" "$st/$(grep -c 'not the base URL rendered' "$tmp/out")" 0/0
fake_reset "$O" 2026.8.0; echo "valid:0123456789abcdef0123456789abcdef:empty:" >"$S/base-url"
run_deploy preflight; st=$?
eq "a Base URL setting already set, another one: passes, exit 0, with a warning that it is kept" "$st/$(grep -c 'system setting is not the base URL rendered' "$tmp/out")" 0/1
fake_reset "$pin" "$pin_tag"
run_deploy; st=$?
eq "a stack already on the pin: the database is not probed (the tenant table is gone after 2026.11)" "$st/$(sed -n p "$S/base-url-probes" 2>/dev/null | grep -c .)" 0/0
fake_reset "$pin" "$pin_tag"
run_deploy preflight; st=$?
eq "its preflight reads the Base URL setting, which matches the secret: exit 0, no warning" "$st/$(sed -n p "$S/base-url-setting-reads" 2>/dev/null | grep -c .)/$(grep -c 'system setting' "$tmp/out")" 0/1/0
fake_reset "$pin" "$pin_tag"; echo "valid:0123456789abcdef0123456789abcdef" >"$S/base-url-setting"
run_deploy preflight; st=$?
eq "a 2026.11 stack whose Base URL setting is not the secret: the preflight passes, never refused" "$st" 0
eq "  with a warning naming the blueprint or the admin, never the secret alone" "$(grep -c '::warning.*system setting is not the base URL rendered.*blueprint or the admin interface' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; touch "$S/setting-unreadable"
run_deploy preflight; st=$?
eq "a 2026.11 stack whose setting cannot be read: the preflight passes with a warning" "$st/$(grep -c '::warning.*could not be read' "$tmp/out")" 0/1
fake_reset "$O" 2026.8.0; touch "$S/migrate"; echo unreadable >"$S/base-url"
run_deploy; st=$?
eq "an unreadable probe names the private log of psql's messages, never their text" "$st/$(grep -c "psql's messages: <dumps>/" "$tmp/out")/$(grep -c 'relation does not exist' "$tmp/out")" 1/1/0

fake_reset "$O" 2026.8.0; touch "$S/migrate"
run_deploy; st=$?
eq "an upgrade that passes its checks: exit 0" "$st" 0
eq "  runs the pin" "$(cat "$S/server")" "$pin"
eq "  .env names it" "$(ak_env_tag <"$S/dir/.env")" "$pin_tag"
eq "  the database was dumped first" "$(find "$tmp/dumps/miconnect" -name '*-2026.8.0-to-*.dump' | wc -l | tr -d ' ')" 1
eq "  and the dump was read back in full, not only its table of contents" "$(grep -c 'pg_restore -f /dev/null' "$S/calls")" 1
eq "  postgres was not recreated (--no-deps server worker)" "$(grep -c 'up -d --no-deps server worker' "$S/calls")" 1
eq "  compose saw none of the runner's PG_*/POSTGRES_* variables" "$(grep -c . "$S/leak")" 0
first_dump="$(grep -n 'pg_dump' "$S/calls" | cut -d: -f1)"
first_up="$(grep -n -m 1 'up -d --no-deps server worker' "$S/calls" | cut -d: -f1)"
if [ "$first_dump" -lt "$first_up" ]; then pass "  the dump is taken before the restart"; else fail "  the restart came before the dump"; fi
eq "  the public log names no absolute dump path" "$(grep -cF "$tmp/dumps" "$tmp/out")" 0
eq "  nor the account it runs as" "$(grep -cwF "$(id -un)" "$tmp/out")" 0

fake_reset "$O" 2026.8.0; touch "$S/migrate"; echo 3 >"$S/slow"
deadline=900 run_deploy; st=$?
eq "a migration outlasting the healthcheck (unhealthy while the count rises): waited, exit 0" "$st" 0
eq "  not rolled back" "$(grep -c 'rolling back' "$tmp/out")" 0

fake_reset "$O" 2026.8.0; touch "$S/confdrift"
run_deploy; st=$?
eq "the host's files differ from what runs beyond the tag: refused, exit 1" "$st" 1
eq "  nothing pulled, dumped or recreated (the dry run comes before the pull)" "$(changed | tr -d ' ')" 0
eq "  saying why" "$(grep -c 'would still recreate it' "$tmp/out")" 1
eq "  and naming the exact hand command, on the tag it runs" "$(grep -cF "'AUTHENTIK_TAG=2026.8.0 docker compose up -d --no-deps server worker'" "$tmp/out")" 1
eq "  which carries no secret" "$(grep -c 's3cret' "$tmp/out")" 0

echo "preflight: the deploy's read-only half, run first by both release jobs and every morning:"
fake_reset "$O" 2026.8.0; touch "$S/confdrift"
run_deploy preflight; st=$?
eq "a stack whose files differ from what runs: refused early, exit 1" "$st" 1
eq "  with the same hand command" "$(grep -cF "'AUTHENTIK_TAG=2026.8.0 docker compose up -d --no-deps server worker'" "$tmp/out")" 1
eq "  nothing pulled, dumped, written or recreated" "$(changed)/$(ak_env_tag <"$S/dir/.env")" 0/2026.8.0
eq "  and NO file left: no dump directory, nothing in TMPDIR" "$(find "$tmp/dumps" "$tmp/tmpdir" -type f 2>/dev/null | wc -l | tr -d ' ')" 0
fake_reset "$O" 2026.8.0; touch "$S/configfail"
run_deploy preflight; st=$?
eq "a preflight whose compose cannot read the configuration: exit 1" "$st" 1
eq "  compose's messages are said not kept, never named by a path" "$(grep -c 'not kept - a preflight leaves no file' "$tmp/out")/$(grep -cF "$tmp/tmpdir" "$tmp/out")" 1/0
eq "  and no file left" "$(find "$tmp/dumps" "$tmp/tmpdir" -mindepth 1 2>/dev/null | wc -l | tr -d ' ')" 0
fake_reset "$O" 2026.8.0
run_deploy preflight; st=$?
eq "a clean stack due an upgrade: passes, exit 0" "$st" 0
eq "  and changes nothing - not even a pull" "$(changed)/$(ak_env_tag <"$S/dir/.env")" 0/2026.8.0
eq "  no step output" "$(outcome)" ""
eq "  and NO file left" "$(find "$tmp/dumps" "$tmp/tmpdir" -mindepth 1 2>/dev/null | wc -l | tr -d ' ')" 0
fake_reset "$O" 2026.8.0; echo "--dry-run up" >"$S/pause-on"
as_process=1 run_deploy preflight &
deploy_pid=$!
for _ in $(seq 1 200); do [ -f "$S/paused" ] && break; sleep 0.05; done
kill -TERM "$deploy_pid" 2>/dev/null
wait "$deploy_pid"; st=$?
eq "a preflight interrupted during compose's dry run: exit 1, nothing changed" "$st/$(grep -c 'interrupted (TERM) before any change' "$tmp/out")" 1/1
eq "  and its temporary file is gone too (the EXIT trap runs after the signal's)" "$(find "$tmp/dumps" "$tmp/tmpdir" -mindepth 1 2>/dev/null | wc -l | tr -d ' ')" 0
fake_reset "$pin" 2026.1.0
run_deploy preflight; st=$?
eq "a stack on the pin with a stale line: passes (nothing restarts), the line untouched" "$st/$(ak_env_tag <"$S/dir/.env")" 0/2026.1.0
fake_reset "$pin" "$pin_tag"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
newer=refuse run_deploy preflight; st=$?
eq "a newer test stack under --newer refuse: refused early, exit 1" "$st" 1
newer=keep run_deploy preflight; st=$?
eq "  under --newer keep (production): passes, exit 0" "$st" 0

echo "rehearsal: the test stack starts from the version production runs:"
fake_reset "$O" 2026.8.0; echo "$O" >"$S/prod"
production=miconnect-prod run_deploy rehearsal; st=$?
eq "both on production's version: exit 0" "$st" 0
fake_reset ghcr.io/goauthentik/server:2026.7.0 2026.7.0; echo "$O" >"$S/prod"
production=miconnect-prod run_deploy rehearsal; st=$?
eq "the test stack on another version than production: exit 1" "$st" 1
eq "  naming both tags" "$(grep -c 'test stack runs 2026.7.0 and production runs 2026.8.0' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; echo "$O" >"$S/prod"
production=miconnect-prod run_deploy rehearsal; st=$?
eq "the test stack already on the pin, production on an older one (between an alpha and its stable): a plain log line, no warning, exit 0" \
  "$st/$(grep -c '^\[miconnect-deploy:miconnect\] rehearsal: .*an earlier pre-release made the upgrade' "$tmp/out")/$(grep -c '^::warning' "$tmp/out")" 0/1/0
fake_reset "$pin" "$pin_tag"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/prod"
production=miconnect-prod run_deploy rehearsal; st=$?
eq "the test stack on the pin, production NEWER: still a warning, exit 0" "$st/$(grep -c '^::warning.*earlier pre-release' "$tmp/out")" 0/1
fake_reset "$O" 2026.8.0
production=miconnect-prod run_deploy rehearsal; st=$?
eq "production not running: exit 1, never a pass on a guess" "$st" 1

echo "the pull is anonymous, so a stale ghcr.io login on the runner does not stop it:"
fake_reset "$O" 2026.8.0; touch "$S/stale-login"
run_deploy; st=$?
eq "an upgrade with a stale login in the runner's docker config: exit 0" "$st/$(outcome)" 0/upgraded
eq "  pulled through a private DOCKER_CONFIG" "$([ -n "$(cat "$S/pull-config" 2>/dev/null)" ] && echo private || echo ambient)" private
eq "  which is removed after the pull" "$([ -e "$(cat "$S/pull-config")" ] && echo kept || echo removed)" removed

echo "the shared host's root disk stays under its 85 % ceiling:"
fake_reset "$O" 2026.8.0; echo '/dev/root 1000000 849000 151000 85% /' >"$S/rootdf"; echo 2000000 >"$S/imagesize"
run_deploy; st=$?
eq "an image that would take the root disk past 85 %: refused, exit 1" "$st" 1
eq "  saying so" "$(grep -c 'past its 85 % ceiling' "$tmp/out")" 1
eq "  nothing pulled or dumped" "$(changed)" 0
fake_reset "$O" 2026.8.0; echo '/dev/root 1000000 849000 151000 85% /' >"$S/rootdf"; echo 2000000 >"$S/imagesize"; touch "$S/pin-present"
run_deploy; st=$?
eq "  the same disk with the pin already present (nothing to download): exit 0" "$st" 0
eq "the ceiling: at 85 % passes, one byte more does not" \
  "$(ak_disk_ceiling_ok 850000 1000000 0 85 && echo y)/$(ak_disk_ceiling_ok 850000 1000000 1 85 || echo n)" y/n
eq "  an unreadable size is refused, never taken as 0" "$(ak_disk_ceiling_ok 1 1000000 '' 85 || echo n)" n

echo "a probe failure after a healthy verdict is a count, not one answer:"
fake_reset "$O" 2026.8.0; touch "$S/migrate"; echo 2 >"$S/probe-fails"
run_deploy; st=$?
eq "two probes missed, then answered: exit 0, not rolled back" "$st/$(grep -c 'rolling back' "$tmp/out")" 0/0
eq "  the database never restored" "$([ -f "$S/restored" ] && echo restored || echo kept)" kept
fake_reset "$O" 2026.8.0; touch "$S/migrate"; echo 5 >"$S/probe-fails"
run_deploy; st=$?
eq "five probes missed in a row: rolled back, exit 1" "$st" 1
eq "  saying how many" "$(grep -c 'failed 5 times in a row' "$tmp/out")" 1
eq "  and the five were the FIRST probe's (the front door, asked last, shifted no injected count)" \
  "$(grep -c 'GET /-/health/live/ failed 5 times in a row' "$tmp/out")/$(grep -c 'through the front door.* failed' "$tmp/out")" 1/0

echo "the front door (AUTHENTIK_PUBLISH) is probed after the endpoints, and in the preflight:"
fake_reset "$O" 2026.8.0
run_deploy health; st=$?
eq "health on a stack with no AUTHENTIK_PUBLISH line: exit 0" "$st" 0
eq "  the front door asked on compose's default, as an ordinary client" "$(grep -c -- '-A canari-miconnect-deploy http://127.0.0.1:9000/-/health/live/' "$S/curl-calls")" 1
eq "  and asked LAST, after the server's own endpoints" "$(tail -n 1 "$S/curl-calls" | grep -c 'canari-miconnect-deploy')" 1
fake_reset "$O" 2026.8.0; printf 'export AUTHENTIK_PUBLISH="127.0.0.1:9123" # the vhost\r\n' >>"$S/dir/.env"
# both containers were created from that .env (a line they do not run is a staged change, refused)
sed -n 's/^\(export \)\{0,1\}\([A-Za-z_][A-Za-z0-9_]*\)=/\2=/p' "$S/dir/.env" | tee "$S/cenv-server" >"$S/cenv-worker"
run_deploy preflight; st=$?
eq "a preflight with a quoted, exported, commented CRLF line: passes, exit 0" "$st" 0
eq "  asking that address" "$(grep -c 'http://127.0.0.1:9123/-/health/live/' "$S/curl-calls")" 1
fake_reset "$O" 2026.8.0; printf 'AUTHENTIK_PUBLISH=127.0.0.1:0\n' >>"$S/dir/.env"
run_deploy preflight; st=$?
eq "a preflight whose AUTHENTIK_PUBLISH is port 0: refused, exit 1" "$st" 1
eq "  naming the cause, never a silent skip" "$(grep -c 'front door cannot be probed: AUTHENTIK_PUBLISH names port 0' "$tmp/out")" 1
eq "  and asking nothing" "$(grep -c 'canari-miconnect-deploy' "$S/curl-calls")" 0
fake_reset "$O" 2026.8.0; echo 5 >"$S/probe-fails"
run_deploy preflight; st=$?
eq "a preflight whose front door never answers: refused, exit 1" "$st" 1
eq "  saying so" "$(grep -c "front door fails - the host's nginx proxies every sign-in to it" "$tmp/out")" 1
eq "  nothing changed" "$(changed)" 0

fake_reset "$O" 2026.8.0; touch "$S/hugedb"
run_deploy; st=$?
eq "no room for the dump: refused, exit 1" "$st" 1
eq "  nothing dumped" "$(grep -c pg_dump "$S/calls")" 0

fake_reset "$O" 2026.8.0; touch "$S/baddump"
run_deploy; st=$?
eq "a dump that does not read back in full: refused, exit 1" "$st" 1
eq "  nothing recreated" "$(grep -c 'up -d --no-deps server worker' "$S/calls")" 0
eq "  and pg_restore's row context stays out of the log" "$(grep -c 'secret-row' "$tmp/out")" 0

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"
run_deploy; st=$?
eq "an upgrade that fails BEFORE migrating: exit 1" "$st" 1
eq "  back on the old tag" "$(cat "$S/server")" "$O"
eq "  .env back on the old tag" "$(ak_env_tag <"$S/dir/.env")" 2026.8.0
eq "  the database was NOT restored (retag)" "$([ -f "$S/restored" ] && echo restored || echo kept)" kept
eq "  and the run says it rolled back" "$(grep -c 'ROLLED BACK' "$tmp/out")" 1

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/migrate"
run_deploy; st=$?
eq "an upgrade that fails AFTER migrating: exit 1" "$st" 1
eq "  the dump was restored" "$(cat "$S/restored" 2>/dev/null)" DUMPDATA
eq "  server and worker were stopped first" "$(cat "$S/events" 2>/dev/null)" stopped
eq "  back on the old tag" "$(cat "$S/server")" "$O"
stop_at="$(grep -n -m 1 'stop server worker' "$S/calls" | cut -d: -f1)"
count_at="$(grep -n 'django_migrations' "$S/calls" | cut -d: -f1 | awk -v s="$stop_at" '$1 > s && !n++')"
if [ -n "$count_at" ] && [ -n "$stop_at" ]; then pass "  the migration count was read AFTER the stop"; else fail "  the count was not read after the stop"; fi

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/migrate" "$S/restorefail"
run_deploy; st=$?
eq "a restore that fails inside the rollback: exit 2, never 1" "$st" 2
eq "  saying THE ROLLBACK FAILED" "$(grep -c 'THE ROLLBACK FAILED' "$tmp/out")" 1
eq "  with the hand procedure, naming the dump" "$(grep -c 'By hand, on the host.*<dumps>/miconnect/.*\.dump' "$tmp/out")" 1
eq "  and pg_restore's row context stays out of the log" "$(grep -c 'secret-row' "$tmp/out")" 0

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/stopfail"
run_deploy; st=$?
eq "a stop that fails inside the rollback: exit 2" "$st" 2
eq "  saying THE ROLLBACK FAILED" "$(grep -c 'THE ROLLBACK FAILED' "$tmp/out")" 1

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/migrate"; echo 2026.8.0 >>"$S/broken"
run_deploy; st=$?
eq "a rollback whose old version is unhealthy too: exit 2" "$st" 2

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/migrate" "$S/unreadable-after-stop"
run_deploy; st=$?
eq "a migration count unreadable during the rollback: exit 2" "$st" 2
eq "  NOTHING restored on a guess" "$(grep -c dropdb "$S/calls")" 0
eq "  and it says so" "$(grep -c 'nothing is restored on a guess' "$tmp/out")" 1

fake_reset "$O" 2026.8.0; echo "pull --quiet" >"$S/signal-on"
run_deploy; st=$?
eq "interrupted before any change: exit 1" "$st" 1
eq "  saying nothing was changed" "$(grep -c 'interrupted (TERM) before any change' "$tmp/out")" 1
eq "  and the anonymous pull's private config is removed" "$(find "$tmp/tmpdir" -mindepth 1 2>/dev/null | wc -l | tr -d ' ')" 0

fake_reset "$O" 2026.8.0; echo "up -d --no-deps server worker" >"$S/signal-on"
run_deploy; st=$?
eq "interrupted while server and worker are recreated: exit 2" "$st" 2
eq "  with the state and the hand procedure" "$(grep -c 'INTERRUPTED (TERM) during changing: .env names.*By hand' "$tmp/out")" 1

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/migrate"; echo dropdb >"$S/signal-on"
run_deploy; st=$?
eq "a signal during the restore is ignored: the rollback completes, exit 1" "$st" 1
eq "  the dump was restored" "$(cat "$S/restored" 2>/dev/null)" DUMPDATA

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/sysmigrate"
run_deploy; st=$?
eq "an upgrade that fails after authentik's SYSTEM migrations alone (Django count flat): exit 1" "$st" 1
eq "  the dump was restored - the database says it is the new version" "$(cat "$S/restored" 2>/dev/null)" DUMPDATA
eq "  back on the old tag" "$(cat "$S/server")" "$O"

fake_reset "$O" 2026.8.0; echo "$pin_tag" >"$S/broken"; touch "$S/envwritefail"
run_deploy; st=$?
eq "a rollback whose .env line cannot be rewritten but whose backup is put back: exit 1, rolled back" "$st" 1
eq "  the .env is the backup again, on the old tag" "$(ak_env_tag <"$S/dir/.env")" 2026.8.0
eq "  its secrets intact" "$(grep -c '^PG_PASS=s3cret$' "$S/dir/.env")" 1
eq "  back on the old tag" "$(cat "$S/server")" "$O"
eq "  saying ROLLED BACK, not THE ROLLBACK FAILED" "$(grep -c 'ROLLED BACK' "$tmp/out")/$(grep -c 'THE ROLLBACK FAILED' "$tmp/out")" 1/0
eq "  and mktemp's host path stays out of the log" "$(grep -cF "$tmp/dumps" "$tmp/out")" 0

fake_reset "$O" 2026.8.0; touch "$S/upfail-once"
run_deploy; st=$?
eq "a compose up that fails: rolled back, exit 1" "$st" 1
eq "  compose's messages, which name the stack's host path, stay out of the public log" "$(grep -cF "$S/dir" "$tmp/out")" 0
eq "  they are in the 0600 compose log beside the dump" "$(cat "$tmp"/dumps/miconnect/*-compose.log 2>/dev/null | grep -cF "$S/dir")" 1
eq "  which the log names relatively" "$(grep -c '<dumps>/miconnect/[0-9TZ]*-compose.log' "$tmp/out")" 1

fake_reset "$O" 2026.8.0; touch "$S/configfail"
run_deploy; st=$?
eq "compose cannot read the stack's configuration: refused, exit 1" "$st" 1
eq "  its host path stays out of the public log" "$(grep -cF "$S/dir" "$tmp/out")" 0

# THE RETENTION RUNS ON A NO-OP TOO, so the copies expire without an upgrade. "now" is fixed.
seed_copies() {
  mkdir -p "$tmp/dumps/miconnect"
  for f in 20261001T000000Z-2026.7.0-to-2026.8.0.dump 20261101T000000Z-a-to-b.dump 20261105T000000Z-a-to-b.dump \
    20261110T000000Z-a-to-b.dump 20261115T000000Z-a-to-b.dump 20261020T115959Z-miconnect.env \
    20261020T120000Z-miconnect.env 20261001T000000Z-pg.log 20261001T000000Z-compose.log notes.txt; do
    echo x >"$tmp/dumps/miconnect/$f"
  done
}
kept_copies() { find "$tmp/dumps/miconnect" -maxdepth 1 -type f -printf '%f\n' | LC_ALL=C sort | tr '\n' ' '; }
want_kept="20261020T120000Z-miconnect.env 20261105T000000Z-a-to-b.dump 20261110T000000Z-a-to-b.dump 20261115T000000Z-a-to-b.dump notes.txt "

fake_reset "$pin" "$pin_tag"; seed_copies
now=20261119T120000Z run_deploy; st=$?
eq "a no-op run: exit 0" "$st" 0
eq "  and it pruned: the 3 newest dumps, nothing older than 30 days, a foreign file untouched" "$(kept_copies)" "$want_kept"

fake_reset "$pin" "$pin_tag"; seed_copies
now=20261119T120000Z run_deploy prune; st=$?
eq "the daily prune alone: exit 0, the same verdict" "$st/$(kept_copies)" "0/$want_kept"
eq "  without asking docker anything" "$(grep -c . "$S/calls")" 0

fake_reset "$pin" "$pin_tag"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
newer=keep run_deploy; st=$?
eq "--newer keep, a version NEWER than the pin running (a rerun of an older release): exit 0, the estate goes on" "$st" 0
eq "  and nothing pulled, dumped or restarted" "$(changed)" 0
eq "  .env set to what RUNS, not left on the pin" "$(ak_env_tag <"$S/dir/.env")" 2099.1.0
eq "  its secrets intact" "$(grep -c '^PG_PASS=s3cret$' "$S/dir/.env")" 1
eq "  a warning names both versions" "$(grep -c '^::warning.*2099\.1\.0, NEWER than the pin '"$pin_tag" "$tmp/out")" 1
eq "  and the stack's checks ran on the version it runs" "$(grep -c 'checks passed: server and worker healthy on 2099.1.0' "$tmp/out")" 1
eq "  the step output says kept-newer (the stable skips the old blueprints on it)" "$(outcome)" kept-newer

fake_reset "$pin" 2099.1.0
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
newer=keep run_deploy; st=$?
eq "  a kept newer version whose .env line already says so: exit 0" "$st" 0
eq "  and NO .env backup is taken for a line that is not written" "$(find "$tmp/dumps" -name '*.env' 2>/dev/null | wc -l | tr -d ' ')" 0

fake_reset "$pin" "$pin_tag"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
newer=refuse run_deploy; st=$?
eq "--newer refuse (the pre-release), the same newer stack: refused, exit 1" "$st" 1
eq "  nothing touched, .env included" "$(changed)/$(ak_env_tag <"$S/dir/.env")" "0/$pin_tag"
eq "  no step output" "$(outcome)" ""

fake_reset "$pin" "$pin_tag"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo 2099.1.0 >"$S/broken"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
newer=keep run_deploy; st=$?
eq "  a kept newer version whose checks fail: exit 1" "$st" 1

fake_reset "$pin" "$pin_tag"
echo docker.io/authentik/server:2099.1.0 >"$S/server"; echo docker.io/authentik/server:2099.1.0 >"$S/worker"
newer=keep run_deploy; st=$?
eq "a newer version from ANOTHER repository, even under keep: refused, exit 1" "$st" 1
eq "  and nothing touched" "$(changed)" 0

fake_reset "$pin" "$pin_tag"
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"
newer=keep run_deploy; st=$?
eq "server newer than the pin, worker on it: refused, exit 1" "$st" 1
eq "  and nothing touched" "$(changed)" 0


# THE OTHER SERVICES OF THE STACK (owner, 2026-12-28): a pin moved on the gate alone must be converged.
echo "the other services of the stack:"
fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"
run_deploy; st=$?
eq "a gate-only pin change (server and worker on the pin): exit 0" "$st" 0
eq "  the gate was recreated, alone and without dependencies" "$(grep -cE '^compose .* up -d --no-deps --pull never gate$' "$S/calls")" 1
eq "  server and worker were not recreated" "$(grep -vF -- '--dry-run' "$S/calls" | grep -c 'up -d --no-deps server worker')" 0
eq "  the gate now runs its pin" "$(cat "$S/gate")" nginx:1.31.11-alpine
eq "  the database was not touched" "$(grep -vF -- '--dry-run' "$S/calls" | grep -c 'pg_dump\|dropdb')" 0
eq "  the log says what it recreated" "$(grep -c 'other services: gate runs nginx:1.31.9-alpine, pinned nginx:1.31.11-alpine -> to be recreated' "$tmp/out")" 1
eq "  and the outcome stays noop" "$(outcome)" noop
run_deploy; st=$?
eq "  a second run recreates nothing more" "$st/$(grep -cE 'pull never gate$' "$S/calls")" 0/1

# THE REPOSITORY'S PIN ON A HOST WHOSE COMPOSE FILE IS A HAND COPY (production's gate, 2027-01-01).
# host_compose <gate image> - the host's compose file, naming that image for the gate.
host_compose() {
  # shellcheck disable=SC2016 # the host's file keeps compose's own `${...}`.
  printf 'services:\n  server:\n    image: ${AUTHENTIK_IMAGE:-ghcr.io/goauthentik/server}:${AUTHENTIK_TAG:-2026.8.0}\n  postgresql:\n    image: postgres:18\n  gate:\n    # a comment that stays\n    image: %s\n' "$1" >"$S/dir/compose.yml"
}
host_line() { sed -n '/^  gate:$/,/image:/s/^    image: //p' "$S/dir/compose.yml"; }
{ cat "$tmp/pins.yml"; printf '  gate:\n    image: nginx:1.31.11-alpine\n'; } >"$tmp/pins-gate.yml"

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; host_compose nginx:1.31.9-alpine
cp "$S/dir/compose.yml" "$tmp/host-before"
compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
eq "a pin moved in the repository alone (the host's file still names the old one): the gate takes it" "$st/$(cat "$S/gate")" 0/nginx:1.31.11-alpine
eq "  the host's compose file now names it, so a hand up keeps it" "$(host_line)" nginx:1.31.11-alpine
eq "  and no other line changed or went" "$(diff "$tmp/host-before" "$S/dir/compose.yml" | grep -c '^[<>]')" 2
eq "  no temporary file is left" "$(overrides_left)/$(find "$tmp/dumps" -name '*env-next*' | wc -l | tr -d ' ')" 0/0
compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
eq "  a second run finds nothing to move or recreate" "$st/$(grep -c 'gate runs its pin - unchanged' "$tmp/out")/$(grep -c 'now pins gate' "$tmp/out")" 0/1/0

fake_reset "$pin" "$pin_tag"; host_compose nginx:1.31.9-alpine
compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
eq "a gate already on the repository's pin, the host's line behind: written, nothing recreated" "$st/$(changed)/$(host_line)" 0/0/nginx:1.31.11-alpine

fake_reset "$pin" "$pin_tag"; host_compose nginx:1.31.9-alpine
compose_file="$tmp/pins-gate.yml" run_deploy preflight; st=$?
eq "  a preflight writes nothing" "$st/$(host_line)" 0/nginx:1.31.9-alpine

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; host_compose nginx:1.31.9-alpine; chmod 0400 "$S/dir/compose.yml"
if [ -w "$S/dir/compose.yml" ]; then
  pass "(skipped: this account can write a 0400 file, so the refused-compose-file case cannot be played here)"
else
  compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
  eq "a host compose file the runner cannot write: the gate still takes the pin, exit 0" "$st/$(cat "$S/gate")/$(host_line)" 0/nginx:1.31.11-alpine/nginx:1.31.9-alpine
  eq "  and a warning names the line to set" "$(grep -c "^::warning.*could not write gate's image line.*Set it to nginx:1.31.11-alpine" "$tmp/out")" 1
fi
chmod 0600 "$S/dir/compose.yml"

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; host_compose nginx:1.31.9-alpine; touch "$S/gate-up-fail"
compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
eq "a recreate that fails: the host's file keeps the image that ran" "$st/$(host_line)" 1/nginx:1.31.9-alpine

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; echo nginx:1.31.9-alpine >"$S/pin-gate"
{ cat "$tmp/pins.yml"; printf '  gate:\n    image: "nginx:1.31.11-alpine"\n'; } >"$tmp/pins-quoted.yml"
compose_file="$tmp/pins-quoted.yml" run_deploy; st=$?
eq "a quoted repository pin: taken without its quotes" "$st/$(cat "$S/gate")" 0/nginx:1.31.11-alpine

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; echo nginx:1.31.9-alpine >"$S/pin-gate"
echo "up -d --no-deps --pull never gate" >"$S/signal-on"
compose_file="$tmp/pins-gate.yml" run_deploy; st=$?
eq "a signal during the gate's recreate: the image override is removed" "$(grep -c '(TERM)' "$tmp/out")/$(overrides_left)" 1/0

fake_reset "$pin" 2099.1.0
echo ghcr.io/goauthentik/server:2099.1.0 >"$S/server"; echo ghcr.io/goauthentik/server:2099.1.0 >"$S/worker"
echo nginx:1.31.11-alpine >"$S/gate"; host_compose nginx:1.31.11-alpine
{ cat "$tmp/pins.yml"; printf '  gate:\n    image: nginx:1.31.9-alpine\n'; } >"$tmp/pins-older.yml"
compose_file="$tmp/pins-older.yml" newer=keep run_deploy; st=$?
eq "a rerun of an older release (kept newer): neither the gate nor the host's file moves back" "$st/$(cat "$S/gate")/$(host_line)" 0/nginx:1.31.11-alpine/nginx:1.31.11-alpine

# The database is warned against the repository's pin too, and its line is never written.
fake_reset "$pin" "$pin_tag"; echo postgres:18.1 >"$S/pg"; host_compose nginx:1.31.11-alpine
{ cat "$tmp/pins.yml"; printf '  postgresql:\n    image: postgres:18.2\n'; } >"$tmp/pins-pg.yml"
compose_file="$tmp/pins-pg.yml" run_deploy; st=$?
eq "a database behind the repository's pin: warned with it, the host's line left alone" "$st/$(grep -c '::warning.*but is pinned postgres:18.2.*set that image on its line' "$tmp/out")/$(grep -c '^    image: postgres:18$' "$S/dir/compose.yml")" 0/1/1
fake_reset "$pin" "$pin_tag"; echo postgres:16 >"$S/pg"; host_compose nginx:1.31.11-alpine
compose_file="$tmp/pins-pg.yml" run_deploy; st=$?
eq "  another major version is a data migration, said so" "$st/$(grep -c '::warning.*ANOTHER MAJOR VERSION' "$tmp/out")/$(grep -c 'recreate it by hand' "$tmp/out")" 0/1/0

fake_reset "$pin" "$pin_tag"
run_deploy; st=$?
eq "an unchanged stack: exit 0, no pull and no recreate of any service" "$st/$(changed)" 0/0
eq "  and the log says none differs" "$(grep -c 'other services: none differs from its pin' "$tmp/out")" 1

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"
run_deploy preflight; st=$?
eq "preflight with a gate drift: exit 0, nothing changed" "$st/$(changed)" 0/0
eq "  and it names what the deploy would recreate" "$(grep -c 'gate runs nginx:1.31.9-alpine, pinned nginx:1.31.11-alpine -> to be recreated' "$tmp/out")" 1

dg_a=docker.io/library/nginx:1.31.11-alpine@sha256:1111111111111111111111111111111111111111111111111111111111111111
dg_b=docker.io/library/nginx:1.31.11-alpine@sha256:2222222222222222222222222222222222222222222222222222222222222222
pg_a=docker.io/library/postgres:18-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
pg_b=docker.io/library/postgres:18-alpine@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
fake_reset "$pin" "$pin_tag"; echo "$dg_a" >"$S/gate"; echo "$dg_a" >"$S/pin-gate"; echo "$pg_a" >"$S/pg"; echo "$pg_a" >"$S/pin-pg"
run_deploy; st=$?
eq "the real digest form, equal in compose and on the container: exit 0, nothing recreated" "$st/$(changed)" 0/0
fake_reset "$pin" "$pin_tag"; echo "$dg_a" >"$S/gate"; echo "$dg_b" >"$S/pin-gate"
run_deploy; st=$?
eq "a gate digest-only drift is recreated, alone" "$st/$(sed 's/.*@//' "$S/gate" | cut -c8-11)" 0/2222

# A DATABASE IS NEVER RECREATED AND NEVER REFUSES THE RUN (owner review, 2026-12-28).
fake_reset "$pin" "$pin_tag"; echo "$pg_a" >"$S/pg"; echo "$pg_b" >"$S/pin-pg"
run_deploy; st=$?
eq "a database digest-only drift: exit 0, the run goes on" "$st" 0
eq "  a WARNING names the running and the pinned image" "$(grep -c '::warning title=MiConnect (miconnect)::postgresql (a database) runs .*aaaa.* but is pinned .*bbbb' "$tmp/out")" 1
eq "  the database was neither recreated, pulled nor dumped" "$(changed)/$(grep -cE 'up .*postgresql|stop .*postgresql|pg_dump|dropdb' "$S/calls")" 0/0
fake_reset "$pin" "$pin_tag"; echo postgres:17 >"$S/pg"
run_deploy preflight; st=$?
eq "a postgres minor-version drift: the preflight passes too, with the warning" "$st/$(changed)/$(grep -c '(a database) runs postgres:17' "$tmp/out")" 0/0/1
fake_reset "$O" 2026.8.0; echo postgres:17 >"$S/pg"; echo nginx:1.31.9-alpine >"$S/gate"
run_deploy; st=$?
eq "a version upgrade is not blocked by a database drift, and the gate still converges" "$st/$(outcome)/$(cat "$S/gate")" 0/upgraded/nginx:1.31.11-alpine

fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; touch "$S/gate-up-fail"
run_deploy; st=$?
eq "a gate recreate that fails: exit 1, naming the service and the hand command" "$st/$(grep -c 'gate: compose could not recreate it' "$tmp/out")" 1/1
eq "  the old gate container was started again, and the failure says so" "$(grep -c '^start gate-id$' "$S/starts")/$(grep -c 'the old container was started again' "$tmp/out")" 1/1
fake_reset "$pin" "$pin_tag"; echo nginx:1.31.9-alpine >"$S/gate"; touch "$S/gate-up-fail" "$S/start-fails"
run_deploy; st=$?
eq "a failed gate recreate whose old container cannot start: exit 1, DOWN named with the hand command" "$st/$(grep -c 'gate is DOWN' "$tmp/out")/$(grep -c "docker compose up -d --no-deps gate" "$tmp/out")" 1/1/1
fake_reset "$pin" "$pin_tag"; seed_copies; echo nginx:1.31.9-alpine >"$S/gate"; touch "$S/gate-up-fail"
now=20261119T120000Z run_deploy; st=$?
eq "a gate failure in the no-op branch still prunes the copies, then exits 1" "$st/$(kept_copies | sed 's/20261119T120000Z-compose.log //')" "1/$want_kept"

fake_reset "$O" 2026.8.0; echo nginx:1.31.9-alpine >"$S/gate"
run_deploy; st=$?
eq "a version upgrade with a gate drift: both converge" "$st/$(outcome)/$(cat "$S/gate")" 0/upgraded/nginx:1.31.11-alpine
fake_reset "$O" 2026.8.0; echo nginx:1.31.9-alpine >"$S/gate"; touch "$S/gate-up-fail"
run_deploy; st=$?
eq "an upgrade whose gate recreate fails: the version stays upgraded, exit 1" "$st/$(outcome)/$(cat "$S/server")" "1/upgraded/$pin"
echo "the step output the stable reads:"
fake_reset "$pin" "$pin_tag"
run_deploy; st=$?
eq "a no-op: outcome=noop" "$st/$(outcome)" 0/noop
fake_reset "$O" 2026.8.0
run_deploy; st=$?
eq "an upgrade: outcome=upgraded" "$st/$(outcome)" 0/upgraded
fake_reset "$pin" 2026.1.0
run_deploy; st=$?
eq "a record: outcome=recorded" "$st/$(outcome)" 0/recorded

echo "the compose file's path stays out of the public log:"
fake_reset "$pin" "$pin_tag"
printf 'services:\n  server:\n    image: a:1\n  worker:\n    image: a:2\n' >"$tmp/bad-compose.yml"
compose_file="$tmp/bad-compose.yml" run_deploy; st=$?
eq "an unreadable pin: refused, exit 1" "$st" 1
eq "  saying why" "$(grep -c 'pin different images' "$tmp/out")" 1
eq "  never naming the absolute path" "$(grep -cF "$tmp" "$tmp/out")" 0

echo "Docker's restart count is cumulative: only this run's restarts count:"
fake_reset "$pin" "$pin_tag"; echo 3 >"$S/restarts-worker-id"
run_deploy; st=$?
eq "a worker that restarted 3 times before this run: the no-op passes, exit 0" "$st" 0
run_deploy health; st=$?
eq "  and so does the health mode" "$st" 0
fake_reset "$pin" "$pin_tag"; echo 3 >"$S/restarts-worker-id"; touch "$S/crashloop"
run_deploy; st=$?
eq "a worker restarting DURING this run: exit 1" "$st" 1
eq "  saying it restarted" "$(grep -c 'worker: restarted 1 time' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; touch "$S/restart-unreadable-once"
run_deploy; st=$?
eq "a restart count unreadable when the run begins: judged unreadable, never 0 - exit 1" "$st" 1
eq "  saying so" "$(grep -c 'server: restarted unreadable time' "$tmp/out")" 1

echo "the file tools' messages, which name host paths, stay out of the public log:"
fake_reset "$O" 2026.8.0; touch "$S/df-fails"
run_deploy; st=$?
eq "df fails: refused, exit 1" "$st" 1
eq "  its host path is not in the log" "$(grep -cF "$tmp/dumps" "$tmp/out")" 0
eq "  an ::error:: says the root filesystem could not be read" "$(grep -c "^::error.*the root filesystem's use could not be read" "$tmp/out")" 1
fake_reset "$O" 2026.8.0; touch "$S/df-dir-fails"
run_deploy; st=$?
eq "df fails on the dump directory alone: refused, exit 1" "$st" 1
eq "  an ::error:: says its free space could not be read" "$(grep -c "^::error.*the dump directory's free space could not be read" "$tmp/out")" 1
eq "  nothing dumped" "$(grep -c pg_dump "$S/calls")" 0
eq "  its host path is not in the log" "$(grep -cF "$tmp/dumps" "$tmp/out")" 0
fake_reset "$O" 2026.8.0; touch "$S/labelfail"
run_deploy; st=$?
eq "a compose label that cannot be read: refused, exit 1" "$st" 1
eq "  an ::error:: names the label, not a silent exit" "$(grep -c '^::error.*compose label working_dir could not be read' "$tmp/out")" 1
eq "  docker's message, which names the host path, is not relayed" "$(grep -cF "$S/dir" "$tmp/out")" 0
fake_reset "$pin" 2026.1.0; touch "$S/cp-fails"
run_deploy; st=$?
eq "the .env backup's cp fails: refused, exit 1" "$st" 1
eq "  its host paths are not in the log" "$(grep -cF -e "$tmp/dumps" -e "$S/dir" "$tmp/out")" 0
eq "  and the .env is untouched" "$(ak_env_tag <"$S/dir/.env")" 2026.1.0
fake_reset "$O" 2026.8.0; mkdir -p "$tmp/dumps/miconnect/$now-2026.8.0-to-$pin_tag.dump"
run_deploy; st=$?
eq "the dump cannot be written (bash's own redirection error): refused, exit 1" "$st" 1
eq "  its host path is not in the log" "$(grep -cF "$tmp/dumps" "$tmp/out")" 0

echo "an interrupted record says what it changed:"
fake_reset "$pin" 2026.1.0; echo curl >"$S/signal-on"
run_deploy; st=$?
eq "interrupted during the checks after the .env line was recorded: exit 1 (the stack runs what it ran)" "$st" 1
eq "  saying the line is written, never that it was being written nor that nothing changed" \
  "$(grep -c 'during the checks: the .env line already names' "$tmp/out")/$(grep -c 'was being set' "$tmp/out")/$(grep -c 'nothing was changed' "$tmp/out")" 1/0/0

echo "a temporary .env copy left by a killed run is pruned:"
fake_reset "$pin" "$pin_tag"; mkdir -p "$tmp/dumps/miconnect"; echo SECRET >"$tmp/dumps/miconnect/20261119T110000Z-env-next.Qw3rTy"
now=20261119T120000Z run_deploy prune; st=$?
eq "  exit 0, and it is gone" "$st/$(find "$tmp/dumps/miconnect" -name '*env-next*' | wc -l | tr -d ' ')" 0/0

echo "the cache timeouts, against a fake stack:"
ups() { sed "s|$tmp||g" "$S/calls" | grep -vF -- '--dry-run' | grep -cE '^compose( .*)? up( |$)'; }
fake_reset "$pin" "$pin_tag"
run_deploy caches; st=$?
eq "caches, none set: exit 1" "$st" 1
eq "  naming each container and what is missing" "$(grep -c '^::error.*does not run with authentik.s cache timeouts at 0 (AUTHENTIK_CACHE__TIMEOUT_FLOWS unset, AUTHENTIK_CACHE__TIMEOUT_POLICIES unset)' "$tmp/out")" 2
eq "  and never a value of the containers' environment" "$(grep -c 'private-secret' "$tmp/out")" 0
cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, none set: exit 0" "$st" 0
eq "  the .env sets both to 0" "$(grep -cxE 'AUTHENTIK_CACHE__TIMEOUT_(FLOWS|POLICIES)=0' "$S/dir/.env")" 2
eq "  the lines beside them untouched" "$(grep -vE '^AUTHENTIK_CACHE__' "$S/dir/.env" | cmp -s - "$tmp/env-before" && echo same)" same
eq "  the .env was backed up first, byte for byte" "$(find "$tmp/dumps/miconnect" -name '*-miconnect.env' -exec cmp -s {} "$tmp/env-before" \; -print | grep -c .)" 1
eq "  server and worker recreated ONCE, on the tag they run" "$(ups)/$(grep -c "AUTHENTIK_TAG=$pin_tag" "$S/calls" || true)" "1/0"
eq "  both run with them now" "$(cat "$S/cenv-server" "$S/cenv-worker" | grep -c '=0$')" 4
eq "  and the checks ran" "$(grep -c 'checks passed' "$tmp/out")" 1
: >"$S/calls"
run_deploy set-caches; st=$?
eq "set-caches a second time: exit 0, nothing written, nothing restarted" "$st/$(ups)/$(grep -c 'nothing changed' "$tmp/out")" 0/0/1
run_deploy caches; st=$?
eq "caches once set: exit 0" "$st" 0
fake_reset "$pin" "$pin_tag"; printf 'AUTHENTIK_CACHE__TIMEOUT_FLOWS=0\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=0\n' >>"$S/dir/.env"
run_deploy set-caches; st=$?
# A RUN KILLED BETWEEN ITS .env WRITE AND THE RECREATE leaves exactly these lines, which no container runs.
eq "set-caches, the .env already holds the cache lines at 0 but neither container runs them (a killed run): carried, recreated ONCE, exit 0" "$st/$(ups)" 0/1
eq "  both run with them now" "$(cat "$S/cenv-server" "$S/cenv-worker" | grep -c '=0$')" 4
eq "  and nothing was written to the .env (it already said it)" "$(find "$tmp/dumps" -name '*-miconnect.env' 2>/dev/null | grep -c .)" 0
fake_reset "$pin" "$pin_tag"; printf 'AUTHENTIK_CACHE__TIMEOUT_FLOWS=0\nAUTHENTIK_CACHE__TIMEOUT_POLICIES=300\n' >>"$S/dir/.env"
run_deploy set-caches; st=$?
eq "set-caches, a cache line at another value than 0 is still a change for a human: refused, exit 1, nothing restarted" "$st/$(ups)" 1/0
eq "  naming the line that is not 0, and not the one that is" "$(grep -c "AUTHENTIK_CACHE__TIMEOUT_POLICIES (the value server would get is not the one worker runs)" "$tmp/out")/$(grep -c "AUTHENTIK_CACHE__TIMEOUT_FLOWS (the value" "$tmp/out")" 1/0
fake_reset "$pin" "$pin_tag"; touch "$S/confdrift"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, the host's files hold a change nobody applied: refused BEFORE writing, exit 1" "$st" 1
eq "  nothing written, backed up or restarted" "$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)/$(find "$tmp/dumps" -name '*-miconnect.env' 2>/dev/null | grep -c .)/$(ups)" same/0/0
eq "  saying why" "$(grep -c 'would still recreate it' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; touch "$S/sick-after-up-once"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, the recreate succeeds but the containers never get healthy: exit 1" "$st" 1
eq "  the .env put back byte for byte, server and worker recreated on it, healthy" "$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)/$(ups)/$(grep -c 'put back as it was and server and worker run on it again, healthy' "$tmp/out")" same/2/1
fake_reset "$pin" "$pin_tag"; touch "$S/upfail-once"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, the recreate fails: exit 1, so the release stops before its blueprints" "$st" 1
eq "  the .env is put back byte for byte" "$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)" same
eq "  and server and worker recreated on it again, healthy" "$(grep -c 'put back as it was and server and worker run on it again, healthy' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; touch "$S/env-ignored"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, compose does not hand the .env to the containers: exit 1, the .env put back" "$st/$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)" 1/same
fake_reset "$pin" "$pin_tag"; chmod a-w "$S/dir/.env"
run_deploy set-caches; st=$?
chmod u+w "$S/dir/.env"
eq "set-caches, the runner cannot write the .env: exit 1, nothing restarted" "$st/$(ups)" 1/0
fake_reset "$pin" "$pin_tag"
run_deploy caches; st=$?
PATH="$tmp/bin:$PATH" AK_DUMP_DIR="$tmp/dumps" timeout 60 bash infrastructure/authentik/deploy-stack.sh caches --project miconnect --warn >"$tmp/out" 2>&1; st=$?
eq "caches --warn (the drift job before the release): exit 0, two warnings, no error" "$st/$(grep -c '^::warning' "$tmp/out")/$(grep -c '^::error' "$tmp/out")" 0/2/0
fake_reset "$pin" "$pin_tag"
run_deploy preflight; st=$?
eq "the preflight WARNS about missing cache timeouts and does not refuse (the stable writes them)" "$st/$(grep -c '^::warning.*set-caches' "$tmp/out")" 0/2

echo "an environment staged on the host, against a fake stack (owner, 2026-11-30):"
# THE CASE THAT MOTIVATED IT: a secret added to the .env for the worker, which the server, never
# recreated since, does not run. Carried only because the worker ALREADY runs that very value.
stage_worker_secret() {
  echo "MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET=staged-value" >>"$S/dir/.env"
  echo "MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET=staged-value" >>"$S/cenv-worker"
}
overrides_left() { find "$tmp/dumps" -name '*-env-override.*' 2>/dev/null | wc -l | tr -d ' '; }
fake_reset "$pin" "$pin_tag"; stage_worker_secret
run_deploy set-caches; st=$?
eq "set-caches, a declared secret the WORKER already runs and the server not yet: carried, exit 0, recreated once" "$st/$(ups)" 0/1
eq "  the server named as recreated for its environment alone, the worker not" "$(grep -c 'server: compose would recreate it for its environment alone - MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET differ .* already run by worker, healthy' "$tmp/out")/$(grep -c 'worker: compose would recreate it' "$tmp/out")" 1/0
eq "  both run it now" "$(grep -c '^MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET=' "$S/cenv-server")" 1
eq "  no value of either environment printed" "$(grep -cE 'staged-value|private-secret|s3cret' "$tmp/out")" 0
eq "  compose was asked with the container's environment" "$(grep -c '^    env_file: !reset \[\]$' "$S/override-seen")/$(grep -c '^    environment: !override$' "$S/override-seen")" 1/1
eq "  and that override, which holds values, was written in the 0700 dump directory and is gone" "$(grep -c "$tmp/dumps/miconnect/[0-9TZ]*-env-override\." "$S/calls")/$(overrides_left)" 1/0
fake_reset "$pin" "$pin_tag"; echo "AUTHENTIK_SECRET_KEY=rotated-by-hand" >>"$S/dir/.env"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, a DECLARED secret staged with a value NO container runs (a rotated AUTHENTIK_SECRET_KEY): refused, exit 1, nothing written or restarted" "$st/$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)/$(ups)" 1/same/0
eq "  by the sibling rule, named, with the hand step" "$(grep -c "AUTHENTIK_SECRET_KEY (the value server would get is not the one worker runs).*docker compose up -d --no-deps server worker" "$tmp/out")" 1
eq "  and the value never printed" "$(grep -c 'rotated-by-hand' "$tmp/out")" 0
fake_reset "$pin" "$pin_tag"; sed -i 's/^PG_PASS=.*/PG_PASS=rotated-by-hand/' "$S/dir/.env"
run_deploy set-caches; st=$?
eq "set-caches, PG_PASS staged: refused by the sibling rule itself, exit 1, nothing restarted" "$st/$(ups)/$(grep -c 'PG_PASS (the value server would get is not the one worker runs)' "$tmp/out")" 1/0/1
fake_reset "$pin" "$pin_tag"; echo "AUTHENTIK_SECURE=false" >>"$S/dir/.env"; echo "AUTHENTIK_SECURE=false" >>"$S/cenv-worker"
run_deploy set-caches; st=$?
eq "set-caches, a security setting the worker already runs: still refused (never carried), exit 1" "$st/$(ups)/$(grep -c 'AUTHENTIK_SECURE (a security setting, never carried by a release)' "$tmp/out")" 1/0/1
fake_reset "$pin" "$pin_tag"; stage_worker_secret; echo "$pin_tag" >"$S/broken"
run_deploy preflight; st=$?
eq "a worker-run secret while the worker is NOT healthy: refused, exit 1" "$st/$(grep -c 'MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET (the value worker runs, but worker is not healthy)' "$tmp/out")" 1/1
fake_reset "$pin" "$pin_tag"; echo "SOMETHING_NOBODY_DECLARED=1" >>"$S/dir/.env"; cp "$S/dir/.env" "$tmp/env-before"
run_deploy set-caches; st=$?
eq "set-caches, an UNDECLARED name staged in the .env: refused, exit 1" "$st" 1
eq "  nothing written, backed up or restarted" "$(cmp -s "$S/dir/.env" "$tmp/env-before" && echo same)/$(find "$tmp/dumps" -name '*-miconnect.env' 2>/dev/null | grep -c .)/$(ups)" same/0/0
eq "  naming it, and where to declare it" "$(grep -c 'SOMETHING_NOBODY_DECLARED (not declared in infrastructure/authentik/.env.example)' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; stage_worker_secret; touch "$S/confdrift"
run_deploy set-caches; st=$?
eq "set-caches, a carried secret AND a compose change: refused, exit 1, nothing restarted" "$st/$(ups)" 1/0
eq "  as a change beyond the environment" "$(grep -c 'would still recreate it' "$tmp/out")" 1
fake_reset "$pin" "$pin_tag"; touch "$S/confdrift"
run_deploy set-caches; st=$?
eq "set-caches, a compose change alone: refused, exit 1" "$st/$(grep -c 'would still recreate it' "$tmp/out")" 1/1
fake_reset "$pin" "$pin_tag"; echo "SOMETHING_NOBODY_DECLARED=1" >>"$S/dir/.env"
run_deploy preflight; st=$?
eq "the morning preflight asks it EVERY day: no upgrade due, an undeclared name staged - refused, exit 1" "$st/$(grep -c 'SOMETHING_NOBODY_DECLARED' "$tmp/out")" 1/1
fake_reset "$pin" "$pin_tag"; stage_worker_secret
run_deploy preflight; st=$?
eq "  a secret the worker already runs: exit 0, said" "$st/$(grep -c 'for its environment alone - MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET' "$tmp/out")" 0/1
fake_reset "$pin" "$pin_tag"; touch "$S/confdrift"
run_deploy preflight; st=$?
eq "  a compose change: refused, exit 1" "$st" 1
# THE OVERRIDE HOLDS EVERY VALUE: a signal during compose's dry run with it must still delete it.
fake_reset "$pin" "$pin_tag"; stage_worker_secret; echo "env-override." >"$S/pause-on"
as_process=1 run_deploy preflight &
deploy_pid=$!
for _ in $(seq 1 200); do [ -f "$S/paused" ] && break; sleep 0.05; done
kill -TERM "$deploy_pid" 2>/dev/null
wait "$deploy_pid"; st=$?
eq "a preflight interrupted during the override's dry run: exit 1, and the override is gone" "$st/$(grep -c 'interrupted (TERM) before any change' "$tmp/out")/$(overrides_left)" 1/1/0
eq "a run killed outright leaves one: the retention always selects it" "$(printf '20261130T010000Z-env-override.Ab12Cd\n' | ak_prune_select 20261130T020000Z 3 30)" 20261130T010000Z-env-override.Ab12Cd

echo "the declared stack variables are ONE list, and it is the one deploy-stack.sh reads:"
declared="$(ak_declared_names infrastructure/authentik/.env.example)"
missing=""
for name in $(grep -oE '(^|[^$])[$][{][A-Z][A-Z0-9_]*' infrastructure/authentik/compose.yml | sed 's/.*{//' | sort -u) \
  $(grep -ohE '!Env [A-Z][A-Z0-9_]*|os[.]environ[.]get[(]"[A-Z][A-Z0-9_]*' infrastructure/authentik/blueprints/*.yaml | sed -E 's/.*[ "]//' | sort -u) \
  $ak_cache_vars; do
  grep -qx "$name" <<<"$declared" || missing="$missing $name"
done
eq "every name compose.yml interpolates, every name a blueprint reads, and the cache timeouts are declared in .env.example" "${missing:-none}" none
# shellcheck disable=SC2016 # the literal text of the call, $here included
eq "deploy-stack.sh judges a staged environment against that file, and no other list" "$(grep -c 'ak_declared_names "$here/.env.example"' infrastructure/authentik/deploy-stack.sh)/$(grep -c 'ak_declared_names "' infrastructure/authentik/deploy-stack.sh)" 1/1

echo "the workflows: MiConnect's version moves before any estate container, and the daily job mirrors the deploy:"
# step_line <workflow> <step name> - the line of that step, empty when it is absent.
step_line() { grep -nF -- "- name: $2" "$1" | sed -n 1p | cut -d: -f1; }
# before <workflow> <first step> <second step> - both present, the first above the second.
before() {
  local a b
  a="$(step_line "$1" "$2")"
  b="$(step_line "$1" "$3")"
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]
}
if before .github/workflows/serve-prod.yml "Put MiConnect on the pinned authentik version" "Deploy the production estate"; then
  pass "a stable upgrades MiConnect BEFORE it deploys the estate, so a failed upgrade stops it whole"
else fail "a stable deploys the estate before MiConnect's version: a failed upgrade leaves it half-shipped"; fi
if before .github/workflows/serve-dev.yml "Put the test MiConnect on the pinned authentik version" "Deploy the dev estate"; then
  pass "a pre-release upgrades the test MiConnect BEFORE it deploys dev"
else fail "a pre-release deploys dev before the test MiConnect's version"; fi
if before .github/workflows/serve-prod.yml "Put MiConnect on the pinned authentik version" "Apply MiConnect's blueprints"; then
  pass "  and still before the blueprints CI proved on that version"
else fail "  the blueprints are applied before the version they were proved on"; fi
if before .github/workflows/serve-prod.yml "Put MiConnect's cache timeouts at 0, and refuse its blueprints without them" "Apply MiConnect's blueprints"; then
  pass "a stable sets MiConnect's cache timeouts, and gates on them, BEFORE its blueprints"
else fail "the stable's cache step is missing or comes after the blueprints"; fi
eq "  the step writes, then refuses unless both containers run with them; no status function lets the apply run past it" \
  "$(grep -A6 -F -- "- name: Put MiConnect's cache timeouts at 0" .github/workflows/serve-prod.yml | grep -cE 'deploy-stack.sh (set-caches|caches) --project miconnect$')/$(grep -A1 -F -- "- name: Apply MiConnect's blueprints" .github/workflows/serve-prod.yml | grep -cE 'always\(\)|failure\(\)|!cancelled\(\)')" 2/0
# step_block <workflow> <step name> - that step's lines, up to the next step.
step_block() { awk -v n="- name: $2" 'index($0, n) { on = 1; print; next } on && /^      - name: / { on = 0 } on' "$1"; }
eq "  and the cache step itself carries no if: and no continue-on-error (it always runs, and its failure stops the job)" \
  "$(step_block .github/workflows/serve-prod.yml "Put MiConnect's cache timeouts at 0" | grep -cE '^ +(if|continue-on-error):')" 0
eq "the daily drift job checks production's cache timeouts, red once released" \
  "$(grep -c 'deploy-stack.sh caches --project miconnect$' .github/workflows/scheduled.yml)/$(grep -c 'deploy-stack.sh caches --project miconnect --warn$' .github/workflows/scheduled.yml)" 1/1
# job_env <workflow> <job> - the environment a job runs in (`environment: x` or its `name:`).
job_env() {
  awk -v job="  $2:" '
    $0 == job { in_job = 1; next }
    in_job && /^  [A-Za-z0-9_-]+:[[:space:]]*$/ { exit }
    in_job && /^    environment:/ {
      v = $0; sub(/^    environment:[[:space:]]*/, "", v)
      if (v == "") { getline; v = $0; sub(/^[[:space:]]*name:[[:space:]]*/, "", v) }
      print v; exit
    }
  ' "$1"
}
eq "the drift job runs in the environment of the production deploy it mirrors" \
  "$(job_env .github/workflows/scheduled.yml drift)/$(job_env .github/workflows/serve-prod.yml deploy-to-server)" production/production
eq "  and expires both stacks' rollback copies every day" \
  "$(grep -cF "deploy-stack.sh prune --project \"\$project\"" .github/workflows/scheduled.yml)" 1
eq "a stable keeps a newer MiConnect (--newer keep), a pre-release refuses it (--newer refuse)" \
  "$(grep -c 'deploy-stack.sh deploy --project miconnect --newer keep$' .github/workflows/serve-prod.yml)/$(grep -c 'deploy-stack.sh deploy --project miconnect-test --newer refuse$' .github/workflows/serve-dev.yml)" 1/1
eq "  and the stable applies no blueprint onto a kept newer version (the deploy step's outcome)" \
  "$(grep -A1 -F -- "- name: Apply MiConnect's blueprints" .github/workflows/serve-prod.yml | grep -cF "if: \${{ steps.miconnect-version.outputs.outcome != 'kept-newer' }}")/$(grep -A1 -F -- '- name: Put MiConnect on the pinned authentik version' .github/workflows/serve-prod.yml | grep -c 'id: miconnect-version$')" 1/1

if before .github/workflows/serve-dev.yml "Refuse early what would stop the test MiConnect's upgrade" "Render the dev environment"; then
  pass "a pre-release refuses what would stop the test MiConnect FIRST, before dev's environment is rendered"
else fail "the pre-release's MiConnect preflight is missing or comes after the render"; fi
eq "  with the rehearsal and the preflight of the test stack" \
  "$(grep -c 'deploy-stack.sh rehearsal --project miconnect-test --production miconnect$' .github/workflows/serve-dev.yml)/$(grep -c 'deploy-stack.sh preflight --project miconnect-test --newer refuse$' .github/workflows/serve-dev.yml)" 1/1
if before .github/workflows/serve-prod.yml "Refuse early what would stop MiConnect's upgrade" "Render production's environment"; then
  pass "a stable refuses what would stop MiConnect FIRST, before production's environment is rendered"
else fail "the stable's MiConnect preflight is missing or comes after the render"; fi
eq "the daily job runs the preflight on both stacks, each with its release's --newer" \
  "$(grep -c 'deploy-stack.sh preflight --project miconnect --newer keep' .github/workflows/scheduled.yml)/$(grep -c 'deploy-stack.sh preflight --project miconnect-test --newer refuse' .github/workflows/scheduled.yml)" 1/1
# shellcheck disable=SC2016 # sed's pattern matches the lib's own `${...}`, written literally.
eq "  production's in a job of its own, whose name is the check run the stable's gate 8 reads" \
  "$(grep -A1 -E '^  miconnect-preflight:$' .github/workflows/scheduled.yml | grep -c "name: $(sed -n 's/^MICONNECT_PREFLIGHT_CHECK="\${MICONNECT_PREFLIGHT_CHECK:-\(.*\)}"$/\1/p' .github/scripts/lib/release-preconditions.sh)$")" 1
eq "  and the test stack's rehearsal runs every morning too" \
  "$(grep -c 'deploy-stack.sh rehearsal --project miconnect-test --production miconnect || status=1$' .github/workflows/scheduled.yml)" 1
eq "  and draws no deployment row (deployment: false)" \
  "$(awk '$0 == "  drift:" { j = 1; next } j && /^  [A-Za-z0-9_-]+:[[:space:]]*$/ { exit } j && /^      deployment: false$/ { n++ } END { print n + 0 }' .github/workflows/scheduled.yml)" 1
eq "the blueprints' dry run and apply reach the public log redacted" \
  "$(grep -c 'apply-blueprints.sh dry-run 2>&1 | ak_redact_blueprint_output$' .github/workflows/serve-dev.yml)/$(grep -c 'apply-blueprints.sh apply 2>&1 | ak_redact_blueprint_output$' .github/workflows/serve-prod.yml)" 1/1

echo "the rehearsal verdict:"
eq "production already on the pin: ok" "$(ak_rehearsal_verdict 2026.8.5 2026.7.0 2026.8.5)" ok
eq "the test stack on production's version: ok" "$(ak_rehearsal_verdict 2026.8.0 2026.8.0 2026.8.5)" ok
case "$(ak_rehearsal_verdict 2026.8.0 2026.7.0 2026.8.5)" in fail:*2026.7.0*2026.8.0*) pass "another version than production's: fail, naming both" ;; *) fail "a rehearsal from another version passes" ;; esac

echo "the base URL verdict (authentik 2026.11 does not start without one):"
eq "an upgrade that does not cross 2026.11: ok, whatever the probe" "$(ak_base_url_verdict 2026.8.5 2026.8.6 empty '')" ok
eq "an upgrade within 2026.11: ok" "$(ak_base_url_verdict 2026.11.0 2026.11.1 empty '')" ok
case "$(ak_base_url_verdict latest 2026.11.0 valid 'empty::empty:')" in refuse:*"not a version"*) pass "a running tag that is not a version: refused (fail closed)" ;; *) fail "a non-version running tag passes" ;; esac
case "$(ak_base_url_verdict 2026.8.6 main valid 'empty::empty:')" in refuse:*) pass "a pin that is not a version: refused (fail closed)" ;; *) fail "a non-version pin passes" ;; esac
eq "crossing, a valid Base URL setting: ok (2026.11 keeps it)" "$(ak_base_url_verdict 2026.8.6 2026.11.0 empty 'valid:ab:empty:')" ok
case "$(ak_base_url_verdict 2026.8.6 2026.11.0 valid 'invalid:ab:valid:cd')" in refuse:*"system setting is set but is not"*) pass "crossing, an invalid setting: refused, whatever is rendered (2026.11 keeps a set one)" ;; *) fail "an invalid set Base URL passes" ;; esac
eq "crossing, no setting, the rendered value valid: ok (the env source)" "$(ak_base_url_verdict 2026.8.6 2026.11.0 valid 'empty::empty:')" ok
case "$(ak_base_url_verdict 2026.8.6 2026.11.0 invalid 'empty::valid:cd')" in refuse:*"would write"*) pass "crossing, the rendered value invalid: refused, the outpost NOT read (2026.11 discards the variable without reading it)" ;; *) fail "an invalid rendered value falls back to the outpost" ;; esac
eq "crossing, nothing rendered, a valid outpost host: ok" "$(ak_base_url_verdict 2026.8.6 2026.11.0 empty 'empty::valid:cd')" ok
case "$(ak_base_url_verdict 2026.8.6 2026.11.0 empty 'empty::invalid:cd')" in refuse:*"discard it"*) pass "crossing, nothing rendered, an invalid outpost host: refused" ;; *) fail "an invalid outpost host passes" ;; esac
case "$(ak_base_url_verdict 2026.8.6 2026.11.0 empty 'empty::empty:')" in refuse:*MICONNECT_BASE_URL*) pass "crossing with none: refused, naming the secret that lifts it" ;; *) fail "crossing 2026.11 without a base URL passes" ;; esac
for probe in '' garbage 'maybe::empty:' 'empty::'; do
  case "$(ak_base_url_verdict 2026.8.6 2026.12.0 valid "$probe")" in refuse:*"could not be read"*) pass "the probe '$probe': refused, never taken as present" ;; *) fail "the probe '$probe' passes" ;; esac
done
echo "the base URL's shapes (authentik's normalize_base_url, then its validator):"
for v in "https://id.example.test" "http://id.example.test:9000" "  https://id.example.test//  " "HTTPS://id.example.test/path"; do
  if ak_base_url_renderable "$(ak_base_url_normal "$v")"; then pass "'$v' is rendered"; else fail "'$v' is refused"; fi
done
# shellcheck disable=SC2016 # a literal $ is the shape refused
for v in "id.example.test" "   " "" "ftp://id.example.test" "https://" "https:///path" 'https://id.example.test/$x' 'https://id.example.test/#a' "https://id.example.test/a b"; do
  if ak_base_url_renderable "$(ak_base_url_normal "$v")"; then fail "'$v' is rendered"; else pass "'$v' is refused"; fi
done
eq "normalized: whitespace around, then trailing slashes, dropped" "$(ak_base_url_normal '  https://a.test/b//  ')" https://a.test/b
eq "the .env line appended when absent, the rest untouched" "$(printf 'A=1\nB=2\n' | ak_env_set_base_url https://a.test | tr '\n' ' ')" "A=1 B=2 AUTHENTIK_WEB__BASE_URL=https://a.test "
eq "rewritten in place, export kept, a later copy dropped, a comment untouched" \
  "$(printf '# AUTHENTIK_WEB__BASE_URL=\nexport AUTHENTIK_WEB__BASE_URL=old\nA=1\nAUTHENTIK_WEB__BASE_URL=x\n' | ak_env_set_base_url https://a.test | tr '\n' '|')" \
  "# AUTHENTIK_WEB__BASE_URL=|export AUTHENTIK_WEB__BASE_URL=https://a.test|A=1|"
eq "no note when the setting is empty and the outpost names the rendered value" "$(ak_base_url_notes cd 'empty::valid:cd' | grep -c .)" 0
eq "one note per differing value" "$(ak_base_url_notes zz 'valid:ab:valid:cd' | grep -c .)" 2
case "$(ak_rehearsal_verdict 2026.8.0 2026.8.5 2026.8.5)" in expected:*) pass "already on the pin while production runs an older one: expected (the window between an alpha and its stable), not a warning" ;; *) fail "the normal alpha-to-stable window is not 'expected'" ;; esac
case "$(ak_rehearsal_verdict 2026.9.0 2026.8.5 2026.8.5)" in warn:*) pass "already on the pin while production runs a NEWER one: a warning" ;; *) fail "production newer than the pin is not a warning" ;; esac
case "$(ak_rehearsal_verdict latest 2026.8.5 2026.8.5)" in warn:*) pass "already on the pin while production's tag is not a version: a warning, never 'expected'" ;; *) fail "an unparsable production tag is called expected" ;; esac
case "$(ak_rehearsal_verdict '' 2026.8.0 2026.8.5)" in fail:*) pass "an unreadable tag: fail" ;; *) fail "an unreadable tag passes" ;; esac

echo "a HELD blueprint's notice survives the redaction (it names a file, never a value):"
eq "  kept whole" "$(printf '::warning title=MiConnect blueprint HELD::held/90-x.yaml is NOT applied - held by the user\x27s decision, see docs/wiki/backlog.md\n' | ak_redact_blueprint_output | grep -c '^::warning title=MiConnect blueprint HELD::held/90-x.yaml is NOT applied')" 1

echo "the blueprint drift report fails on a hand edit and passes on none:"
cat >"$tmp/applier-drift" <<'EOF'
#!/usr/bin/env bash
echo '[miconnect-blueprints] CHANGED  50-providers.yaml#04 authentik_providers_oauth2.oauth2provider .redirect_uris: ["https://private.example/cb"] -> []'
echo '[miconnect-blueprints] CHANGED  odd-shape: "private-value"'
echo '[miconnect-blueprints] 2 change(s)'
EOF
# shellcheck disable=SC2016 # the applier's own `$2`, written literally into it.
printf '#!/usr/bin/env bash\necho "$2" >"%s"\necho "[miconnect-blueprints] 0 change(s)"\n' "$tmp/applier-container" >"$tmp/applier-clean"
# The worker is found by its compose labels, through the fake docker of the stack above.
fake_reset "$pin" "$pin_tag"
PATH="$tmp/bin:$PATH" bash infrastructure/authentik/blueprint-drift.sh "$tmp/applier-clean" >/dev/null 2>&1
eq "no change: exit 0" "$?" 0
eq "  the dry run ran in the worker found by its compose labels" "$(cat "$tmp/applier-container" 2>/dev/null)" worker-id
out="$(PATH="$tmp/bin:$PATH" bash infrastructure/authentik/blueprint-drift.sh "$tmp/applier-drift" 2>&1)"
eq "a change: exit 1" "$?" 1
eq "  the object and field that changed are printed" "$(grep -c 'CHANGED  50-providers.yaml#04 authentik_providers_oauth2.oauth2provider .redirect_uris$' <<<"$out")" 1
eq "  their values are not, nor a line of an unexpected shape" "$(grep -c 'private' <<<"$out")" 0
fake_reset "$pin" "$pin_tag"; : >"$S/worker"
out="$(PATH="$tmp/bin:$PATH" bash infrastructure/authentik/blueprint-drift.sh "$tmp/applier-clean" 2>&1)"
eq "no running worker in project miconnect: exit 1, no verdict" "$?/$(grep -c '^::error.*expected exactly one running worker' <<<"$out")" 1/1

echo
if [ "$failures" -ne 0 ]; then
  echo "$failures of $checks checks FAILED"
  exit 1
fi
echo "all $checks checks passed"
cd "$root" || true
