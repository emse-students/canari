#!/usr/bin/env bash
# Write the Tauri configuration override of ONE desktop build (docs/wiki/desktop-app.md#updates).
#
#   desktop-version-conf.sh <base-conf> <version> <out-file>
#
# <base-conf> is `tauri.updater.conf.json`; <out-file> is the same object plus `version`, the release's
# FULL semver version. `tauri.conf.json` carries the numeric core (the phones need it), so without this
# a pre-release desktop build reported its stable's version, the updater answered "already on the latest
# version", and a broken pre-release could only be replaced by hand (v1.12.5-alpha.3). `X.Y.Z-alpha.N`
# orders below `X.Y.Z`, and the NSIS installer compares with semver too. Desktop only.
set -euo pipefail

base="${1:?base configuration}"
version="${2:?version}"
out="${3:?output file}"

echo "desktop-version-conf: base=$base version=$version out=$out"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  echo "::error::'$version' is not a semver version (X.Y.Z or X.Y.Z-label): refusing to build a desktop app the updater cannot order"
  exit 1
fi
[ -f "$base" ] || { echo "::error::no base configuration at $base"; exit 1; }
jq --arg v "$version" '. + {version: $v}' "$base" > "$out"
echo "wrote $out:"
cat "$out"
