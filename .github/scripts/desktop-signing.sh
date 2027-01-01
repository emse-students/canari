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
# `macos` imports the .p12 into a temporary keychain ITSELF (import_macos_certificate), hands Tauri the
# identity and notarization variables through $GITHUB_ENV (only when complete) and writes the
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

# Imports the Developer ID .p12 into a throwaway keychain ITSELF, so a failure is named here with its
# facts instead of surfacing as Tauri's opaque "failed to import the signing certificate"
# (`SecKeychainItemImport: The user name or passphrase you entered is not correct` on every run
# since 2026-12-31). Tauri is then handed only the identity (no APPLE_CERTIFICATE, so it imports
# nothing) and codesign finds the key in the keychain put on the search list. Only CR/LF are stripped
# from the password (a secret saved with a newline is the classic cause); nothing secret is printed,
# only lengths and flags.
import_macos_certificate() {
  echo "desktop-signing: import_macos_certificate: entry"
  local dir kc p12 pass_raw pass kcpass
  dir="${RUNNER_TEMP:-$(mktemp -d)}"
  kc="$dir/canari-signing.keychain-db"
  p12="$dir/canari-devid.p12"
  pass_raw="$MACOS_DEVID_CERTIFICATE_PASSWORD"
  pass="$(printf '%s' "$pass_raw" | tr -d '\r\n')"
  if [ "$pass" != "$pass_raw" ]; then
    echo "::warning title=macOS certificate password had CR/LF::the secret carried a line break (length ${#pass_raw} -> ${#pass}); it is stripped here, re-save the secret without it"
  fi
  if ! printf '%s' "$MACOS_DEVID_CERTIFICATE_BASE64" | tr -d '\r\n ' | base64 --decode > "$p12" 2> "$dir/b64.err"; then
    echo "::error title=macOS certificate is not valid base64::MACOS_DEVID_CERTIFICATE_BASE64 does not decode"
    exit 1
  fi
  echo "desktop-signing: p12 decoded, $(wc -c < "$p12" | tr -d ' ') bytes, password length ${#pass}"
  kcpass="$(openssl rand -hex 16)"
  security create-keychain -p "$kcpass" "$kc"
  security set-keychain-settings -lut 21600 "$kc"
  security unlock-keychain -p "$kcpass" "$kc"
  if ! security import "$p12" -k "$kc" -f pkcs12 -P "$pass" -T /usr/bin/codesign -T /usr/bin/security 2> "$dir/import.err"; then
    echo "::error title=macOS certificate import FAILED::security import refused the .p12 ($(tr '\n' ' ' < "$dir/import.err")). Causes, in order: a wrong or re-typed password secret, a .p12 exported with OpenSSL 3 defaults instead of the legacy PBE-SHA1-3DES/sha1 form (docs/wiki/desktop-app.md#signing), a base64 of the wrong file."
    rm -f "$p12"
    exit 1
  fi
  rm -f "$p12"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$kcpass" "$kc" > /dev/null
  # shellcheck disable=SC2046
  security list-keychains -d user -s "$kc" $(security list-keychains -d user | tr -d '"')
  if ! security find-identity -v -p codesigning "$kc" | grep -F "$MACOS_DEVID_SIGNING_IDENTITY" > /dev/null; then
    echo "::error title=macOS signing identity not in the imported keychain::the .p12 imported but holds no valid codesigning identity named by MACOS_DEVID_SIGNING_IDENTITY"
    exit 1
  fi
  echo "desktop-signing: the Developer ID identity is in a temporary keychain on the search list"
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
    import_macos_certificate
    {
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
