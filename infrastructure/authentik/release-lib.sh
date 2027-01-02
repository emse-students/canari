#!/usr/bin/env bash
# Sourced, never run. The DECISIONS of the release's MiConnect deploy (deploy-stack.sh) and of the
# daily drift report, as pure functions: every input is an argument or stdin, nothing here calls
# docker, curl or the clock, so `.github/scripts/tests/authentik-release.test.sh` proves each verdict
# without a host. The mechanism and its reasons: docs/wiki/infrastructure/authentik-release-deploy.md, "What one run does"

# ak_service_image <compose-file> <service>
# The `image:` of one service, as written (quotes stripped). Empty when the service or its image is
# absent. Reads the two-space service keys under `services:` and nothing deeper.
ak_service_image() {
  awk -v want="$2" '
    /^services:[[:space:]]*$/ { in_services = 1; next }
    /^[^[:space:]#]/ { in_services = 0 }
    in_services && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); next }
    in_services && svc == want && $1 == "image:" { img = $2; gsub(/^["\047]|["\047]$/, "", img); print img; exit }
  ' "$1"
}

# ak_pin_image <compose-file>
# The ONE authentik image the repository pins: server and worker must name the same LITERAL
# reference, because a literal is what Dependabot can read and what the release can compare.
# Prints it, or a reason on stderr and status 1 - the reason never names the file's path, which the
# caller prints repository-relative (the job log is public).
ak_pin_image() {
  local server worker
  server="$(ak_service_image "$1" server)"
  worker="$(ak_service_image "$1" worker)"
  if [ -z "$server" ] || [ -z "$worker" ]; then
    echo "no server or worker image in the compose file" >&2
    return 1
  fi
  # shellcheck disable=SC2016 # the literal `${` is what is searched for, not an expansion.
  case "$server$worker" in *'${'*)
    echo "the server or worker image interpolates a variable ($server); the pin must be literal" >&2
    return 1
    ;;
  esac
  if [ "$server" != "$worker" ]; then
    echo "server ($server) and worker ($worker) pin different images" >&2
    return 1
  fi
  # THE DIGEST TRAVELS IN `AUTHENTIK_TAG`: the host's compose appends that line to the repository
  # after a `:`, so `<version>@sha256:<digest>` renders the pinned reference with no change to it. A
  # digest with no tag leaves nothing to write there, nor a version to order.
  case "$server" in *@*)
    if [ -z "$(ak_tag_of "$server")" ] || ! [[ "$server" =~ @sha256:[0-9a-f]{64}$ ]]; then
      echo "the authentik pin ($server) is not <repository>:<version>@sha256:<64 hex>" >&2
      return 1
    fi
    ;;
  esac
  printf '%s\n' "$server"
}

# ak_tag_of <image-reference>  - what follows the repository's `:`, i.e. the value the release writes
# in `AUTHENTIK_TAG`: the tag, with its `@sha256:` digest when the reference has one. Empty when there
# is no tag.
ak_tag_of() {
  local ref="${1%%@*}" digest="" last
  case "$1" in *@*) digest="@${1#*@}" ;; esac
  last="${ref##*/}"
  case "$last" in *:*) printf '%s\n' "${last##*:}$digest" ;; *) printf '\n' ;; esac
}

# ak_is_version <tag>[@<digest>] - authentik's calendar versions, `2026.8.5`; a digest is not part of
# the version.
ak_is_version() { [[ "${1%%@*}" =~ ^[0-9]+(\.[0-9]+)+$ ]]; }

# ak_version_gt <a> <b> - true when a is strictly newer than b (both versions, digests ignored).
ak_version_gt() {
  local a="${1%%@*}" b="${2%%@*}"
  [ "$a" != "$b" ] && [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -n 1)" = "$a" ]
}

# ak_repo_of <image-reference>  - the repository, tag and digest dropped (`reg:5000/a/b:1@sha256:x` ->
# `reg:5000/a/b`).
ak_repo_of() {
  local ref="${1%%@*}" last
  last="${ref##*/}"
  case "$last" in *:*) printf '%s\n' "${ref%:*}" ;; *) printf '%s\n' "$ref" ;; esac
}

