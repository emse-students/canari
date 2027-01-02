#!/usr/bin/env bash
#
# Asserts the daily report of the MiConnect files the release does not copy
# (`infrastructure/deploy/hand-copy-drift-report.sh`) against a fake `docker` whose containers are
# directories: a file that matches, one absent, one that differs, a dated exemption and its expiry,
# a file copied after the container started, a service that does not run, a released tree without the
# file, a container that cannot be read and a docker that cannot be asked.
#
# Run by `make test-ci-scripts` and by CI.
set -uo pipefail
cd "$(dirname "$0")/../../.." || exit 1

failures=0
checks=0
pass() { checks=$((checks + 1)); echo "  ok   $1"; }
fail() { checks=$((checks + 1)); failures=$((failures + 1)); echo "  FAIL  $1"; }
eq() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (got '$2', want '$3')"; fi; }
has() { eq "$1" "$(grep -cF -- "$2" <<<"$out")" "${3:-1}"; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
script=infrastructure/deploy/hand-copy-drift-report.sh

# The fake: a container is the directory `$C/<project>/<service>`. `ps` honours BOTH label filters
# (a missing project filter lists every stack's) and fails on `$C/ps-fails`; `inspect` answers the
# project's `started` file; `exec` runs the report's own shell line on the file inside the directory.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  ps)
    [ -f "$C/ps-fails" ] && exit 1
    project='*' svc='*'
    for a in "$@"; do
      case "$a" in
        label=com.docker.compose.project=*) project="${a##*=}" ;;
        label=com.docker.compose.service=*) svc="${a##*=}" ;;
      esac
    done
    # shellcheck disable=SC2086 # the unset filter is a glob on purpose.
    for d in "$C"/$project/$svc; do
      if [ -d "$d" ]; then p="${d%/*}"; echo "${p##*/}.${d##*/}-id"; fi
    done ;;
  inspect) id="${4%-id}"; cat "$C/${id%.*}/started" ;;
  exec) [ -f "$C/exec-fails" ] && exit 1; id="${2%-id}"; exec sh -c "$5" sh "$C/${id%.*}/${id##*.}$7" ;;
  *) exit 64 ;;
esac
FAKE
chmod +x "$tmp/bin/docker"

tree="$tmp/tree"
page=custom-templates/if/error.html
mkdir -p "$tree/custom-templates/if" "$tree/leave-in-app-browser"
echo page >"$tree/$page"
echo conf >"$tree/leave-in-app-browser/nginx.conf"
echo stop >"$tree/leave-in-app-browser/interstitial.html"

