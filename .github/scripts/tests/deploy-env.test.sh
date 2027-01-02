#!/usr/bin/env bash
#
# Self-tests for infrastructure/deploy/render-env.sh and its manifest.
#
# THE ASSERTION THIS FILE EXISTS FOR is the first group, and its DIRECTION reversed on 2026-09-24.
# It used to derive the expected key set from `serve-prod.yml`, because 277 lines of inlined shell
# there were the thing that wrote production's .env. That job calls `render-env.sh` now, so the
# manifest is the source of truth and both workflows are what must keep up: a manifest row whose
# secret a workflow never passes resolves to EMPTY, and the service reads the template default in
# silence - the exact shape of defect this repository keeps paying for. The failure mode of a guard
# list is an ABSENCE, so neither side of the comparison may be hand-written.
#
# The second group is the isolation property, and it is the reason the dev environment is allowed to
# exist at all: with EVERY production secret present in the environment and no dev secret, the dev
# render must refuse and write nothing. `cd-dev.yml` failed exactly this - it read the bare secret
# names, so dev silently inherited production's JWT_SECRET, and a shared signing secret makes a
# token minted by either environment valid in the other.
#
# `set -e` is deliberately NOT used: every assertion below reports and continues, so one failure
# does not hide the other twenty.

set -uo pipefail

cd "$(dirname "$0")/../../.." || exit 1

RENDER="infrastructure/deploy/render-env.sh"
MANIFEST="infrastructure/deploy/env-manifest.tsv"
# THE ESTATE WORKFLOWS ARE TWO FILES SINCE 2026-09-07. `deploy.yml` held the build jobs AND both
# estates behind a `phase` switch and was called twice, which drew every job of the other call as
# a structurally impossible skipped row; it is `build.yml` + `serve-dev.yml` + `serve-prod.yml`
# now. Production's `.env` is rendered in serve-prod; the DEV_ secrets are passed in serve-dev.
CD_PROD="./.github/workflows/serve-prod.yml"
CD_DEV="./.github/workflows/serve-dev.yml"

PASS=0
FAIL=0
pass() {
  PASS=$((PASS + 1))
  printf '  ok   %s\n' "$1"
}
fail() {
  FAIL=$((FAIL + 1))
  printf '  FAIL %s\n' "$1"
}

TMP="$(mktemp -d "${TMPDIR:-/tmp}/deploy-env-test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

# The full set of dev secrets, so a test can render dev successfully and then remove ONE.
dev_env() {
  printf '%s\n' \
    DEV_JWT_SECRET=devjwt \
    DEV_ACCESS_TOKEN_PUBLIC_KEY=devpub \
    DEV_ACCESS_TOKEN_SIGNING_KEY=devsign \
    DEV_CANAQUIZ_GUEST_TOKEN_SECRET=dev-canaquiz_guest_token_secret \
    DEV_MEDIA_ERASED_OWNER_SECRET=dev-media_erased_owner_secret \
    DEV_USAGE_KEY_SECRET=dev-usage_key_secret \
    DEV_VSS_WORK_SECRET=dev-vss_work_secret \
    DEV_AUTHENTIK_URL=https://auth.dev \
    DEV_AUTHENTIK_CLIENT_ID=devcid \
    DEV_AUTHENTIK_CLIENT_SECRET=devcsec \
    DEV_BASE_URL=https://dev.canari-emse.fr \
    DEV_POSTGRES_USER=canari \
    DEV_POSTGRES_PASSWORD=devpw \
    DEV_GARAGE_RPC_SECRET=d1 \
    DEV_GARAGE_ADMIN_TOKEN=d2 \
    DEV_GARAGE_ACCESS_KEY_ID=d3 \
    DEV_GARAGE_SECRET_ACCESS_KEY=d4 \
    DEV_CHANNELS_ENCRYPTION_SECRET=d5 \
    DEV_INTERNAL_SHARED_SECRET=d6 \
    DEV_CALL_ROOM_SECRET=d7 \
    DEV_AGENDA_SIGNING_KEY=d8-0123456789abcdef0123456789abcdef \
    DEV_LIVE_REPORT_SIGNING_KEY=d9-0123456789abcdef0123456789abcdef \
    DEV_LYDIA_KEY_ENCRYPTION_SECRET=d10-0123456789abcdef0123456789abcde \
    DEV_TIMETABLE_KEY_ENCRYPTION_SECRET=d13-0123456789abcdef0123456789abcde \
    DEV_LIVE_KEY_ENCRYPTION_SECRET=d11-0123456789abcdef0123456789abcde \
    DEV_AVATAR_TOKEN_SECRET=d12-0123456789abcdef0123456789abcde \
    DEV_PIN_VERIFIER_PEPPER=d14-0123456789abcdef0123456789abcde \
    DEV_SCHOOL_MAIL_DIGEST_KEY=d13-0123456789abcdef0123456789abcde
}

prod_env() {
  printf '%s\n' \
    JWT_SECRET=prodjwt \
    ACCESS_TOKEN_PUBLIC_KEY=prodpub \
    ACCESS_TOKEN_SIGNING_KEY=prodsign \
    CANAQUIZ_GUEST_TOKEN_SECRET=prod-canaquiz_guest_token_secret \
    MEDIA_ERASED_OWNER_SECRET=prod-media_erased_owner_secret \
    USAGE_KEY_SECRET=prod-usage_key_secret \
    VSS_WORK_SECRET=prod-vss_work_secret \
    AUTHENTIK_URL=https://auth.prod \
    AUTHENTIK_CLIENT_ID=prodcid \
    AUTHENTIK_CLIENT_SECRET=prodcsec \
    BASE_URL=https://canari-emse.fr \
    POSTGRES_USER=canari \
    POSTGRES_PASSWORD=prodpw \
    GARAGE_RPC_SECRET=p1 \
    GARAGE_ADMIN_TOKEN=p2 \
    GARAGE_ACCESS_KEY_ID=p3 \
    GARAGE_SECRET_ACCESS_KEY=p4 \
    CHANNELS_ENCRYPTION_SECRET=p5 \
    INTERNAL_SHARED_SECRET=p6 \
    CALL_ROOM_SECRET=p7 \
    AGENDA_SIGNING_KEY=p8-0123456789abcdef0123456789abcdef \
    LIVE_REPORT_SIGNING_KEY=p9-0123456789abcdef0123456789abcdef \
    LYDIA_KEY_ENCRYPTION_SECRET=p10-0123456789abcdef0123456789abcde \
    TIMETABLE_KEY_ENCRYPTION_SECRET=p13-0123456789abcdef0123456789abcde \
    LIVE_KEY_ENCRYPTION_SECRET=p11-0123456789abcdef0123456789abcde \
    AVATAR_TOKEN_SECRET=p12-0123456789abcdef0123456789abcde \
    PIN_VERIFIER_PEPPER=p14-0123456789abcdef0123456789abcde \
    SCHOOL_MAIL_DIGEST_KEY=p13-0123456789abcdef0123456789abcde \
    LYDIA_ENV=production
}

# Run the renderer with an explicit environment built from the lines on stdin.
render() {
  local environment="$1" out="$2"
  shift 2
  env -i \
    PATH="$PATH" \
    TMPDIR="${TMPDIR:-/tmp}" \
    "$@" \
    bash "$RENDER" --environment "$environment" --domain canari-emse.fr --out "$out" 2>&1
}

manifest_rows() {
  awk -F'\t' '!/^#/ && NF==5 { print }' "$MANIFEST"
}

manifest_field() {
  # $1 = key, $2 = column number
  manifest_rows | awk -F'\t' -v k="$1" -v c="$2" '$1 == k && !seen { print $c; seen = 1 }'
}

# ═════════════════════════════════════════════════════════════════════════════
printf '\nserve-prod.yml passes every production secret the manifest asks for - DERIVED\n'
# ═════════════════════════════════════════════════════════════════════════════

# THE DIRECTION CHANGED WITH THE JOB, AND THE ASSERTION GOT STRONGER (2026-09-24). This used to
# read `upsert_env_var "KEY"` calls out of 277 lines of inlined shell and check that the manifest
# carried each one. `serve-prod.yml` calls `render-env.sh` now, so the manifest is the source and
# the workflow is what must keep up - the direction the dev block below has always used.
#
# IT ASSERTS THE VARIABLE NAME, NOT MERELY THAT THE SECRET IS MENTIONED, and that is what this
# conversion needed. `render-env.sh` reads the SOURCE column verbatim for production, while the old
# inlined block named its variables after the KEY they rendered: `AUTHENTIK_BASE_URL` carried
# `secrets.AUTHENTIK_URL`, and `FRONTEND_URL` carried `secrets.BASE_URL`. Moved across unchanged,
# both would have left a `required` row resolving to EMPTY and failed the first production deploy
# after the conversion. A check that merely looked for `secrets.AUTHENTIK_URL` somewhere in the
# file would have passed it.
if [ ! -f "$CD_PROD" ]; then
  fail "serve-prod.yml not found at $CD_PROD - the derivation below has no source"
