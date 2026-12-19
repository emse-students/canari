#!/usr/bin/env bash
#
# Does the pictures publisher keep the `ci-screenshots` branch safe?
#
# Drives the REAL `visual-diff-pictures.sh` against a local BARE repository (the remote) with a fake
# `gh` and a `git` shim that can fail like a network. Each case is a defect that would have wiped or
# bloated every pull request's pictures:
#   first publish   - the branch does not exist: it is created by a plain commit (an amend of an
#                     unborn branch is fatal)
#   second publish  - another pull request's pictures stay, the branch keeps ONE commit
#   fetch error     - an unreachable remote is NOT "no branch": nothing is pushed
#   prune, gh fails - a pull request whose state cannot be read keeps its pictures
#   prune, closed   - MERGED and CLOSED pull requests lose theirs, an OPEN one keeps them
#   race            - a publish that loses the compare-and-swap redoes itself and keeps both
#   empty run       - no difference: the pull request's old pictures are removed, none published
#   hostile input   - a non-PNG and an oversized file are never copied
#
# Run by `make test-ci-scripts`.
# shellcheck disable=SC2015
set -uo pipefail

repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
script="$repo_root/.github/scripts/visual-diff-pictures.sh"
PASS=0
FAIL=0
ok() { printf '  ok   %s\n' "$1"; PASS=$((PASS + 1)); }
bad() { printf '  FAIL %s\n' "$1"; FAIL=$((FAIL + 1)); }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
real_git="$(command -v git)"
mkdir -p "$tmp/bin"

# A gh whose answers come from files: `states` holds `<pr>=<STATE>` lines, `fail` makes it error.
cat > "$tmp/bin/gh" <<'SH'
#!/usr/bin/env bash
[[ -e "$FAKE_DIR/gh-fail" ]] && { echo "gh: rate limited" >&2; exit 1; }
n="$3"
grep "^$n=" "$FAKE_DIR/states" | cut -d= -f2
SH
# A git that behaves like a dead network on `ls-remote`/`fetch` when asked, and can run a competing
# publish just before the first `push` (the race).
cat > "$tmp/bin/git" <<SH
#!/usr/bin/env bash
args=" \$* "
if [[ -e "\$FAKE_DIR/net-down" && ( "\$args" == *" ls-remote "* || "\$args" == *" fetch "* ) ]]; then
  echo "fatal: unable to access remote: Could not resolve host" >&2
  exit 128
fi
if [[ -e "\$FAKE_DIR/race-once" && "\$args" == *" push "* ]]; then
  rm -f "\$FAKE_DIR/race-once"
  bash "\$FAKE_DIR/competitor.sh" >&2
fi
exec "$real_git" "\$@"
SH
chmod +x "$tmp/bin/gh" "$tmp/bin/git"

# png <file> <extra bytes>: a file with real PNG magic.
png() { printf '\x89PNG\r\n\x1a\n%s' "${2:-x}" > "$1"; }

new_case() {
  case_dir="$tmp/$1"
  mkdir -p "$case_dir/art/before" "$case_dir/art/after" "$case_dir/fake"
  "$real_git" init -q --bare "$case_dir/remote.git"
  export FAKE_DIR="$case_dir/fake"
  : > "$FAKE_DIR/states"
}
# publish <pr> <run> <names...>: runs the script in the case dir.
publish() {
  local pr="$1" run="$2"
  shift 2
  printf '%s\n' "$@" > "$case_dir/names.txt"
  (cd "$case_dir" && PATH="$tmp/bin:$PATH" REPO=o/r PR="$pr" RUN_ID="$run" NAMES="$case_dir/names.txt" \
    PAGES_REMOTE="${REMOTE_OVERRIDE:-$case_dir/remote.git}" GH_BIN="$tmp/bin/gh" bash "$script") > "$case_dir/out.log" 2>&1
}
tree() { "$real_git" -C "$case_dir/remote.git" ls-tree -r --name-only ci-screenshots 2>/dev/null; }
count() { "$real_git" -C "$case_dir/remote.git" rev-list --count ci-screenshots 2>/dev/null; }
tip() { "$real_git" -C "$case_dir/remote.git" rev-parse ci-screenshots 2>/dev/null; }

