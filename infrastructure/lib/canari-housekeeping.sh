# shellcheck shell=bash
#
# Reclaim, after a deploy, what CANARI left on the host - and nothing anybody else owns.
#
# WHY THIS FILE EXISTS (2026-12-03, P1). The deploy used to end on `docker image prune -af --filter
# until=24h`, `docker container prune -f` and `docker builder prune -af`, run against the WHOLE
# daemon of a SHARED host: other tenants (Le Cercle, MiConnect, Portail-etu) run on that same
# daemon. Every unused image of theirs older than a day went with each Canari deploy - Le Cercle's
# deploy-by-sha images included, so it had no image left to roll back to - and any stopped container
# of theirs would have been removed. A destructive control needs an ALLOWLIST of what it may touch,
# never a denylist (CLAUDE.md), so every removal below is filtered by something only Canari owns:
#
#   - CONTAINERS: `container prune --filter label=com.docker.compose.project=<this estate>`, the
#     label compose writes from the file's own `name:` (canari-prod / canari-dev);
#   - DANGLING IMAGES: `image prune` WITHOUT `-a`, `--filter label=org.opencontainers.image.source=
#     https://github.com/<image prefix>`, the label the release build stamps on every image it
#     pushes (`docker/metadata-action` in build.yml), and only past CANARI_DANGLING_RETENTION;
#   - RELEASE IMAGES: by NAME, `<registry>/<owner>/<repo>/<repository>:v<semver>` only. Per
#     repository the newest CANARI_RELEASE_KEEP STABLES and, ranked APART, the newest
#     CANARI_PRERELEASE_KEEP PRE-RELEASES are kept: dev and production share this daemon, so one
#     ranking would let three dev alphas newer than production's stable evict every stable
#     rollback. An image any container references (running or stopped, ANY project) is never a
#     candidate. Removed with `docker image rm <ref>` and never `-f`, so docker's own refusal is a
#     second guard.
#
# AND WHAT IT NEVER TOUCHES. No volume, no network, no build cache, and no third-party image (a
# dangling postgres or redis layer carries no Canari label): a deploy only PULLS (the images are
# built by CI), so the cache on this host is not Canari's, and `docker builder prune` has no filter
# that names an owner. `canari-prune-scope.test.mjs` fails on any unscoped destructive docker
# command in a tracked script or workflow; docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03.
#
# NOTHING HERE CAN FAIL A DEPLOY. It runs under the deploy's `set -euo pipefail`, after the estate is
# already serving; every step that can fail is caught, logged at WARN, and ends the pass instead.
#
# Usage:
#   . "$ROOT/infrastructure/lib/canari-housekeeping.sh"
#   canari_housekeeping "$DOCKER_CLI" "$PROJECT" "$REGISTRY/$IMAGE_PREFIX/" "https://github.com/$IMAGE_PREFIX"

# Stable release images kept per repository: production's running one plus two to roll back to.
# Pre-releases (dev's) are ranked apart and keep their own count. The same numbers as
# `infrastructure/docker-prune/prune.py`'s DEFAULT_KEEP and DEFAULT_KEEP_PRERELEASES, so the daily
# pass and the deploy agree; `canari-housekeeping.test.sh` fails when they drift apart.
CANARI_RELEASE_KEEP=3
CANARI_PRERELEASE_KEEP=3
# How long a dangling Canari image (a `dev` the next pull untagged) survives, for a same-day look.
CANARI_DANGLING_RETENTION=24h

# canari_release_removals <prefix> <keep-stables> <keep-prereleases> <protected-ids-file>
# PURE: reads `id<TAB>repository<TAB>tag` rows on stdin and prints one `keep <ref>` or `remove <ref>`
# line per Canari release image. Stables and pre-releases of a repository are ranked APART, each in
# semver order; a ref is removed when its `<prefix><repository>:v<semver>` tag ranks below the newest
# <keep-stables> stables (or <keep-prereleases> pre-releases) of its repository AND its image id is
# not listed in the file. Every other row - another project's image, `dev`, `latest`, a sha tag, an
# untagged layer - is not even printed.
canari_release_removals() {
  local prefix="$1" keep="$2" keep_pre="$3" protected="$4"
  if ! [ "$keep" -ge 1 ] 2>/dev/null || ! [ "$keep_pre" -ge 1 ] 2>/dev/null; then
    printf 'canari_release_removals: both counts must be at least 1 (got "%s" "%s") - removing every release leaves no rollback\n' \
      "$keep" "$keep_pre" >&2
    return 2
  fi
  awk -F '\t' -v prefix="$prefix" '
    index($2, prefix) == 1 && $3 ~ /^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z]+\.[0-9]+)?$/ {
      split(substr($3, 2), core, "-")
      split(core[1], n, ".")
      if (core[2] == "") { stable = 1; label = "~"; num = 0 }
      else { stable = 0; split(core[2], pre, "."); label = pre[1]; num = pre[2] }
      printf "%s\t%d\t%d\t%d\t%d\t%s\t%d\t%s:%s\t%s\n", $2, n[1], n[2], n[3], stable, label, num, $2, $3, $1
    }' |
    LC_ALL=C sort -t "$(printf '\t')" -k1,1 -k5,5nr -k2,2nr -k3,3nr -k4,4nr -k6,6r -k7,7nr |
    awk -F '\t' -v keep="$keep" -v keep_pre="$keep_pre" -v protected="$protected" '
      BEGIN { while ((getline id < protected) > 0) if (id != "") safe[id] = 1 }
      {
        group = $1 SUBSEP $5
        rank[group]++
        limit = ($5 == 1) ? keep : keep_pre
        print ((rank[group] > limit && !($9 in safe)) ? "remove" : "keep") " " $8
      }'
}

