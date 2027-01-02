#!/usr/bin/env bash
#
# Renders infrastructure/.env for ONE deployed environment, from env-manifest.tsv beside this file.
#
# WHY IT EXISTS. The 34 keys it writes used to be ~40 hand-written if/upsert/warn blocks inside
# `cd.yml`'s deploy job. See the manifest's header for the two failure modes that shape caused. What
# matters here is the consequence for a second environment: the logic is now written once and takes
# the environment as an argument, so dev and production cannot drift apart by being maintained
# separately.
#
# THE ONE RULE THAT MAKES ISOLATION REAL, AND IT IS AN INDIRECTION, NOT A DOCUMENT. A manifest row
# says `secret:AUTHENTIK_URL`. In production this script reads the environment variable
# `AUTHENTIK_URL`. In dev it reads `DEV_AUTHENTIK_URL` and NEVER the bare name. So a dev secret that
# nobody created is EMPTY - not production's value - and a `required` row then fails the deploy
# before a container is touched. That is the whole reason `cd-dev.yml` was dangerous: it read the
# bare names, so every secret production had, dev silently inherited, `JWT_SECRET` included - and a
# shared signing secret makes a token minted by either environment valid in the other.
#
# THE DEV_ NAMES LIVE IN THE `development` ENVIRONMENT SINCE 2026-11-13, AND THE PREFIX STAYS. An
# environment secret overrides a repository secret of the same name, but a name the environment
# LACKS is read from the repository - where production's bare names still are until their deletion.
# The prefix keeps a missing dev name empty whatever the repository holds. Dropping it is a later,
# separate step with a precondition the release preflight must prove first
# (docs/wiki/cicd.md#where-a-secret-lives-and-why).
#
# Usage:
#   render-env.sh --environment prod|dev --domain canari-emse.fr [--build dev.abc1234] [--out FILE]
#
# It writes nothing until every `required` row has a value, so a failed run leaves the previous
# .env in place rather than a half-written one.

set -euo pipefail

MANIFEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/env-manifest.tsv"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

ENVIRONMENT=""
DOMAIN=""
BUILD=""
OUT=""

while [ $# -gt 0 ]; do
  case "$1" in
  --environment)
    ENVIRONMENT="${2:-}"
    shift 2
    ;;
  --domain)
    DOMAIN="${2:-}"
    shift 2
    ;;
  --build)
    BUILD="${2:-}"
    shift 2
    ;;
  --out)
    OUT="${2:-}"
    shift 2
    ;;
  *)
    printf 'render-env: unknown argument %s\n' "$1" >&2
    exit 2
    ;;
  esac
done

case "$ENVIRONMENT" in
prod | dev) ;;
*)
  printf 'render-env: --environment must be prod or dev (got "%s")\n' "$ENVIRONMENT" >&2
  exit 2
  ;;
esac

[ -n "$DOMAIN" ] || {
  printf 'render-env: --domain is required\n' >&2
  exit 2
}
[ -f "$MANIFEST" ] || {
  printf 'render-env: manifest not found at %s\n' "$MANIFEST" >&2
  exit 2
}

TEMPLATE="$REPO_ROOT/infrastructure/.env.example"
[ -f "$TEMPLATE" ] || {
  printf 'render-env: %s is missing - cannot generate .env\n' "$TEMPLATE" >&2
  exit 1
}
: "${OUT:=$REPO_ROOT/infrastructure/.env}"

# ── Where a value comes from ──────────────────────────────────────────────────
# The indirection described in the header. `dev` prefixes; `prod` does not. Nothing else in this
# script knows about environments, which is what keeps the two paths identical in every other way.
secret_value() {
  local name="$1" varname
  if [ "$ENVIRONMENT" = "dev" ]; then
    varname="DEV_${name}"
  else
    varname="$name"
  fi
  printf '%s' "${!varname-}"
}