# container_files <project> - that stack's containers, holding every file as released, copied before
# they started.
container_files() {
  local p="$C/$1"
  mkdir -p "$p/server/templates/if" "$p/gate/etc/nginx/leave-in-app-browser"
  cp "$tree/$page" "$p/server/templates/if/error.html"
  cp "$tree"/leave-in-app-browser/* "$p/gate/etc/nginx/leave-in-app-browser/"
  find "$p" -type f -exec touch -d '2026-01-01T00:00:00Z' {} +
  echo '2026-06-01T00:00:00.123456789Z' >"$p/started"
}
# stack - the production project alone, as released.
stack() {
  C="$tmp/containers"
  rm -rf "$C"
  container_files miconnect
  S="$C/miconnect"
}
run() { out="$(PATH="$tmp/bin:$PATH" C="$C" bash "$script" "$@" 2>&1)"; st=$?; }

echo "the files the release does not copy:"
stack
run "miconnect=$tree"
eq "every file as released: exit 0" "$st" 0
has "  each of the three is said ok" "  ok " 3

stack; rm "$S/server/templates/if/error.html"
run "miconnect=$tree"
eq "the error page never copied: exit 1" "$st" 1
has "  named absent, with the hand step" "DRIFT server /templates/if/error.html absent: copy $page"

stack; echo old >"$S/gate/etc/nginx/leave-in-app-browser/nginx.conf"
run "miconnect=$tree"
eq "a gate file older than the release: exit 1" "$st" 1
has "  named as differing" "DRIFT gate /etc/nginx/leave-in-app-browser/nginx.conf differs"

printf 'miconnect server:/templates/if/error.html absent 2999-01-01 entry.md\n' >"$tmp/known"
stack; rm "$S/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "a dated exemption: exit 0" "$st" 0
has "  said KNOWN with its date" "KNOWN server /templates/if/error.html absent until 2999-01-01 (entry.md)"
container_files miconnect-test; rm "$C/miconnect-test/server/templates/if/error.html"
run --known "$tmp/known" "miconnect-test=$tree"
eq "  another project's same absence: exit 1" "$st" 1
echo old >"$S/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "  an absence row does not pass a file that differs: exit 1" "$st" 1
printf 'miconnect server:/templates/if/error.html absent 2000-01-01 entry.md\n' >"$tmp/known"
rm "$S/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "  the exemption past its date: exit 1" "$st" 1
has "  saying it expired" "has expired"

stack; container_files miconnect-test; rm "$C/miconnect-test/server/templates/if/error.html"
run "miconnect-test=$tree"
eq "each stack is read in its own containers: the test stack's absent page" "$st" 1
run "miconnect=$tree"
eq "  and production's, complete: exit 0" "$st" 0

echo "a file copied is not a file loaded:"
stack; touch -d '2026-07-01T00:00:00Z' "$S/server/templates/if/error.html" "$S/gate/etc/nginx/leave-in-app-browser/nginx.conf"
run "miconnect=$tree"
eq "the page and nginx.conf newer than the start: exit 1" "$st" 1
has "  the page said not restarted" "DRIFT server /templates/if/error.html copied, not restarted: restart server"
has "  nginx.conf said not restarted" "DRIFT gate /etc/nginx/leave-in-app-browser/nginx.conf copied, not restarted: restart gate"

stack; touch -d '2026-07-01T00:00:00Z' "$S/gate/etc/nginx/leave-in-app-browser/interstitial.html"
run "miconnect=$tree"
eq "the interstitial, read on each request, newer than the start: exit 0" "$st" 0

printf 'miconnect server:/templates/if/error.html not-restarted 2999-01-01 entry.md\n' >"$tmp/known"
stack; touch -d '2026-07-01T00:00:00Z' "$S/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "a dated not-restarted row: exit 0" "$st" 0
has "  said KNOWN" "KNOWN server /templates/if/error.html copied, not restarted until 2999-01-01"

stack; : >"$S/started"
run "miconnect=$tree"
eq "a start time that cannot be read: exit 1" "$st" 1
has "  said unreadable" "unreadable:" 2

stack; touch "$C/ps-fails"
run "miconnect=$tree"
eq "docker cannot be asked: exit 1" "$st" 1
has "  said so for each file" "docker could not be asked" 3

echo "skips and failures:"
stack; rm -rf "$S/gate"
run "miconnect=$tree"
eq "a gate that does not run: exit 0" "$st" 0
has "  both of its files said skipped" "no running gate container" 2

stack; touch "$C/exec-fails"
printf 'miconnect server:/templates/if/error.html unreadable 2999-01-01 entry.md\n' >"$tmp/known"
run --known "$tmp/known" "miconnect=$tree"
eq "a container that cannot be read: exit 1, and no row exempts it" "$st" 1
has "  said unreadable" "unreadable:" 3

stack; mv "$tree/$page" "$tmp/page"; rm "$S/server/templates/if/error.html"
run "miconnect=$tree"
eq "a released tree without the page yet: exit 0" "$st" 0
has "  said skipped" "the released tree has no $page yet"
mv "$tmp/page" "$tree/$page"

run "miconnect=$tmp/nowhere"
eq "a released tree that is missing: exit 1" "$st" 1

echo "every listed file exists in this tree:"
# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../../infrastructure/deploy/hand-copy-drift-report.sh
. "$script"
set +e
missing=0
while read -r _ file _ _; do [ -f "infrastructure/authentik/$file" ] || missing=$((missing + 1)); done < <(hand_copied)
eq "  none missing" "$missing" 0

echo "$checks check(s), $failures failure(s)"
[ "$failures" -eq 0 ]