else
  want_prod="$(manifest_rows | awk -F'\t' '$2 != "skip" && $4 ~ /^secret:/ { sub(/^secret:/, "", $4); print $4 }' | sort -u)"
  absent=""
  misnamed=""
  while read -r name; do
    [ -z "$name" ] && continue
    if ! grep -q "secrets\.${name} }}" "$CD_PROD"; then
      absent="$absent $name"
    elif ! grep -q "^ *${name}: \${{ secrets\.${name} }}$" "$CD_PROD"; then
      misnamed="$misnamed $name"
    fi
  done <<<"$want_prod"
  if [ -n "$absent" ]; then
    fail "serve-prod.yml never passes these production secrets, so render-env.sh resolves them to empty:$absent"
  elif [ -n "$misnamed" ]; then
    fail "serve-prod.yml passes these secrets under a variable name render-env.sh does not read:$misnamed"
  else
    pass "serve-prod.yml passes all $(printf '%s\n' "$want_prod" | wc -l | tr -d ' ') production secrets, each under the name render-env.sh reads"
  fi
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nserve-dev.yml passes every dev secret the manifest asks for - also DERIVED\n'
# ═════════════════════════════════════════════════════════════════════════════

# The other direction of the same problem. `render-env.sh` reads `DEV_<NAME>` from its environment,
# and GitHub only puts a secret there if the workflow names it - so a manifest row whose secret
# `serve-dev.yml` never passes resolves to EMPTY. For a `required` row that fails the deploy loudly, which
# is the correct direction; for a `warn` row it degrades silently, which is not. Either way the fix
# is one line in `serve-dev.yml`, and this is what says so at CI time rather than at deploy time.
if [ -f "$CD_DEV" ]; then
  want_dev="$(manifest_rows | awk -F'\t' '$3 != "skip" && $4 ~ /^secret:/ { sub(/^secret:/, "", $4); print "DEV_" $4 }' | sort -u)"
  absent=""
  while read -r name; do
    [ -z "$name" ] && continue
    grep -q "secrets\.${name} }}" "$CD_DEV" || absent="$absent $name"
  done <<<"$want_dev"
  if [ -n "$absent" ]; then
    fail "serve-dev.yml never passes these dev secrets, so render-env.sh resolves them to empty:$absent"
  else
    pass "serve-dev.yml passes all $(printf '%s\n' "$want_dev" | wc -l | tr -d ' ') dev secrets the manifest names"
  fi

  # And the reverse, which is the one that would leak: a bare production secret name inside the dev
  # deploy job. The whole isolation rests on dev's job seeing DEV_ names ONLY.
  dev_job="$(awk '/^  deploy-dev:/{f=1} f && /^  [a-z-]+:$/ && !/^  deploy-dev:/{f=0} f' "$CD_DEV")"
  if [ -z "$dev_job" ]; then
    fail "could not locate the deploy-dev job in serve-dev.yml to audit its secret references"
  else
    bare="$(printf '%s' "$dev_job" | grep -oE 'secrets\.[A-Z_0-9]+' | sed 's/secrets\.//' |
      grep -vE '^(DEV_|GITHUB_TOKEN$)' | sort -u | tr '\n' ' ')"
    if [ -n "$bare" ]; then
      fail "the deploy-dev job references production secrets by their bare name: $bare"
    else
      pass "the deploy-dev job references DEV_ secrets only"
    fi
  fi
fi

# =============================================================================
printf '\na variable only the dev compose reads must be carried by the manifest\n'
# =============================================================================

# `render-env.sh` REBUILDS infrastructure/.env from the template and the manifest on every deploy, so a
# value hand-edited into the box's file is wiped by the next one (the dev avatar override's EXTRA list
# nearly shipped that way, 2026-11-09). A `${VAR}` the dev compose reads and production's does not is a
# dev-only knob: its only durable source is a manifest row. DERIVED from the two compose files; the one
# name allowed outside the manifest is FRONTEND_TAG, which deploy-environment.sh exports itself.
compose_refs() { grep -oE '\$\{[A-Z][A-Z0-9_]*' "$1" | sed 's/^\${//' | sort -u; }
manifest_keys="$(manifest_rows | awk -F'\t' '{ print $1 }' | sort -u)"
dev_only_unmanaged="$(comm -23 <(compose_refs infrastructure/docker-compose.dev.yml) <(compose_refs infrastructure/docker-compose.prod.yml) |
  comm -23 - <(printf '%s\n' "$manifest_keys") | grep -vx 'FRONTEND_TAG' | tr '\n' ' ' || true)"
if [ -z "${dev_only_unmanaged// /}" ]; then
  pass "every variable only the dev compose reads is a manifest row, so a deploy cannot wipe it"
else
  fail "docker-compose.dev.yml reads variables no manifest row carries (render-env.sh would never write them): $dev_only_unmanaged"
fi
# And the avatar override's list specifically stays dev-only, optional and sourced from the DEV_ secret.
if [ "$(manifest_field AVATAR_OVERRIDE_EXTRA 2)" = "skip" ] && [ "$(manifest_field AVATAR_OVERRIDE_EXTRA 3)" = "warn" ]; then
  pass "AVATAR_OVERRIDE_EXTRA is skipped in production and optional (warn) on dev"
else
  fail "AVATAR_OVERRIDE_EXTRA must be skip in production and warn on dev"
fi
# The upload key's restore origin is DEV ONLY: skipped in the production manifest and absent from the
# production compose and workflow, so production accepts the Play key only.
if [ "$(manifest_field ANDROID_UPLOAD_KEY_SHA256 2)" = "skip" ] &&
  ! grep -q 'ANDROID_UPLOAD_KEY_SHA256' infrastructure/docker-compose.prod.yml &&
  ! grep -q 'ANDROID_UPLOAD_KEY_SHA256' .github/workflows/serve-prod.yml &&
  grep -q 'ANDROID_UPLOAD_KEY_SHA256' infrastructure/docker-compose.dev.yml; then
  pass "ANDROID_UPLOAD_KEY_SHA256 is skipped in production and reaches the dev compose only"
else
  fail "ANDROID_UPLOAD_KEY_SHA256 must be skip in production, absent from prod compose and serve-prod, present in dev compose"
fi

# Behavioural: a production render with the upload key present in its environment must not write it,
# while dev (reading DEV_ANDROID_UPLOAD_KEY_SHA256) does - the control proving the probe can see it.
upload_probe="${TMP}/upload-key-prod.env"
# shellcheck disable=SC2046 # each line is one VAR=value assignment
render prod "$upload_probe" $(prod_env) ANDROID_UPLOAD_KEY_SHA256=AB:CD:EF DEV_ANDROID_UPLOAD_KEY_SHA256=AB:CD:EF >"$TMP/upload-key-prod.log" 2>&1 || true
upload_probe_dev="${TMP}/upload-key-dev.env"
# shellcheck disable=SC2046
render dev "$upload_probe_dev" $(dev_env) DEV_ANDROID_UPLOAD_KEY_SHA256=AB:CD:EF >"$TMP/upload-key-dev.log" 2>&1 || true
if [ -f "$upload_probe" ] && [ -f "$upload_probe_dev" ] &&
  ! grep -q '^ANDROID_UPLOAD_KEY_SHA256=.\+' "$upload_probe" &&
  grep -q '^ANDROID_UPLOAD_KEY_SHA256=AB:CD:EF' "$upload_probe_dev"; then
  pass "a production render never writes ANDROID_UPLOAD_KEY_SHA256, even when it is in the environment; dev does"
else
  fail "production must not render ANDROID_UPLOAD_KEY_SHA256 (and dev must) - see $TMP/upload-key-*.log"
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nthe two estates never publish the same host port\n'
# ═════════════════════════════════════════════════════════════════════════════

# THIS SECTION USED TO ASSERT THE WRONG THING, AND THE BUG IT MISSED SHIPPED. It read the four files
# that NAME the dev frontend port and confirmed they all said 3080. They did. The value that actually
# reached dev's .env came from a fifth file none of them was compared against -
# `infrastructure/.env.example`, which declares production's 8080 - because the override in serve-dev.yml
# was written `grep -q '^KEY=' .env || echo KEY=3080`, and the key is never absent from a file
# rendered FROM that template. Four declarations agreeing is not the port the estate gets.
#
# So this asks the RENDERED .env instead. Both estates live on one machine and a published port is
# machine-wide, so the property is not "dev says 3080" - it is "these two never collide", which is
# true or false about the outcome and cannot be satisfied by a comment.
# shellcheck disable=SC2046 # word splitting is the point: each line is one VAR=value assignment
render prod "$TMP/ports-prod.env" $(prod_env) >"$TMP/ports-prod.log" 2>&1 || true
# shellcheck disable=SC2046
render dev "$TMP/ports-dev.env" $(dev_env) $(prod_env) >"$TMP/ports-dev.log" 2>&1 || true

port_of() {
  # $1 = rendered file, $2 = key
  grep -E "^$2=" "$1" 2>/dev/null | tail -1 | cut -d= -f2- || true
}

for key in FRONTEND_HOST_PORT GARAGE_API_HOST_PORT GARAGE_ADMIN_HOST_PORT; do
  pp="$(port_of "$TMP/ports-prod.env" "$key")"
  dp="$(port_of "$TMP/ports-dev.env" "$key")"
  if [ -z "$pp" ] || [ -z "$dp" ]; then
    fail "$key is missing from a rendered .env (prod='$pp' dev='$dp') - nothing decides it per environment"
  elif [ "$pp" = "$dp" ]; then
    fail "$key renders to $pp for BOTH estates - they share one machine, so one of them cannot bind it"
  else
    pass "$key differs between the estates (prod $pp, dev $dp)"
  fi
