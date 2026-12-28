#!/usr/bin/env bash
# Write the Tauri updater manifest (`latest.json`) from the collected desktop artefacts.
#
#   desktop-update-manifest.sh <dir> <version> <repo> <out-file>
#
# <dir> holds what `desktop-collect.sh` named: Canari_<version>_<linux|windows|macos>.<ext> and the
# `.sig` beside each updater file. The manifest maps the updater's platform keys to the release
# asset URL and the signature TEXT. WINDOWS AND LINUX ARE REQUIRED (a stable without them would
# leave their users on the old version while the release says shipped); macOS is optional like its
# build leg, and an absent leg is simply absent from `platforms`. The signature is read here and
# VERIFIED by the client against the public key, never trusted from this file.
set -euo pipefail

dir="${1:?artefact dir}"
version="${2:?version}"
repo="${3:?owner/repo}"
out="${4:?output file}"

echo "desktop-update-manifest: dir=$dir version=$version repo=$repo out=$out"
base="https://github.com/${repo}/releases/download/v${version}"
platforms='{}'

add() { # <key> <file name>
  local key="$1" name="$2"
  [ -f "$dir/$name" ] && [ -f "$dir/$name.sig" ] || return 1
  platforms=$(jq -c --arg k "$key" --arg u "$base/$name" --rawfile s "$dir/$name.sig" \
    '. + {($k): {signature: ($s | rtrimstr("\n")), url: $u}}' <<<"$platforms")
  echo "platform $key -> $name"
}

add windows-x86_64 "Canari_${version}_windows.setup.exe" || { echo "::error::no signed Windows installer for $version"; exit 1; }
add linux-x86_64 "Canari_${version}_linux.AppImage" || { echo "::error::no signed Linux AppImage for $version"; exit 1; }
# A universal bundle serves both Mac architectures.
if add darwin-aarch64 "Canari_${version}_macos.app.tar.gz"; then
  add darwin-x86_64 "Canari_${version}_macos.app.tar.gz"
else
  echo "no macOS updater artefact: macOS is absent from the manifest (its leg is optional)"
fi

jq -n --arg v "$version" --arg d "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson p "$platforms" \
  '{version: $v, notes: "", pub_date: $d, platforms: $p}' > "$out"
echo "wrote $out"
