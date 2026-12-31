#!/usr/bin/env bash
# Decide, and loudly, whether a desktop leg of desktop.yml SIGNS what it builds.
#
#   desktop-signing.sh macos                 reads the MACOS_DEVID_* and APP_STORE_CONNECT_* env
#   desktop-signing.sh windows <prerelease>  reads the SIGNPATH_* env; <prerelease> is "true" or "false"
#
# THE OWNER'S DECISIONS OF 2026-12-30 (docs/wiki/desktop-app.md#signing): macOS is signed with a
# Developer ID Application certificate and notarized with the App Store Connect API key the iOS build
# already holds; Windows is signed through SignPath Foundation, stables only. BOTH ARE OPT-IN BY SECRET
# and neither may be a silent fallback:
#   - no secret at all  -> a `::warning::` NAMING each missing one, and the build goes on unsigned;
#   - some but not all  -> `::error::` and exit 1 (a half-wired signing is a mistake, never a choice);
#   - all present       -> the leg signs.
#
# `macos` hands Tauri its own variable names through $GITHUB_ENV (only when complete: an EMPTY
# APPLE_CERTIFICATE would make `tauri build` try to import nothing and fail late) and writes the
# notarization key to $RUNNER_TEMP. `windows` writes `enabled=true|false` to $GITHUB_OUTPUT.
# Secrets are read from the environment and never printed.
set -euo pipefail

mode="${1:?mode: macos | windows}"
echo "desktop-signing: mode=$mode"

# Prints the names (among the given ones) whose variable is empty or unset.
missing_of() {
  local name
  for name in "$@"; do
    [ -n "${!name:-}" ] || printf '%s ' "$name"
  done
}

# Verdict for one set: 0 = complete, 10 = none present (warn), 1 = partial (error).
verdict() { # <label> <names...>
  local label="$1"
  shift
  local miss
  miss="$(missing_of "$@")"
  miss="${miss% }"
  if [ -z "$miss" ]; then
    echo "desktop-signing: $label: every secret is present"
    return 0
  fi
  if [ "$miss" = "$*" ]; then
    echo "::warning title=$label is NOT signed::missing secrets: $miss. The build goes on UNSIGNED (docs/wiki/desktop-app.md#signing)."
    return 10
  fi
  echo "::error title=$label signing is half-wired::missing secrets: $miss (the others are set). Set them all, or remove the rest."
  return 1
}

case "$mode" in
  macos)
    # THE THREE MACOS_DEVID_* SECRETS ARE THE OPT-IN TRIGGER. The App Store Connect secrets exist
    # already (the iOS build uses them), so they say nothing about whether macOS signing was asked for:
    # they are required only once the certificate trio is complete.
    rc=0
    verdict 'macOS' MACOS_DEVID_CERTIFICATE_BASE64 MACOS_DEVID_CERTIFICATE_PASSWORD MACOS_DEVID_SIGNING_IDENTITY || rc=$?
    if [ "$rc" = 10 ]; then exit 0; fi
    [ "$rc" = 0 ] || exit 1
    rc=0
    verdict 'macOS notarization' APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_ISSUER_ID APP_STORE_CONNECT_API_KEY_P8 || rc=$?
    if [ "$rc" != 0 ]; then
      echo "::error title=macOS notarization key missing::the Developer ID certificate is set, so the App Store Connect key must be too: notarization cannot run without it"
      exit 1
    fi
    : "${GITHUB_ENV:?GITHUB_ENV is not set}"
    key_dir="${RUNNER_TEMP:-$(mktemp -d)}"
    key_path="$key_dir/AuthKey_${APP_STORE_CONNECT_KEY_ID}.p8"
    printf '%s' "$APP_STORE_CONNECT_API_KEY_P8" | base64 --decode > "$key_path"
    chmod 600 "$key_path"
    {
      echo "APPLE_CERTIFICATE=$(printf '%s' "$MACOS_DEVID_CERTIFICATE_BASE64" | tr -d '\r\n')"
      echo "APPLE_CERTIFICATE_PASSWORD=$MACOS_DEVID_CERTIFICATE_PASSWORD"
      echo "APPLE_SIGNING_IDENTITY=$MACOS_DEVID_SIGNING_IDENTITY"
      echo "APPLE_API_ISSUER=$APP_STORE_CONNECT_ISSUER_ID"
      echo "APPLE_API_KEY=$APP_STORE_CONNECT_KEY_ID"
      echo "APPLE_API_KEY_PATH=$key_path"
    } >> "$GITHUB_ENV"
    echo "desktop-signing: macOS will be signed and notarized (key file written, variables handed to tauri build)"
    ;;
  windows)
    prerelease="${2:?prerelease: true | false}"
    : "${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set}"
    if [ "$prerelease" = "true" ]; then
      # SignPath's release policy needs a human approval per request: a stable's, not every alpha's.
      echo "::notice title=Windows installer not signed::pre-releases are never sent to SignPath (stables only)"
      echo "enabled=false" >> "$GITHUB_OUTPUT"
      exit 0
    fi
    rc=0
    verdict 'Windows' SIGNPATH_API_TOKEN SIGNPATH_ORGANIZATION_ID || rc=$?
    if [ "$rc" = 10 ]; then echo "enabled=false" >> "$GITHUB_OUTPUT"; exit 0; fi
    [ "$rc" = 0 ] || exit 1
    echo "enabled=true" >> "$GITHUB_OUTPUT"
    echo "desktop-signing: the Windows setup will be sent to SignPath"
    ;;
  *)
    echo "::error::unknown mode '$mode' (macos | windows)"
    exit 2
    ;;
esac
