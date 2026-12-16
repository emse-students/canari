#!/usr/bin/env bash
# The apt allowlist keeps every Ubuntu source in the forms a hosted runner ships, and sets aside
# the rest. The runner's own ubuntu.sources names no host, only the mirror list: missing that form
# set Ubuntu itself aside on 2026-12-14 and every Rust job failed with "Unable to locate package".
set -euo pipefail
# The runner this test RUNS on must not choose the branch it tests: the self-hosted cases set it.
unset RUNNER_ENVIRONMENT
here="$(cd "$(dirname "$0")/.." && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
fail=0

# The runner image's own file (ubuntu-24.04, 2026-11): deb822, mirror list only.
cat > "$dir/ubuntu.sources" <<'SRC'
Types: deb
URIs: mirror+file:/etc/apt/apt-mirrors.txt
Suites: noble noble-updates noble-backports
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
SRC
# A deb822 file naming a host directly.
cat > "$dir/security.sources" <<'SRC'
Types: deb
URIs: http://security.ubuntu.com/ubuntu/
Suites: noble-security
SRC
# A one-line .list naming the azure mirror.
echo 'deb http://azure.archive.ubuntu.com/ubuntu/ noble main' > "$dir/azure.list"
# The third-party repository that answered 403 on 2026-12-13.
echo 'deb [arch=amd64] https://packages.microsoft.com/ubuntu/24.04/prod noble main' > "$dir/microsoft-prod.list"
# An Ubuntu host mentioned only in a comment is not a source.
printf '# formerly http://archive.ubuntu.com\ndeb https://ppa.example.org/x noble main\n' > "$dir/ppa.list"

out="$(APT_SOURCES_DIR="$dir" APT_INSTALL_SOURCES_ONLY=1 bash "$here/apt-install.sh" | sort)"
want="$(printf '%s\n' 'aside microsoft-prod.list' 'aside ppa.list' 'keep azure.list' 'keep security.sources' 'keep ubuntu.sources' | sort)"
if [ "$out" = "$want" ]; then
  echo "  ok    the runner's mirror-list ubuntu.sources, a host-named .sources and .list are kept; Microsoft and a commented host are set aside"
else
  echo "  FAIL  verdicts differ"; diff <(echo "$want") <(echo "$out") || true; fail=1
fi
# Nothing was moved in the dry mode.
if ls "$dir"/*.disabled >/dev/null 2>&1; then echo "  FAIL  the dry mode moved a file"; fail=1; else echo "  ok    the dry mode moves nothing"; fi

# A SELF-HOSTED RUNNER (RUNNER_ENVIRONMENT=self-hosted) is not an Ubuntu image: apt sources are left
# alone, present packages are accepted, a missing one that sudo cannot install FAILS BY NAME.
bin="$dir/bin"; mkdir -p "$bin"
cat > "$bin/dpkg" <<'FAKE'
#!/bin/sh
case "$2" in present-*) exit 0;; *) exit 1;; esac
FAKE
printf '#!/bin/sh\nexit 1\n' > "$bin/sudo"
chmod +x "$bin/dpkg" "$bin/sudo"
if PATH="$bin:$PATH" RUNNER_ENVIRONMENT=self-hosted APT_SOURCES_DIR="$dir" bash "$here/apt-install.sh" present-a present-b >/dev/null 2>&1; then
  echo "  ok    self-hosted: packages already installed pass"
else
  echo "  FAIL  self-hosted: installed packages were refused"; fail=1
fi
out="$(PATH="$bin:$PATH" RUNNER_ENVIRONMENT=self-hosted APT_SOURCES_DIR="$dir" bash "$here/apt-install.sh" present-a absent-b 2>&1)" && rc=0 || rc=$?
if [ "$rc" -ne 0 ] && grep -q 'absent-b' <<<"$out"; then
  echo "  ok    self-hosted: a missing package that sudo cannot install fails and is named"
else
  echo "  FAIL  self-hosted: missing package was not refused by name (rc=$rc)"; fail=1
fi
if ls "$dir"/*.disabled >/dev/null 2>&1; then echo "  FAIL  self-hosted: a source was set aside"; fail=1; else echo "  ok    self-hosted: no apt source is touched"; fi
exit $fail