# ── The computed values ───────────────────────────────────────────────────────
# ALLOW_ORIGIN is the chat-gateway's CORS list, and the origins a socket upgrade may name on
# call-service and on the gateway. Every entry is a Canari client, and dropping one costs that
# client the gateway and its calls. The three tauri spellings
# are the app itself, one per platform - `http(s)://tauri.localhost` on Android/Windows,
# `tauri://localhost` on iOS/macOS/Linux; omitting the iOS spelling from the Nest list once cost
# that platform its login.
#
# THE LIST IS EXACT, AND PRODUCTION'S NAMES NO LOOPBACK ORIGIN. The dev-server pair (`localhost:1420`,
# and `127.0.0.1:1420` as tauri.conf.json's devUrl spells it) is a client of the dev estate only:
# dev's list carries it, and the Nest services there accept it from this same list.
#
# THE DEPLOY'S COLOUR DOES NOT PROVE THIS VALUE: an origin that is merely WRONG parses fine and
# simply matches nothing. Read the served header back after deploying.
#
# The two environments differ in ONE way and it matters: production's list carries
# `https://dev.<domain>` because that name is a proxied CNAME onto production's own tunnel today,
# so a list built from FRONTEND_URL alone would refuse a hostname production itself serves. Dev's
# list does NOT carry production's origin - dev has no business accepting it.
#
# PRODUCTION CARRIES BOTH PUBLIC APEXES, and that is the third way these two lists differ. The
# estate answers on `canari.emse.fr` (canonical, what FRONTEND_URL names) and on the legacy
# `canari-emse.fr`, which `DOMAIN` still spells because it is also the Cloudflare zone name and
# dev's suffix. A list built from FRONTEND_URL alone drops whichever of the two it does not name,
# and the entry that disappears costs a real client the gateway with no server-side error - exactly
# what the paragraph above warns about. Deduplicated, because while the secret still names the
# legacy apex the two are the same string and the rendered list must not grow a twin.
compute_allow_origin() {
  local frontend_url="$1" tauri dev_server
  tauri="http://tauri.localhost,https://tauri.localhost,tauri://localhost"
  dev_server="http://localhost:1420,http://127.0.0.1:1420"
  if [ "$ENVIRONMENT" = "dev" ]; then
    printf '%s,%s,%s' "$frontend_url" "$dev_server" "$tauri"
  else
    printf '%s,https://%s,https://dev.%s,%s' "$frontend_url" "$DOMAIN" "$DOMAIN" "$tauri" |
      awk -v RS=, -v ORS= '!seen[$0]++ { printf "%s%s", (n++ ? "," : ""), $0 }'
  fi
}

# ── Values kept from the host ────────────────────────────────────────────────
# The previous rendered file (OUT) is the only durable home of a switch the operator flips on the
# host: the template is regenerated on every deploy, so a key not written back is DROPPED. A value
# is carried only when it is a single line of safe characters, so it can never smuggle a second key.
host_value() {
  local key="$1" line value
  [ -f "$OUT" ] || return 0
  line="$(grep -m1 "^${key}=" "$OUT" || true)"
  value="${line#"${key}="}"
  if [[ "$value" =~ ^[A-Za-z0-9._:/-]{0,64}$ ]]; then
    # The switches read `=== '1'`: any other non-empty word (true, yes, 2) is carried but leaves
    # the switch OFF, so the operator who typed it is told, by key, instead of believing it is on.
    if [ -n "$value" ] && [ "$value" != "1" ]; then
      printf '::warning::%s is "%s" on the host: a switch is ON only when it is exactly 1, so this one is OFF\n' "$key" "$value" >&2
    fi
    printf '%s' "$value"
  else
    printf '::warning::the host value of %s is not a plain word (a quote or a space?), dropped: the switch is OFF\n' "$key" >&2
  fi
}

