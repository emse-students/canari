#!/usr/bin/env bash
#
# Builds infrastructure/.env and frontend/.env for a LOCAL stack out of a snapshot of production's
# infrastructure/.env, and classifies every single variable rather than copying the file.
#
# WHY A CLASSIFICATION AND NOT A COPY. Decided with the user on 2026-09-02 ("tout pareil que la
# prod") with one correction the user did not have to make, because the difference is not a
# preference:
#
#   * A THIRD-PARTY credential is kept as production's. FCM, APNs, Cloudflare TURN,
#     MiGallery, Safe Browsing, the inter-app API keys: none of them has a local equivalent, and
#     substituting one would only produce failures that mean nothing.
#   * A DATA-AT-REST key is kept as production's, because it is the only way the data can be read.
#     `CHANNELS_ENCRYPTION_SECRET` is the one: regenerate it and every salon carried in by
#     a dumped copy becomes undecryptable.
#   * An AUTHENTICATION secret is REGENERATED. `JWT_SECRET`, `INTERNAL_SECRET`,
#     `INTERNAL_SHARED_SECRET` and `CALL_ROOM_SECRET` mint or verify credentials, so sharing them
#     would make a token forged on a laptop valid in production. They carry no data, so a fresh
#     value costs nothing at all.
#   * A TOPOLOGY variable is local by definition - hosts, ports, origins, registry, NODE_ENV.
#   * An OIDC CLIENT is local: `canari-local` on the production Authentik, its own id and secret,
#     redirect URIs on localhost. Production's client is not reused, or a page served from
#     localhost could obtain production tokens under production's own client.
#
# AN UNKNOWN VARIABLE IS AN ERROR, NOT A DEFAULT. If production gains a variable this script has
# never heard of, it stops and names it. Copying it blind could carry a live credential into a
# category that was never considered; dropping it silently would produce a local stack missing
# something with nothing to say so. Which of the five lists it belongs in is a decision, and a
# decision belongs to a person.
#
# NOTHING HERE PRINTS A VALUE. The summary counts variables per category and names them, never
# their contents: this script's whole input is secret.
#
# Usage:
#   infrastructure/local/env-from-prod.sh <path-to-prod-env>
#   infrastructure/local/env-from-prod.sh -            # read the snapshot from stdin
#
# Getting the snapshot is the CALLER's job. `make local-env` does it for you. Either shell works for
# reaching production; the Windows-style backslashes in a `ProxyCommand` path were the only cause of
# the old "PowerShell only" advice.
# `~/.ssh/config` spells it with forward slashes now, so bash reaches production directly.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INFRA_ENV="$ROOT/infrastructure/.env"
FRONTEND_ENV="$ROOT/frontend/.env"

log() { printf '[env-from-prod] %s\n' "$*"; }
fail() {
  printf '[env-from-prod] ERROR %s\n' "$*" >&2
  exit 1
}