# ak_decide <pinned-image> <running-server-image> <running-worker-image> <env-tag> [<newer: keep|refuse>]
# What the release does to one stack, from durable state only - the images its containers RUN and
# the tag line of its `.env` - never from a clock or from what the last run believed:
#   noop      both containers run the pin and `.env` names it: nothing to do
#   record    both run the pin, `.env` names another tag: write the line, restart nothing
#   upgrade   at least one container runs something else, older: dump, retag, restart, check
#   keep-newer:<tag>  ONLY with <newer> = keep (production's stable; the default is refuse): both
#             containers run the SAME image of the pin's own repository, NEWER than the pin: left
#             untouched. It is
#             what a rerun of an older release's deploy meets (the documented rollback of the estate,
#             docs/wiki/cicd.md), and every rerun after a stable whose MiConnect step passed and whose
#             estate deploy failed. authentik's migrations do not run backwards, so MiConnect is not
#             taken back; the release goes on with the estate (the caller warns and checks the stack).
#   refuse:<why>  a stack that is not running, a version that cannot be ordered, the two containers
#             on different versions with one newer than the pin, a newer image of ANOTHER repository,
#             or any newer version under <newer> = refuse - a PRE-RELEASE refuses it, so the test stack
#             never silently skips rehearsing the upgrade the stable will make (gate 4 relies on it)
ak_decide() {
  local pin="$1" server="$2" worker="$3" env_tag="$4" policy="${5:-refuse}" pin_tag running running_tag newer=no older=no
  pin_tag="$(ak_tag_of "$pin")"
  if [ "$server" = "$pin" ] && [ "$worker" = "$pin" ]; then
    if [ "$env_tag" = "$pin_tag" ]; then echo noop; else echo record; fi
    return 0
  fi
  if [ -z "$server" ] || [ -z "$worker" ]; then
    echo "refuse:the server or worker container is not running - the release upgrades a running stack and never creates one"
    return 0
  fi
  if ! ak_is_version "$pin_tag"; then
    echo "refuse:the pinned tag '$pin_tag' is not an authentik version, so it cannot be ordered against what runs"
    return 0
  fi
  for running in "$server" "$worker"; do
    running_tag="$(ak_tag_of "$running")"
    if ! ak_is_version "$running_tag"; then
      echo "refuse:the running image '$running' has no version tag, so a downgrade cannot be ruled out"
      return 0
    fi
    if ak_version_gt "$running_tag" "$pin_tag"; then newer=yes; else older=yes; fi
  done
  if [ "$newer" = yes ]; then
    if [ "$policy" != keep ]; then
      echo "refuse:DOWNGRADE - '$server' / '$worker' run and the repository pins '$pin'; authentik's migrations do not run backwards, and this stack refuses a newer version (--newer refuse: a pre-release must rehearse the stable's upgrade, never skip it). Pin that version or a newer one again"
    elif [ "$older" = yes ] || [ "$server" != "$worker" ]; then
      echo "refuse:server runs '$server' and worker '$worker', one of them NEWER than the pin '$pin' - neither keeping nor upgrading is one version; align them by hand"
    elif [ "$(ak_repo_of "$server")" != "$(ak_repo_of "$pin")" ]; then
      echo "refuse:'$server' runs, a newer version from ANOTHER repository than the pin's '$(ak_repo_of "$pin")' - it is not kept as the same image"
    else
      echo "keep-newer:$(ak_tag_of "$server")"
    fi
    return 0
  fi
  echo upgrade
}

# The `.env` line the release owns: `AUTHENTIK_TAG=` or `export AUTHENTIK_TAG=` (compose's dotenv
# reader accepts both), leading blanks allowed.
ak_env_tag_line='^[[:space:]]*(export[[:space:]]+)?AUTHENTIK_TAG[[:space:]]*='

# ak_env_tag  - the AUTHENTIK_TAG a `.env` on stdin sets (the last line wins, quotes stripped).
ak_env_tag() {
  awk -v re="$ak_env_tag_line" '$0 ~ re { v = substr($0, index($0, "=") + 1) } END { gsub(/^[[:space:]"\047]+|[[:space:]"\047]+$/, "", v); print v }'
}

