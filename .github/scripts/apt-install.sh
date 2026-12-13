#!/usr/bin/env bash
# Install apt packages on a hosted runner without letting one unreachable mirror fail the job.
# Usage: apt-install.sh <package>...
#
# Every package this repository installs comes from Ubuntu's own archive, so apt is pointed at the
# Ubuntu sources ONLY (an allowlist): the third-party repositories the runner image ships
# (packages.microsoft.com and the like) are set aside before the first `update`. One of them
# answering 403 failed a job on 2026-12-13 even after the mirror fallback, because the fallback
# rewrote only the Ubuntu hosts. The runner's Ubuntu sources name azure.archive.ubuntu.com and
# security.ubuntu.com; when either does not resolve (three times on 2026-11-11) a plain
# `apt-get install` exits 100. Retries cover a blip; a mirror that stays dark is replaced by
# archive.ubuntu.com, which is reached through a different name.
# See docs/wiki/cicd.md#apt-on-a-hosted-runner-reads-ubuntus-archive-only.
set -euo pipefail

opts=(-o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)

# Set aside every source file that names no ubuntu.com host. A file kept is one apt needs; a file
# moved is logged, so a package that one day needs a third-party source fails loudly by name.
for f in /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  [ -f "$f" ] || continue
  if ! grep -Eq '^[^#]*https?://[a-z0-9.-]*ubuntu\.com' "$f"; then
    echo "apt-install: setting aside the non-Ubuntu source $f"
    sudo mv "$f" "$f.disabled"
  fi
done

run() {
  sudo apt-get "${opts[@]}" update && sudo apt-get "${opts[@]}" install -y "$@"
}

if run "$@"; then
  exit 0
fi

echo "::warning::apt failed against the runner's default mirror; retrying against archive.ubuntu.com"
for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources /etc/apt/apt-mirrors.txt; do
  [ -f "$f" ] && sudo sed -i -E 's#https?://(azure\.archive|[a-z]{2}\.archive|security)\.ubuntu\.com#http://archive.ubuntu.com#g' "$f"
done
run "$@"