[ $# -ge 1 ] || fail "usage: $0 <path-to-prod-env>|-   (see the header)"
command -v openssl >/dev/null || fail "openssl is required to generate the local auth secrets"

SOURCE="$1"
SNAPSHOT="$(mktemp "${TMPDIR:-/tmp}/canari-prod-env.XXXXXX")"
trap 'rm -f "$SNAPSHOT"' EXIT
if [ "$SOURCE" = "-" ]; then
  cat >"$SNAPSHOT"
else
  [ -f "$SOURCE" ] || fail "no such file: $SOURCE"
  cat "$SOURCE" >"$SNAPSHOT"
fi

# CRLF is the expected shape here, not an edge case: the snapshot is routinely captured by
# PowerShell's Set-Content. A trailing CR would end up inside a secret's value.
sed -i 's/\r$//' "$SNAPSHOT"

PROD_NAMES="$(grep -oE '^[A-Z0-9_]+=' "$SNAPSHOT" | tr -d '=' | sort -u)"
[ -n "$PROD_NAMES" ] || fail "the snapshot holds no VARIABLE= lines - wrong file, or a failed capture"
log "snapshot: $(printf '%s\n' "$PROD_NAMES" | wc -l | tr -d ' ') variables"

# ── The five lists ───────────────────────────────────────────────────────────
# Kept exactly as production has them: no local equivalent, or the key that reads the data.
# LIVE_ENABLED is the live routes' deploy lock, `true` on both estates since 2026-10-30; what closes
# lives is the runtime `platform_config.lives_mode`, which the dump carries, so local matches both.
# LIVE_REPLAY_CHAT_ENABLED (the chat kept with a replay, false on both estates), CANAQUIZ_ENABLED and VSS_ENABLED are deploy locks, literals with no secret in them: kept, so local
# answers as production does.
# LIVE_REPLAY_TOTAL_MAX_GB is a disk budget, a number with no secret in it: kept like the TURN budget.
# CAMPUS_TREND_THRESHOLD is a count with no secret in it: kept, so local trends behave as production's.
# PUSH_DEVICE_COMPOSED_TITLES is a feature switch (`1` or empty), no secret in it: kept, so local pushes behave as production does.
# KEY_PACKAGE_KIND_FILTER is one too (`1` or empty), kept for the same reason.
# AVATAR_REFUSE_UNSIGNED is one too.
# LYDIA_CASHIER_PRECHECK is a feature switch (`1` or empty), no secret in it: kept for the same reason.
KEEP="APNS_VOIP_KEY_ID APNS_VOIP_KEY_P8 APNS_VOIP_SANDBOX APNS_VOIP_TEAM_ID APNS_VOIP_TOPIC
AUTHENTIK_BASE_URL CALL_E2E_ENCRYPTION CERCLE_API_KEY CHANNELS_ENCRYPTION_SECRET QUEUED_PAYLOAD_SHARED_WRITES
CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_CALLS_API_TOKEN CLOUDFLARE_TURN_ANALYTICS_TOKEN CLOUDFLARE_TURN_KEY_ID
CLOUDFLARE_TURN_MONTHLY_BUDGET_GB LIVE_REPLAY_TOTAL_MAX_GB CAMPUS_TREND_THRESHOLD
CLOUDFLARE_TURN_TTL_SECONDS EXTERNAL_API_KEY
FIREBASE_SERVICE_ACCOUNT_JSON GOOGLE_SAFE_BROWSING_API_KEY KLIPY_API_KEY
MIGALLERY_API_KEY MIGALLERY_AVATAR_API_KEY MIGALLERY_PREVIEW_API_KEY MIGALLERY_API_URL SERVICE_ACCOUNT_USER_ID
SKY_API_KEY SKY_API_URL TURN_CREDENTIAL TURN_URL
TURN_USERNAME LIVE_ENABLED LIVE_REPLAY_CHAT_ENABLED CANAQUIZ_ENABLED VSS_ENABLED PROFILE_PHOTO_PROMPT_SPACES COMMUNITY_OWNED_MAX PUSH_DEVICE_COMPOSED_TITLES AVATAR_REFUSE_UNSIGNED LYDIA_CASHIER_PRECHECK PIN_VERIFIER_WRITE_HASHED KEY_PACKAGE_KIND_FILTER"

# WRITTEN EMPTY, and this list exists because "no local equivalent" is not the only question.
#
# The rest of KEEP is production's because substituting a value would only produce failures that
# mean nothing. MICONNECT_EDITOR_TOKEN is different in one respect that decides it: it WRITES to the
# production MiConnect, and the local stack signs in through that very instance, so a token here would
# let a local mistake edit a real person. Local gets the typed "not configured" refusal instead.
#
# THE TWO LYDIA PROVIDER TOKENS ARE THE SECOND REASON, since 2026-10-23: production's pair is Lydia's
# PRODUCTION pair, and Lydia moves real money with it. A laptop holding a production dump would hold
# a key that charges a real payer the moment `LYDIA_ENV` named the real Lydia. Local gets
# `LYDIA_ENV=homologation` (LOCAL, below) and no token, so a Lydia call answers "not configured".
#
# LYDIA_RECONCILE_ENABLED for the same reason: the sweep asks Lydia about payments on its own, and a
# local stack must never reconcile against the real Lydia, whatever production's switch says. Empty
# reads as OFF (`LYDIA_RECONCILE_ENABLED === 'true'` and nothing else turns it on).
#
# ANDROID_APP_LINK_SHA256 on its merits: it is not secret (assetlinks.json publishes it), but it is
# useless and misleading here. An Android restore credential is bound to the estate's RP ID, the host
# of FRONTEND_URL, which is localhost locally, so a production fingerprint would make core-service
# report restore AVAILABLE on a stack no phone can restore against. Empty, restore reports itself
# unavailable (503, fails closed) - and the frontend half, VITE_ANDROID_APP_LINK_SHA256, is already
# written empty below for the same reason, so the two halves agree.
#
# HANDOFF_SIGNING_KEY because it is the PRIVATE half of what every MiConnect site trusts to sign a
# person straight in (docs/wiki/sessions.md, "The sign-in handoff"): a laptop holding it could forge a
# token for anybody. Not REGENERATE either: a regenerated hex string is no EC key, and core-service
# would say so at error on every boot. Empty, the local stack mints nothing and opens sites plainly.
# ACCESS_TOKEN_SIGNING_KEY because it is the PRIVATE half that signs every access token of production
# (docs/wiki/sessions.md, "Access tokens are signed with a private key"): a laptop holding it could sign in as
# anybody. Its public half and the rolling-window deadline go blank with it: the local stack then signs and
# verifies HS256 under its own regenerated JWT_SECRET (the compose file's own ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER override).
# MIGALLERY_NOTICE_KEY because it is the credential MiGallery presents to PRODUCTION's notice route: a local
# stack answers 404 there (unset), so a local mistake can never be told of a real person's photos.
# MICONNECT_READER_TOKEN because it reads every MiConnect account: read-only, still personal data.
# The CLOUDFLARE_SFU_* pair because it is production's SFU app, billed to production: a local stack
# that opened sessions on it would spend production's quota and mix its sessions with real calls.
# MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET because it is the credential a push to PRODUCTION carries:
# a local stack has no use for it, and holding it is one more copy to leak.
# The four MEDIA_*_APPLY switches because ON means a local stack deletes stored media: off (empty) is the
# safe local value, and a switch is flipped by hand where it is meant.
BLANK="MICONNECT_EDITOR_TOKEN
MEDIA_ORPHAN_RECLAIM_APPLY MEDIA_CLASSIFY_APPLY MEDIA_DELETE_OUTBOX_APPLY MEDIA_RECLAIM_APPLY
LYDIA_RECONCILE_ENABLED MAIL_RELAY_ENABLED ANDROID_APP_LINK_SHA256 HANDOFF_SIGNING_KEY MICONNECT_READER_TOKEN MIGALLERY_NOTICE_KEY
ACCESS_TOKEN_SIGNING_KEY ACCESS_TOKEN_PUBLIC_KEY ACCESS_TOKEN_LEGACY_HS256_UNTIL
CLOUDFLARE_SFU_APP_ID CLOUDFLARE_SFU_APP_SECRET MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET"

# Regenerated per local stack: these mint or verify credentials.
# LYDIA_KEY_ENCRYPTION_SECRET is here and NOT in KEEP: kept, a laptop holding a production dump
# could decrypt every association's Lydia Business key. Regenerated, the dumped keys simply do not
# open locally (their callbacks are refused), which is the intended outcome.
# LIVE_KEY_ENCRYPTION_SECRET for the same reason: kept, a dump's live keys would open its chat and
# segments; regenerated, a dumped live answers 503 LIVE_KEY_UNAVAILABLE locally.
# PIN_VERIFIER_PEPPER: kept, a laptop holding a dump could try short PINs offline. Regenerated, an already
# hashed PIN of the dump answers `mismatch` locally.
REGENERATE="AGENDA_SIGNING_KEY AVATAR_TOKEN_SECRET CALL_ROOM_SECRET CANAQUIZ_GUEST_TOKEN_SECRET INTERNAL_SECRET
INTERNAL_SHARED_SECRET JWT_SECRET LIVE_KEY_ENCRYPTION_SECRET LIVE_REPORT_SIGNING_KEY
LYDIA_KEY_ENCRYPTION_SECRET MEDIA_ERASED_OWNER_SECRET PIN_VERIFIER_PEPPER SCHOOL_MAIL_DIGEST_KEY TIMETABLE_KEY_ENCRYPTION_SECRET
USAGE_KEY_SECRET VSS_WORK_SECRET"

# Decided by the local topology. The values are written below, not taken from the snapshot.
LOCAL="ALLOW_ORIGIN DELIVERY_PORT DOMAIN FRONTEND_HOST_PORT FRONTEND_URL
LYDIA_ENV GARAGE_ACCESS_KEY_ID GARAGE_ADMIN_HOST_PORT GARAGE_ADMIN_TOKEN GARAGE_API_HOST_PORT GARAGE_BUCKET
GARAGE_ENDPOINT GARAGE_PORT GARAGE_REGION GARAGE_RPC_SECRET GARAGE_SECRET_ACCESS_KEY GARAGE_USE_SSL
GATEWAY_PORT IMAGE_PREFIX NODE_ENV POSTGRES_DB POSTGRES_PASSWORD POSTGRES_USER REGISTRY RUST_LOG
TAG"

# Its own local identity on the production Authentik - never production's client.
OIDC="AUTHENTIK_CLIENT_ID AUTHENTIK_CLIENT_SECRET"

in_list() {
  tr ' ' '\n' <<<"$2" | grep -xF "$1" >/dev/null
}

# ── Every production variable must be in exactly one list ────────────────────
UNKNOWN=""
for name in $PROD_NAMES; do
  hits=0
  for list in "$KEEP" "$BLANK" "$REGENERATE" "$LOCAL" "$OIDC"; do
    in_list "$name" "$list" && hits=$((hits + 1))
  done
  case "$hits" in
    0) UNKNOWN="$UNKNOWN $name" ;;
    1) ;;
    *) fail "$name appears in $hits lists - the classification contradicts itself" ;;
  esac