echo "first publish:"
new_case first
png "$case_dir/art/before/feed-dark-phone.png"
png "$case_dir/art/after/feed-dark-phone.png" y
if publish 7 100 feed-dark-phone.png \
  && [[ "$(tree)" == *"pr-7/100/before/feed-dark-phone.png"* && "$(tree)" == *"pr-7/100/after/feed-dark-phone.png"* ]] \
  && [[ "$(count)" == 1 ]] \
  && grep -qx "before/feed-dark-phone.png" "$case_dir/published.txt" && grep -qx "after/feed-dark-phone.png" "$case_dir/published.txt"; then ok "the branch is created with one commit holding both pictures, both listed as published"; else bad "first publish failed: $(tail -3 "$case_dir/out.log")"; fi

echo "second publish:"
echo "8=OPEN" >> "$FAKE_DIR/states"
png "$case_dir/art/before/chats-light-phone.png"
png "$case_dir/art/after/chats-light-phone.png"
if publish 8 101 chats-light-phone.png \
  && [[ "$(tree)" == *"pr-7/100/before/feed-dark-phone.png"* && "$(tree)" == *"pr-8/101/after/chats-light-phone.png"* ]] \
  && [[ "$(count)" == 1 ]]; then ok "the other pull request's pictures stay and the branch keeps one commit"; else bad "second publish failed: $(tail -3 "$case_dir/out.log")"; fi
echo "7=OPEN" > "$FAKE_DIR/states"
if publish 8 102 chats-light-phone.png && [[ "$(tree)" == *"pr-8/102/"* && "$(tree)" != *"pr-8/101/"* ]]; then
  ok "a pull request's directory is replaced by its next run"; else bad "the old run directory stayed"; fi

echo "fetch error:"
before_tip="$(tip)"
touch "$FAKE_DIR/net-down"
if ! publish 9 103 chats-light-phone.png && [[ "$(tip)" == "$before_tip" ]] && grep -q "ERROR" "$case_dir/out.log"; then
  ok "an unreachable remote stops the run and leaves the branch alone"; else bad "a network error was read as 'no branch' (tip moved or no error logged)"; fi
rm -f "$FAKE_DIR/net-down"

echo "prune, gh failing:"
touch "$FAKE_DIR/gh-fail"
if publish 8 104 chats-light-phone.png && [[ "$(tree)" == *"pr-7/100/"* ]] && grep -q "WARNING could not read" "$case_dir/out.log"; then
  ok "a state that cannot be read keeps the directory and says so"; else bad "pictures were removed on an unknown state"; fi
rm -f "$FAKE_DIR/gh-fail"

echo "prune, closed and merged:"
new_case prune
for n in 5 6 7 8; do
  png "$case_dir/art/before/feed-dark-phone.png"
  png "$case_dir/art/after/feed-dark-phone.png"
  printf '%s=OPEN\n' 1 2 3 4 5 6 7 8 > "$FAKE_DIR/states"
  publish "$n" "20$n" feed-dark-phone.png
done
printf '5=CLOSED\n6=MERGED\n7=OPEN\n8=OPEN\n' > "$FAKE_DIR/states"
if publish 8 300 feed-dark-phone.png \
  && [[ "$(tree)" != *"pr-5/"* && "$(tree)" != *"pr-6/"* && "$(tree)" == *"pr-7/"* && "$(tree)" == *"pr-8/300/"* ]]; then
  ok "MERGED and CLOSED lose their pictures, an OPEN one keeps them"; else bad "wrong prune: $(tree | tr '\n' ' ')"; fi