# A feature switch the lead sets as a GITHUB VARIABLE (`var:NAME` in the manifest), not a secret: the
# value is no credential, and an environment variable of the `development` / `production` GitHub
# environment is read AND changed from GitHub, where the host's .env belongs to the deploy account.
# The BARE name is read in both estates (no DEV_ prefix): the environment scopes it, so a variable
# set on `development` is invisible to production. Unset means off, and so does any word other than
# `1` (the services read `=== '1'`), with a warning naming the key. Same safe-word rule as
# host_value: a value is written into a line-based .env, so nothing else is carried.
var_value() {
  local key="$1" value
  value="${!key-}"
  if [[ "$value" =~ ^[A-Za-z0-9._:/-]{0,64}$ ]]; then
    if [ -n "$value" ] && [ "$value" != "1" ]; then
      printf '::warning::the GitHub variable %s is "%s": a switch is ON only when it is exactly 1, so this one is OFF\n' "$key" "$value" >&2
    fi
    printf '%s' "$value"
  else
    printf '::warning::the GitHub variable %s is not a plain word (a quote or a space?), dropped: the switch is OFF\n' "$key" >&2
  fi
}

# ── Transforms ───────────────────────────────────────────────────────────────
# .env is line-based, so a value carrying a newline would truncate the file at that point and every
# key after it would be lost. Both transforms below exist for exactly that reason.
transform_value() {
  local key="$1" value="$2"
  case "$key" in
  FIREBASE_SERVICE_ACCOUNT_JSON)
    # A service-account JSON is pretty-printed by the console that emits it.
    printf '%s' "$value" | tr -d '\r\n'
    ;;
  APNS_VOIP_KEY_P8)
    # A raw PEM is multi-line; ApnsVoipService accepts base64 or PEM, so encode when it is PEM.
    case "$value" in
    *"BEGIN PRIVATE KEY"*) printf '%s' "$value" | base64 -w0 ;;
    *) printf '%s' "$value" ;;
    esac
    ;;
  *)
    printf '%s' "$value"
    ;;
  esac
}

# ── The published host ports ──────────────────────────────────────────────────
# THREE PORTS THAT MUST DIFFER BETWEEN THE TWO ESTATES, because both run on ONE machine and a port
# is machine-wide. They were previously written by `cd.yml` in the shape
# `grep -q '^KEY=' .env || echo KEY=<dev value>`, which never fired once: `render-env.sh` builds
# .env from `infrastructure/.env.example`, and the template DECLARES all three - 8080, 19010, 19011,
# production's own numbers. The key was never missing, so the dev override was never applied, and
# dev's rendered .env asked for production's frontend port. The estate would have refused to start
# on "port is already allocated" - or, on a restart race, taken production's traffic.
#
# The lesson is the shape, not the numbers: an "add it if absent" default is only a default when the
# key can actually be absent. Computed here instead, so ONE place decides and `render-env.sh` upserts
# it over whatever the template said.
#
# PRODUCTION IS 8081 AND NOT 8080, AND THAT IS NOT A PREFERENCE: on the shared host, another local
# service has held 127.0.0.1:8080 since 2026-09-22, so a publish of 0.0.0.0:8080 fails outright
# with `bind: address already in use`. 8080 was correct for as long as production had a machine to
# itself; the move on 2026-09-24 started the frontend by hand on 8081 and taught nginx 8081 in
# `canari.conf` and `canari-prod.conf`, and nothing brought this function along - so the first
# AUTOMATED production deploy after the move (v0.18.23) took production down. Do not "tidy" it back.
compute_frontend_host_port() {
  if [ "$ENVIRONMENT" = "dev" ]; then printf '3080'; else printf '8081'; fi
}

# Garage's S3 API and admin ports. Published on 127.0.0.1 only, on both estates, and offset for dev.
compute_garage_api_host_port() {
  if [ "$ENVIRONMENT" = "dev" ]; then printf '19100'; else printf '19010'; fi
}
compute_garage_admin_host_port() {
  if [ "$ENVIRONMENT" = "dev" ]; then printf '19101'; else printf '19011'; fi
}

