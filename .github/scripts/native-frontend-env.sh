#!/usr/bin/env bash
# The frontend `.env` of a NATIVE-client build, with the estate assertion every shipped client carries.
#
# A desktop binary bakes its backend origin in and cannot be re-pointed after it is downloaded, so
# an alpha built against production would write real data and a stable built against dev would
# point every user at a box wiped every Monday. The verdict is `lib/backend-url.sh`'s, the one copy
# `build.yml`, `android.yml` and `ios.yml` share.
#
# Usage: native-frontend-env.sh <env-file>
# Reads IS_PRERELEASE (the string "true" or "false"), APP_URL, IDP_URL and IDP_CLIENT, and
# NATIVE_CLIENT (Android, iOS, Desktop) for the `<client> build targets <estate>` line.
# Exits 1, writing nothing, when a name is empty or the URL belongs to the wrong estate.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/backend-url.sh disable=SC1091
source "$HERE/lib/backend-url.sh"

OUT="${1:?usage: native-frontend-env.sh <env-file>}"
echo "native-frontend-env: prerelease=${IS_PRERELEASE:-} -> ${OUT}"

KIND="stable"
[ "${IS_PRERELEASE:-}" = "true" ] && KIND="pre-release"

for name in APP_URL IDP_URL IDP_CLIENT; do
  if [ -z "${!name:-}" ]; then
    echo "::error::${name} is empty for a ${KIND} native build. Each estate's secrets live in its own environment, and there is no fallback between them."
    exit 1
  fi
done

VERDICT="$(classify_backend_url "$APP_URL")"
echo "native-frontend-env: the backend URL classifies as ${VERDICT}"
if [ "$KIND" = "pre-release" ] && [ "$VERDICT" != "dev" ]; then
  echo "::error::This is a PRE-RELEASE but its backend URL resolves to '${VERDICT}', not dev. Refusing to build an alpha native app pointing anywhere else."
  exit 1
fi
if [ "$KIND" = "stable" ] && [ "$VERDICT" != "production" ]; then
  echo "::error::This is a STABLE release but its backend URL resolves to '${VERDICT}', not production. Refusing to build a production native app pointing anywhere else."
  exit 1
fi

# The line the tester-build gate reads in the job log (`tools/cross-client-harness/testerbuild.mjs`,
# TARGETS_DEV): "Android build targets dev (...)". NATIVE_CLIENT names the client, as it did when
# each workflow printed its own.
echo "${NATIVE_CLIENT:-Native} build targets ${VERDICT} (${APP_URL})"

{
  for v in FRONTEND GATEWAY DELIVERY MEDIA CALL SOCIAL CORE; do
    echo "VITE_${v}_URL=${APP_URL}"
  done
  echo "VITE_AUTHENTIK_URL=${IDP_URL}"
  echo "VITE_AUTHENTIK_CLIENT_ID=${IDP_CLIENT}"
  # The banner the dev web estate and the alpha phones carry: an unset value reads as production.
  if [ "$KIND" = "pre-release" ]; then echo "VITE_DEPLOY_ENVIRONMENT=development"; fi
  # Signed by the release key the association files list, so the phone sign-in may ask for its
  # verified https return (frontend/src/lib/mobile/signInCallback.ts). A local or --debug build
  # never runs this script and keeps the custom scheme.
  if [ "$KIND" = "pre-release" ]; then echo "VITE_APP_LINK_VERIFIED_BUILD=true"; fi
} > "$OUT"
echo "native-frontend-env: wrote $(wc -l < "$OUT") lines"