# ak_front_door  - the address the host's nginx proxies MiConnect to, read from the `.env` on stdin:
# `<IPv4>:<port>` (the loopback for an absent or `0.0.0.0` host), or `refuse:<cause>`. The line is
# `AUTHENTIK_PUBLISH=` as compose's dotenv reader takes it - an `export ` prefix, CRLF line ends, an
# inline ` #comment` after an unquoted value, surrounding quotes, the LAST assignment winning - and an
# absent or empty value is compose's own default, `${AUTHENTIK_PUBLISH:-9000}`. Anything it cannot
# turn into one probe-able address (port 0, a range, a name, an IPv6 address, an unclosed quote) is a
# REFUSAL naming why, never a guess: a wrong address would fail the morning preflight for a reason
# nobody could read. The value itself is never printed (the log is public).
ak_front_door() {
  awk '
    { sub(/\r$/, "") }
    /^[[:space:]]*(export[[:space:]]+)?AUTHENTIK_PUBLISH[[:space:]]*=/ { v = substr($0, index($0, "=") + 1) }
    END {
      sub(/^[[:space:]]+/, "", v)
      if (v ~ /^"/) {
        v = substr(v, 2); i = index(v, "\"")
        if (!i) { print "refuse:AUTHENTIK_PUBLISH opens a double quote it never closes"; exit }
        v = substr(v, 1, i - 1)
      } else if (v ~ /^\047/) {
        v = substr(v, 2); i = index(v, "\047")
        if (!i) { print "refuse:AUTHENTIK_PUBLISH opens a single quote it never closes"; exit }
        v = substr(v, 1, i - 1)
      } else {
        sub(/[[:space:]]+#.*$/, "", v); sub(/[[:space:]]+$/, "", v)
      }
      if (v == "") v = "9000"
      n = split(v, part, ":")
      if (n == 1) { host = ""; port = part[1] }
      else if (n == 2) { host = part[1]; port = part[2] }
      else { print "refuse:AUTHENTIK_PUBLISH is neither <port> nor <IPv4>:<port>"; exit }
      if (port !~ /^[0-9]+$/) { print "refuse:AUTHENTIK_PUBLISH names no numeric port"; exit }
      if (port + 0 == 0) { print "refuse:AUTHENTIK_PUBLISH names port 0, an ephemeral port no proxy can be pointed at"; exit }
      if (port + 0 > 65535) { print "refuse:AUTHENTIK_PUBLISH names a port above 65535"; exit }
      if (host == "" || host == "0.0.0.0") host = "127.0.0.1"
      else if (host !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) { print "refuse:AUTHENTIK_PUBLISH names a host that is not an IPv4 address"; exit }
      print host ":" (port + 0)
    }
  '
}

# ak_env_set_tag <tag>  - the `.env` on stdin with exactly ONE `AUTHENTIK_TAG=<tag>` line: the first
# one rewritten in place (an `export ` prefix kept), any later one dropped, appended when there was
# none. Every other line is copied untouched - the file carries the stack's secrets and only this line
# is the release's.
ak_env_set_tag() {
  awk -v tag="$1" -v re="$ak_env_tag_line" '
    $0 ~ re {
      if (!done) { prefix = ($0 ~ /^[[:space:]]*export[[:space:]]/) ? "export " : ""; print prefix "AUTHENTIK_TAG=" tag; done = 1 }
      next
    }
    { print }
    END { if (!done) print "AUTHENTIK_TAG=" tag }
  '
}

# THE TWO CACHE TIMEOUTS MICONNECT RUNS AT 0 (2026-11-30). The authorization flow decides at PLAN time
# whether the terms or the Alumni step is owed (45-consent.yaml); authentik caches a plan per flow and
# account, and a policy result per session and account, for 300 s by default, and saving the account
# invalidates neither - so a cached plan could OMIT a stage that is owed (an impersonation's plan
# replayed for the person, another session's plan skipping its reminder, a date boundary crossed).
# 0 = stored already expired, never served. The release writes them into the stack's `.env`
# (deploy-stack.sh set-caches) and refuses its blueprints unless both containers run with them.
ak_cache_vars="AUTHENTIK_CACHE__TIMEOUT_FLOWS AUTHENTIK_CACHE__TIMEOUT_POLICIES"

# ak_env_set_caches  - the `.env` on stdin with exactly ONE `<var>=0` line for each of ak_cache_vars:
# the first rewritten in place (an `export ` prefix kept), any later one dropped, appended when absent.
# Every other line is copied untouched, as ak_env_set_tag does.
ak_env_set_caches() {
  awk -v names="$ak_cache_vars" '
    BEGIN { n = split(names, list, " "); for (i = 1; i <= n; i++) want[list[i]] = 1 }
    {
      line = $0; prefix = ""
      if (line ~ /^[[:space:]]*export[[:space:]]/) { prefix = "export "; sub(/^[[:space:]]*export[[:space:]]+/, "", line) }
      key = line; sub(/[[:space:]]*=.*$/, "", key); sub(/^[[:space:]]+/, "", key)
      if (index(line, "=") && (key in want)) {
        if (!(key in done)) { print prefix key "=0"; done[key] = 1 }
        next
      }
      print
    }
    END { for (i = 1; i <= n; i++) if (!(list[i] in done)) print list[i] "=0" }
  '
}

# ak_cache_verdict  - a container's environment on stdin (`VAR=value` per line) -> `ok` when every one
# of ak_cache_vars is exactly `0`, else `missing:<each one unset or its value>`. The caller filters the
# environment to these names BEFORE it reaches here or any log: the rest holds the stack's secrets.
ak_cache_verdict() {
  awk -v names="$ak_cache_vars" '
    BEGIN { n = split(names, list, " ") }
    { i = index($0, "="); if (i) val[substr($0, 1, i - 1)] = substr($0, i + 1) }
    END {
      bad = ""
      for (k = 1; k <= n; k++) {
        v = list[k]
        if (!(v in val)) bad = bad ", " v " unset"
        else if (val[v] != "0") bad = bad ", " v "=" val[v]
      }
      if (bad == "") print "ok"; else print "missing:" substr(bad, 3)
    }
  '
}

# ak_rollback_plan <state-before> <state-after>  - each state is `<django migrations>:<version row>`
# (deploy-stack.sh, db_state), read with server and worker STOPPED, so nothing can still be migrating:
#   retag    the database is where it was: putting the old tag back is the whole rollback
#   restore  it moved - a Django migration ran, OR authentik's own system migrations did. Those run
#            BEFORE Django's (lifecycle/migrate.py) and, on every new version, add a row to
#            `authentik_version_history` (system_migrations/version_history_update.py, 2026.8.5), which
#            is what the next start's `ensure_allowed_version` reads as the database's version. A release
#            that got that far and no further left a database that says it is the new version, so the
#            dump taken before the change is restored. Destructive, hence gated on a FAILED check AND a
#            state that MOVED. The row is compared by its id (a BIGSERIAL, never reused): authentik
#            trims the table to 1000 rows, so a count could stay flat while a row was added.
#   unknown  either state is unreadable: nothing proves the database moved, and a restore on a guess
#            would drop a database that may be fine - the rollback stops and hands over to a human.
ak_rollback_plan() {
  if ! [[ "$1" =~ ^[0-9]+:[0-9]+$ ]] || ! [[ "$2" =~ ^[0-9]+:[0-9]+$ ]]; then
    echo unknown
  elif [ "$1" = "$2" ]; then
    echo retag
  else
    echo restore
  fi
}

# ak_migrations_rising <previous-count> <current-count>  - true when both are counts and the second is
# larger: the new version is still applying migrations, so its healthcheck failing is not a verdict.
ak_migrations_rising() {
  [[ "$1" =~ ^[0-9]+$ ]] && [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -gt "$1" ]
}

# ak_health_verdict <state> <health> <restarts> [<migrating: yes|no>]
# <restarts> is the INCREASE of Docker's RestartCount since this run first saw the container (the
# count is cumulative over the container's life: a restart weeks ago is not this run's verdict).
# Docker's own verdict on a recreated container, which is the image author's healthcheck (`ak
# healthcheck`, its start period and retries) - a proof, not a timer of ours:
#   healthy | waiting | failed:<why>
# A restart counts as failure: a crash-looping container resets its health to `starting` on every
# start and would otherwise be "waiting" for ever. `unhealthy` is NOT final while the migration count
# is still rising (and nothing restarted): a long migration outlasts the healthcheck's start period,
# and calling it a failure would restore the dump over a good upgrade. The caller's deadline still
# bounds the wait, and reaching it fails.
ak_health_verdict() {
  local state="$1" health="$2" restarts="${3:-0}" migrating="${4:-no}"
  if [ "$restarts" != 0 ]; then
    echo "failed:restarted $restarts time(s)"
  elif [ "$state" != running ]; then
    echo "failed:state $state"
  else
    case "$health" in
      healthy) echo healthy ;;
      starting) echo waiting ;;
      unhealthy)
        if [ "$migrating" = yes ]; then echo waiting; else echo "failed:docker reports it unhealthy"; fi
        ;;
      *) echo "failed:no healthcheck verdict ('$health') - the authentik image declares one, so this is not that image" ;;
    esac
  fi
}