# The Lydia reconciliation sweep (docs/wiki/lydia-api.md section 7): ON on both estates (dev since
# 2026-10-27, production since the measurement of 2026-12-17 on real requests: the signed amount
# format is right by request_uuid). The off path: revert this function in a commit. A LOCAL stack
# restored from a production dump keeps it blank (env-from-prod.sh), so it never asks the real Lydia.
compute_lydia_reconcile_enabled() {
  printf 'true'
}

# The mail relay's switch (chat-gateway, docs/wiki/mail-client.md D12): ON on both estates (dev
# since 2026-11-29, production since 1.9.1, owner decision of 2026-12-05; the RENATER per-IP limits
# re-measure was dropped). The off path: revert this function in a commit, or turn `mail_mode` off at
# /admin/platform, which closes every client at once without a deploy.
compute_mail_relay_enabled() {
  printf 'true'
}

# The key-group shared-payload WRITER (chat-delivery, migration 034): dev on, production after the
# GAP-4 row passes with the writer on (docs/wiki/services/chat-delivery-mls-key-group-frames.md).
# Turning production on is a change to this function, in a commit.
compute_queued_payload_shared_writes() {
  if [ "$ENVIRONMENT" = "dev" ]; then printf 'true'; else printf 'false'; fi
}

# ── Minimum lengths ───────────────────────────────────────────────────────────
# A value can be PRESENT and still unusable: social-service refuses to sign anything with an
# AGENDA_SIGNING_KEY shorter than 32 characters and answers 503 at runtime, which the deploy's
# colour never shows (iPhone reading on dev, 2026-10-06). So the length is refused HERE, naming the
# secret, exactly as an absent one is. Prints the minimum, or nothing when the key has none.
min_length() {
  case "$1" in
  AGENDA_SIGNING_KEY) printf '32' ;;
  # Signs a reported live chat line kept for staff (WP-L8b); shorter, social-service refuses the
  # report with 503 LIVE_REPORT_SIGNING_UNAVAILABLE.
  LIVE_REPORT_SIGNING_KEY) printf '32' ;;
  LYDIA_KEY_ENCRYPTION_SECRET) printf '32' ;;
  TIMETABLE_KEY_ENCRYPTION_SECRET) printf '32' ;;
  # Seals each live's key at rest (migration 110); shorter, social-service refuses every live start
  # with 503 LIVE_KEY_SEALING_UNAVAILABLE.
  LIVE_KEY_ENCRYPTION_SECRET) printf '32' ;;
  # Signs the viewer-bound avatar token (core-service, avatar-token.ts); shorter, core-service mints
  # none and every avatar URL goes unsigned.
  AVATAR_TOKEN_SECRET) printf '32' ;;
  # Keys the at-rest hash of every PIN verifier (chat-delivery, pin-verifier-hash.ts); shorter, the
  # service refuses to start.
  PIN_VERIFIER_PEPPER) printf '32' ;;
  # Keys the digest of a member's school address (core-service, school-mail-digest.ts); shorter,
  # core-service digests nothing and no mail sender is shown with a Canari face.
  SCHOOL_MAIL_DIGEST_KEY) printf '32' ;;
  esac
}

# ── Public values ─────────────────────────────────────────────────────────────
# A value that is long enough and still no secret: the local stack's default, written in a PUBLIC
# repository (infrastructure/local/docker-compose.yml). An estate holding it signs every agenda link
# with a key anybody can read, so it is refused here, naming the secret. deploy-env.test.sh reads the
# literal back from the compose file, so the two cannot drift. Prints the value, or nothing.
public_default() {
  case "$1" in
  AGENDA_SIGNING_KEY) printf 'dev-agenda-signing-key-change-me-0123456789abcdef' ;;
  PIN_VERIFIER_PEPPER) printf 'dev-pin-verifier-pepper-change-me-0123456789' ;;
  esac
}

