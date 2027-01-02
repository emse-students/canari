#!/usr/bin/env bash
#
# Asserts the daily report of the MiConnect files the release does not copy
# (`infrastructure/deploy/hand-copy-drift-report.sh`) against a fake `docker` whose containers are
# directories: a file that matches, one absent, one that differs, a dated exemption and its expiry,
# a service that does not run, a released tree without the file, and a container that cannot be read.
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

# The fake: `ps` answers `<service>-id` when that container's directory exists; `exec` runs the
# report's own shell line on the file inside that directory.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  ps) all="$*"; svc="${all##*com.docker.compose.service=}"; if [ -d "$C/$svc" ]; then echo "$svc-id"; fi ;;
  exec) [ -f "$C/exec-fails" ] && exit 1; exec sh -c "$5" sh "$C/${2%-id}$7" ;;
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

# stack - a container tree holding every file as released.
stack() {
  C="$tmp/containers"
  rm -rf "$C"
  mkdir -p "$C/server/templates/if" "$C/gate/etc/nginx/leave-in-app-browser"
  cp "$tree/$page" "$C/server/templates/if/error.html"
  cp "$tree"/leave-in-app-browser/* "$C/gate/etc/nginx/leave-in-app-browser/"
}
run() { out="$(PATH="$tmp/bin:$PATH" C="$C" bash "$script" "$@" 2>&1)"; st=$?; }

echo "the files the release does not copy:"
stack
run "miconnect=$tree"
eq "every file as released: exit 0" "$st" 0
has "  each of the three is said ok" "  ok " 3

stack; rm "$C/server/templates/if/error.html"
run "miconnect=$tree"
eq "the error page never copied: exit 1" "$st" 1
has "  named absent, with the hand step" "DRIFT server /templates/if/error.html absent: copy $page"

stack; echo old >"$C/gate/etc/nginx/leave-in-app-browser/nginx.conf"
run "miconnect=$tree"
eq "a gate file older than the release: exit 1" "$st" 1
has "  named as differing" "DRIFT gate /etc/nginx/leave-in-app-browser/nginx.conf differs"

printf 'miconnect server:/templates/if/error.html absent 2999-01-01 entry.md\n' >"$tmp/known"
stack; rm "$C/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "a dated exemption: exit 0" "$st" 0
has "  said KNOWN with its date" "KNOWN server /templates/if/error.html absent until 2999-01-01 (entry.md)"
run --known "$tmp/known" "miconnect-test=$tree"
eq "  another project's same absence: exit 1" "$st" 1
echo old >"$C/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "  an absence row does not pass a file that differs: exit 1" "$st" 1
printf 'miconnect server:/templates/if/error.html absent 2000-01-01 entry.md\n' >"$tmp/known"
rm "$C/server/templates/if/error.html"
run --known "$tmp/known" "miconnect=$tree"
eq "  the exemption past its date: exit 1" "$st" 1
has "  saying it expired" "has expired"

stack; rm -rf "$C/gate"
run "miconnect=$tree"
eq "a gate that does not run: exit 0" "$st" 0
has "  both of its files said skipped" "no running gate container" 2

stack; touch "$C/exec-fails"
printf 'miconnect server:/templates/if/error.html unreadable 2999-01-01 entry.md\n' >"$tmp/known"
run --known "$tmp/known" "miconnect=$tree"
eq "a container that cannot be read: exit 1, and no row exempts it" "$st" 1
has "  said unreadable" "unreadable:" 3

stack; mv "$tree/$page" "$tmp/page"; rm "$C/server/templates/if/error.html"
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
while read -r _ file _; do [ -f "infrastructure/authentik/$file" ] || missing=$((missing + 1)); done < <(hand_copied)
eq "  none missing" "$missing" 0

echo "$checks check(s), $failures failure(s)"
[ "$failures" -eq 0 ]
