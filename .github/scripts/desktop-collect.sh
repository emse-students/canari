#!/usr/bin/env bash
# Collect the installers `bun tauri build` produced under release names, for desktop.yml.
#
#   desktop-collect.sh <bundle-root> <out-dir> <version> <platform>
#
# THE FILE NAME NAMES THE PLATFORM (three platforms attach to ONE release). Only the TOP-LEVEL
# output of each bundler directory is an installer: bundle/appimage/*.AppImage, bundle/deb/*.deb,
# bundle/nsis/*-setup.exe, bundle/dmg/*.dmg. The AppImage bundler also leaves its own helper
# (`bundle/appimage/tools/linuxdeploy-plugin-appimage.AppImage`), which is a tool and not an
# installer: the v1.12.4-alpha.5 Linux leg died on it ("two bundles map to ...") and the duplicate
# refusal below was right to fire - it stays, and the walk is made precise instead of loosened.
#
# THE UPDATER ARTEFACTS TRAVEL TOO (docs/wiki/desktop-app.md#updates): the self-updating file of each
# OS is the AppImage, the NSIS setup, and (macOS) `bundle/macos/*.app.tar.gz`, each with its `.sig`
# beside it. A missing `.sig` is an ERROR, never a skip: a build that signed nothing would publish a
# manifest no client can verify.
set -euo pipefail

root="${1:?bundle root}"
out="${2:?output dir}"
version="${3:?version}"
platform="${4:?platform}"

echo "desktop-collect: root=$root out=$out version=$version platform=$platform"
[ -d "$root" ] || { echo "::error::no bundle directory at $root"; exit 1; }
mkdir -p "$out"

count=0
shopt -s nullglob
for f in "$root"/appimage/*.AppImage "$root"/deb/*.deb "$root"/nsis/*-setup.exe "$root"/dmg/*.dmg "$root"/macos/*.app.tar.gz; do
  ext="${f##*.}"
  case "$f" in *.AppImage) ext=AppImage ;; *-setup.exe) ext=setup.exe ;; *.app.tar.gz) ext=app.tar.gz ;; esac
  dest="$out/Canari_${version}_${platform}.${ext}"
  if [ -e "$dest" ]; then
    echo "::error::two bundles map to ${dest} (second: $f): refusing to let the last one win"
    exit 1
  fi
  echo "bundle: $f -> $dest"
  cp "$f" "$dest"
  case "$ext" in
    AppImage | setup.exe | app.tar.gz)
      if [ ! -f "$f.sig" ]; then
        echo "::error::$f has no signature file ($f.sig): the build did not sign its updater artefact (TAURI_SIGNING_PRIVATE_KEY unset, or createUpdaterArtifacts off)"
        exit 1
      fi
      cp "$f.sig" "$dest.sig"
      ;;
  esac
  count=$((count + 1))
done
if [ "$count" -lt 1 ]; then
  echo "::error::the build produced no installer (looked for appimage/*.AppImage, deb/*.deb, nsis/*-setup.exe, dmg/*.dmg, macos/*.app.tar.gz under $root)"
  exit 1
fi
echo "collected $count installer(s)"