# canari_housekeeping <docker-cli> <compose-project> <image-prefix> <image-source-label>
# Runs the three scoped removals and logs each count at INFO. A refusal or a failure is logged at
# WARN and never fails the deploy, which has already succeeded by the time this runs.
canari_housekeeping() {
  local docker_cli="$1" project="$2" prefix="$3" source="$4" out protected ref reclaimed plan
  local removed=0 refused=0
  if [ -z "$project" ] || [ -z "$source" ]; then
    printf 'WARN housekeeping: refusing to run without a project and a source label (got "%s" "%s")\n' \
      "$project" "$source" >&2
    return 0
  fi
  # The prefix is the registry/owner/repo path every Canari image sits under; anything shorter (an
  # empty IMAGE_PREFIX giving `ghcr.io//`) would widen the name allowlist, so it is refused.
  if ! [[ "$prefix" =~ ^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._-]+/[a-z0-9._-]+/$ ]]; then
    printf 'WARN housekeeping: refusing an image prefix that is not <registry>/<owner>/<repo>/ (got "%s")\n' "$prefix" >&2
    return 0
  fi
  printf '\nhousekeeping: only what Canari owns (project %s, images %s*)\n' "$project" "$prefix"

  # shellcheck disable=SC2086 # DOCKER_CLI may be "sudo docker"
  if out="$($docker_cli container prune -f --filter "label=com.docker.compose.project=$project" 2>&1)"; then
    printf 'INFO housekeeping: removed %s stopped container(s) of project %s\n' \
      "$(grep -cE '^[0-9a-f]{64}$' <<<"$out" || true)" "$project"
  else
    printf 'WARN housekeeping: the container prune of project %s failed: %s\n' "$project" "$out" >&2
  fi

  # shellcheck disable=SC2086
  if out="$($docker_cli image prune -f --filter "label=org.opencontainers.image.source=$source" \
    --filter "until=$CANARI_DANGLING_RETENTION" 2>&1)"; then
    reclaimed="$(sed -n 's/^Total reclaimed space:[[:space:]]*//p' <<<"$out" | tail -1)"
    printf 'INFO housekeeping: removed %s dangling Canari image layer(s) older than %s%s\n' \
      "$(grep -c '^deleted: ' <<<"$out" || true)" "$CANARI_DANGLING_RETENTION" "${reclaimed:+ ($reclaimed)}"
  else
    printf 'WARN housekeeping: the dangling-image prune failed: %s\n' "$out" >&2
  fi

  if ! protected="$(mktemp)"; then
    printf 'WARN housekeeping: no temporary file - no release image removed\n' >&2
    return 0
  fi
  # Every image id ANY container uses, running or stopped, whoever owns it: a stopped container is a
  # restart waiting, and refusing to see another project would protect less, never more.
  # shellcheck disable=SC2086
  if ! $docker_cli ps -aq | xargs -r $docker_cli inspect --format '{{.Image}}' >"$protected" 2>/dev/null; then
    printf 'WARN housekeeping: could not list the images containers use - no release image removed\n' >&2
    rm -f "$protected"
    return 0
  fi
  # shellcheck disable=SC2086
  if ! plan="$($docker_cli image ls --no-trunc --format '{{.ID}}\t{{.Repository}}\t{{.Tag}}' |
    canari_release_removals "$prefix" "$CANARI_RELEASE_KEEP" "$CANARI_PRERELEASE_KEEP" "$protected")"; then
    printf 'WARN housekeeping: could not list or rank the local images - no release image removed\n' >&2
    rm -f "$protected"
    return 0
  fi
  rm -f "$protected"
  # On fd 3, so nothing in the loop (a `sudo docker`) can read the plan as its own stdin.
  while read -r ref <&3; do
    [ -n "$ref" ] || continue
    # shellcheck disable=SC2086
    if out="$($docker_cli image rm "$ref" 2>&1)"; then
      printf 'INFO housekeeping: removed release image %s\n' "$ref"
      removed=$((removed + 1))
    else
      printf 'WARN housekeeping: docker refused to remove %s: %s\n' "$ref" "$out" >&2
      refused=$((refused + 1))
    fi
  done 3< <(sed -n 's/^remove //p' <<<"$plan")
  printf 'INFO housekeeping: release images removed %s, refused %s, kept %s (newest %s stables and %s pre-releases per repository, and any a container uses)\n' \
    "$removed" "$refused" "$(grep -c '^keep ' <<<"$plan" || true)" "$CANARI_RELEASE_KEEP" "$CANARI_PRERELEASE_KEEP"
}