done

if [ -n "$UNKNOWN" ]; then
  printf '[env-from-prod] ERROR production carries %s variable(s) this script does not classify:\n' \
    "$(printf '%s' "$UNKNOWN" | wc -w | tr -d ' ')" >&2
  for name in $UNKNOWN; do printf '  %s\n' "$name" >&2; done
  fail "add each to KEEP, BLANK, REGENERATE, LOCAL or OIDC above - which one is a decision, not a default"
fi
log "classification: every production variable is accounted for"

# ── Read one value out of the snapshot, whole ────────────────────────────────
# `cut -d= -f2` would truncate FIREBASE_SERVICE_ACCOUNT_JSON at its first `=`. This keeps
# everything after the FIRST separator, which is what a value is.
value_of() {
  sed -n "s/^$1=//p" "$SNAPSHOT" | sed -n 1p
}

# ── infrastructure/.env ──────────────────────────────────────────────────────
[ -f "$INFRA_ENV" ] && {
  cp "$INFRA_ENV" "$INFRA_ENV.bak"
  log "existing infrastructure/.env kept as .env.bak"
}

KEPT_SECRETS=""
NEW_SECRETS=""

{
  cat <<'HEADER'
# LOCAL DEVELOPMENT - GENERATED by infrastructure/local/env-from-prod.sh. Do not commit (gitignored).
#
# This file carries PRODUCTION credentials for the third parties: FCM, APNs, Cloudflare,
# MiGallery, Safe Browsing and the inter-app API keys. Decided by the user on 2026-09-02, so that
# local behaviour is production's behaviour. Three things follow, and they are consequences rather
# than warnings:
#
#   * A LOCAL ACTION CAN REACH A REAL THIRD PARTY. a production dump restore removed every Lydia
#     identifier from the copied database, so nothing real is
#     ADDRESSABLE by accident - but the keys themselves are live. LYDIA IS THE EXCEPTION: its two
#     Provider tokens are empty here and `LYDIA_ENV` is `homologation`, because production's pair
#     moves real money.
#   * PUSH IS PRODUCTION'S SENDER. Same reasoning: the dump truncates `push_token`, so there is no
#     real device to send to. Do not restore that table from anywhere.
#
# The authentication secrets below are LOCAL and freshly generated - a token minted here is not
# valid in production, deliberately. `CHANNELS_ENCRYPTION_SECRET` is production's, because it is the
# key the dumped salon content is encrypted with.
HEADER
  printf '\n# ── Kept as production has them ───────────────────────────────────────────────\n'
  for name in $(printf '%s\n' "$KEEP" | tr ' ' '\n' | grep -v '^$' | sort); do
    if grep -qxF "$name" <<<"$PROD_NAMES"; then
      printf '%s=%s\n' "$name" "$(value_of "$name")"
    fi
  done

  printf '\n# ── Deliberately EMPTY here, live in production ───────────────────────────────\n'
  printf '# A key that WRITES to production is not carried onto a development machine.\n'
  printf '# by hand to exercise the feature; until then it answers "not configured".\n'
  for name in $(printf '%s\n' "$BLANK" | tr ' ' '\n' | grep -v '^$' | sort); do
    printf '%s=\n' "$name"
  done

  printf '\n# ── Generated for this machine on FIRST run, preserved afterwards (auth, not data) ──\n'
  # PRESERVED ON A RE-RUN, AND THAT IS NOT AN OPTIMISATION. A second run used to mint four new
  # secrets, which desynchronises this file from the CONTAINERS already started with the old ones -
  # every internal HMAC call then fails with a signature error that says nothing about a .env having
  # been rewritten. The values carry no production meaning, so keeping them costs nothing; what
  # would cost is a stack whose halves disagree. The previous file is read from the .bak this
  # script has just written.
  for name in $(printf '%s\n' "$REGENERATE" | tr ' ' '\n' | grep -v '^$' | sort); do
    previous=""
    [ -f "$INFRA_ENV.bak" ] && previous=$(sed -n "s/^$name=//p" "$INFRA_ENV.bak" | sed -n 1p)
    if [ -n "$previous" ]; then
      printf '%s=%s\n' "$name" "$previous"
      KEPT_SECRETS="$KEPT_SECRETS $name"
    else
      printf '%s=%s\n' "$name" "$(openssl rand -hex 32)"
      NEW_SECRETS="$NEW_SECRETS $name"
    fi
  done

  printf '\n# ── The local OIDC client on the production Authentik ─────────────────────────\n'
  # The backticks are MARKDOWN in the comment this writes into the generated .env, not a
  # command substitution - single quotes are exactly what keeps them literal.
  # shellcheck disable=SC2016
  printf '# Created as `canari-local`, redirect URIs on http://localhost:8081 - the nginx
'
  printf '# entry the estate is served on, which is where the callback lands. Production'"'"'s client
'
  printf '# is deliberately NOT reused: a page served from localhost must not be able to obtain\n'
  printf '# production tokens under production'"'"'s own client id.\n'
  printf 'AUTHENTIK_CLIENT_ID=%s\n' "${CANARI_LOCAL_OIDC_CLIENT_ID:-}"
  printf 'AUTHENTIK_CLIENT_SECRET=%s\n' "${CANARI_LOCAL_OIDC_CLIENT_SECRET:-}"

  cat <<'TOPOLOGY'

# ── Local topology ───────────────────────────────────────────────────────────
# Most of this is also hardcoded in infrastructure/local/docker-compose.yml, which is what the
# containers actually read; it is written here so that a script or a psql invocation reading this
# file describes the same stack. POSTGRES_* MUST match the compose - the cluster was initialised
# with those.
DOMAIN=localhost
# ALLOW_ORIGIN is NOT written here: production's list is not carried over, and the local one is
# built by the compose file from the port it publishes (CANARI_LOCAL_ALLOW_ORIGIN overrides it).

# IT IS 8081, THE NGINX ENTRY - AND THAT IS A STATEMENT ABOUT THE SERVICES, NOT ABOUT THE FRONTEND.
#
# The SERVICES read this to build the links a HUMAN follows: the checkout return, the Lydia callback,
# a form link, a product link, the aggregated calendar feed. They run in the local stack whichever
# frontend is in use, so their one value has to name a frontend that is ALWAYS there - and 8081 is.
# 1420, the Vite dev server, answers only while somebody has `bun run dev` open, and the phone
# cannot reach it at all: `a1apk.mjs` maps 8081 with `adb reverse` and nothing maps the other. A
# link to 8081 works for a developer on the dev server too; the reverse is not true.
#
# `VITE_FRONTEND_URL` BELOW IS THE OTHER CONSUMER AND KEEPS 1420 DELIBERATELY. That variable is read
# by `publicAppOrigin()` inside the BUNDLE, and this file generates `frontend/.env`, which is the
# dev server's own environment - where 1420 is the right answer. The stack's build overrides it:
# `make local-frontend` passes `VITE_FRONTEND_URL=http://localhost:8081` on the build command line,
# after GRP-4 measured a group invite coming out as `http://localhost:1420/g/join/<token>` on
# 2026-09-05. One variable, two consumers, two right answers, each set by its own consumer.
FRONTEND_URL=http://localhost:8081
NODE_ENV=development
RUST_LOG=chat_gateway=debug,tower_http=debug

# A LOCAL STACK ADDRESSES LYDIA'S SANDBOX, NEVER THE REAL LYDIA, whatever production's .env says.
# Production's Provider tokens are not carried here either (BLANK above), for the same reason.
LYDIA_ENV=homologation

# Not present in production, and REQUIRED the moment NODE_ENV is not `production`: it decides
# whether the refresh cookie carries `Secure`. `true` is correct here and only here - the local
# stack is plain HTTP. core-service REFUSES to start with true under NODE_ENV=production.
ALLOW_INSECURE_COOKIES=true

# Images are built locally, never pulled.
REGISTRY=ghcr.io
IMAGE_PREFIX=emse-students/canari
TAG=local

POSTGRES_USER=admin
POSTGRES_PASSWORD=password
POSTGRES_DB=auth_db

FRONTEND_HOST_PORT=8080
GATEWAY_PORT=3000
DELIVERY_PORT=3001

GARAGE_RPC_SECRET=0000000000000000000000000000000000000000000000000000000000000000
GARAGE_ADMIN_TOKEN=dev-garage-admin-token
GARAGE_ACCESS_KEY_ID=canarilocal
GARAGE_SECRET_ACCESS_KEY=canari-local-garage-secret-key
GARAGE_API_HOST_PORT=19010
GARAGE_ADMIN_HOST_PORT=19011
GARAGE_ENDPOINT=garage
GARAGE_PORT=3900
GARAGE_USE_SSL=false
GARAGE_REGION=garage
GARAGE_BUCKET=canari-media
TOPOLOGY
} >"$INFRA_ENV"