done

# THE LIVE SWITCH IS OPEN ON BOTH ESTATES since the production flip (owner, 2026-10-30), read from
# the RENDERED files for the reason the ports are: the compose default is `false`, so a render that
# dropped the key would look right in every file but the one the estate reads. What closes lives on
# an estate is the runtime `platform_config.lives_mode` (docs/wiki/services/lives.md).
live_prod="$(port_of "$TMP/ports-prod.env" LIVE_ENABLED)"
live_dev="$(port_of "$TMP/ports-dev.env" LIVE_ENABLED)"
if [ "$live_prod" = "true" ] && [ "$live_dev" = "true" ]; then
  pass "LIVE_ENABLED renders true on production and on dev"
else
  fail "LIVE_ENABLED renders prod='$live_prod' dev='$live_dev' - both estates must be true (lives_mode is the runtime switch)"
fi

# THE LYDIA RECONCILIATION SWITCH: ON on both estates since the measurement of 2026-12-17
# (docs/wiki/lydia-api.md section 7); a regression to false on either fails here.
reconcile_prod="$(port_of "$TMP/ports-prod.env" LYDIA_RECONCILE_ENABLED)"
reconcile_dev="$(port_of "$TMP/ports-dev.env" LYDIA_RECONCILE_ENABLED)"
if [ "$reconcile_prod" = "true" ] && [ "$reconcile_dev" = "true" ]; then
  pass "LYDIA_RECONCILE_ENABLED renders true on production and on dev"
else
  fail "LYDIA_RECONCILE_ENABLED renders prod='$reconcile_prod' dev='$reconcile_dev' - both must be true"
fi

# THE MAIL RELAY SWITCH: ON on both estates since the owner's decision of 2026-12-05 (the RENATER
# limits re-measure was dropped, docs/wiki/mail-client.md D12); a regression to false fails here.
relay_prod="$(port_of "$TMP/ports-prod.env" MAIL_RELAY_ENABLED)"
relay_dev="$(port_of "$TMP/ports-dev.env" MAIL_RELAY_ENABLED)"
if [ "$relay_prod" = "true" ] && [ "$relay_dev" = "true" ]; then
  pass "MAIL_RELAY_ENABLED renders true on production and on dev"
else
  fail "MAIL_RELAY_ENABLED renders prod='$relay_prod' dev='$relay_dev' - both must be true"
fi

# THE KEY-GROUP SHARED-PAYLOAD WRITER: dev on, production after the GAP-4 row passes with the writer
# on (docs/wiki/services/chat-delivery-mls-key-group-frames.md). Turning production on is a
# deliberate edit of this expectation.
shared_prod="$(port_of "$TMP/ports-prod.env" QUEUED_PAYLOAD_SHARED_WRITES)"
shared_dev="$(port_of "$TMP/ports-dev.env" QUEUED_PAYLOAD_SHARED_WRITES)"
if [ "$shared_prod" = "false" ] && [ "$shared_dev" = "true" ]; then
  pass "QUEUED_PAYLOAD_SHARED_WRITES renders false on production and true on dev"
else
  fail "QUEUED_PAYLOAD_SHARED_WRITES renders prod='$shared_prod' dev='$shared_dev' - must be false and true"
fi

# AND NEITHER ESTATE MAY ASK FOR A PORT THE SHARED HOST HAS ALREADY GIVEN AWAY. The loop above
# asserts that prod and dev do not collide with EACH OTHER, which is what the 2026-09-01 defect was
# - and it is not what the 2026-09-25 outage was. Production asked for 8080, another local service
# had held 127.0.0.1:8080 since 2026-09-22, and the frontend container could not bind at all: the
# first automated production deploy after the move to the shared host took production down.
#
# This list is MEASURED on that host, not assumed, and it is the only thing here that can go stale.
# Re-measure it with `ss -lntp` on the target and correct it; a port removed from the host belongs
# out of this list, and a new listener belongs in it. It cannot be derived - the machine is not
# ours and CI cannot reach it.
# One line per port, "<port> <reason>", looked up with awk - no dynamic variable names, no loop
# whose result would have to escape a subshell.
reserved_host_ports() {
  cat <<'PORTS'
22 the host's ssh service
80 the host nginx, which fronts every vhost on the host
443 the host nginx, which fronts every vhost on the host
8080 a host security service
PORTS
}

for env_name in prod dev; do
  for key in FRONTEND_HOST_PORT GARAGE_API_HOST_PORT GARAGE_ADMIN_HOST_PORT; do
    value="$(port_of "$TMP/ports-$env_name.env" "$key")"
    [ -n "$value" ] || continue
    why="$(reserved_host_ports | awk -v p="$value" '$1 == p { $1 = ""; sub(/^ /, ""); print }')"
    if [ -n "$why" ]; then
      fail "$env_name asks for host port $value, which belongs to $why on the shared host - the container cannot bind it and the estate will not come up"
    else
      pass "$env_name's $key ($value) is not a port the shared host has already given away"
    fi
  done
done

# THE TEMPLATE MUST NOT BE WHAT DECIDES, which is the defect above stated as a property: dev's
# rendered value has to differ from what `.env.example` says, because the template carries
# production's numbers and dev's file is built from it.
tmpl_front="$(grep -E '^FRONTEND_HOST_PORT=' infrastructure/.env.example | tail -1 | cut -d= -f2- || true)"
dev_front="$(port_of "$TMP/ports-dev.env" FRONTEND_HOST_PORT)"
if [ -n "$tmpl_front" ] && [ "$tmpl_front" = "$dev_front" ]; then
  fail "dev rendered FRONTEND_HOST_PORT=$dev_front, exactly what .env.example says - the template is deciding, so nothing overrode it for dev"
else
  pass "the template's FRONTEND_HOST_PORT ($tmpl_front) does not decide dev's ($dev_front)"
fi

# AND EVERY DECLARATION IS HELD AGAINST THE RENDERED VALUE, not against the other declarations. The
# compose default and the refresh probe are what break if dev's port moves, and comparing them to the
# OUTCOME is precisely what the old version of this section failed to do. Nothing here can tell
# whether the cloudflared tunnel agrees - that lives in Cloudflare's configuration.
declared=""
add_declared() {
  if [ -z "$2" ]; then fail "could not read the dev host port from $1"; else declared="$declared $1=$2"; fi
}
add_declared "docker-compose.dev.yml" \
  "$(grep -oE '\$\{FRONTEND_HOST_PORT:-[0-9]+\}' infrastructure/docker-compose.dev.yml | sed -n 1p |
    grep -oE '[0-9]+' || true)"
add_declared "deploy-environment.sh" \
  "$(grep -A4 '^dev)' infrastructure/deploy/deploy-environment.sh |
    grep -oE 'DEFAULT_FRONTEND_PORT=[0-9]+' | grep -oE '[0-9]+' || true)"
add_declared "scheduled.yml" \
  "$(grep -oE '127\.0\.0\.1:[0-9]+/api/version' .github/workflows/scheduled.yml | sed -n 1p |
    grep -oE ':[0-9]+' | tr -d ':' || true)"

disagree=""
# shellcheck disable=SC2086 # deliberate word splitting over the accumulated label=value pairs
for pair in $declared; do
  case "$pair" in *"=$dev_front") ;; *) disagree="$disagree $pair" ;; esac
done
if [ -n "$disagree" ]; then
  fail "these name a dev port other than the $dev_front the render produces:$disagree"
else
  pass "every declaration agrees with the RENDERED dev port ($dev_front):$declared"
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nthe manifest is well formed\n'
# ═════════════════════════════════════════════════════════════════════════════

bad_cols="$(awk -F'\t' '!/^#/ && NF>0 && NF!=5 { print NR }' "$MANIFEST" | tr '\n' ' ')"
if [ -n "$bad_cols" ]; then
  fail "lines with a column count other than 5 (a space instead of a tab?): $bad_cols"
else
  pass "every row has exactly 5 tab-separated columns"
fi

bad=""
while IFS=$'\t' read -r key prod dev source _note; do
  case "$prod" in required | warn | silent | skip | literal | computed) ;; *) bad="$bad $key(prod=$prod)" ;; esac
  case "$dev" in required | warn | silent | skip | literal | computed) ;; *) bad="$bad $key(dev=$dev)" ;; esac
  case "$source" in secret:* | literal:* | host:* | var:* | computed) ;; *) bad="$bad $key(source=$source)" ;; esac
done < <(manifest_rows)
if [ -n "$bad" ]; then
  fail "rows with an unknown disposition or source:$bad"
else
  pass "every disposition and source is one render-env.sh knows"
fi

dupes="$(manifest_rows | cut -f1 | sort | uniq -d | tr '\n' ' ')"
if [ -n "$dupes" ]; then
  fail "duplicate keys, so which row wins depends on file order: $dupes"
else
  pass "no key appears twice"
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nproduction renders what production is serving\n'
# ═════════════════════════════════════════════════════════════════════════════

out="$TMP/prod.env"
# shellcheck disable=SC2046 # word splitting is the point: each line is one VAR=value assignment
render prod "$out" $(prod_env) >"$TMP/prod.log"
if [ ! -f "$out" ]; then
  fail "a complete production environment did not render at all"
  cat "$TMP/prod.log"
