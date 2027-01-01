#!/usr/bin/env bash
# Add the VERSION-LESS aliases of a stable's installers, for the web app's download line.
#
#   desktop-stable-aliases.sh <dir> <version>
#
# <dir> holds what `desktop-collect.sh` named: Canari_<version>_<linux|windows|macos>.<ext>. The web
# app links `releases/latest/download/Canari_windows.setup.exe` (`desktopInstaller.ts`): GitHub's
# `latest` is the newest STABLE, so the link is one constant and never needs the version. The alias
# is a COPY beside the original, added only to a stable (the caller passes `manifest: true`), so a
# pre-release never owns a name `latest` could resolve. Windows is required (the line's main reader);
# the others are added when their leg produced them.
set -euo pipefail

dir="${1:?artefact dir}"
version="${2:?version}"
echo "desktop-stable-aliases: dir=$dir version=$version"

count=0
for pair in windows:setup.exe macos:dmg linux:AppImage linux:deb; do
  os="${pair%%:*}"
  ext="${pair#*:}"
  src="$dir/Canari_${version}_${os}.${ext}"
  dest="$dir/Canari_${os}.${ext}"
  if [ -f "$src" ]; then
    cp "$src" "$dest"
    echo "alias: $dest"
    count=$((count + 1))
  elif [ "$os" = windows ]; then
    echo "::error::no Windows installer ($src): the web app's download line would 404"
    exit 1
  else
    echo "no $os $ext installer for $version: no alias (its leg is optional or did not build it)"
  fi
done
echo "added $count alias(es)"