# ── Whole numbers ─────────────────────────────────────────────────────────────
# A value the service reads as a NUMBER, refused here when it is not one, whatever its disposition:
# chat-delivery reads an unreadable TURN budget as 0 and turns TURN off on every call, which the
# deploy's colour would never show. 15 digits at most: past that a JavaScript number is not exact.
whole_number() {
  case "$1" in
  CLOUDFLARE_TURN_MONTHLY_BUDGET_GB) return 0 ;;
  esac
  return 1
}

# ── Enumerated values ─────────────────────────────────────────────────────────
# A value the service reads as ONE OF A FEW WORDS. core-service maps any LYDIA_ENV other than
# `production` to the sandbox base URL, so a typo such as `prod` would silently send production's
# Provider pair to the sandbox. Prints the accepted words, space-separated, or nothing when the key
# is free-form. The list belongs to an ENVIRONMENT: production accepts `production` and nothing
# else (user, 2026-10-23), so pointing it at the sandbox needs a deliberate edit of this function,
# in a pull request, rather than a secret typed by hand. (Dev skips the row; its compose pins the
# sandbox as a literal.)
allowed_values() {
  case "$1:$2" in
  LYDIA_ENV:prod) printf 'production' ;;
  esac
}

# ── Pass 1: resolve everything, and fail before writing anything ─────────────
# Two passes deliberately. A required secret discovered missing halfway through would otherwise
# leave .env regenerated from the template with some keys upserted and the rest at their template
# defaults - which starts, and is wrong. Nothing is written until every row has been resolved.
declare -a WRITE_KEYS=()
declare -a WRITE_VALUES=()
declare -a WARNINGS=()
MISSING=0
FRONTEND_URL_VALUE=""

# FRONTEND_URL is resolved first because ALLOW_ORIGIN is built from it.
FRONTEND_URL_VALUE="$(secret_value BASE_URL)"

while IFS=$'\t' read -r key prod dev source note; do
  case "$key" in "" | \#*) continue ;; esac

  disposition="$prod"
  [ "$ENVIRONMENT" = "dev" ] && disposition="$dev"

  # `skip` is the only disposition that may be silent about a key the other environment requires:
  # the absence is the decision, so a warning would be noise. See the manifest header.
  [ "$disposition" = "skip" ] && continue

  value=""
  case "$source" in
  literal:*) value="${source#literal:}" ;;
  computed)
    case "$key" in
    ALLOW_ORIGIN) value="$(compute_allow_origin "$FRONTEND_URL_VALUE")" ;;
    DEPLOY_BUILD) value="$BUILD" ;;
    FRONTEND_HOST_PORT) value="$(compute_frontend_host_port)" ;;
    GARAGE_API_HOST_PORT) value="$(compute_garage_api_host_port)" ;;
    GARAGE_ADMIN_HOST_PORT) value="$(compute_garage_admin_host_port)" ;;
    LYDIA_RECONCILE_ENABLED) value="$(compute_lydia_reconcile_enabled)" ;;
    MAIL_RELAY_ENABLED) value="$(compute_mail_relay_enabled)" ;;
    QUEUED_PAYLOAD_SHARED_WRITES) value="$(compute_queued_payload_shared_writes)" ;;
    *)
      printf 'render-env: %s is marked computed and nothing computes it\n' "$key" >&2
      exit 2
      ;;
    esac
    ;;
  host:*)
    # A value the OPERATOR sets on the host (a feature switch flipped by hand): the previous
    # rendered file is read back, so a deploy never drops it. Absent there, the template default
    # (empty = off) stands. Only a plain KEY=value line is carried; anything else is ignored.
    value="$(host_value "$key")"
    ;;
  var:*) value="$(var_value "${source#var:}")" ;;
  secret:*) value="$(transform_value "$key" "$(secret_value "${source#secret:}")")" ;;
  *)
    printf 'render-env: %s has an unknown SOURCE "%s"\n' "$key" "$source" >&2
    exit 2
    ;;
  esac

  if [ -z "$value" ]; then
    case "$disposition" in
    required)
      printf '::error::%s is not set for the %s environment - %s\n' "$key" "$ENVIRONMENT" "$note" >&2
      MISSING=1
      ;;
    warn) WARNINGS+=("::warning::$key is not set - $note") ;;
    silent | literal | computed) ;;
    *)
      printf 'render-env: %s has an unknown disposition "%s"\n' "$key" "$disposition" >&2
      exit 2
      ;;
    esac
    continue
  fi

  minimum="$(min_length "$key")"
  if [ -n "$minimum" ] && [ "${#value}" -lt "$minimum" ] && [ "$disposition" = "required" ]; then
    printf '::error::%s is set for the %s environment but is only %s characters, %s needs at least %s - %s