else
  pass "a complete production environment renders"

  got="$(grep '^ALLOW_ORIGIN=' "$out" | sed -n 1p)"
  # THE LIST PRODUCTION SERVES, stated outright: its public names and the three WebView spellings,
  # and no loopback origin (the list read off the running estate on 2026-09-24, less the dev-server
  # pair, which is a client of the dev and local estates only).
  # This used to compare against the value `serve-prod.yml` computed inline, which was the right
  # check while the conversion to `render-env.sh` was still ahead; that shell is gone, and a
  # renderer compared to itself asserts nothing. Every entry is a Canari client, and dropping one
  # costs that client the gateway with no server-side error to show for it, so the list is worth
  # stating outright rather than deriving.
  want="ALLOW_ORIGIN=https://canari-emse.fr,https://dev.canari-emse.fr,http://tauri.localhost,https://tauri.localhost,tauri://localhost"
  if [ "$got" = "$want" ]; then
    pass "ALLOW_ORIGIN is the exact list production serves"
  else
    fail "ALLOW_ORIGIN changed"
    printf '       production: %s\n       render: %s\n' "$want" "$got"
  fi

  # AND THE LEGACY APEX MUST SURVIVE THE SECRET MOVING, which is the case the assertion above
  # cannot see: it renders with BASE_URL still naming `canari-emse.fr`, so the deduplication in
  # `compute_allow_origin` collapses both apexes into the five-entry list production serves today
  # and the change is invisible. The moment BASE_URL names the canonical apex, dropping the legacy
  # one would shut the gateway to every browser still on the old host - with no server-side error.
  canon_out="$TMP/allow-origin-canonical.env"
  # shellcheck disable=SC2046 # word splitting is the point: each line is one VAR=value assignment
  render prod "$canon_out" $(prod_env) BASE_URL=https://canari.emse.fr >"$TMP/canon.log" 2>&1 || true
  canon_got="$(grep '^ALLOW_ORIGIN=' "$canon_out" 2>/dev/null | sed -n 1p)"
  canon_want="ALLOW_ORIGIN=https://canari.emse.fr,https://canari-emse.fr,https://dev.canari-emse.fr,http://tauri.localhost,https://tauri.localhost,tauri://localhost"
  if [ "$canon_got" = "$canon_want" ]; then
    pass "with BASE_URL on the canonical apex, BOTH public names are allowed"
  else
    fail "the canonical apex renders an ALLOW_ORIGIN that is not both names"
    printf '       want: %s
       got:  %s
' "$canon_want" "$canon_got"
  fi

  if grep -q '^CALL_E2E_ENCRYPTION=false$' "$out"; then
    pass "CALL_E2E_ENCRYPTION is the literal false, as production has always had"
  else
    fail "CALL_E2E_ENCRYPTION is not false"
  fi

  # DEPLOY_BUILD must never be written in production: /api/version reports `build`, and production's
  # version already names its content because it is built from a tag.
  if grep -qE '^DEPLOY_BUILD=.+' "$out"; then
    fail "production wrote a DEPLOY_BUILD, so /api/version would report a build for a tagged release"
  else
    pass "production writes no DEPLOY_BUILD"
  fi
fi

out="$TMP/prod-nojwt.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^JWT_SECRET=') >"$TMP/prod-nojwt.log"
if [ -f "$out" ]; then
  fail "production rendered a .env with no JWT_SECRET"
elif grep -q 'JWT_SECRET is not set' "$TMP/prod-nojwt.log"; then
  pass "a missing JWT_SECRET fails production and writes nothing"
else
  fail "production refused without naming JWT_SECRET"
  cat "$TMP/prod-nojwt.log"
fi

out="$TMP/prod-nopub.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^ACCESS_TOKEN_PUBLIC_KEY=') >"$TMP/prod-nopub.log"
if [ -f "$out" ]; then
  fail "production rendered a .env with no ACCESS_TOKEN_PUBLIC_KEY"
elif grep -q 'ACCESS_TOKEN_PUBLIC_KEY is not set' "$TMP/prod-nopub.log"; then
  pass "a missing ACCESS_TOKEN_PUBLIC_KEY fails production and writes nothing"
else
  fail "production refused without naming ACCESS_TOKEN_PUBLIC_KEY"
  cat "$TMP/prod-nopub.log"
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nTHE ACCESS TOKEN HS256 WINDOW: a deploy that leaves core-service signing tokens nobody accepts is refused\n'
# ═════════════════════════════════════════════════════════════════════════════
# The render judges the deadline against ITS OWN clock, injected here (RENDER_ENV_NOW) so no test
# reads the wall. ACCESS_TOKEN_TTL in render-env.sh must be the token's lifetime.
WNOW=1800000000
ttl_ts="$(sed -n 's/^export const ACCESS_TOKEN_TTL_SECONDS = \(.*\);$/\1/p' apps/core-service/src/auth/token-lifetimes.ts)"
ttl_sh="$(sed -n 's/^ACCESS_TOKEN_TTL=\([0-9]*\)$/\1/p' "$RENDER")"
if [ "$((ttl_ts))" = "$ttl_sh" ]; then
  pass "the render's access-token lifetime is core-service's ($ttl_sh s)"
else
  fail "the render's access-token lifetime ($ttl_sh) is not core-service's ($ttl_ts)"
fi

# window_case NAME ok|refused ENVIRONMENT [VAR=value ...]: prod_env/dev_env minus the signing key,
# plus the variables given (an empty value is an unset one).
window_case() {
  local name="$1" expect="$2" environment="$3" prefix="" args=() v
  shift 3
  [ "$environment" = "dev" ] && prefix="DEV_"
  while IFS= read -r v; do args+=("$v"); done < <(
    if [ "$environment" = "dev" ]; then dev_env; else prod_env; fi | grep -v "^${prefix}ACCESS_TOKEN_SIGNING_KEY="
  )
  for v in "$@"; do
    case "$v" in
    SIGNING=*) [ -n "${v#SIGNING=}" ] && args+=("${prefix}ACCESS_TOKEN_SIGNING_KEY=${v#SIGNING=}") ;;
    UNTIL=*) [ -n "${v#UNTIL=}" ] && args+=("${prefix}ACCESS_TOKEN_LEGACY_HS256_UNTIL=${v#UNTIL=}") ;;
    FOREVER=*) args+=("${prefix}ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER=${v#FOREVER=}") ;;
    esac
  done
  # A counter, never $RANDOM: a name drawn twice let a refused case find the file an earlier case had rendered.
  WINDOW_CASE_N=$((${WINDOW_CASE_N:-0} + 1))
  local out="$TMP/window-$WINDOW_CASE_N.env" log="$TMP/window-$WINDOW_CASE_N.log"
  render "$environment" "$out" RENDER_ENV_NOW="$WNOW" "${args[@]}" >"$log" || true
  if [ "$expect" = ok ]; then
    if [ -f "$out" ]; then pass "$name"; else fail "$name (refused)"; cat "$log"; fi
  else
    if [ -f "$out" ]; then fail "$name (rendered)"; elif grep -q 'ACCESS_TOKEN' "$log"; then pass "$name"; else fail "$name (refused without naming ACCESS_TOKEN)"; cat "$log"; fi
  fi
}

window_case "step 1: no signing key and the open window renders" ok prod SIGNING= UNTIL=open
window_case "no signing key and no window is refused (core would sign what nobody accepts)" refused prod SIGNING= UNTIL=
window_case "no signing key and a numeric deadline is refused, a week ahead or not (step 1 has no clock)" refused prod SIGNING= UNTIL=$((WNOW + 7 * 24 * 3600))
window_case "no signing key and a window already closed is refused" refused prod SIGNING= UNTIL=$((WNOW - 1))
window_case "no signing key and a window closing within one lifetime is refused" refused prod SIGNING= UNTIL=$((WNOW + 3599))
window_case "no signing key and a deadline more than 30 days ahead is refused" refused prod SIGNING= UNTIL=$((WNOW + 30 * 24 * 3600 + 1))
window_case "step 2: a signing key with a window two hours ahead renders" ok prod SIGNING=x UNTIL=$((WNOW + 7200))
window_case "a signing key with the open window is refused (open is step 1 only)" refused prod SIGNING=x UNTIL=open
window_case "a signing key with a window closing within one lifetime renders (a warning, not a refusal)" ok prod SIGNING=x UNTIL=$((WNOW + 3599))
window_case "a signing key with a stale window renders (a warning, not a refusal)" ok prod SIGNING=x UNTIL=$((WNOW - 86400))
window_case "the final state, a signing key and no window, renders" ok prod SIGNING=x UNTIL=
window_case "a deadline in unix milliseconds is refused" refused prod SIGNING=x UNTIL=$((WNOW * 1000))
window_case "a value that is neither open nor digits is refused" refused prod SIGNING= UNTIL=forever
window_case "the local stack's forever override is refused on a deployed estate" refused prod SIGNING=x FOREVER=1
window_case "dev is held to the same rule: no signing key and a numeric deadline" refused dev SIGNING= UNTIL=$((WNOW - 1))
window_case "dev step 1 renders" ok dev SIGNING= UNTIL=open

