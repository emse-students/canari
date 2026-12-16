#!/usr/bin/env bash
# Install apt packages on a hosted runner without letting one unreachable mirror fail the job.
# Usage: apt-install.sh <package>...
#
# Every package this repository installs comes from Ubuntu's own archive, so apt is pointed at the
# Ubuntu sources ONLY (an allowlist): the third-party repositories the runner image ships
# (packages.microsoft.com and the like) are set aside before the first `update`. One of them
# answering 403 failed a job on 2026-12-13 even after the mirror fallback, because the fallback
# rewrote only the Ubuntu hosts. A source is Ubuntu's when it names an ubuntu.com host OR the
# runner's mirror list (`mirror+file:/etc/apt/apt-mirrors.txt`, the form the image's own
# `ubuntu.sources` takes - missing it set Ubuntu itself aside on 2026-12-14). The runner's Ubuntu
# mirrors are azure.archive.ubuntu.com and security.ubuntu.com; when either does not resolve
# (three times on 2026-11-11) a plain `apt-get install` exits 100. Retries cover a blip; a mirror
# that stays dark is replaced by archive.ubuntu.com, which is reached through a different name.
# See docs/wiki/cicd.md#apt-on-a-hosted-runner-reads-ubuntus-archive-only.
#
# APT_SOURCES_DIR (default /etc/apt/sources.list.d) and APT_INSTALL_SOURCES_ONLY=1 (print each
# source's verdict, move nothing, install nothing) exist for the self-test, apt-install.test.sh.
set -euo pipefail

# A SELF-HOSTED RUNNER IS NOT AN UBUNTU HOSTED IMAGE (the estate's own box runs Debian): its apt
# sources are the box's business, so none is set aside, none is rewritten and `update` is not run.
# The packages are checked with dpkg; any missing one is installed with a plain non-interactive
# `sudo`, and when that is refused the job FAILS naming the packages, so the box gets provisioned
# rather than the job quietly degrading. See docs/wiki/cicd.md (the self-hosted runner section).
if [ "${RUNNER_ENVIRONMENT:-github-hosted}" != "github-hosted" ]; then
  missing=()
  for pkg in "$@"; do
    dpkg -s "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    echo "apt-install: self-hosted runner already has: $*"
    exit 0
  fi
  echo "apt-install: self-hosted runner lacks: ${missing[*]}; trying a plain non-interactive sudo install"
  if sudo -n apt-get install -y "${missing[@]}"; then
    exit 0
  fi
  echo "::error::the self-hosted runner lacks ${missing[*]} and cannot install them; provision them on the box"
  exit 1
fi

opts=(-o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)
sources_dir="${APT_SOURCES_DIR:-/etc/apt/sources.list.d}"

# True when an uncommented line of the source names an ubuntu.com host or the runner's mirror list.
is_ubuntu_source() {
  grep -Eq '^[^#]*(https?://[a-z0-9.-]*ubuntu\.com|mirror\+file:/etc/apt/apt-mirrors\.txt)' "$1"
}

# Set aside every source file that is not Ubuntu's. A file kept is one apt needs; a file moved is
# logged, so a package that one day needs a third-party source fails loudly by name.
for f in "$sources_dir"/*.list "$sources_dir"/*.sources; do
  [ -f "$f" ] || continue
  if is_ubuntu_source "$f"; then
    [ "${APT_INSTALL_SOURCES_ONLY:-}" = 1 ] && echo "keep $(basename "$f")"
    continue
  fi
  if [ "${APT_INSTALL_SOURCES_ONLY:-}" = 1 ]; then
    echo "aside $(basename "$f")"
    continue
  fi
  echo "apt-install: setting aside the non-Ubuntu source $f"
  sudo mv "$f" "$f.disabled"
done
[ "${APT_INSTALL_SOURCES_ONLY:-}" = 1 ] && exit 0

run() {
  sudo apt-get "${opts[@]}" update && sudo apt-get "${opts[@]}" install -y "$@"
}

if run "$@"; then
  exit 0
fi

echo "::warning::apt failed against the runner's default mirror; retrying against archive.ubuntu.com"
for f in /etc/apt/sources.list "$sources_dir"/*.list "$sources_dir"/*.sources /etc/apt/apt-mirrors.txt; do
  [ -f "$f" ] && sudo sed -i -E 's#https?://(azure\.archive|[a-z]{2}\.archive|security)\.ubuntu\.com#http://archive.ubuntu.com#g' "$f"
done
run "$@"
