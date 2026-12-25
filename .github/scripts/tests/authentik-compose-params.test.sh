#!/usr/bin/env bash
#
# MiConnect's compose file is ONE file for production and the test stack: the project name and the
# public domain are parameters whose defaults are production's values.
#
# WHY. The test stack's host copy differs from the repo file (own project name and domain), which is
# why the release can only copy the image tag, not the file (docs/wiki/infrastructure/authentik-release-deploy.md).
# A defaulted parameter changes nothing on production, and lets the file be copied once the release
# does. `docker compose config` renders the file without a daemon; the volume names must NOT move
# with the project name's default (a renamed volume is a silent empty database).
#
# Run by `make test-ci-scripts`; skipped with a notice when no docker compose is installed.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
SRC="$REPO/infrastructure/authentik/compose.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# The file reads `.env` beside it (env_file); an empty one stands in for the host's.
cp "$SRC" "$WORK/compose.yml"
: >"$WORK/.env"
FILE="$WORK/compose.yml"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
bad() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

if ! docker compose version >/dev/null 2>&1; then
  echo "authentik-compose-params: docker compose not installed, skipped"
  exit 0
fi

# The required secrets, as dummies: the render needs them, nothing starts.
export PG_PASS=x AUTHENTIK_SECRET_KEY=x AUTHENTIK_TAG=x MIGALLERY_AVATAR_SIGNING_KEY=x \
  MICONNECT_CAS_CONSUMER_SECRET=x MICONNECT_EDITOR_TOKEN=x MICONNECT_READER_TOKEN=x
unset MICONNECT_PROJECT AUTHENTIK_URL_DOMAIN

render() { docker compose -f "$FILE" config 2>&1; }

default="$(render)"
if printf '%s\n' "$default" | grep -q '^name: miconnect$'; then ok "unset: the project is miconnect"; else bad "unset: the project is not miconnect"; fi
if printf '%s\n' "$default" | grep -q 'AUTHENTIK_URL_DOMAIN: auth.canari-emse.fr'; then ok "unset: the domain is production's"; else bad "unset: the domain is not production's"; fi

other="$(MICONNECT_PROJECT=miconnect-test AUTHENTIK_URL_DOMAIN=auth.example.test render)"
if printf '%s\n' "$other" | grep -q '^name: miconnect-test$'; then ok "MICONNECT_PROJECT names the project"; else bad "MICONNECT_PROJECT is ignored"; fi
if printf '%s\n' "$other" | grep -q 'AUTHENTIK_URL_DOMAIN: auth.example.test'; then ok "AUTHENTIK_URL_DOMAIN sets the domain"; else bad "AUTHENTIK_URL_DOMAIN is ignored"; fi

volumes() { grep -E '^    name: ' | sort; }
if [ "$(printf '%s\n' "$default" | sed -n '/^volumes:/,$p' | volumes)" = "$(printf '%s\n' "$other" | sed -n '/^volumes:/,$p' | volumes | sed 's/miconnect-test_/miconnect_/')" ]; then
  ok "the volume names follow the project name only by prefix"
else
  bad "the volume names changed beyond the project prefix"
fi

printf '%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