# A stale deadline with a signing key renders AND says so.
out="$TMP/window-stale.env"
args=()
while IFS= read -r v; do args+=("$v"); done < <(prod_env)
render prod "$out" RENDER_ENV_NOW="$WNOW" "${args[@]}" ACCESS_TOKEN_LEGACY_HS256_UNTIL=$((WNOW - 86400)) >"$TMP/window-stale.log" || true
if [ -f "$out" ] && grep -q '::warning::ACCESS_TOKEN_LEGACY_HS256_UNTIL is past' "$TMP/window-stale.log"; then
  pass "a stale deadline beside a signing key renders with a warning"
else
  fail "a stale deadline beside a signing key did not render with a warning"
  cat "$TMP/window-stale.log"
fi

# The local override is the local stack's alone: no deployed compose or workflow may even name it.
for f in infrastructure/docker-compose.prod.yml infrastructure/docker-compose.dev.yml .github/workflows/serve-prod.yml .github/workflows/serve-dev.yml; do
  if grep -q 'ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER' "$f"; then
    fail "$f names ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER (local stack only)"
  else
    pass "$f never names the local forever override"
  fi
done

# ═════════════════════════════════════════════════════════════════════════════
printf '\nTHE ISOLATION PROPERTY: dev cannot reach production'"'"'s secrets\n'
# ═════════════════════════════════════════════════════════════════════════════

out="$TMP/dev-prodonly.env"
# shellcheck disable=SC2046
render dev "$out" $(prod_env) >"$TMP/dev-prodonly.log"
if [ -f "$out" ]; then
  fail "dev rendered a .env while only production secrets were present"
  grep -E '^(JWT_SECRET|POSTGRES_PASSWORD)=' "$out"
else
  pass "dev refuses when only production secrets are present"
fi
if grep -q 'JWT_SECRET is not set for the dev environment' "$TMP/dev-prodonly.log"; then
  pass "and it says so about JWT_SECRET by name"
else
  fail "dev refused without naming JWT_SECRET"
fi

out="$TMP/dev.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env) $(prod_env) >"$TMP/dev.log"
if [ ! -f "$out" ]; then
  fail "dev did not render even with a complete set of dev secrets"
  cat "$TMP/dev.log"
else
  pass "dev renders from its own secrets"

  # Dev's list is its own name, the dev-server pair and the WebView spellings: the pair is listed
  # here and on no other deployed estate, and dev never accepts production's origin.
  dev_got="$(grep '^ALLOW_ORIGIN=' "$out" | sed -n 1p)"
  dev_want="ALLOW_ORIGIN=https://dev.canari-emse.fr,http://localhost:1420,http://127.0.0.1:1420,http://tauri.localhost,https://tauri.localhost,tauri://localhost"
  if [ "$dev_got" = "$dev_want" ]; then
    pass "dev's ALLOW_ORIGIN names its own origin and the dev-server pair, exactly"
  else
    fail "dev's ALLOW_ORIGIN changed"
    printf '       want: %s\n       got:  %s\n' "$dev_want" "$dev_got"
  fi

  leaked=""
  for value in prodjwt prodpw prodcid prodcsec p1 p2 p3 p4 p5 p6 p7; do
    if grep -q "=${value}\$" "$out"; then leaked="$leaked $value"; fi
  done
  if [ -n "$leaked" ]; then
    fail "production secret VALUES appear in dev's .env:$leaked"
  else
    pass "no production secret value appears in dev's .env, with all of them in the environment"
  fi

  if grep -q '^JWT_SECRET=devjwt$'  "$out"; then
    pass "dev's JWT_SECRET is dev's own, so a token from either environment is refused by the other"
  else
    fail "dev's JWT_SECRET is not devjwt"
  fi

  got="$(grep '^ALLOW_ORIGIN=' "$out" | sed -n 1p)"
  case "$got" in
  *"https://canari-emse.fr"*) fail "dev's CORS list carries production's origin: $got" ;;
  *"https://dev.canari-emse.fr"*) pass "dev's CORS list carries dev's origin and not production's" ;;
  *) fail "dev's CORS list carries neither origin: $got" ;;
  esac
fi

out="$TMP/dev-nogarage.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_GARAGE_RPC_SECRET=') >"$TMP/dev-nogarage.log"
if [ -f "$out" ]; then
  fail "dev rendered with one required secret missing"
elif grep -q 'GARAGE_RPC_SECRET is not set for the dev environment' "$TMP/dev-nogarage.log"; then
  pass "one missing required dev secret fails the render and writes nothing"
else
  fail "dev refused without naming the missing secret"
fi

# A signing key that is PRESENT but shorter than 32 characters passes every other gate and only
# surfaces at runtime as a 503 on every subscription link. It must fail the deploy, naming the secret.
out="$TMP/dev-shortkey.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_AGENDA_SIGNING_KEY=') DEV_AGENDA_SIGNING_KEY=tooshort >"$TMP/dev-shortkey.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with a 8-character AGENDA_SIGNING_KEY"
elif grep -q 'AGENDA_SIGNING_KEY is set for the dev environment but is only 8 characters' "$TMP/dev-shortkey.log"; then
  pass "a too-short AGENDA_SIGNING_KEY fails the dev render, naming the secret"
else
  fail "dev refused a short AGENDA_SIGNING_KEY without naming it"
fi

out="$TMP/prod-shortkey.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^AGENDA_SIGNING_KEY=') AGENDA_SIGNING_KEY=0123456789abcdef0123456789abcde >"$TMP/prod-shortkey.log" || true
if [ -f "$out" ]; then
  fail "production rendered with a 31-character AGENDA_SIGNING_KEY"
elif grep -q 'AGENDA_SIGNING_KEY is set for the prod environment but is only 31 characters' "$TMP/prod-shortkey.log"; then
  pass "a 31-character AGENDA_SIGNING_KEY fails the production render, naming the secret"
else
  fail "production refused a short AGENDA_SIGNING_KEY without naming it"
fi

for key in AGENDA_SIGNING_KEY PIN_VERIFIER_PEPPER; do
# The local stack's defaults of these keys are long enough and PUBLIC (the compose file is in a
# public repository): an estate holding one has no secret at all. Each must fail the render, naming
# the secret. The literal is read from the compose file itself, so the refusal and the default cannot
# drift apart.
# `[$]` rather than `\$`: the dollar is the compose file's literal, not a shell expansion.
local_default="$(sed -n "s/^ *$key: [$][{]$key:-\(.*\)}\$/\1/p" infrastructure/local/docker-compose.yml)"
if [ -z "$local_default" ]; then
  fail "could not read the local $key default from the compose file"
else
  for estate in dev prod; do
    out="$TMP/$estate-publickey.env"
    if [ "$estate" = dev ]; then
      # shellcheck disable=SC2046
      render dev "$out" $(dev_env | grep -v "^DEV_$key=") "DEV_$key=$local_default" >"$TMP/$estate-publickey.log" || true
    else
      # shellcheck disable=SC2046
      render prod "$out" $(prod_env | grep -v "^$key=") "$key=$local_default" >"$TMP/$estate-publickey.log" || true
    fi
    if [ -f "$out" ]; then
      fail "$estate rendered with the local stack's public $key"
    elif grep -q "$key is set for the $estate environment to the local stack's PUBLIC default" "$TMP/$estate-publickey.log"; then
      pass "the local stack's public $key fails the $estate render, naming the secret"
    else
      fail "$estate refused the public $key without naming it"
    fi
  done
fi
done

# A TURN budget that is not a whole number is read as 0 by chat-delivery - TURN off on every call,
# silently as far as the deploy is concerned. It must fail the render, naming the key; 0 must pass.
out="$TMP/prod-budget.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env) CLOUDFLARE_TURN_MONTHLY_BUDGET_GB=1.5e3 >"$TMP/prod-budget.log" || true
if [ -f "$out" ]; then
  fail "production rendered with a TURN budget that is not a whole number"
elif grep -q 'CLOUDFLARE_TURN_MONTHLY_BUDGET_GB is set for the prod environment but is not a whole number' "$TMP/prod-budget.log"; then
  pass "a TURN budget that is not a whole number fails the production render, naming the key"
else
  fail "production refused a bad TURN budget without naming it"
fi

out="$TMP/prod-budget-zero.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env) CLOUDFLARE_TURN_MONTHLY_BUDGET_GB=0 >/dev/null
if [ -f "$out" ] && grep -q '^CLOUDFLARE_TURN_MONTHLY_BUDGET_GB=0$' "$out"; then
  pass "a TURN budget of 0 renders: calls STUN only is a decision, not an error"
else
  fail "a TURN budget of 0 did not render as 0"
fi

out="$TMP/prod-shortlydia.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^LYDIA_KEY_ENCRYPTION_SECRET=') LYDIA_KEY_ENCRYPTION_SECRET=0123456789abcdef0123456789abcde >"$TMP/prod-shortlydia.log" || true
if [ -f "$out" ]; then
  fail "production rendered with a 31-character LYDIA_KEY_ENCRYPTION_SECRET"
elif grep -q 'LYDIA_KEY_ENCRYPTION_SECRET is set for the prod environment but is only 31 characters' "$TMP/prod-shortlydia.log"; then
  pass "a 31-character LYDIA_KEY_ENCRYPTION_SECRET fails the production render, naming the secret"
