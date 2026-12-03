#!/usr/bin/env bash
# =================================================================================================
# DOES EVERY PUBLIC NAME THE ESTATE DEPENDS ON ANSWER - AND IF NOT, WHICH KIND OF NOT?
#
# WHY IT EXISTS. On 2026-11-05 two outages ran for 25 minutes and for five hours and nothing told
# anyone: both were a public name whose tunnel had no live connector (Cloudflare answers `530` with
# error `1033`), and both were found by hand, a day late. One reader asks every name
# (docs/wiki/infrastructure/upstream-reachability.md). It only MEASURES: what to do with a reading
# (suspect it, open an issue, close it) is `upstream-issues.sh`'s, because a measurement that also
# alarms would alarm on every deploy.
#
# WHY A GITHUB-HOSTED RUNNER. The question is "does the PUBLIC name answer", which is what a user's
# phone asks; a runner inside the estate's own network could not tell.
#
# WHAT A READING CARRIES. Each target is classed, never just "failed", because the cause decides
# who acts:
#
#   | reading                                   | class            | whose it is                       |
#   | ----------------------------------------- | ---------------- | --------------------------------- |
#   | 2xx                                       | up               | nobody                            |
#   | 530 whose body names Cloudflare's 1033    | tunnel-down      | the connector's host              |
#   | 530 without a 1033                        | unclassified-530 | read the body                     |
#   | other 52x, 502, 503, 504                  | origin-failing   | the service behind the name       |
#   | 4xx the EDGE wrote (`cf-mitigated`, a     | edge-refused     | the zone's security settings: the |
#   | Cloudflare block or challenge page)       |                  | MONITOR is refused, not the name  |
#   | any other status                          | unexpected       | read the target                   |
#   | no HTTP answer on every attempt           | unreachable      | a transport failure, not an answer|
#   | 2xx, but the body breaks the contract of  | unhealthy        | the service: it answers and is not|
#   | a `health` target (not `status: ok` and a |                  | healthy (a wrong database)        |
#   | numeric `schema`)                         |                  |                                   |
#   | 2xx, right body, slower than the target's | slow             | the service: it is degrading      |
#   | latency budget                            |                  |                                   |
#
# A TARGET MAY CARRY A CHECK (2026-12-03: Le Cercle stayed down 16 h on 2026-11-30 and nobody was
# told): `name|url|check|budget_ms`. `health` asks the body to be `{"status":"ok"}` with a numeric
# `schema`; `page` asks only for a 2xx; both ask the answer to arrive within `budget_ms`. A target
# without a check is judged by its status alone, as before. A slow or unhealthy answer is a reading
# like any other: it needs ALL attempts to be bad and two consecutive runs to open an issue, so a
# single slow request never alarms.
#
# ONE FAILED ATTEMPT IS NOT A READING: a runner's own network may blink. A target is down only when
# ALL `UPSTREAM_ATTEMPTS` attempts, `UPSTREAM_SPACING` seconds apart, disagree with `up`. Targets are
# probed IN PARALLEL, so the worst case of the run is one target's (attempts x 15 s + spacings),
# about 65 s, never the sum.
#
# `edge-refused` IS NOT AN OUTAGE AND NOT HEALTH: the edge answered for itself, so the reading says
# nothing about the name and everything about this probe - it is BLINDNESS, reported as such by
# `upstream-issues.sh`. Measured 2026-11-06..09: every reading of three Cloudflare-fronted names from a
# GitHub-hosted runner was a 403 while a phone read 200; classed `unexpected`, it opened three "is
# down" issues that no reading could ever close. Those names are now declared UNPROBED below; the
# class stays for any name that gets challenged later.
#
# EVERY READING CARRIES ITS EVIDENCE (the `evidence` column: the `server` and `cf-mitigated`
# headers, and the first words of the body), because a class this script cannot decide must still
# leave a reader able to.
#
# OUTPUT. A human line per target on stdout, and when `UPSTREAM_RESULTS` is set one TSV line per
# target (`name class code url evidence`) for `upstream-issues.sh`. Exit 0 whether or not a target is down
# (a finding is data, not a fault of this script); exit 2 only when the script cannot run.
# =================================================================================================
set -uo pipefail