log "wrote infrastructure/.env"
[ -n "$NEW_SECRETS" ] && log "  auth secrets GENERATED:$NEW_SECRETS"
[ -n "$KEPT_SECRETS" ] && log "  auth secrets kept from the previous file:$KEPT_SECRETS"
# A generated secret is only in step with a RESTARTED stack: the containers read this file at start.
[ -n "$NEW_SECRETS" ] && [ -n "$KEPT_SECRETS" ] && log \
  "  NOTE: some were generated and some kept - restart the stack so every container agrees"

# ── frontend/.env ────────────────────────────────────────────────────────────
# Deliberately SHORT. `frontend/vite.config.js` proxies every backend route to its local service
# (`/api/auth` -> 3012, `/api/mls/` -> 3010, `/api/posts` -> 3014, `/api/ws` -> 3000, ...), so the
# service URLs are not needed at all in local dev - and the frontend ends up SAME-ORIGIN with the
# API, which is the shape production has through nginx.
[ -f "$FRONTEND_ENV" ] && {
  cp "$FRONTEND_ENV" "$FRONTEND_ENV.bak"
  log "existing frontend/.env kept as .env.bak"
}

cat >"$FRONTEND_ENV" <<FRONTEND
# LOCAL DEVELOPMENT - GENERATED by infrastructure/local/env-from-prod.sh. Do not commit (gitignored).
#
# Short on purpose: vite.config.js proxies every /api/* route to the local service, so the six
# VITE_*_URL variables are unnecessary here and their absence is what keeps the dev server
# same-origin with the API.
VITE_FRONTEND_URL=http://localhost:1420
VITE_AUTHENTIK_URL=$(value_of AUTHENTIK_BASE_URL)
VITE_AUTHENTIK_CLIENT_ID=${CANARI_LOCAL_OIDC_CLIENT_ID:-}

# Mobile only, and both are build-time identities rather than secrets: the Android App Links
# certificate fingerprint and the Apple team id. CI injects them; they are empty here because an
# App Link cannot point at localhost anyway (see the campaign pages - the phone reaches the local
# stack over adb reverse, and the App Link path is verified against a deployed estate).
VITE_ANDROID_APP_LINK_SHA256=
VITE_APPLE_TEAM_ID=
FRONTEND

log "wrote frontend/.env"

if [ -z "${CANARI_LOCAL_OIDC_CLIENT_ID:-}" ]; then
  log "OWED: the canari-local OIDC client does not exist yet, so AUTHENTIK_CLIENT_ID/SECRET and"
  log "      VITE_AUTHENTIK_CLIENT_ID are EMPTY - login will fail until they are filled. Re-run with"
  log "      CANARI_LOCAL_OIDC_CLIENT_ID and CANARI_LOCAL_OIDC_CLIENT_SECRET set."
fi
log "done - no value was printed by this script"