else
  fail "production refused a short LYDIA_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/dev-nolydia.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_LYDIA_KEY_ENCRYPTION_SECRET=') >"$TMP/dev-nolydia.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with no LYDIA_KEY_ENCRYPTION_SECRET"
elif grep -q 'LYDIA_KEY_ENCRYPTION_SECRET is not set for the dev environment' "$TMP/dev-nolydia.log"; then
  pass "a missing LYDIA_KEY_ENCRYPTION_SECRET fails the dev render, naming the secret"
else
  fail "dev refused a missing LYDIA_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/prod-shorttimetable.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^TIMETABLE_KEY_ENCRYPTION_SECRET=') TIMETABLE_KEY_ENCRYPTION_SECRET=0123456789abcdef0123456789abcde >"$TMP/prod-shorttimetable.log" || true
if [ -f "$out" ]; then
  fail "production rendered with a 31-character TIMETABLE_KEY_ENCRYPTION_SECRET"
elif grep -q 'TIMETABLE_KEY_ENCRYPTION_SECRET is set for the prod environment but is only 31 characters' "$TMP/prod-shorttimetable.log"; then
  pass "a 31-character TIMETABLE_KEY_ENCRYPTION_SECRET fails the production render, naming the secret"
else
  fail "production refused a short TIMETABLE_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/dev-notimetable.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_TIMETABLE_KEY_ENCRYPTION_SECRET=') >"$TMP/dev-notimetable.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with no TIMETABLE_KEY_ENCRYPTION_SECRET"
elif grep -q 'TIMETABLE_KEY_ENCRYPTION_SECRET is not set for the dev environment' "$TMP/dev-notimetable.log"; then
  pass "a missing TIMETABLE_KEY_ENCRYPTION_SECRET fails the dev render, naming the secret"
else
  fail "dev refused a missing TIMETABLE_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/prod-nolivekey.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^LIVE_KEY_ENCRYPTION_SECRET=') >"$TMP/prod-nolivekey.log" || true
if [ -f "$out" ]; then
  fail "production rendered with no LIVE_KEY_ENCRYPTION_SECRET"
elif grep -q 'LIVE_KEY_ENCRYPTION_SECRET is not set for the prod environment' "$TMP/prod-nolivekey.log"; then
  pass "a missing LIVE_KEY_ENCRYPTION_SECRET fails the production render, naming the secret"
else
  fail "production refused a missing LIVE_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/dev-shortlivekey.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_LIVE_KEY_ENCRYPTION_SECRET=') DEV_LIVE_KEY_ENCRYPTION_SECRET=0123456789abcdef0123456789abcde >"$TMP/dev-shortlivekey.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with a 31-character LIVE_KEY_ENCRYPTION_SECRET"
elif grep -q 'LIVE_KEY_ENCRYPTION_SECRET is set for the dev environment but is only 31 characters' "$TMP/dev-shortlivekey.log"; then
  pass "a 31-character LIVE_KEY_ENCRYPTION_SECRET fails the dev render, naming the secret"
else
  fail "dev refused a short LIVE_KEY_ENCRYPTION_SECRET without naming it"
fi

out="$TMP/prod-noavatarkey.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^AVATAR_TOKEN_SECRET=') >"$TMP/prod-noavatarkey.log" || true
if [ -f "$out" ]; then
  fail "production rendered with no AVATAR_TOKEN_SECRET"
elif grep -q 'AVATAR_TOKEN_SECRET is not set for the prod environment' "$TMP/prod-noavatarkey.log"; then
  pass "a missing AVATAR_TOKEN_SECRET fails the production render, naming the secret"
else
  fail "production refused a missing AVATAR_TOKEN_SECRET without naming it"
fi

out="$TMP/dev-shortavatarkey.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_AVATAR_TOKEN_SECRET=') DEV_AVATAR_TOKEN_SECRET=0123456789abcdef0123456789abcde >"$TMP/dev-shortavatarkey.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with a 31-character AVATAR_TOKEN_SECRET"
elif grep -q 'AVATAR_TOKEN_SECRET is set for the dev environment but is only 31 characters' "$TMP/dev-shortavatarkey.log"; then
  pass "a 31-character AVATAR_TOKEN_SECRET fails the dev render, naming the secret"
else
  fail "dev refused a short AVATAR_TOKEN_SECRET without naming it"
fi

out="$TMP/prod-nopepper.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^PIN_VERIFIER_PEPPER=') >"$TMP/prod-nopepper.log" || true
if [ -f "$out" ]; then
  fail "production rendered with no PIN_VERIFIER_PEPPER"
elif grep -q 'PIN_VERIFIER_PEPPER is not set for the prod environment' "$TMP/prod-nopepper.log"; then
  pass "a missing PIN_VERIFIER_PEPPER fails the production render, naming the secret"
else
  fail "production refused a missing PIN_VERIFIER_PEPPER without naming it"
fi

out="$TMP/dev-shortpepper.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env | grep -v '^DEV_PIN_VERIFIER_PEPPER=') DEV_PIN_VERIFIER_PEPPER=0123456789abcdef0123456789abcde >"$TMP/dev-shortpepper.log" || true
if [ -f "$out" ]; then
  fail "dev rendered with a 31-character PIN_VERIFIER_PEPPER"
elif grep -q 'PIN_VERIFIER_PEPPER is set for the dev environment but is only 31 characters' "$TMP/dev-shortpepper.log"; then
  pass "a 31-character PIN_VERIFIER_PEPPER fails the dev render, naming the secret"
else
  fail "dev refused a short PIN_VERIFIER_PEPPER without naming it"
fi

# PRODUCTION'S LYDIA_ENV IS EXPLICIT (2026-10-23). The template says `homologation`, so a production
# render that merely forgot the secret used to send production's Provider pair to Lydia's sandbox.
# Each refusal below is paired with its control: the same render, with the value it needs, writes.
out="$TMP/prod-lydiaenv.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env) >/dev/null
if [ -f "$out" ] && grep -q '^LYDIA_ENV=production$' "$out" && [ "$(grep -c '^LYDIA_ENV=' "$out")" -eq 1 ]; then
  pass "production writes LYDIA_ENV=production from the secret, once, over the template's homologation"
else
  fail "production did not write LYDIA_ENV=production from the secret exactly once"
fi

out="$TMP/prod-lydiaenv-homologation.env"
# PRODUCTION ACCEPTS ONLY `production` (user, 2026-10-23): the sandbox is reachable from production by
# an edit of allowed_values() in a pull request, never by a secret typed by hand.
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v "^LYDIA_ENV=") LYDIA_ENV=homologation >"$TMP/prod-lydiaenv-homologation.log" || true
if [ -f "$out" ]; then
  fail "production rendered with LYDIA_ENV=homologation, which the user decided it never accepts"
elif grep -q "LYDIA_ENV is set for the prod environment to \"homologation\", which is not one of: production" "$TMP/prod-lydiaenv-homologation.log"; then
  pass "production refuses LYDIA_ENV=homologation, naming the key and the only word it accepts"
else
  fail "production refused LYDIA_ENV=homologation without naming it"
fi

out="$TMP/prod-nolydiaenv.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^LYDIA_ENV=') >"$TMP/prod-nolydiaenv.log" || true
if [ -f "$out" ]; then
  fail "production rendered with no LYDIA_ENV, so the template's homologation would have applied"
elif grep -q 'LYDIA_ENV is not set for the prod environment' "$TMP/prod-nolydiaenv.log"; then
  pass "a missing LYDIA_ENV fails the production render, naming the secret"
else
  fail "production refused a missing LYDIA_ENV without naming it"
fi

out="$TMP/prod-badlydiaenv.env"
# shellcheck disable=SC2046
render prod "$out" $(prod_env | grep -v '^LYDIA_ENV=') LYDIA_ENV=prod >"$TMP/prod-badlydiaenv.log" || true
if [ -f "$out" ]; then
  fail "production rendered with LYDIA_ENV=prod, which core-service reads as the sandbox"
elif grep -q 'LYDIA_ENV is set for the prod environment to "prod", which is not one of: production' "$TMP/prod-badlydiaenv.log"; then
  pass "a LYDIA_ENV that is other than production fails the production render, naming the key"
else
  fail "production refused a bogus LYDIA_ENV without naming it"
fi

# Dev never reads it: even a DEV_LYDIA_ENV=production lying around renders nothing, the template's
# homologation line stands, and the compose literal (asserted below) is what core-service receives.
out="$TMP/dev-lydiaenv.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env) DEV_LYDIA_ENV=production LYDIA_ENV=production >/dev/null
if [ -f "$out" ] && grep -q '^LYDIA_ENV=homologation$' "$out" && ! grep -q '^LYDIA_ENV=production$' "$out"; then
  pass "dev writes no LYDIA_ENV of its own, whatever secret is set, and keeps homologation"
else
  fail "dev rendered a LYDIA_ENV from a secret"
fi

out="$TMP/dev-build.env"
# shellcheck disable=SC2046
render dev "$out" $(dev_env) >/dev/null
if [ -f "$out" ] && ! grep -qE '^DEPLOY_BUILD=.+' "$out"; then
  pass "dev writes no DEPLOY_BUILD when the deploy did not pass one"
else
  fail "dev wrote a DEPLOY_BUILD without being given one"