# ak_space_ok <database-bytes> <available-kilobytes>  - room for the dump: twice the database's size
# on disk. A custom-format dump is compressed and smaller than the database, so this bounds it from
# above and leaves the host the rest. False when either number is unreadable.
ak_space_ok() {
  [[ "$1" =~ ^[0-9]+$ ]] && [[ "$2" =~ ^[0-9]+$ ]] && [ "$(($2 * 1024))" -ge "$(($1 * 2))" ]
}

# ak_disk_ceiling_ok <used-kilobytes> <size-kilobytes> <added-bytes> <ceiling-percent>  - true when the
# root filesystem, with <added-bytes> more written to it, stays at or under <ceiling-percent> of its
# size: the shared host's 85 % (docs/wiki/infrastructure/host-updates.md, "The root disk", the same
# DISK_FAIL_PERCENT the daily `hosts` report turns red at). False when any number is unreadable.
ak_disk_ceiling_ok() {
  [[ "$1" =~ ^[0-9]+$ ]] && [[ "$2" =~ ^[0-9]+$ ]] && [[ "$3" =~ ^[0-9]+$ ]] && [[ "$4" =~ ^[0-9]+$ ]] &&
    [ "$2" -gt 0 ] && [ "$(((($1 * 1024) + $3) * 100))" -le "$(($4 * $2 * 1024))" ]
}

# THE BASE URL AUTHENTIK 2026.11 NEEDS, RENDERED BY THE RELEASE (review of #4228, 2026-12-05).
# 2026.11 refuses to start an instance that was set up without a base URL (core/setup/signals.py,
# post_startup_require_base_url). At its first start it fills an EMPTY Base URL system setting
# (admin/apps.py, _backfill_base_url): from AUTHENTIK_WEB__BASE_URL when that is set, else from the
# embedded outpost's `authentik_host`, each normalized (surrounding whitespace, then trailing slashes,
# dropped) and then validated as an http(s) URL - an invalid one is DISCARDED, and an invalid
# variable is discarded WITHOUT the outpost being read. A setting already set is kept as it is.
# Read on both stacks on 2026-12-05: production's outpost holds a public name that now only
# redirects, the test stack's is empty - so neither may be what 2026.11 fills its setting from. The
# release therefore WRITES AUTHENTIK_WEB__BASE_URL into the stack's `.env` with the version line, from
# a GitHub secret per estate, which the workflow hands deploy-stack.sh as AK_BASE_URL.