CURL="${CURL:-curl}"
ATTEMPTS="${UPSTREAM_ATTEMPTS:-3}"
SPACING="${UPSTREAM_SPACING:-10}"
RESULTS="${UPSTREAM_RESULTS:-}"
# A recognisable client, so an operator reading the edge's or the origin's log can tell this probe.
UA='canari-upstream-monitor (+https://github.com/emse-students/canari)'
# THE NAMES THIS MONITOR DOES NOT ASK, DECLARED HERE AND NOWHERE ELSE (owner, 2026-11-09). Their
# zones' bot challenge refuses every GitHub-hosted runner (`403`, `cf-mitigated: challenge`, measured
# 13 readings out of 13 while a phone read `200`), so a reading from here says nothing about the name
# - and the project does not depend on a setting of a third party to make it say something. A name
# is listed as `name|url|reason`, is printed on every run so the gap stays visible, and is NEVER
# probed; every other name is. To watch one again, move it to DEFAULT_TARGETS.
UNPROBED_FROM_RUNNERS='gallery|https://gallery.mitv.fr/api/health|behind the edge bot challenge
dev|https://dev.canari-emse.fr/api/version|behind the edge bot challenge
legacy|https://canari-emse.fr/api/version|behind the edge bot challenge'
# Le Cercle (public site `https://cercle.emse.fr`): `/api/health` is its deploy gate (database
# reachable, schema version, writable); `/menu` is the one unauthenticated page that reads the database
# and renders on the server - every other page of the site needs a session, so it is the heaviest page
# we can ask without credentials. Measured 2026-12-03: ~0.2 s for the health, so 3 s / 5 s is generous.
DEFAULT_TARGETS='production|https://canari.emse.fr/api/version
cercle|https://cercle.emse.fr/api/health|health|3000
cercle-menu|https://cercle.emse.fr/menu|page|5000'
TARGETS="${UPSTREAM_TARGETS-$DEFAULT_TARGETS}"

# The markers of a response Cloudflare's edge wrote ITSELF instead of forwarding the origin's: a
# managed or JavaScript challenge (`cf-mitigated: challenge`, "Just a moment..."), a block page
# ("Attention Required! | Cloudflare", "Sorry, you have been blocked") or the plain-text form a
# non-browser client gets (`error code: 1010`, `1020`...). 1033 is excluded: it is a 530, and it is
# about the tunnel, not about the client.
readonly EDGE_BODY_MARKERS='Attention Required! \| Cloudflare|Sorry, you have been blocked|Just a moment\.\.\.|/cdn-cgi/challenge-platform/|cf-error-code|error code: 10(0[0-9]|1[0-9]|2[0-9])([^0-9]|$)'

# classify <http_code> <body> <headers> -> echoes the class
classify() {
  local code="$1" body="$2" headers="${3:-}"
  case "$code" in
  2??) echo up ;;
  530)
    if grep -qE '1033' <<<"$body"; then echo tunnel-down; else echo unclassified-530; fi
    ;;
  52? | 502 | 503 | 504) echo origin-failing ;;
  000) echo unreachable ;;
  4??)
    if grep -qiE '^cf-mitigated:' <<<"$headers" || grep -qE "$EDGE_BODY_MARKERS" <<<"$body"; then
      echo edge-refused
    else
      echo unexpected
    fi
    ;;
  *) echo unexpected ;;
  esac
}

# evidence <headers file> <body file> -> one line, no tab: what a reader needs to class it by hand.
evidence() {
  local server mitigated words
  server="$(grep -iE '^server:' "$1" 2>/dev/null | tail -1 | cut -d: -f2- | tr -d '\r\t' | sed 's/^ *//')"
  mitigated="$(grep -iE '^cf-mitigated:' "$1" 2>/dev/null | tail -1 | cut -d: -f2- | tr -d '\r\t' | sed 's/^ *//')"
  words="$(head -c 4096 "$2" 2>/dev/null | tr -s '\r\n\t ' ' ' | sed 's/<style[^>]*>[^<]*<\/style>/ /g; s/<[^>]*>/ /g' | tr -s ' ' | sed 's/^ //' | cut -c1-120)"
  printf 'server=%s cf-mitigated=%s body=%s' "${server:--}" "${mitigated:--}" "${words:--}"
}