fi
# shellcheck disable=SC2046
env -i PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" $(dev_env) \
  bash "$RENDER" --environment dev --domain canari-emse.fr --build dev.abc1234 --out "$TMP/dev-build2.env" >/dev/null 2>&1
if grep -q '^DEPLOY_BUILD=dev.abc1234$' "$TMP/dev-build2.env" 2>/dev/null; then
  pass "dev writes the build identity it was given"
else
  fail "dev did not write the build identity"
fi

# A RENDERED VALUE NOTHING CONSUMES DOES NOT EXIST, and the four assertions above could not see it.
# `DEPLOY_BUILD` was computed by the renderer, declared in the manifest, parsed by `deploy-build.ts`
# and covered by `version.service.spec.ts` - and passed into no container by either compose file, so
# `/api/version` answered `build: null` on BOTH estates. It was about to be used as the proof that
# the tunnel had been moved onto dev, which it could never have given. `core-service` is the service
# that serves `/api/version`, so it is the one that must receive it.
core_service_env() {
  awk '
    /^  core-service:/ { inside = 1; next }
    inside && /^  [a-z][a-z0-9_-]*:[[:space:]]*$/ { inside = 0 }
    inside { print }
  ' "$1"
}
# A HERE-STRING, NOT A PIPE, and the first draft was a pipe: `grep -q` exits at its first match, the
# writer upstream takes SIGPIPE, and `set -o pipefail` reports the pipeline as failed. Whether it
# fires depends on how much output is still unwritten when grep leaves - so the same assertion passed
# for the dev file, whose match is near the end of the block, and failed intermittently for the
# production file, whose match sits 14 lines from it.
for compose in infrastructure/docker-compose.dev.yml infrastructure/docker-compose.prod.yml; do
  if [ ! -f "$compose" ]; then
    fail "$compose is missing"
  elif grep -qE '^[[:space:]]*DEPLOY_BUILD:' <<<"$(core_service_env "$compose")"; then
    pass "$(basename "$compose") passes DEPLOY_BUILD to core-service, which is what serves /api/version"
  else
    fail "$(basename "$compose") renders DEPLOY_BUILD into .env and never passes it to core-service - /api/version will report build: null whatever the deploy computed"
  fi
done

# ═════════════════════════════════════════════════════════════════════════════
printf '\nthe rendered file is private to its owner\n'
# ═════════════════════════════════════════════════════════════════════════════

# The rendered .env holds every secret of an estate, so it is written 0600 whatever umask the caller
# runs under, and an older file left at a wider mode is REPLACED by a private one, not inherited.
# A filesystem that does not keep POSIX modes (NTFS under MSYS bash) cannot measure this: the probe
# below says so by name, and CI's Linux runner is the reading.
probe="$TMP/mode-probe"
: >"$probe"
chmod 600 "$probe"
if [ "$(stat -c '%a' "$probe" 2>/dev/null)" != "600" ]; then
  printf '  SKIP the filesystem under %s keeps no POSIX mode, so the 0600 assertion is read on CI (Linux) only\n' "$TMP"
else
  out="$TMP/mode.env"
  : >"$out"
  chmod 644 "$out"
  # shellcheck disable=SC2046 # word splitting is the point: each line is one VAR=value assignment
  (umask 022 && render prod "$out" $(prod_env)) >"$TMP/mode.log" 2>&1
  mode="$(stat -c '%a' "$out" 2>/dev/null)"
  if [ "$mode" = "600" ]; then
    pass "a production render under umask 022, over a 0644 file, leaves a 0600 file"
  else
    fail "a production render left $out at mode '$mode' - it holds every secret and must be 0600"
    cat "$TMP/mode.log"
  fi
  out="$TMP/mode-dev.env"
  # shellcheck disable=SC2046 # word splitting is the point: each line is one VAR=value assignment
  (umask 000 && render dev "$out" $(dev_env)) >"$TMP/mode-dev.log" 2>&1
  mode="$(stat -c '%a' "$out" 2>/dev/null)"
  if [ "$mode" = "600" ]; then
    pass "a dev render under umask 000 leaves a 0600 file"
  else
    fail "a dev render left $out at mode '$mode' - it holds every secret and must be 0600"
    cat "$TMP/mode-dev.log"
  fi
fi

# ═════════════════════════════════════════════════════════════════════════════
printf '\nthe decisions the user took are locked, not merely documented\n'
# ═════════════════════════════════════════════════════════════════════════════

# LYDIA REACHES DEV AS A SANDBOX ONLY (2026-10-04): dev's compose PINS the homologation base URL as a
# literal. The Provider pair is no environment variable any more (2026-12-23): it lives in the
# database, managed on Admin > Plateforme, so no manifest row names it.
for key in LYDIA_PROVIDER_TOKEN LYDIA_PROVIDER_PRIVATE_TOKEN; do
  if [ -z "$(manifest_field "$key" 1)" ]; then
    pass "$key is no manifest row: the Provider pair is read from the database"
  else
    fail "$key is back in the manifest - the Provider pair lives in the vault, nothing may read it from the environment"
  fi
done
if grep -qE '^      LYDIA_ENV: homologation$' infrastructure/docker-compose.dev.yml; then
  pass "dev pins LYDIA_ENV=homologation as a literal, so it can never address Lydia's production"
else
  fail "dev's compose does not pin LYDIA_ENV=homologation as a literal - Lydia's production would be reachable from the copy of the database"
fi

# Le Cercle reads production's endpoint before letting a member drink. A dev estate answering with
# production's key would let the bar's checks pass against a copy of the database.
if [ "$(manifest_field CERCLE_API_KEY 3)" = "skip" ]; then
  pass "CERCLE_API_KEY is skipped in dev, so Le Cercle can never be answered by the copy"
else
  fail "CERCLE_API_KEY is not skipped in dev"
fi

# PUSH IS DELIBERATELY AVAILABLE ON DEV, AND THE GUARD IS ELSEWHERE. Until 2026-09-02 the three APNs
# rows were `skip` while `FIREBASE_SERVICE_ACCOUNT_JSON` beside them was `warn` - Android push
# provided for, iOS not, on the same threat model. That was an oversight, not a policy. What actually
# stops a test notification reaching a real member is that dev never holds a production token: it
# holds no production row at all since 2026-10-16 (a fictional seed, `dev-reset-guards.test.sh`), so
# the only phone it can reach is one that has itself signed into dev. This asserts the two halves
# stay CONSISTENT, which is the property that was broken - not which value they hold.
fcm="$(manifest_field FIREBASE_SERVICE_ACCOUNT_JSON 3)"
apns="$(manifest_field APNS_VOIP_KEY_P8 3)"
if [ "$fcm" = "$apns" ]; then
  pass "iOS and Android push have the same dev disposition ($fcm), so one platform cannot be testable while the other is not"
else
  fail "dev treats Android push as '$fcm' and iOS push as '$apns' - same threat model, so a difference here is an oversight, not a decision"
fi
if [ "$apns" = "skip" ]; then
  fail "push is skipped on dev, which makes the estate unable to test the notification path at all - if that is really wanted, the guard to point at is the push_token truncation, not the absent key"
else
  pass "dev can be given its own push credentials, so the notification path is testable there"
fi

printf '\nnothing that touches the one machine may run twice at once\n'
# ═════════════════════════════════════════════════════════════════════════════
#
# DERIVED FROM THE RUNNER, NOT FROM A LIST. `runs-on: self-hosted` IS the statement "this job reaches
# the box that serves production and dev" - there is exactly one such runner - so every workflow that
# asks for it must also say what it may not overlap with. A hand-written list of workflows to check
# would pass on the day somebody adds the third one, which is the failure mode this whole suite is
# built against.
#
# It proved able to fail: on 2026-09-02 `deploy.yml` had no `concurrency:` at all and three deploy runs
# were in flight against `/home/canari/canari` simultaneously.
# ASKED PER JOB, NOT PER FILE, SINCE 2026-09-04. It read the WORKFLOW for a top-level
# `concurrency:`, which was right while one workflow meant one estate job - and wrong the moment
# `scheduled.yml` collected four unrelated jobs, two of them on the runner. A file-level group there
# would have PASSED this check while queueing a read-only host report behind a dev refresh; and a
# file with one guarded job and one unguarded one would have passed just the same. The property is
# about the JOB that reaches the machine.
for wf in .github/workflows/*.yml; do
  grep -q 'runs-on: self-hosted' "$wf" || continue
  name="$(basename "$wf")"

  # A workflow-level group covers every job in the file, which is the right shape for the three
  # deploy libraries: they share one group, so no two of them overlap either.
  if grep -q '^concurrency:' "$wf"; then
    group="$(grep -A2 '^concurrency:' "$wf" | sed -n 's/^ *group: *//p' | sed -n 1p)"
    pass "$name serialises the whole file (group: $group)"
    continue
  fi

  # Otherwise every self-hosted job in it must serialise itself. `awk` splits on the job keys, which
  # sit at exactly two spaces; anything deeper belongs to the job above.
  UNGUARDED="$(awk '
    function flush() { if (job != "" && sh && !conc) print job }
    /^  [a-z][a-z0-9_-]*:$/ {
      flush(); job = $0; sub(/^  /, "", job); sub(/:$/, "", job); sh = 0; conc = 0; next
    }
    /^    runs-on: self-hosted$/ { sh = 1 }
    /^    concurrency:$/ { conc = 1 }
    END { flush() }
  ' "$wf" | sort -u | tr '\n' ' ')"

  if [ -z "${UNGUARDED// /}" ]; then
    pass "$name serialises every job that reaches the machine, at the job level"
  else
    fail "$name has self-hosted job(s) with no 'concurrency:' of their own:$UNGUARDED - two runs can reset the same checkout and recreate the same containers at once"
  fi