echo "race:"
new_case race
png "$case_dir/art/before/feed-dark-phone.png"
png "$case_dir/art/after/feed-dark-phone.png"
publish 1 400 feed-dark-phone.png
echo "1=OPEN" > "$FAKE_DIR/states"
# The competitor publishes pull request 2 between our fetch and our push.
cat > "$FAKE_DIR/competitor.sh" <<SH
set -e
w="$case_dir/competitor"
rm -rf "\$w"
"$real_git" clone -q --depth 1 -b ci-screenshots "$case_dir/remote.git" "\$w"
mkdir -p "\$w/pr-2/500/after"
cp "$case_dir/art/after/feed-dark-phone.png" "\$w/pr-2/500/after/"
"$real_git" -C "\$w" add -A
"$real_git" -C "\$w" -c user.name=c -c user.email=c@example.org commit -q --amend -m other
"$real_git" -C "\$w" push -q --force origin HEAD:ci-screenshots
SH
touch "$FAKE_DIR/race-once"
if publish 1 401 feed-dark-phone.png \
  && [[ "$(tree)" == *"pr-1/401/"* && "$(tree)" == *"pr-2/500/"* ]] && grep -q "lost the race" "$case_dir/out.log"; then
  ok "a publish that loses the compare-and-swap redoes itself and keeps the competitor's pictures"; else bad "the race lost a picture: $(tree | tr '\n' ' ') / $(tail -3 "$case_dir/out.log")"; fi

echo "other refusal:"
new_case refuse
png "$case_dir/art/before/feed-dark-phone.png"
png "$case_dir/art/after/feed-dark-phone.png"
publish 1 700 feed-dark-phone.png
echo "1=OPEN" > "$FAKE_DIR/states"
refuse_tip="$(tip)"
mkdir -p "$case_dir/remote.git/hooks"
printf '#!/bin/sh\necho "policy: no" >&2\nexit 1\n' > "$case_dir/remote.git/hooks/pre-receive"
chmod +x "$case_dir/remote.git/hooks/pre-receive"
if ! publish 1 701 feed-dark-phone.png && [[ "$(tip)" == "$refuse_tip" ]] \
  && grep -q "refused for another reason" "$case_dir/out.log" && ! grep -q "attempt 1 of" "$case_dir/out.log"; then
  ok "a refusal that is not a lost race fails at once, with its own message"; else bad "another refusal was retried or hidden: $(tail -4 "$case_dir/out.log")"; fi

echo "empty run:"
new_case empty
png "$case_dir/art/before/feed-dark-phone.png"
png "$case_dir/art/after/feed-dark-phone.png"
publish 4 800 feed-dark-phone.png
echo "4=OPEN" > "$FAKE_DIR/states"
: > "$case_dir/names.txt"
if (cd "$case_dir" && PATH="$tmp/bin:$PATH" REPO=o/r PR=4 RUN_ID=801 NAMES="$case_dir/names.txt" \
  PAGES_REMOTE="$case_dir/remote.git" GH_BIN="$tmp/bin/gh" bash "$script") > "$case_dir/out.log" 2>&1 \
  && [[ "$(tree)" != *"pr-4/"* ]] && [[ ! -s "$case_dir/published.txt" ]]; then
  ok "a run with no difference removes the pull request's old pictures and publishes none"; else bad "an empty run kept old pictures: $(tree | tr '\n' ' ') / $(tail -3 "$case_dir/out.log")"; fi

echo "hostile input:"
new_case hostile
echo "not a png" > "$case_dir/art/before/feed-dark-phone.png"
head -c 2200000 /dev/zero > "$case_dir/art/after/feed-dark-phone.png"
png "$case_dir/art/before/chats-dark-phone.png"
png "$case_dir/art/after/chats-dark-phone.png"
if publish 3 600 feed-dark-phone.png chats-dark-phone.png \
  && [[ "$(tree)" != *"feed-dark-phone"* && "$(tree)" == *"pr-3/600/before/chats-dark-phone.png"* ]] \
  && ! grep -q "feed-dark-phone" "$case_dir/published.txt" && grep -qx "before/chats-dark-phone.png" "$case_dir/published.txt"; then
  ok "a non-PNG and an oversized file are skipped and not listed as published, a real PNG is kept"; else bad "hostile files reached the branch: $(tree | tr '\n' ' ')"; fi

echo
if [ "$FAIL" -gt 0 ]; then echo "FAILED: $FAIL case(s)"; exit 1; fi
echo "OK: the pictures branch survives first publish, second publish, a dead network, gh failing, closed pull requests, a race and hostile files ($PASS cases)."