# ak_base_url_normal <value>  - authentik's normalize_base_url: whitespace around it, then trailing
# slashes, dropped.
ak_base_url_normal() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  while [ "${v%/}" != "$v" ]; do v="${v%/}"; done
  printf '%s' "$v"
}

# ak_base_url_valid <normalized value>  - the release's reading of 2026.11's validator
# (DomainlessURLValidator, schemes http and https): a scheme of http or https, `://`, then a host.
# The same expression is the probe's SQL in deploy-stack.sh (base_url_probe).
ak_base_url_valid() { [[ "$1" =~ ^[Hh][Tt][Tt][Pp][Ss]?://[^/[:space:]]+ ]]; }

# ak_base_url_renderable <normalized value>  - may the release WRITE it as a `.env` line: valid, and
# nothing compose would interpolate or cut (`$`, a quote, a backslash, a backtick, `#`, whitespace).
ak_base_url_renderable() {
  ak_base_url_valid "$1" || return 1
  case "$1" in *[[:space:]\$\"\'\\\`#]*) return 1 ;; esac
  return 0
}

# ak_env_set_base_url <url>  - the `.env` on stdin with exactly ONE AUTHENTIK_WEB__BASE_URL=<url> line:
# the first rewritten in place (an `export ` prefix kept), any later one dropped, appended when absent.
# The value travels through the environment, never an awk -v (which would expand its backslashes).
ak_env_set_base_url() {
  AK_BASE_URL_LINE="AUTHENTIK_WEB__BASE_URL=$1" awk '
    {
      line = $0; prefix = ""
      if (line ~ /^[[:space:]]*export[[:space:]]/) { prefix = "export "; sub(/^[[:space:]]*export[[:space:]]+/, "", line) }
      key = line; sub(/[[:space:]]*=.*$/, "", key); sub(/^[[:space:]]+/, "", key)
      if (index(line, "=") && key == "AUTHENTIK_WEB__BASE_URL") {
        if (!done) { print prefix ENVIRON["AK_BASE_URL_LINE"]; done = 1 }
        next
      }
      print
    }
    END { if (!done) print ENVIRON["AK_BASE_URL_LINE"] }
  '
}

# ak_base_url_crosses <running-tag> <pin-tag>  - true when this upgrade starts 2026.11 for the first
# time on the stack (running older than 2026.11, pin at or after it). False on a tag that is not a
# version: ak_base_url_verdict refuses those.
ak_base_url_crosses() {
  ak_is_version "$1" && ak_is_version "$2" && ak_version_gt 2026.11 "$1" && ! ak_version_gt 2026.11 "$2"
}

# ak_base_url_verdict <running-tag> <pin-tag> <rendered> <probe>  - may this upgrade START?
#   <rendered>  the state of the value the release writes: `valid`, `invalid` or `empty`;
#   <probe>     deploy-stack.sh's read of the database, `<setting>:<md5>:<outpost>:<md5>`, each state
#               `empty`, `valid` or `invalid` (base_url_probe); empty when it could not be read.
#   ok              the upgrade does not cross 2026.11, or 2026.11 would start on a valid base URL
#   refuse:<why>    a tag that is not a version (fail closed), the probe unreadable (never taken as
#                   present), or 2026.11 would start with none or keep an invalid one
ak_base_url_verdict() {
  local running="$1" pin="$2" rendered="$3" probe="$4" setting outpost
  if ! ak_is_version "$running" || ! ak_is_version "$pin"; then
    echo "refuse:whether this upgrade crosses authentik 2026.11, which does not start without a base URL, cannot be told: '$running' to '$pin' is not a version to a version"
    return
  fi
  if ! ak_base_url_crosses "$running" "$pin"; then
    echo ok
    return
  fi
  IFS=: read -r setting _ outpost _ <<<"$probe"
  case "$setting:$outpost" in
    empty:empty | empty:valid | empty:invalid | valid:* | invalid:*) ;;
    *)
      echo "refuse:whether authentik $pin would find a base URL could not be read (the system settings, the embedded outpost), and $pin does not start without one"
      return
      ;;
  esac
  case "$setting" in
    valid) echo ok; return ;;
    invalid)
      echo "refuse:this instance's Base URL system setting is set but is not an http(s) URL; authentik $pin keeps a setting that is set, so it would start on it. Correcting it is a change of authentik's configuration: through a blueprint, never by hand on the host"
      return
      ;;
  esac
  case "$rendered" in
    valid) echo ok; return ;;
    invalid)
      echo "refuse:the base URL this release would write (AUTHENTIK_WEB__BASE_URL) is not an http(s) URL, and authentik $pin would discard it and start with none"
      return
      ;;
  esac
  case "$outpost" in
    valid) echo ok ;;
    invalid) echo "refuse:authentik $pin would fill its base URL from the embedded outpost's authentik_host, which is not an http(s) URL, discard it and not start. The release writes AUTHENTIK_WEB__BASE_URL from the estate's GitHub secret (MICONNECT_BASE_URL, DEV_MICONNECT_BASE_URL): set it, then run the preflight again" ;;
    *) echo "refuse:authentik $pin does not start without a base URL, and this instance has none to fill it from: no Base URL system setting, no authentik_host on its embedded outpost, and no AUTHENTIK_WEB__BASE_URL to write. The release writes it from the estate's GitHub secret (MICONNECT_BASE_URL, DEV_MICONNECT_BASE_URL): set it, then run the preflight again" ;;
  esac
}