done

# CANCELLING A DEPLOY MIDWAY IS WORSE THAN QUEUEING BEHIND ONE, and the difference is one word.
# A killed run leaves containers half-recreated and the checkout on a commit whose images were never
# pulled - a state no later run is written to recognise. Asserted separately from the group's
# presence because `cancel-in-progress: true` would satisfy the check above while doing the harm.
# THREE FILES SINCE 2026-09-07, AND ALL THREE MUST SAY IT. They share one `cd-deploy` group so
# that splitting the file changed nothing about what may overlap; a file that forgot the word
# would silently leave that group killable, which is the harm this asserts against.
for wf in build serve-dev serve-prod; do
  if grep -A2 '^concurrency:' ".github/workflows/$wf.yml" | grep 'cancel-in-progress: false' >/dev/null; then
    pass "$wf.yml queues behind a running deploy instead of killing it"
  else
    fail "$wf.yml does not declare 'cancel-in-progress: false' - a cancelled deploy leaves the estate in whatever state the kill found"
  fi
done

# =============================================================================
printf '\na feature switch set as a GitHub variable reaches the rendered file\n'
# =============================================================================

# `var:NAME` rows are read from the BARE name in both estates (the GitHub environment scopes them),
# and each workflow must pass `vars.NAME` or the row resolves to empty and the switch is silently off.
var_names="$(manifest_rows | awk -F'\t' '$4 ~ /^var:/ { sub(/^var:/, "", $4); print $4 }' | sort -u)"
for wf_file in "$CD_PROD" "$CD_DEV"; do
  [ -f "$wf_file" ] || continue
  missing=""
  while read -r name; do
    [ -z "$name" ] && continue
    grep -q "^ *${name}: \${{ vars\.${name} }}$" "$wf_file" || missing="$missing $name"
  done <<<"$var_names"
  if [ -n "$missing" ]; then
    fail "$(basename "$wf_file") never passes these GitHub variables under their own name:$missing"
  else
    pass "$(basename "$wf_file") passes every var: row as vars.<NAME>"
  fi
done

for env_name in prod dev; do
  if [ "$env_name" = prod ]; then mapfile -t base_env < <(prod_env); else mapfile -t base_env < <(dev_env); fi
  v_out="$TMP/var-$env_name.env"
  render "$env_name" "$v_out" "${base_env[@]}" >"$TMP/var-$env_name-1.log"
  if grep -q '^PUSH_DEVICE_COMPOSED_TITLES=$' "$v_out"; then
    pass "$env_name: the composed-titles switch is off when its variable is unset"
  else
    fail "$env_name: the composed-titles switch is not empty with no variable"
  fi
  render "$env_name" "$v_out" "${base_env[@]}" PUSH_DEVICE_COMPOSED_TITLES=1 >"$TMP/var-$env_name-2.log"
  if grep -q '^PUSH_DEVICE_COMPOSED_TITLES=1$' "$v_out"; then
    pass "$env_name: PUSH_DEVICE_COMPOSED_TITLES=1 as a GitHub variable is rendered as 1"
  else
    fail "$env_name: the GitHub variable did not reach the rendered file"
  fi
  render "$env_name" "$v_out" "${base_env[@]}" PUSH_DEVICE_COMPOSED_TITLES=true >"$TMP/var-$env_name-3.log"
  if grep -q '^::warning::the GitHub variable PUSH_DEVICE_COMPOSED_TITLES is "true"' "$TMP/var-$env_name-3.log"; then
    pass "$env_name: a word other than 1 raises a warning that names the variable"
  else
    fail "$env_name: a switch variable set to 'true' was carried without a warning"
  fi
done

# The PIN write switch: off unless its variable says exactly 1, on both estates.
for env_name in prod dev; do
  if [ "$env_name" = prod ]; then mapfile -t base_env < <(prod_env); else mapfile -t base_env < <(dev_env); fi
  v_out="$TMP/pinmode-$env_name.env"
  render "$env_name" "$v_out" "${base_env[@]}" >"$TMP/pinmode-$env_name-1.log"
  if grep -q '^PIN_VERIFIER_WRITE_HASHED=$' "$v_out"; then
    pass "$env_name: hashed PIN writes are off when the variable is unset"
  else
    fail "$env_name: PIN_VERIFIER_WRITE_HASHED is not empty with no variable"
  fi
  render "$env_name" "$v_out" "${base_env[@]}" PIN_VERIFIER_WRITE_HASHED=1 >"$TMP/pinmode-$env_name-2.log"
  if grep -q '^PIN_VERIFIER_WRITE_HASHED=1$' "$v_out"; then
    pass "$env_name: PIN_VERIFIER_WRITE_HASHED=1 as a GitHub variable is rendered as 1"
  else
    fail "$env_name: PIN_VERIFIER_WRITE_HASHED did not reach the rendered file"
  fi
done

# A value the host file holds is NOT carried for a var: row: the variable is the one source.
sed -i 's/^PUSH_DEVICE_COMPOSED_TITLES=.*/PUSH_DEVICE_COMPOSED_TITLES=1/' "$TMP/var-prod.env"
# shellcheck disable=SC2046
render prod "$TMP/var-prod.env" $(prod_env) >"$TMP/var-prod-4.log"
if grep -q '^PUSH_DEVICE_COMPOSED_TITLES=$' "$TMP/var-prod.env"; then
  pass "a host value no longer keeps the switch on once the variable is unset"
else
  fail "a stale host value kept a var: switch on"
fi

printf '\na media switch set on the host survives the next render\n'
# The template is regenerated on every deploy, so a key not written back is dropped. The four media
# switches are `host:` rows: the value of the previous rendered file is carried over.
sw_out="$TMP/switch.env"
# shellcheck disable=SC2046
render prod "$sw_out" $(prod_env) >"$TMP/switch-1.log"
if grep -q '^MEDIA_ORPHAN_RECLAIM_APPLY=$' "$sw_out"; then
  pass "a fresh render leaves the orphan switch off (empty)"
else
  fail "a fresh render does not leave MEDIA_ORPHAN_RECLAIM_APPLY empty"
fi
sed -i 's/^MEDIA_ORPHAN_RECLAIM_APPLY=.*/MEDIA_ORPHAN_RECLAIM_APPLY=1/; s/^MEDIA_CLASSIFY_APPLY=.*/MEDIA_CLASSIFY_APPLY=1/' "$sw_out"
# shellcheck disable=SC2046
render prod "$sw_out" $(prod_env) >"$TMP/switch-2.log"
if grep -q '^MEDIA_ORPHAN_RECLAIM_APPLY=1$' "$sw_out" && grep -q '^MEDIA_CLASSIFY_APPLY=1$' "$sw_out"; then
  pass "a switch set to 1 on the host is still 1 after the next render"
else
  fail "a deploy dropped a media switch the operator had set on the host"
fi
if grep -q '^MEDIA_DELETE_OUTBOX_APPLY=$' "$sw_out" && [ "$(grep -c '^MEDIA_ORPHAN_RECLAIM_APPLY=' "$sw_out")" = 1 ]; then
  pass "an untouched switch stays off, and no key is written twice"
else
  fail "an untouched media switch changed, or a key is duplicated"
fi
sed -i 's/^MEDIA_RECLAIM_APPLY=.*/MEDIA_RECLAIM_APPLY=1 ; rm -rf x/' "$sw_out"
# shellcheck disable=SC2046
render prod "$sw_out" $(prod_env) >"$TMP/switch-3.log" 2>&1
if grep -q '^MEDIA_RECLAIM_APPLY=$' "$sw_out"; then
  pass "a host value that is not a plain word is dropped, never carried"
else
  fail "a malformed host value was carried into the rendered file"
fi
if grep -q '^::warning::the host value of MEDIA_RECLAIM_APPLY ' "$TMP/switch-3.log"; then
  pass "a dropped host value raises a warning that names the key"
else
  fail "a dropped host value was silent"
fi
sed -i 's/^MEDIA_CLASSIFY_APPLY=.*/MEDIA_CLASSIFY_APPLY=true/' "$sw_out"
# shellcheck disable=SC2046
render prod "$sw_out" $(prod_env) >"$TMP/switch-4.log" 2>&1
if grep -q '^::warning::MEDIA_CLASSIFY_APPLY is "true"' "$TMP/switch-4.log"; then
  pass "a switch set to a word other than 1 raises a warning that names the key"
else
  fail "a switch set to 'true' was carried without a warning"
fi
if ! grep -q '^::warning::MEDIA_ORPHAN_RECLAIM_APPLY' "$TMP/switch-4.log"; then
  pass "a switch set to exactly 1 raises no warning"
else
  fail "a switch set to 1 raised a warning"
fi

printf '\n'
if [ "$FAIL" -ne 0 ]; then
  printf '%s of %s assertions FAILED\n' "$FAIL" "$((PASS + FAIL))"
  exit 1
fi
printf 'all %s assertions passed\n' "$PASS"
