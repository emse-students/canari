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
# A MATCHING FILE IS NOT A LOADED ONE: the server caches its templates and nginx reads its
# configuration at start, so for those two a file whose mtime is after the container's
# `State.StartedAt` (`docker inspect`) is `copied, not restarted`. The interstitial is read from disk
# on each request and needs no restart. A reload does not move StartedAt (restart instead), and a copy
# that preserved an older mtime (`cp -p`) is not seen.
# Only paths and states are printed: the job log is public.
#
# A file the released tree does not carry yet, and a service that does not run (the image report's
# subject), are said and skipped. A drift with a known cause is a warning until its date, by a row of
# the same known file: `<project> <service>:<path in the container> <absent|differs|not-restarted> <date> <why>`.
# A container that cannot be read is never exempt.
#
# Exit: 0 all ok, known or skipped; 1 any drift or unreadable container; 64 usage.
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
# shellcheck source=image-drift-report.sh
. "$(dirname "${BASH_SOURCE[0]:-$0}")/image-drift-report.sh"

# hand_copied - `service file-in-the-released-tree path-in-the-container loaded` per hand-copied file;
# `loaded` is `start` (the process reads it once, a copy needs a restart) or `request`.
hand_copied() {
  echo "server custom-templates/if/error.html /templates/if/error.html start"
  echo "gate leave-in-app-browser/nginx.conf /etc/nginx/leave-in-app-browser/nginx.conf start"
  echo "gate leave-in-app-browser/interstitial.html /etc/nginx/leave-in-app-browser/interstitial.html request"
}

# file_state <container> <path> <released file> <start|request> - `ok`, `absent`, `differs`,
# `not-restarted` (the released content, newer than the container's start) or `unreadable`.
file_state() {
  local seen want hash mtime started
  # shellcheck disable=SC2016 # `$1` belongs to the container's shell.
  seen="$(docker exec "$1" sh -c 'if [ -f "$1" ]; then sha256sum <"$1" && stat -c %Y "$1"; else echo absent; fi' sh "$2")" || { echo unreadable; return 0; }
  want="$(sha256sum <"$3")"
  hash="${seen%%$'\n'*}"
  case "${hash%% *}" in
    "${want%% *}") ;;
    absent) echo absent; return 0 ;;
    '') echo unreadable; return 0 ;;
    *) echo differs; return 0 ;;
  esac
  if [ "$4" != start ]; then echo ok; return 0; fi
  mtime="${seen##*$'\n'}"
  # An empty StartedAt is refused before `date`, which reads "" as today's midnight.
  if ! started="$(docker inspect -f '{{.State.StartedAt}}' "$1")" || [ -z "$started" ] ||
    ! started="$(date -u -d "$started" +%s)" || ! [[ "$mtime" =~ ^[0-9]+$ ]]; then
    echo unreadable
    return 0
  fi
  if [ "$mtime" -gt "$started" ]; then echo not-restarted; else echo ok; fi
}

hand_copy_main() {
  local known="" today pair project tree service file path loaded id state said fix exemption expires status=0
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
    while read -r service file path loaded <&3; do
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
      state="$(file_state "$id" "$path" "$tree/$file" "$loaded")"
      if [ "$state" = ok ]; then
        echo "  ok $service $path"
        continue
      fi
      said="$state"
      fix="copy $file beside the stack's compose file, then restart $service"
      if [ "$state" = not-restarted ]; then said="copied, not restarted"; fix="restart $service"; fi
      exemption=""
      if [ "$state" != unreadable ]; then exemption="$(drift_known "$known" "$project" "$service:$path" "$state")"; fi
      expires="${exemption%% *}"
      if exemption_holds "$exemption" "$today"; then
        echo "  KNOWN $service $path $said until $expires (${exemption#* })"
        echo "::warning title=Hand-copied files ($project), known::$service $path $said until $expires"
      else
        echo "  DRIFT $service $path $said: $fix${exemption:+ (its exemption has expired or its date is not one: $expires)}"
        echo "::error title=Hand-copied files ($project)::$service $path $said against the released $file"
        status=1
      fi
    done 3< <(hand_copied)
  done
  return "$status"
}

if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then
  hand_copy_main "$@"
fi