# ak_base_url_notes <rendered-md5> <probe>  - what 2026.11 would keep that is not the rendered value, one
# line each, compared by digest so no value is ever printed (the job log is public): a set system
# setting (2026.11 keeps it and never reads the variable), and an embedded outpost's authentik_host
# (the setting is filled from the variable; the outpost keeps its own).
ak_base_url_notes() {
  local rendered="$1" setting smd5 outpost omd5
  IFS=: read -r setting smd5 outpost omd5 <<<"$2"
  if [ "$setting" != empty ] && [ -n "$smd5" ] && [ "$smd5" != "$rendered" ]; then
    echo "the instance's Base URL system setting is not the base URL rendered from the estate's secret: authentik 2026.11 keeps the setting and does not read AUTHENTIK_WEB__BASE_URL again. Change the setting through a blueprint or the admin interface (the secret alone changes nothing), or correct the secret"
  fi
  if [ "$outpost" != empty ] && [ -n "$omd5" ] && [ "$omd5" != "$rendered" ]; then
    echo "the embedded outpost's authentik_host is not the base URL rendered from the estate's secret: 2026.11 fills its Base URL from the secret, and the outpost keeps the other value"
  fi
  return 0
}

# ak_rehearsal_verdict <production-tag> <test-tag> <pin-tag>  - does this pre-release's test stack
# rehearse the upgrade the stable will make to PRODUCTION (review of #3486, 2026-11-19)?
#   ok            production already runs the pin (the stable changes nothing there), or the test
#                 stack starts from production's version
#   fail:<why>    the test stack must still upgrade, from ANOTHER version than production's: the
#                 rehearsal would prove a path the stable never takes
#   expected:<why> the test stack already runs the pin and production runs an OLDER version: the
#                 normal state between an alpha that upgraded the test stack and the stable that
#                 upgrades production, every morning of that window. A log line, never a warning
#                 (review of #3486, 2026-11-20): a warning repeated daily for the normal flow is noise
#                 that teaches its reader to skip it. Whether production's older version is the one
#                 its stable RELEASED is not this verdict's question - the `drift` job's image report
#                 compares it with `prod-released`'s pin every morning, and goes red when it differs.
#                 Which version the earlier pre-release upgraded FROM is not in the running state any
#                 more; its evidence is that run's log, and its dump's name (`<from>-to-<pin>`).
#   warn:<why>    the test stack already runs the pin and production runs a NEWER one, or a version
#                 that does not compare: not the normal flow, and not a failure either - refusing it
#                 would refuse every later pre-release of the same version.
ak_rehearsal_verdict() {
  # VERSIONS ONLY: what is rehearsed is a version's migrations, which a rebuild under a new digest
  # does not change.
  local prod="${1%%@*}" test="${2%%@*}" pin="${3%%@*}"
  if [ -z "$prod" ] || [ -z "$test" ] || [ -z "$pin" ]; then
    echo "fail:a running tag could not be read (production '${prod:-?}', test '${test:-?}', pin '${pin:-?}')"
  elif [ "$prod" = "$pin" ] || [ "$test" = "$prod" ]; then
    echo ok
  elif [ "$test" = "$pin" ] && ak_is_version "$prod" && ak_is_version "$pin" && ak_version_gt "$pin" "$prod"; then
    echo "expected:the test stack already runs $pin and production still runs $prod - an earlier pre-release made the upgrade the next stable will make to production"
  elif [ "$test" = "$pin" ]; then
    echo "warn:the test stack already runs $pin and production runs $prod: the upgrade was rehearsed by an earlier pre-release, from a version the running state no longer shows. Were production NEWER than the pin, the stable would keep it (--newer keep) and upgrade nothing, so there is nothing to rehearse"
  else
    echo "fail:the test stack runs $test and production runs $prod: upgrading the test stack to $pin would rehearse $test -> $pin, not the $prod -> $pin the stable will make. Put the test stack on $prod first"
  fi
}