command -v jq >/dev/null || {
  echo '::error::upstream: jq is missing - a health body cannot be judged' >&2
  exit 2
}
TMP="$(mktemp -d)" || exit 2
trap 'rm -rf "$TMP"' EXIT

# judge_body <check> <budget_ms> <ms> <body file> -> echoes `unhealthy`, `slow` or nothing (fine).
judge_body() {
  local check="$1" budget="$2" ms="$3" file="$4"
  if [ "$check" = health ] && ! jq -e '.status == "ok" and (.schema | type == "number")' "$file" >/dev/null 2>&1; then
    echo unhealthy
  elif [ -n "$budget" ] && [ "$ms" -gt "$budget" ]; then
    echo slow
  fi
}

# probe_one <name> <url> <check> <budget_ms> <out>: writes
# "name<TAB>class<TAB>code<TAB>url<TAB>evidence" to <out>.
probe_one() {
  local name="$1" url="$2" check="$3" budget="$4" out="$5" i code class body hdr secs ms verdict ev attempts=""
  body="$out.body"
  hdr="$out.headers"
  for ((i = 1; i <= ATTEMPTS; i++)); do
    : >"$body"
    : >"$hdr"
    read -r code secs < <($CURL -sS -m 15 -A "$UA" -D "$hdr" -o "$body" -w '%{http_code} %{time_total}\n' "$url" 2>/dev/null || true)
    code="${code:-000}"
    ms="$(awk -v s="${secs:-0}" 'BEGIN { printf "%d", s * 1000 }')"
    class="$(classify "$code" "$(head -c 4096 "$body")" "$(cat "$hdr")")"
    if [ "$class" = up ] && [ -n "$check" ]; then
      verdict="$(judge_body "$check" "$budget" "$ms" "$body")"
      class="${verdict:-up}"
    fi
    attempts="${attempts:+$attempts,}$class"
    [ "$class" = up ] && break
    [ "$i" -lt "$ATTEMPTS" ] && sleep "$SPACING"
  done
  ev="$(evidence "$hdr" "$body")"
  # The class, code and time are the LAST attempt's (the run is bad only when every attempt was);
  # `attempts` lists every attempt's class so a mixed run (slow, then unhealthy) stays legible.
  [ -z "$check" ] || ev="$ev time=${ms}ms budget=${budget:--}ms attempts=$attempts"
  printf '%s	%s	%s	%s	%s
' "$name" "$class" "$code" "$url" "$ev" >"$out"
}

n=0
names=()
while IFS='|' read -r name url check budget; do
  [ -z "$name" ] && continue
  n=$((n + 1))
  names+=("$name")
  probe_one "$name" "$url" "${check:-}" "${budget:-}" "$TMP/$n" &
done <<<"$TARGETS"
wait

[ "$n" -gt 0 ] || {
  echo '::error::upstream: no target to probe - UPSTREAM_TARGETS is empty' >&2
  exit 2
}

printf 'upstream reachability at %s
' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
[ -z "$RESULTS" ] || : >"$RESULTS"
for ((i = 1; i <= n; i++)); do
  if [ ! -s "$TMP/$i" ]; then
    echo "::error::upstream: the probe of ${names[$((i - 1))]} left no reading" >&2
    exit 2
  fi
  IFS=$'	' read -r name class code url ev <"$TMP/$i"
  printf '  %-17s %-11s HTTP %s  %s
' "$class" "$name" "$code" "$url"
  [ "$class" = up ] || printf '      %s
' "$ev"
  [ -z "$RESULTS" ] || cat "$TMP/$i" >>"$RESULTS"
done

# The declared gap, printed only for the default run (a drill names its own targets).
if [ -z "${UPSTREAM_TARGETS+x}" ]; then
  while IFS='|' read -r name url reason; do
    [ -z "$name" ] && continue
    printf '  %-17s %-11s %s  %s\n' "not-probed" "$name" "$url" "($reason)"
  done <<<"$UNPROBED_FROM_RUNNERS"
fi
exit 0