'       "$key" "$ENVIRONMENT" "${#value}" "$key" "$minimum" "$note" >&2
    MISSING=1
    continue
  fi

  public="$(public_default "$key")"
  if [ -n "$public" ] && [ "$value" = "$public" ]; then
    printf '::error::%s is set for the %s environment to the local stack'"'"'s PUBLIC default (infrastructure/local/docker-compose.yml) - generate one with openssl rand -hex 32 - %s
'       "$key" "$ENVIRONMENT" "$note" >&2
    MISSING=1
    continue
  fi

  if whole_number "$key" && ! [[ "$value" =~ ^[0-9]{1,15}$ ]]; then
    printf '::error::%s is set for the %s environment but is not a whole number - %s
'       "$key" "$ENVIRONMENT" "$note" >&2
    MISSING=1
    continue
  fi

  allowed="$(allowed_values "$key" "$ENVIRONMENT")"
  accepted=0
  for word in $allowed; do
    if [ "$value" = "$word" ]; then accepted=1; fi
  done
  if [ -n "$allowed" ] && [ "$accepted" -eq 0 ]; then
    printf '::error::%s is set for the %s environment to "%s", which is not one of: %s - %s\n' \
      "$key" "$ENVIRONMENT" "$value" "$allowed" "$note" >&2
    MISSING=1
    continue
  fi

  WRITE_KEYS+=("$key")
  WRITE_VALUES+=("$value")
done <"$MANIFEST"