# ak_prune_select <now-stamp> <keep> <max-days>  - reads the basenames of one stack's dump directory on
# stdin and prints those that must go (owner, 2026-11-19: "3 copies et 30 jours au plus"): per kind,
# everything beyond the <keep> newest AND everything taken more than <max-days> before <now-stamp>.
# THE COPIES HOLD EVERY MICONNECT ACCOUNT (emails, names, groups, password hashes), so they live no
# longer than the owner's bound, even when no release comes to replace them.
# AN ALLOWLIST, NOT A DENYLIST: only the names deploy-stack.sh writes are candidates -
# `<stamp>-*.dump`, `<stamp>-*.env`, `<stamp>-pg.log`, `<stamp>-compose.log`, the stamp being
# `YYYYMMDDTHHMMSSZ` (UTC). Anything else in the directory is never touched.
# `<stamp>-env-next.XXXXXX` is write_env's temporary copy of the `.env`, and
# `<stamp>-env-override.XXXXXX` refuse_unseen_changes' compose override (every value of a container's
# environment): a run killed mid-write or mid-dry-run leaves one, never needed again, so it is ALWAYS
# selected - at most one run
# executes at a time (one runner), and the prune never runs during a write.
# THE AGE IS THE STAMP IN THE NAME - the moment the copy was taken - never the file's mtime, which a
# copy or a restore of the directory resets. <now-stamp> is an argument: nothing here reads the clock.
ak_prune_select() {
  local now="$1" keep="$2" days="$3"
  if ! [[ "$now" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || ! [[ "$keep" =~ ^[0-9]+$ ]] || ! [[ "$days" =~ ^[0-9]+$ ]]; then
    echo "ak_prune_select: expected <YYYYMMDDTHHMMSSZ> <keep> <max-days>, got '$now' '$keep' '$days'" >&2
    return 1
  fi
  # Newest first: the stamp leads every candidate name, so a byte sort orders them by time.
  LC_ALL=C sort -r | awk -v now="$now" -v keep="$keep" -v days="$days" '
    # Seconds since 1970 of a stamp, by the civil-from-days arithmetic (no `date -d`, no locale).
    function epoch(s,   y, m, d, era, yoe, doy, doe) {
      y = substr(s, 1, 4) + 0; m = substr(s, 5, 2) + 0; d = substr(s, 7, 2) + 0
      if (m <= 2) y--
      era = int(y / 400); yoe = y - era * 400
      doy = int((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1
      doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
      return (era * 146097 + doe - 719468) * 86400 + substr(s, 10, 2) * 3600 + substr(s, 12, 2) * 60 + substr(s, 14, 2)
    }
    BEGIN { limit = epoch(now) - days * 86400 }
    !/^[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z-/ { next }
    { kind = "" }
    /\.dump$/ { kind = "dump" }
    /\.env$/ { kind = "env" }
    /-pg\.log$/ { kind = "pg-log" }
    /-compose\.log$/ { kind = "compose-log" }
    /-env-(next|override)\.[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9]$/ { print; next }
    kind == "" { next }
    { if (++seen[kind] > keep || epoch($0) < limit) print }
  '
}

# ak_dry_run_recreates  - reads `docker compose --dry-run up` output on stdin; true when compose
# would create or recreate a container. Asked with the tag each container already RUNS, a clean stack
# answers `Running`: anything else means the host's compose file or `.env` differ from what runs, and
# a real `up` would apply that difference too, beside the tag.
ak_dry_run_recreates() {
  grep -qE '[[:space:]](Recreate|Create)[[:space:]]*$'
}

# ak_redact_blueprint_output  - the applier's output on stdin, as the PUBLIC job log may show it:
# a CHANGED line keeps its object and field and loses its values (they can be callbacks, names or
# addresses); a REASON line (why an entry failed) is kept; an indented validation line and any line that is not the applier's own (a traceback can
# quote a value) are withheld and counted. The full text is read on the host, by a person.
ak_redact_blueprint_output() {
  awk '
    /^\[miconnect-blueprints\] CHANGED / {
      if (match($0, /^\[miconnect-blueprints\] CHANGED +[^ ]+ [^ ]+ \.[A-Za-z0-9_]+/)) print substr($0, 1, RLENGTH)
      else print "[miconnect-blueprints] CHANGED (a line of an unexpected shape, withheld whole)"
      next
    }
    # A HELD blueprint is named by apply-blueprints.sh with its file name alone: kept, it is a notice.
    /^::warning title=MiConnect blueprint HELD::held\/[A-Za-z0-9._-]+ is NOT applied/ { print; next }
    # A REASON line is the applier report of why an entry failed, built from an allowlist (model,
    # identifier KEYS, field names, error codes, class names - no message, no value): kept, capped again.
    # Its full text is on the indented DETAIL lines, withheld below, readable on the host.
    /^\[miconnect-blueprints\] REASON / { print substr($0, 1, 500); next }
    /^\[miconnect-blueprints\]   / { withheld++; next }
    /^\[miconnect-blueprints\] / { print; next }
    NF { withheld++ }
    END { if (withheld) print "[miconnect-blueprints] " withheld " other line(s) withheld from this public log - run apply-blueprints.sh dry-run on the host to read them" }
  '
}

# ak_blueprint_drift_verdict  - reads apply-blueprints.sh dry-run output on stdin:
#   clean | drift:<n> | unknown
# A dry run of the RELEASED blueprints against the instance they were applied to reports 0 changes
# unless somebody edited an object by hand since - which the next stable would silently revert.
ak_blueprint_drift_verdict() {
  local count
  count="$(grep -E '^\[miconnect-blueprints\] [0-9]+ change\(s\)$' | tail -n 1 | grep -oE '[0-9]+' || true)"
  if [ -z "$count" ]; then echo unknown; elif [ "$count" = 0 ]; then echo clean; else echo "drift:$count"; fi
}

# ak_declared_names <env-template>  - the names the repository DECLARES as MiConnect stack variables,
# one per line: every `NAME=` line of the template, commented or not (infrastructure/authentik/
# .env.example, the ONE list; authentik-release.test.sh holds that every `${NAME}` compose.yml
# interpolates and every `!Env NAME` a blueprint reads is in it). A `.env` change that touches any
# other name is refused; one that touches only these is carried under the sibling rule
# (deploy-stack.sh, refuse_unseen_changes).
ak_declared_names() {
  sed -n 's/^#\{0,1\} \{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p' "$1" | LC_ALL=C sort -u
}

# ak_never_carried_names <env-template>  - the declared names a release NEVER carries, one per line:
# every `# never-carried: NAME` line of the template. Security settings, whose change is a decision
# taken by hand on the host even when the other container already runs it.
ak_never_carried_names() {
  sed -n 's/^# never-carried: \([A-Z][A-Z0-9_]*\)$/\1/p' "$1" | LC_ALL=C sort -u
}

# THE ENVIRONMENT A CONTAINER RUNS AGAINST THE ONE ITS FILES WOULD GIVE IT. Both programs read FOUR
# JSON documents on stdin - the container's `.Config.Env`, its image's `.Config.Env`,
# `docker compose config --format json`, and its SIBLING's `.Config.Env` (server for worker, worker for
# server) - and take the service with `--arg s`. The container's own
# variables are its environment minus the entries its image sets (`PATH`, ...); `config` writes each
# `$` of a value as `$$` (so its output reads back), undone here. VALUES ARE READ HERE
# AND NEVER PRINTED by the first; the second writes them to a private file compose reads, only.
# shellcheck disable=SC2016 # jq's own $variables, never the shell's
ak_env_jq_common='
  .[0] as $c | (.[1] // []) as $img | ((.[2].services[$s].environment // {}) | with_entries(select(.value != null) | .value |= gsub("[$][$]"; "$"))) as $r
  | ([$c[] | select(. as $e | ($img | index([$e])) | not) | index("=") as $n | {key: .[:$n], value: .[$n + 1:]}] | from_entries) as $run
  | ([(.[3] // [])[] | index("=") as $n | {key: .[:$n], value: .[$n + 1:]}] | from_entries) as $sib
'

# ak_env_diff_names <service> [<names carried at zero>]  - (stdin: the four documents) one line per NAME
# whose value differs between what the container runs and what its files give it (present on one side
# only included): `NAME sibling` when the value it would get is EXACTLY the one its sibling runs (absent
# from both included), `NAME zero` when it is one of the space-separated names of the second argument
# and the value it would get is exactly `0` (set-caches: the value that step is about to write, left in
# the .env by a run killed between its write and its recreate, which no sibling runs), `NAME other`
# otherwise. Names and that verdict only - no value, and no carriage return, which a Windows jq writes
# and which no name holds.
ak_env_diff_names() {
  jq -r -s --arg s "$1" --arg z "${2:-}" "$ak_env_jq_common"'
    | [$run, $r] | map(keys) | add | unique | map(select($run[.] != $r[.]))
    | .[] as $n | "\($n) \(if $r[$n] == $sib[$n] then "sibling" elif ($r[$n] == "0" and ($z | split(" ") | index($n) != null)) then "zero" else "other" end)"' | tr -d '\r'
}

# ak_env_override  - (stdin: the four documents; --arg s) a compose override that gives the service
# EXACTLY the environment it runs (its env_file dropped, its environment replaced): with it, compose's
# own dry run says `Running` unless something OTHER than the environment differs - the compose file,
# an interpolated field, the image. `$` is doubled, so compose reads every value literally.
ak_env_override() {
  jq -r -s --arg s "$1" "$ak_env_jq_common"'
    | "services:\n  \($s):\n    env_file: !reset []\n    environment: !override"
      + (if ($run | length) == 0 then " {}" else "\n" + ([$run | to_entries[] | "      \(.key): \(.value | gsub("[$]"; "$$") | @json)"] | join("\n")) end)'
}
