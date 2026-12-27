#!/usr/bin/env bash
# =================================================================================================
# THE ESTATE POST-CHECKS OF A SERVER-ONLY RELEASE, ONE FUNCTION USED BY THE DEPLOY AND BY ITS ROLLBACK.
#
# They are the stable's own checks (infrastructure/deploy/deploy-environment.sh, "requiring ... to be
# running" and the `api/version` retry), as a function that RETURNS instead of exiting, so a rollback
# can run exactly what the deploy ran and print "as it was" only when it passes. deploy-environment.sh is
# the owner's file and is not edited: `server-release-deploy.test.sh` asserts that the load-bearing
# tokens of the two copies stay identical (the exempt list, the fatal states, the probe).
#
# Needs from the caller: ESTATE_DC (the NAME of a function that runs `docker compose ...` on the
# right text), ESTATE_CRITICAL (space-separated service names), ATTEMPTS, DELAY, CURL, ESTATE_PORT,
# and `log`. Bounded loops, never a bare sleep.
# =================================================================================================

NON_CRITICAL="adminer"

# estate_critical_services: stdin = every declared service name, stdout = the ones a member needs.
estate_critical_services() {
  local s
  while IFS= read -r s; do
    [ -n "$s" ] || continue
    case " $NON_CRITICAL " in *" $s "*) continue ;; esac
    printf '%s\n' "$s"
  done
}

# estate_postchecks: 0 when every critical service runs (`Restarting` is fatal) and /api/version answers
# 200; 1 with the reason logged otherwise.
estate_postchecks() {
  local critical_pattern running all missing s status ready=0
  log "estate post-check: requiring running: $ESTATE_CRITICAL"
  critical_pattern="$(printf '%s' "$ESTATE_CRITICAL" | sed 's/ *$//; s/ /|/g')"
  for _ in $(seq 1 "$ATTEMPTS"); do
    running="$("$ESTATE_DC" ps --status running --services || true)"
    all="$("$ESTATE_DC" ps --all || true)"
    if printf '%s' "$all" | grep -E "($critical_pattern)" | grep -E 'Restarting|Exit|Dead|unhealthy' >/dev/null; then
      printf '%s\n' "$all"
      log 'a required service is restarting, exited, dead or unhealthy'
      return 1
    fi
    missing=''
    for s in $ESTATE_CRITICAL; do grep -qx "$s" <<<"$running" || missing="$missing $s"; done
    if [ -z "$missing" ]; then ready=1; break; fi
    sleep "$DELAY"
  done
  [ "$ready" -eq 1 ] || { log "timed out waiting for:$missing"; return 1; }
  log 'every required service is running'
  status=000
  for _ in $(seq 1 "$ATTEMPTS"); do
    status="$($CURL -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${ESTATE_PORT}/api/version" || true)"
    [ "$status" = 200 ] && break
    sleep "$DELAY"
  done
  [ "$status" = 200 ] || { log "/api/version answered HTTP $status, not 200"; return 1; }
  log 'api/version answers 200'
}