# ── The access token's HS256 window, judged against the clock of THIS render ───────────────────────
# docs/wiki/access-token-keys.md. While core-service has no ACCESS_TOKEN_SIGNING_KEY it signs HS256,
# which every verifier refuses once ACCESS_TOKEN_LEGACY_HS256_UNTIL has passed: a 401, renew, 401 loop
# for everybody, and a core restart that refuses to start. So that state is made impossible HERE, not
# merely loud in the services: a deploy that leaves it reachable is refused before any container is
# touched.
#   - no signing key (step 1): ACCESS_TOKEN_LEGACY_HS256_UNTIL must be exactly "open", a window with no
#     deadline, so a slipped step 2 can never close the estate;
#   - a signing key: "open" is refused; a numeric deadline (step 2 sets the deploy plus two hours) is
#     within 30 days, and a stale one is only a warning; unset is the final state;
#   - a deadline is never accepted without a signing key.
# TTL below is ACCESS_TOKEN_TTL_SECONDS (apps/core-service/src/auth/token-lifetimes.ts, asserted equal
# by deploy-env.test.sh). RENDER_ENV_NOW is the clock the tests inject; a deploy never sets it.
ACCESS_TOKEN_TTL=3600
ACCESS_TOKEN_MAX_AHEAD=$((30 * 24 * 3600))
check_access_token_window() {
  local signing until now ahead
  signing="$(secret_value ACCESS_TOKEN_SIGNING_KEY)"
  until="$(secret_value ACCESS_TOKEN_LEGACY_HS256_UNTIL)"
  now="${RENDER_ENV_NOW:-$(date +%s)}"
  if [ -n "$(secret_value ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER)" ]; then
    printf '::error::ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER is the local stack'"'"'s override and a deployed estate refuses it\n' >&2
    MISSING=1
  fi
  if [ -n "$until" ] && [ "$until" != open ] && ! [[ "$until" =~ ^[0-9]{1,12}$ ]]; then
    printf '::error::ACCESS_TOKEN_LEGACY_HS256_UNTIL is neither "open" nor unix seconds for the %s environment\n' "$ENVIRONMENT" >&2
    MISSING=1
    return
  fi
  if [ -z "$signing" ]; then
    # Step 1: the window has NO deadline, it is open until a signing key exists. A date here would be
    # a clock that closes the estate if step 2 slips.
    if [ "$until" != open ]; then
      printf '::error::ACCESS_TOKEN_SIGNING_KEY is not set for the %s environment, so ACCESS_TOKEN_LEGACY_HS256_UNTIL must be exactly "open" (step 1 has no deadline): core-service would otherwise sign HS256 tokens that a closing window makes every verifier refuse\n' "$ENVIRONMENT" >&2
      MISSING=1
    fi
    return
  fi
  if [ "$until" = open ]; then
    printf '::error::ACCESS_TOKEN_LEGACY_HS256_UNTIL=open is only for step 1 (no signing key); with a signing key set the deadline to this deploy plus two hours (step 2) or clear it (step 3)\n' >&2
    MISSING=1
    return
  fi
  [ -z "$until" ] && return
  if [ "$until" -gt $((now + ACCESS_TOKEN_MAX_AHEAD)) ]; then
    printf '::error::ACCESS_TOKEN_LEGACY_HS256_UNTIL is more than 30 days ahead for the %s environment (a milliseconds value?)\n' "$ENVIRONMENT" >&2
    MISSING=1
    return
  fi
  ahead=$((until - now))
  if [ "$ahead" -lt "$ACCESS_TOKEN_TTL" ]; then
    # A signing key makes this harmless (core signs ES256): the window only decides how long old
    # HS256 tokens are honoured, so a stale deadline is a warning, never a refusal.
    WARNINGS+=("::warning::ACCESS_TOKEN_LEGACY_HS256_UNTIL is past or closes within one access-token lifetime: clear it (step 3)")
  fi
}
check_access_token_window

if [ "$MISSING" -ne 0 ]; then
  printf '::error::refusing to write %s - the environment is incomplete and a partial .env starts, and is wrong\n' \
    "$OUT" >&2
  exit 1
fi

# ── Pass 2: write ────────────────────────────────────────────────────────────
# Regenerated from the template on every deploy so .env stays ordered like .env.example, drops keys
# that are no longer in it, and never accumulates leftovers. Every real secret is re-injected below,
# so nothing is lost; non-secret defaults come straight from the template.
#
# THE RENDERED FILE IS PRIVATE TO ITS OWNER (mode 0600): it holds every secret of the estate. The
# umask covers each intermediate file this pass creates, and the chmod states the mode of the one
# that is moved into place, whatever umask the caller runs under. `mv` keeps the source's mode, so
# the file at OUT is born 0600 rather than tightened after it exists.
umask 077
TMP="$(mktemp "${TMPDIR:-/tmp}/render-env.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
cp "$TEMPLATE" "$TMP"

i=0
while [ "$i" -lt "${#WRITE_KEYS[@]}" ]; do
  key="${WRITE_KEYS[$i]}"
  # Drop any existing line for this key, then append. Not sed: a URL value contains '/' and a JSON
  # value contains almost everything, so no delimiter is safe.
  grep -v "^${key}=" "$TMP" >"$TMP.next" || true
  mv "$TMP.next" "$TMP"
  printf '%s=%s\n' "$key" "${WRITE_VALUES[$i]}" >>"$TMP"
  i=$((i + 1))
done

chmod 600 "$TMP"
mv "$TMP" "$OUT"
trap - EXIT

for w in ${WARNINGS+"${WARNINGS[@]}"}; do printf '%s\n' "$w"; done
printf 'rendered %s for the %s environment: %s keys written\n' "$OUT" "$ENVIRONMENT" "${#WRITE_KEYS[@]}"
