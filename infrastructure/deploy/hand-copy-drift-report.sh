#!/usr/bin/env bash
# DOES EACH MICONNECT STACK HOLD THE FILES THE RELEASE DOES NOT COPY, AS ITS RELEASED TREE HAS THEM?
#
#   hand-copy-drift-report.sh [--known <file>] <compose project>=<released infrastructure/authentik> ...
#
# The release moves MiConnect's images and blueprints; the server's error page and the in-app-browser
# gate's two files are copied beside each stack's compose file BY HAND, and the image report cannot
# see them: a copy never made, or made before the file changed, said nothing. Run daily by
# `scheduled.yml` (job `drift`), on the self-hosted runner, READ-ONLY: `docker ps`, and a
# `docker exec` that hashes the file AS THE CONTAINER SEES IT (so a missing mount is found too).
# Only paths and states are printed: the job log is public.
#
# A file the released tree does not carry yet, and a service that does not run (the image report's
# subject), are said and skipped. A drift with a known cause is a warning until its date, by a row of
# the same known file: `<project> <service>:<path in the container> <absent|differs> <date> <why>`.
# A container that cannot be read is never exempt.
#
# Exit: 0 all ok, known or skipped; 1 any drift or unreadable container; 64 usage.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
# shellcheck source=image-drift-report.sh
. "$(dirname "${BASH_SOURCE[0]:-$0}")/image-drift-report.sh"

# hand_copied - `service file-in-the-released-tree path-in-the-container` per hand-copied file.
hand_copied() {
  echo "server custom-templates/if/error.html /templates/if/error.html"
  echo "gate leave-in-app-browser/nginx.conf /etc/nginx/leave-in-app-browser/nginx.conf"
  echo "gate leave-in-app-browser/interstitial.html /etc/nginx/leave-in-app-browser/interstitial.html"
}

# file_state <container> <path> <released file> - `ok`, `absent`, `differs` or `unreadable`.
file_state() {
  local seen want
  # shellcheck disable=SC2016 # `$1` belongs to the container's shell.
  seen="$(docker exec "$1" sh -c 'if [ -f "$1" ]; then sha256sum <"$1"; else echo absent; fi' sh "$2")" || { echo unreadable; return 0; }
  want="$(sha256sum <"$3")"
  case "${seen%% *}" in
    "${want%% *}") echo ok ;;
    absent) echo absent ;;
    '') echo unreadable ;;
    *) echo differs ;;
  esac
}

hand_copy_main() {
  local known="" today pair project tree service file path id state exemption expires status=0
  if [ "${1:-}" = --known ]; then known="${2:?--known needs a file}"; shift 2; fi
  [ $# -gt 0 ] || { echo "usage: hand-copy-drift-report.sh [--known <file>] <project>=<released authentik dir> ..." >&2; exit 64; }
  today="$(date -u +%Y-%m-%d)"
  for pair in "$@"; do
    project="${pair%%=*}"
    tree="${pair#*=}"
    echo "== $project (files from $tree)"
    if [ ! -d "$tree" ]; then
      echo "::error title=Hand-copied files ($project)::$tree is not a directory, so nothing says what $project should hold"
      status=1
      continue
    fi
    while read -r service file path <&3; do
      if [ ! -f "$tree/$file" ]; then
        echo "  skip $service $path: the released tree has no $file yet"
        continue
      fi
      if ! id="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service")"; then
        echo "::error title=Hand-copied files ($project)::docker could not be asked for the $service container"
        status=1
        continue
      fi
      id="${id%%$'\n'*}"
      if [ -z "$id" ]; then
        echo "  skip $service $path: no running $service container (the image report's subject)"
        continue
      fi
      state="$(file_state "$id" "$path" "$tree/$file")"
      if [ "$state" = ok ]; then
        echo "  ok $service $path"
        continue
      fi
      exemption=""
      if [ "$state" != unreadable ]; then exemption="$(drift_known "$known" "$project" "$service:$path" "$state")"; fi
      expires="${exemption%% *}"
      if exemption_holds "$exemption" "$today"; then
        echo "  KNOWN $service $path $state until $expires (${exemption#* })"
        echo "::warning title=Hand-copied files ($project), known::$service $path $state until $expires"
      else
        echo "  DRIFT $service $path $state: copy $file beside the stack's compose file, then restart $service${exemption:+ (its exemption has expired or its date is not one: $expires)}"
        echo "::error title=Hand-copied files ($project)::$service $path $state against the released $file"
        status=1
      fi
    done 3< <(hand_copied)
  done
  return "$status"
}

if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then
  hand_copy_main "$@"
fi
