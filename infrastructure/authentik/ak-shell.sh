#!/usr/bin/env bash
# Sourced, never run: `run_ak_shell <container>` runs the Python program on its stdin inside
# authentik's `ak shell`, locally or through AK_REMOTE (e.g. AK_REMOTE="ssh <production-host>").
# The ONE transport of apply-blueprints.sh and migrate-profile.sh, so a program travels on stdin and
# nothing is mounted into or copied onto the authentik host.

# `ak_marker(name)` is how a test program reports its verdict, and it is defined HERE so every program
# has it without an import. A `print("X-OK")` may reach the pipe as the text and the newline in two
# writes, and authentik's own structured logger writes to the same stream in between: main's CI run
# 47550942866 saw `LOGIN-POLISH-OK{"auth_via": "session", ...}`, so `grep -x` missed a check that had
# PASSED. One os.write of a short buffer (under PIPE_BUF) is atomic, so nothing can land inside it.
# No quote or backslash in the one-liner: ssh hands it to a remote shell that strips a level of them.
ak_shell_program='import os, sys; ak_marker = lambda m: os.write(1, (m + chr(10)).encode()); exec(sys.stdin.read())'

run_ak_shell() {
  local container="$1"
  if [ -n "${AK_REMOTE:-}" ]; then
    # ssh hands its arguments to the REMOTE shell as one string, which strips one level of quoting.
    # AK_REMOTE is a command and its arguments, so it is split on purpose.
    # shellcheck disable=SC2086
    $AK_REMOTE docker exec -i "$container" ak shell -c "'$ak_shell_program'"
  else
    docker exec -i "$container" ak shell -c "$ak_shell_program"
  fi
}
