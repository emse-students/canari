#!/usr/bin/env bash
#
# THE QUESTIONS A RELEASE MUST ANSWER BEFORE IT IS ALLOWED TO START.
#
# WHY THEY DID NOT EXIST. `bump-version.yml` is the first link of every deployment - production, the
# dev estate and both stores all start from its COMPLETION - and until 2026-09-03 it contained SIX
# STEPS AND NOT ONE `if:`. It bumped and pushed whatever tag it was handed. Two consequences, both
# measured on the day the chain first ran for real:
#
#   * `v0.15.0` was published from `main`'s tip, three merged pull requests past the commit the dev
#     estate had been given, so PRODUCTION RECEIVED FOUR COMMITS DEV HAD NEVER SERVED. The two
#     releases have no relationship to each other: two human gestures on two independent commits.
#   * The CI run on the released commit was RED, and production deployed anyway. Nothing anywhere
#     required the tests to be green - the chain requires the BUMP to succeed, which is a different
#     statement.
#
# THE ANSWER IS NOT A DETECTOR. A report that says production is ahead of dev arrives after the fact
# and asks a human to care; what is wanted is that it cannot happen. So these are PRECONDITIONS on
# the first link, and because nothing downstream starts unless the bump succeeds, refusing here
# refuses the whole chain - the fail-safe that already exists, used on purpose instead of by
# accident.
#
# Kept apart from the caller so the decisions can be exercised on inputs the API will not produce on
# demand. Tested by `.github/scripts/tests/release-preflight.test.sh`.

# Which kind of release a version string names, and the hyphen IS the definition - the same rule
# `cd.yml` reads off the bumped manifest and `bump-app-version.sh` computes the store band from.
# Stated once, here, so three places cannot drift.
#
# Prints one verdict; the caller switches on the first word:
#   stable                a production release
#   prerelease <label>    a tester release, bound for the dev estate
#   server <N>            a SERVER-ONLY release (`vX.Y.Z-server.N`, 2026-12-26): the servers of the latest
#                         pre-release of X.Y.Z, put into production with no store build and no bump
#   invalid <why>         not a version this project can release
#
# HOW `-server.N` FITS THE HYPHEN RULE. The hyphen still means "not a stable": it carries no store
# version, no `store/whats-new.txt` and no release notes. It is carved out of the generic label
# BEFORE that branch, by the exact shape `-server.<digits>`, so `-alpha.N` and every other label read
# as before and `bump-app-version.sh`'s store band (which parses `-alpha.N` only) never sees it.
release_kind() {
  local v="${1#v}"
  case "$v" in
    '') printf 'invalid version is empty\n'; return 0 ;;
  esac
  if [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf 'stable\n'
  elif [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+-server\.([0-9]+)$ ]]; then
    printf 'server %s\n' "${BASH_REMATCH[1]}"
  elif [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+-([0-9A-Za-z.]+)$ ]]; then
    printf 'prerelease %s\n' "${BASH_REMATCH[1]}"
  else
    printf 'invalid %s is not major.minor.patch[-label]\n' "$v"
  fi
}

# DOES THIS KIND DEPLOY PRODUCTION? A stable and a server-only release do, so the gates that guard
# production (no advisory, MiConnect's pin, held migrations) ask both. Stated once.
kind_ships_production() {
  case "${1%% *}" in
    stable|server) return 0 ;;
    *) return 1 ;;
  esac
}

# MAY A SERVER-ONLY RELEASE TAKE THIS NUMBER? Gate 2's question for `vX.Y.Z-server.N`.
#
# THE DESIGN (owner's lead, 2026-12-27). A server-only release is NOT an alpha: every alpha descends from the
# alpha-landing and changelog-landing commits on `main`, so a diff against what production was built from is
# never image pins only. It is built on its own branch `server/vX.Y.Z-server.N`, which starts at
# `prod-released` (the commit production serves, manifests at X.Y.Z) with ONLY the pin commits of `main`
# cherry-picked onto it. X.Y.Z is therefore THE LATEST STABLE (production keeps reporting that version), and
# N must rise: the numbers are the branches `server/vX.Y.Z-server.N` (and any tag of that shape).
#
# args:   <version being released>   stdin: tag names and `v<version>` branch names, one per line
# stdout: `current`             X.Y.Z is the latest stable and no higher number exists
#         `unshipped v<X.Y.Z>`  no stable of this version exists - REFUSE
#         `behind v<X.Y.Z>`     a HIGHER stable exists: production runs newer code - REFUSE
#         `stale <tag>`         a higher number of this version exists - REFUSE
#         `undecidable <why>`   no evidence either way, which is not permission
classify_server_release() {
  local want="${1#v}" core n tag best=0 best_tag='' have_self=0 top_stable='' have_core=0
  local -a names=()
  if ! [[ "$want" =~ ^([0-9]+\.[0-9]+\.[0-9]+)-server\.([0-9]+)$ ]]; then
    printf 'undecidable %s is not a server-only version\n' "${want:-(empty)}"
    return 0
  fi
  core="${BASH_REMATCH[1]}"
  n="${BASH_REMATCH[2]}"
  while IFS= read -r tag; do
    tag="${tag%$'\r'}"
    [ -n "$tag" ] && names+=("$tag")
  done
  if [ "${#names[@]}" -eq 0 ]; then
    printf 'undecidable no tag was listed\n'
    return 0
  fi
  for tag in "${names[@]}"; do
    [ "$tag" = "v$want" ] && have_self=1
    [ "$tag" = "v$core" ] && have_core=1
    if [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      top_stable="$(printf '%s\n%s\n' "$top_stable" "$tag" | sed '/^$/d' | sort -V | tail -1)"
    fi
    if [[ "$tag" =~ ^v${core//./\.}-server\.([0-9]+)$ ]] && [ "${BASH_REMATCH[1]}" -gt "$best" ]; then
      best="${BASH_REMATCH[1]}"
      best_tag="$tag"
    fi
  done
  # The release's own branch exists before it is dispatched; its absence is a partial answer.
  if [ "$have_self" -ne 1 ]; then
    printf 'undecidable v%s itself is not in the list, so the list is incomplete\n' "$want"
    return 0
  fi
  if [ "$have_core" -ne 1 ]; then
    printf 'unshipped v%s\n' "$core"
  elif [ -n "$top_stable" ] && [ "$top_stable" != "v$core" ] && [ "$(printf 'v%s\n%s\n' "$core" "$top_stable" | sort -V | tail -1)" = "$top_stable" ]; then
    printf 'behind %s\n' "$top_stable"
  elif [ "$best" -gt "$n" ]; then
    printf 'stale %s\n' "$best_tag"
  else
    printf 'current\n'
  fi
}

# MAY A SERVER-ONLY RELEASE BUILD ON WHAT PRODUCTION SERVES? The target must descend from `prod-released`
# (the branch starts there), or it would put code that is not production's on a migrated database.
# args:   <compare status of `{prod-released}...{target}`>
# stdout: `forward <status>` | `rollback <status>` | `undecidable <why>`
classify_prod_ancestry() {
  case "${1-}" in
    ahead)           printf 'forward %s\n' "$1" ;;
    identical)       printf 'rollback identical: the target IS production, nothing ships\n' ;;
    behind|diverged) printf 'rollback %s\n' "$1" ;;
    '')              printf 'undecidable status is empty\n' ;;
    *)               printf 'undecidable unknown status %s\n' "$1" ;;
  esac
}

# IS THE DIFF NOTHING BUT IMAGE PINS? (owner, 2026-11-19, decision 16: the scan releases a DIGEST BUMP by
# itself and "anything larger opens an issue"; a larger change is a stable.) An ALLOWLIST, read per file and
# per hunk:
#   - every file is a COMPOSE file (the images production pulls as-is, byte-identical to what dev ran): a
#     Dockerfile FROM rebuilds production's old source on a base dev never ran, so it is a stable; a workflow
#     pin never reaches production; none is added, deleted, renamed or mode-changed;
#   - every changed line is a pin SHAPE, `image: ...`,
#     naming `@sha256:<64 hex>`: a digest in a comment or a RUN line is larger;
#   - within a hunk the removed lines equal the added lines ONCE each digest is replaced by a placeholder: a
#     changed tag (postgres:16 to postgres:17), a changed destination or an extra option is larger.
# Headers are read from `diff --git a/X b/Y` and the lines before the first `@@`, never from `---`/`+++`,
# so a removed line that begins with `--` is not mistaken for one. Feed it `git -c diff.noprefix=false -c
# diff.mnemonicPrefix=false diff --no-color`, or GitHub's diff media type.
# stdin:  a unified diff
# stdout: `pin-only <n files>` | `larger <why>` | `empty`
classify_pin_only_diff() {
  local line file='' files=0 changed=0 in_hunk=0 ph="@sha256:<D>"
  local -a minus=() plus=()
  local norm
  # compare_hunk: the removed and added lines of the hunk just read must match once normalised.
  _pin_hunk_ok() {
    local i
    [ "${#minus[@]}" -eq "${#plus[@]}" ] || { printf 'larger %s: a hunk adds or removes a line (%s removed, %s added)\n' "$file" "${#minus[@]}" "${#plus[@]}"; return 1; }
    for i in "${!minus[@]}"; do
      if [ "${minus[$i]}" != "${plus[$i]}" ]; then
        printf 'larger %s: a line changes more than a digest: %s\n' "$file" "${minus[$i]:0:70}"
        return 1
      fi
    done
    minus=(); plus=()
    return 0
  }
  while IFS= read -r line; do
    line="${line%$'\r'}"
    if [[ "$line" == 'diff --git '* ]]; then
      if [ "$in_hunk" -eq 1 ]; then _pin_hunk_ok || return 0; fi
      in_hunk=0
      local rest="${line#diff --git a/}"
      local fa="${rest%% b/*}" fb="${rest##* b/}"
      for file in "$fa" "$fb"; do
        case "$file" in
          infrastructure/docker-compose.prod.yml) ;;
          *) printf 'larger %s is not the production compose file (a Dockerfile base rebuilds code, another compose file has its own deploy, a workflow pin never reaches production: those are a stable)\n' "$file"; return 0 ;;
        esac
      done
      [ "$fa" = "$fb" ] || { printf 'larger %s is renamed\n' "$fa"; return 0; }
      file="$fa"
      files=$((files + 1))
      continue
    fi
    if [ "$in_hunk" -eq 0 ]; then
      case "$line" in
        '@@'*) in_hunk=1 ;;
        'new file'*|'deleted file'*|'old mode'*|'new mode'*|'rename '*|'copy '*|'Binary'*|'GIT binary'*)
          printf 'larger %s: %s\n' "$file" "$line"; return 0 ;;
      esac
      continue
    fi
    case "$line" in
      '@@'*)
        _pin_hunk_ok || return 0
        ;;
      '+'*|'-'*)
        changed=$((changed + 1))
        local body="${line:1}" trimmed
        trimmed="${body#"${body%%[![:space:]]*}"}"
        if ! [[ "$trimmed" =~ ^image:[[:space:]] ]] || ! [[ "$trimmed" =~ @sha256:[0-9a-f]{64} ]]; then
          printf 'larger %s: not a pin line: %s\n' "$file" "${line:0:70}"
          return 0
        fi
        norm="$(printf '%s' "$trimmed" | sed -E 's/@sha256:[0-9a-f]{64}/'"$ph"'/g')"
        if [ "${line:0:1}" = '-' ]; then minus+=("$norm"); else plus+=("$norm"); fi
        ;;
    esac
  done
  if [ "$in_hunk" -eq 1 ]; then _pin_hunk_ok || return 0; fi
  if [ "$changed" -eq 0 ]; then printf 'empty\n'; else printf 'pin-only %s files\n' "$files"; fi
}

# THE COMMITS OF A SERVER BRANCH ARE CHERRY-PICKS, and each names its source on `main`
# (`git cherry-pick -x`: "(cherry picked from commit <sha>)"). stdin: one commit message per line (newlines
# folded to spaces). stdout: one line per commit, `<source sha>` or `none <start of the message>`.
server_pick_sources() {
  local line
  while IFS= read -r line; do
    line="${line%$'\r'}"
    if [[ "$line" =~ cherry\ picked\ from\ commit\ ([0-9a-f]{40}) ]]; then
      printf '%s\n' "${BASH_REMATCH[1]}"
    else
      printf 'none %s\n' "${line:0:60}"
    fi
  done
}

# THE NEXT SERVER-ONLY TAG FOR A VERSION - the weekly scan's answer to "which number do I take?".
# args:   <X.Y.Z>   stdin: tag names and `v<version>` branch names, one per line
# stdout: `v<X.Y.Z>-server.<N+1>` (N = the highest existing number, 0 when none)
next_server_tag() {
  local core="${1#v}" tag n best=0
  while IFS= read -r tag; do
    tag="${tag%$'\r'}"
    if [[ "$tag" =~ ^v${core//./\.}-server\.([0-9]+)$ ]]; then
      n="${BASH_REMATCH[1]}"
      [ "$n" -gt "$best" ] && best="$n"
    fi
  done
  printf 'v%s-server.%s\n' "$core" "$((best + 1))"
}

# THE FILE DEV ACTUALLY RUNS for a production compose file the auto path may touch. Only the production compose
# file is allowed (see `classify_pin_only_diff`), and dev's is `docker-compose.dev.yml`; any other path answers
# nothing, which refuses.
server_dev_file_for() {
  case "$1" in
    infrastructure/docker-compose.prod.yml) printf 'infrastructure/docker-compose.dev.yml\n' ;;
    *) printf 'no-dev-file-for-%s\n' "$1" ;;
  esac
}

# DOES DEV RUN THIS PIN? stdin: added pin lines (`    image: name:tag@sha256:...`); arg 1: the dev compose file's
# text at `dev-deployed`. Prints `served` when every line's reference is in dev's file at that exact digest,
# else `prod-only <ref>` (dev does not run that image at all: an image like adminer, only a human may judge
# it) or `mismatch <ref>` (dev runs the image at another digest, so dev has not served this one yet).
server_pin_dev_verdict() {
  local devtext="$1" line ref name
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    ref="${line#image:}"; ref="${ref#"${ref%%[![:space:]]*}"}"
    [ -n "$ref" ] || continue
    if grep -qE "^[[:space:]]*image:[[:space:]]*${ref//./\\.}[[:space:]]*\$" <<<"$devtext"; then continue; fi
    name="${ref%%@sha256:*}"
    if grep -qF -- "image: ${name}@sha256:" <<<"$devtext"; then
      printf 'mismatch %s\n' "$ref"
    else
      printf 'prod-only %s\n' "$ref"
    fi
    return 0
  done
  printf 'served\n'
}

# The `<file>TAB<added line>` pairs of a unified diff (GitHub's diff media type), for the content check of a
# server-only release. Headers come from `diff --git a/X b/Y`, a line is read only inside a hunk.
server_added_pins() {
  local line file='' rest in_hunk=0
  while IFS= read -r line; do
    line="${line%$'\r'}"
    if [[ "$line" == 'diff --git '* ]]; then
      rest="${line#diff --git a/}"
      file="${rest%% b/*}"
      in_hunk=0
      continue
    fi
    if [ "$in_hunk" -eq 0 ]; then
      [[ "$line" == '@@'* ]] && in_hunk=1
      continue
    fi
    case "$line" in
      '@@'*) ;;
      '+'*) printf '%s\t%s\n' "$file" "${line:1}" ;;
    esac
  done
}

# THE SERVER-ONLY RELEASE'S OWN QUESTIONS (gate 2's second half, and what replaces gates 3 and 4 for it).
# Reads VERSION, TARGET_SHA, REPO and the `ok`/`refuse`/`hint`/`step` of the caller; asks the API through `gh`.
#   - the number: X.Y.Z is the latest stable, no higher number (`classify_server_release`);
#   - the target descends from `prod-released` and the diff since it is image pins only;
#   - every commit on the way is a cherry-pick whose SOURCE reached `main`, passed `CI passed` there, and was
#     served by dev (the `dev-deployed` commit contains it) - the per-source form of gates 2, 3 and 4.
server_release_gate() {
  local TAGS BRANCHES SERVER_STATE SRV_PROD ANCESTRY PIN_VERDICT PIN_DIFF TIP MSGS SRC conclusion REQUIRED DEV_SHA st n=0
  REQUIRED="${REQUIRED_CHECK:-CI passed}"
  if TAGS="$(gh api --paginate "repos/$REPO/git/matching-refs/tags/v" --jq '.[].ref | sub("^refs/tags/"; "")' 2>&1)" &&
    BRANCHES="$(gh api --paginate "repos/$REPO/git/matching-refs/heads/server/" --jq '.[].ref | sub("^refs/heads/server/"; "")' 2>&1)"; then
    SERVER_STATE="$(printf '%s\n%s\n' "$TAGS" "$BRANCHES" | sed '/^$/d' | classify_server_release "$VERSION")"
  else
    SERVER_STATE="undecidable the tag or branch list could not be read: $(printf '%s' "${TAGS:-}${BRANCHES:-}" | tail -3 | tr '\n' ' ')"
  fi
  case "$SERVER_STATE" in
    current)
      ok "${VERSION%%-*} is the latest stable (production reports it) and no higher server-only number exists"
      ;;
    'unshipped '*)
      refuse "${SERVER_STATE#unshipped } has no stable: a server-only release patches a stable that is in production"
      ;;
    'behind '*)
      refuse "${SERVER_STATE#behind } is a higher stable than ${VERSION%%-*}: production runs newer code"
      hint 'A server-only release of an older stable would put OLD code back on a database a newer release'
      hint 'migrated forward: refused.'
      ;;
    'stale '*)
      refuse "${SERVER_STATE#stale } is newer than $VERSION and already exists"
      hint 'Take a higher number: a rerun of an older one would move production back.'
      ;;
    *)
      refuse "could not tell whether this number may be used - ${SERVER_STATE#undecidable }"
      hint 'An unreadable answer is not permission.'
      ;;
  esac

  step 'the server-only release is production plus image pins, each picked from a commit that reached main'
  SRV_PROD="$(gh api "repos/$REPO/git/ref/tags/prod-released" --jq '.object.sha' 2>/dev/null)" || SRV_PROD=""
  if ! [[ "$SRV_PROD" =~ ^[0-9a-f]{40}$ ]]; then
    refuse "could not read what production serves (prod-released: '${SRV_PROD:-nothing}')"
    return 0
  fi
  # The base the deploy must act on: handed to the job output, so the deploy refuses a host marker that differs.
  [ -n "${GITHUB_OUTPUT:-}" ] && printf 'prod_sha=%s\n' "$SRV_PROD" >>"$GITHUB_OUTPUT"
  ANCESTRY="$(classify_prod_ancestry "$(gh api "repos/$REPO/compare/$SRV_PROD...$TARGET_SHA" --jq '.status' 2>/dev/null)")"
  case "$ANCESTRY" in
    'forward '*) ok "${TARGET_SHA:0:8} descends from ${SRV_PROD:0:8}, the commit production serves" ;;
    'rollback '*)
      refuse "${TARGET_SHA:0:8} is not ahead of ${SRV_PROD:0:8}, the commit production serves (${ANCESTRY#rollback })"
      hint 'It would put other code on a database a newer release migrated forward: refused.'
      return 0
      ;;
    *) refuse "could not compare with what production serves - ${ANCESTRY#undecidable }"; return 0 ;;
  esac
  # The target is the TIP of `server/v<version>` (a commit nobody pushed later cannot ride a stale dispatch),
  # and production's commit descends from the stable's own tag (production IS that stable, or a server release of it).
  TIP="$(gh api "repos/$REPO/git/ref/heads/server/v$VERSION" --jq '.object.sha' 2>/dev/null)" || TIP=""
  if [ "$TIP" = "$TARGET_SHA" ]; then
    ok "${TARGET_SHA:0:8} is the tip of server/v$VERSION"
  else
    refuse "${TARGET_SHA:0:8} is not the tip of server/v$VERSION (the branch is at '${TIP:0:8}')"
    hint 'Dispatch the release with the branch tip as target; a commit that is not the tip was not built by the scan.'
  fi
  st="$(gh api "repos/$REPO/compare/v${VERSION%%-*}...$SRV_PROD" --jq '.status' 2>/dev/null)" || st=""
  case "$st" in
    identical|ahead) ok "prod-released ${SRV_PROD:0:8} descends from v${VERSION%%-*}" ;;
    *) refuse "prod-released ${SRV_PROD:0:8} does not descend from v${VERSION%%-*} (compare says '${st:-nothing}'): production is not on the stable this release patches" ;;
  esac
  PIN_DIFF="$(gh api -H 'Accept: application/vnd.github.v3.diff' "repos/$REPO/compare/$SRV_PROD...$TARGET_SHA" 2>/dev/null)" || PIN_DIFF=""
  DEV_SHA="$(gh api "repos/$REPO/git/ref/tags/dev-deployed" --jq '.object.sha' 2>/dev/null)" || DEV_SHA=""
  PIN_VERDICT="$(printf '%s\n' "$PIN_DIFF" | classify_pin_only_diff)"
  case "$PIN_VERDICT" in
    'pin-only '*) ok "the diff since production is image pins only (${PIN_VERDICT#pin-only })" ;;
    *)
      refuse "the diff since production is not an image-pin bump: ${PIN_VERDICT:-the diff could not be read}"
      hint 'A server-only release ships a digest bump and nothing larger (owner, 2026-11-19, decision 16): a'
      hint 'larger change - code, a migration, the web bundle - is a STABLE, with its stores and its readings.'
      ;;
  esac

  # THE CONTENT IS CHECKED, NOT ONLY THE `-x` LINE (that line is free text: a pick can name an honest source
  # and carry another digest). Production's compose file is NOT the file dev runs: each added `image:` line
  # must be, byte for byte, in the DEV compose file at `dev-deployed` (`server_dev_file_for`), which is where
  # dev actually ran it - an image dev does not run at all (prod-only, like adminer) or runs at another digest
  # is refused. Main must still name the image in the production file.
  case "$PIN_VERDICT" in
    'pin-only '*)
      local pf pt devfile devtext mainfile dv
      while IFS=$'\t' read -r pf pt; do
        [ -n "$pf" ] || continue
        devfile="$(server_dev_file_for "$pf")"
        devtext="$(gh api -H 'Accept: application/vnd.github.raw' "repos/$REPO/contents/$devfile?ref=${DEV_SHA:-none}" 2>/dev/null)" || devtext=''
        dv="$(printf '%s\n' "$pt" | server_pin_dev_verdict "$devtext")"
        mainfile="$(gh api -H 'Accept: application/vnd.github.raw' "repos/$REPO/contents/$pf?ref=main" 2>/dev/null)" || mainfile=''
        if [ "$dv" = served ] && grep -qF -- "${pt%%@sha256:*}@sha256:" <<<"$mainfile"; then
          ok "the pin '${pt:0:60}' is in $devfile at dev-deployed, and main still names the image"
        else
          refuse "the pin '${pt:0:60}' of $pf is not served by dev ($dv): dev never ran this image at this digest"
          hint 'A cherry-pick line is a claim, not evidence: the digest has to be one dev actually ran, in the file dev runs.'
        fi
      done < <(printf '%s\n' "$PIN_DIFF" | server_added_pins)
      ;;
  esac

  # Per commit: a cherry-pick whose source is on main, green there, and served by dev.
  MSGS="$(gh api --paginate "repos/$REPO/compare/$SRV_PROD...$TARGET_SHA" --jq '.commits[].commit.message | gsub("\n"; " ")' 2>/dev/null)" || MSGS=""
  if [ -z "$MSGS" ]; then
    refuse "could not read the commits between production and ${TARGET_SHA:0:8}"
    return 0
  fi
  while IFS= read -r SRC; do
    n=$((n + 1))
    if [[ "$SRC" == none* ]]; then
      refuse "a commit of the server branch is not a cherry-pick (-x): ${SRC#none }"
      continue
    fi
    st="$(gh api "repos/$REPO/compare/$SRC...main" --jq '.status' 2>/dev/null)" || st=""
    case "$st" in identical|ahead) ;; *) refuse "the source ${SRC:0:8} is not on main (compare says '${st:-nothing}')"; continue ;; esac
    conclusion="$(gh api "repos/$REPO/commits/$SRC/check-runs?per_page=100" --jq ".check_runs[] | select(.name == \"$REQUIRED\") | .conclusion" 2>/dev/null | tail -1)" || conclusion=""
    [ "$conclusion" = success ] || { refuse "$REQUIRED is '${conclusion:-absent}' on the source ${SRC:0:8}"; continue; }
    if [ -z "$DEV_SHA" ]; then refuse 'there is no dev-deployed marker: nothing says dev served the pins'; continue; fi
    st="$(gh api "repos/$REPO/compare/$SRC...$DEV_SHA" --jq '.status' 2>/dev/null)" || st=""
    case "$st" in identical|ahead) ok "the source ${SRC:0:8} is on main, $REQUIRED is green on it, and dev serves it" ;; *) refuse "dev (${DEV_SHA:0:8}) does not contain the source ${SRC:0:8}: dev has not served this pin (compare says '${st:-nothing}')" ;; esac
  done < <(printf '%s\n' "$MSGS" | server_pick_sources)
  [ "$n" -gt 0 ] || refuse 'the server branch carries no commit'
}

# HAS THE DEV ESTATE ALREADY SERVED THE COMMIT THIS RELEASE WOULD PUT IN PRODUCTION?
#
# Reads a `GET /compare/{target}...{dev-deployed}` payload rendered as three lines - `status`,
# `ahead_by`, `behind_by`.
#
# THE BASE IS THE TARGET AND THE HEAD IS DEV, AND THAT CHOICE IS THE WHOLE POINT. A compare is
# written from the base's point of view, so putting the thing being shipped in the base makes
# GitHub's own words read the way a person would say them: dev is `ahead` of what we are shipping,
# or `behind` it. The first draft of this check had them the other way round and every field name
# meant its opposite, which is exactly how a lagging estate gets reported as healthy.
#
# Prints one verdict:
#   covered identical         dev is at precisely this commit - the normal, intended case
#   covered ahead <n>         dev is n commits FURTHER on, so this code has been through it
#   uncovered behind <n>      dev is missing n commits this release carries - REFUSE
#   uncovered diverged <a> <b>  neither contains the other - REFUSE
#   undecidable <why>         no evidence either way, which is not permission
classify_dev_coverage() {
  local status ahead behind

  IFS= read -r status || { printf 'undecidable empty payload\n'; return 0; }
  IFS= read -r ahead  || { printf 'undecidable payload has no ahead_by line\n'; return 0; }
  IFS= read -r behind || { printf 'undecidable payload has no behind_by line\n'; return 0; }
  # `_` and not a named variable: shellcheck runs with no severity floor here and a write-only
  # variable comes back as SC2034. The read's SUCCESS is the whole signal.
  if IFS= read -r _; then
    printf 'undecidable payload has more than three lines\n'
    return 0
  fi

  case "$status" in
    identical|ahead|behind|diverged) ;;
    '') printf 'undecidable status is empty\n'; return 0 ;;
    *)  printf 'undecidable unknown status %s\n' "$status"; return 0 ;;
  esac

  # BOTH counts are validated even where only one is read: a verdict carrying a number nobody
  # checked is exactly the number its reader will trust.
  case "$ahead$behind" in
    *[!0-9]*|'') printf 'undecidable ahead_by/behind_by are not both numeric\n'; return 0 ;;
  esac

  case "$status" in
    identical) printf 'covered identical\n' ;;
    ahead)     printf 'covered ahead %s\n' "$ahead" ;;
    behind)    printf 'uncovered behind %s\n' "$behind" ;;
    diverged)  printf 'uncovered diverged %s %s\n' "$ahead" "$behind" ;;
  esac
}

# IS THE RELEASED COMMIT ON `main`? Gate 2, read from a `GET /compare/{target}...main` status
# (base = the released commit, head = main, so `identical` and `ahead` both mean main contains it).
#
# CONTAINMENT, AND NOTHING ABOUT WHERE `main` POINTS NOW (2026-10-30). Until then a pre-release's
# bump pushed to `main`, so this gate also asked whether `main` still POINTED at the commit, and a
# pull request merged in the minutes after the cut killed the release: `v1.5.1-alpha.3` refused
# here, `v1.5.1-alpha.5` rejected at the push one minute after a green preflight. The bump of EVERY
# release goes to `release/vX.Y.Z` now (docs/wiki/cicd.md, "A pre-release is pinned on its release
# branch"), nothing in a release's critical path pushes to `main`, and `main` moving on is the
# ordinary case. What the gate keeps is its intent: the commit reached the trunk through a pull
# request. `main` is never force-pushed (ruleset), so what it contains now it contained at the cut.
#
# args:   <compare status>
# stdout: `on-main <status>` | `off-main <status>` | `undecidable <why>`
classify_on_main() {
  local status="${1-}"
  case "$status" in
    identical|ahead) printf 'on-main %s\n' "$status" ;;
    behind|diverged) printf 'off-main %s\n' "$status" ;;
    '')              printf 'undecidable status is empty\n' ;;
    *)               printf 'undecidable unknown status %s\n' "$status" ;;
  esac
}

# WHICH PRE-RELEASE DOES A STABLE SHIP? The latest one of ITS OWN version (user, 2026-10-02: *"une
# release n'opere que sur le tag de la derniere pre-release, comme ca on peut commit sur main sans
# empecher la release"*). A stable used to be refused the moment `main` moved past its commit, so
# every merge during the minutes of a release cost a new tag; now the stable is built from the commit
# the pre-release was cut at, whatever `main` has become since.
#
# args:  <stable version, no v>   stdin: tag names, one per line
# stdout: the highest `v<version>-<label>` tag (version order, so alpha.10 follows alpha.9), or
#         nothing when no pre-release of that version exists - which the caller refuses.
latest_prerelease_tag() {
  local want="${1#v}"
  local -a tags=()
  local tag
  while IFS= read -r tag; do
    # A `-server.N` tag is a server-only release OF this version, never one of its pre-releases.
    [[ "$tag" =~ ^v${want//./\.}-server\.[0-9]+$ ]] && continue
    [[ "$tag" =~ ^v${want//./\.}-[0-9A-Za-z.]+$ ]] && tags+=("$tag")
  done
  [ "${#tags[@]}" -eq 0 ] && return 0
  printf '%s\n' "${tags[@]}" | sort -V | tail -1
}

# DOES THE STABLE BUILD EXACTLY ITS LATEST PRE-RELEASE'S COMMIT? Gate 4's first question, stables
# only (owner, 2026-11-14: *"La stable devrait toujours etre build depuis la derniere alpha,
# independamment de main."*).
#
# `release.yml`'s resolve step DERIVES the commit (`latest_prerelease_tag`, then the tag's commit),
# and until 2026-11-14 nothing ASSERTED the result: gate 2 asks only that `main` contains the commit
# and gate 4 only that dev is at or past it, so `main`'s head - which the stable's own tag names when
# it is typed against `main` - would have passed both. The preflight re-derives the pair from the API
# itself and hands it here; anything but equality refuses, so the stable's commit is decided by its
# alpha and by nothing `main` holds.
#
# args:   <target sha> <latest pre-release tag of this version, or empty> <that tag's commit sha>
# stdout: `exact <tag>`                     the stable builds precisely that pre-release's commit
#         `mismatch <tag> <its sha>`        it would build something else - REFUSE
#         `undecidable <why>`               no evidence either way, which is not permission
classify_stable_source() {
  local target="${1-}" tag="${2-}" tag_sha="${3-}"
  if [ -z "$tag" ]; then
    printf 'undecidable no pre-release of this version exists\n'
    return 0
  fi
  if ! [[ "$target" =~ ^[0-9a-f]{40}$ ]]; then
    printf 'undecidable the target %s is not a full commit sha\n' "${target:-(empty)}"
    return 0
  fi
  if ! [[ "$tag_sha" =~ ^[0-9a-f]{40}$ ]]; then
    printf 'undecidable the commit of %s could not be read (%s)\n' "$tag" "${tag_sha:-nothing}"
    return 0
  fi
  if [ "$target" = "$tag_sha" ]; then
    printf 'exact %s\n' "$tag"
  else
    printf 'mismatch %s %s\n' "$tag" "$tag_sha"
  fi
}

# IS THIS PRE-RELEASE STILL THE NEWEST RELEASE? Gate 2's second question, pre-releases only
# (2026-10-30).
#
# Until 2026-10-30 gate 2 also asked whether `main` still POINTED at the commit, and that refused a
# stale pre-release by accident: anything older than the newest release was behind `main`. With the
# bump off `main` that half went, so a `gh run rerun` of a refused `alpha.5` after `alpha.6` shipped
# would pass every gate, force `release/vX.Y.Z` back to its own bump, redeploy older code to dev,
# move `dev-deployed` back, and upload store build ..05 after ..06 - which App Store Connect refuses
# (CFBundleVersion must rise) and Play refuses as a rollout that blocks upgrades. It is asked on
# purpose now, from the tags, before anything moves.
#
# THE ORDER IS THE STORE BAND, read from `bump-app-version.sh --code`/`--codes` - the one implementation of it,
# never restated here. A tag the band cannot parse never reached a store, so it orders nothing.
#
# args:   <version being released>  <path to bump-app-version.sh>
# stdin:  every `v*` tag name, one per line
# stdout: `current`                  no tag carries a higher store build number
#         `stale <tag>`              a later pre-release of THIS version exists - the common case
#         `superseded <tag>`         a release of another version (or this version's stable) is higher
#         `undecidable <why>`        no evidence either way, which is not permission
classify_prerelease_currency() {
  local want="${1#v}" bump="${2-}"
  local own tag code best_code=0 best_tag='' latest latest_code
  local -a tags=()

  if [ -z "$want" ] || [ -z "$bump" ]; then
    printf 'undecidable no version or no bump script was passed\n'
    return 0
  fi
  own="$(bash "$bump" --code "$want" 2>/dev/null)" || {
    printf 'undecidable %s has no store band\n' "$want"
    return 0
  }
  while IFS= read -r tag; do
    tag="${tag%$'\r'}"
    [ -n "$tag" ] && tags+=("$tag")
  done
  # The release's own tag is in this list whenever it was published, so an empty list, or one
  # without it, is an unreadable or partial answer - never a repository with nothing newer in it.
  if [ "${#tags[@]}" -eq 0 ]; then
    printf 'undecidable no tag was listed\n'
    return 0
  fi
  for tag in "${tags[@]}"; do
    [ "$tag" = "v$want" ] && break
  done
  if [ "$tag" != "v$want" ]; then
    printf 'undecidable v%s itself is not in the tag list, so the list is incomplete\n' "$want"
    return 0
  fi

  # ONE process for every tag (`--codes`), never one per tag.
  latest="$(printf '%s\n' "${tags[@]}" | latest_prerelease_tag "${want%%-*}")"
  latest_code=0
  while IFS=' ' read -r code tag; do
    if [ "$code" -gt "$best_code" ]; then best_code="$code"; best_tag="$tag"; fi
    [ "$tag" = "$latest" ] && latest_code="$code"
  done < <(printf '%s\n' "${tags[@]}" | bash "$bump" --codes)

  if [ "$latest_code" -gt "$own" ]; then
    printf 'stale %s\n' "$latest"
  elif [ "$best_code" -gt "$own" ]; then
    printf 'superseded %s\n' "$best_tag"
  else
    printf 'current\n'
  fi
}

# Gate 6: does this release add a migration the owner must approve, without the approval?
#
# THE DEPLOY REFUSES SUCH A FILE ANYWAY (`apply_migrations`), but only after the bump has pushed, the
# images are built and a store has taken the build - a refusal that lands at the end of a release.
# The same question asked of the TREE, before anything moves, costs a second. It is pure repository:
# the files `git diff` names between the commit production serves (`prod-released`, the caller's
# $1) and the released commit, ADDED, COPIED or RENAMED under `apps/*/src/migrations/` - the paths
# production's ledger has no row for, which are exactly the files the deploy will judge and apply.
# A file only MODIFIED since then is already in that ledger: the deploy never re-applies it (the
# changed checksum only warns), so judging it here would refuse a release for a file nothing runs
# (final review of #2873 - the first version asked AMR). Each file is judged by
# `migration_gate_verdict` (infrastructure/lib/migration-hold.sh, the deploy's own judge) against the
# approvals file of the working tree, which IS the released commit. The caller sources that library.
#
# Prints one line per examined file - `plain <file>`, `approved <file>`, `refused <file> <sha256>
# <reason>` - and returns 0 when nothing is refused, 1 when something is, 2 when it cannot decide
# (`undecidable <why>` is printed): a comparison or a file it cannot read is never permission.
held_migrations_since() {
  local base="$1" target="$2" files file verdict kind rest refused=0
  if ! declare -F migration_gate_verdict >/dev/null; then
    printf 'undecidable the hold library (infrastructure/lib/migration-hold.sh) is not loaded\n'
    return 2
  fi
  if ! files="$(git diff --name-only --diff-filter=ACR "$base" "$target" -- 'apps/*/src/migrations/*.sql')"; then
    printf 'undecidable git could not compare %s with %s\n' "$base" "$target"
    return 2
  fi
  while IFS= read -r file; do
    [ -z "$file" ] && continue
    if ! verdict="$(migration_gate_verdict "$file")"; then
      printf 'undecidable %s could not be judged\n' "$file"
      return 2
    fi
    kind="${verdict%%|*}"
    rest="${verdict#*|}"
    case "$kind" in
      plain) printf 'plain %s\n' "$file" ;;
      approved) printf 'approved %s\n' "$file" ;;
      *)
        refused=1
        printf 'refused %s %s %s\n' "$file" "${rest%%|*}" "${verdict##*|}"
        ;;
    esac
  done <<<"$files"
  return "$refused"
}

# Gate 7, stables only: what `audit-dependencies.sh` answered for ONE tree's production closure
# (owner, 2026-11-17: a stable is refused while an advisory touches what it ships). The script's
# own three exits, read with an outage TOLERATED so that "the registry never answered" stays
# distinguishable from "it named an advisory" - and BOTH refuse a stable, since an unaudited
# closure is no evidence. Anything else is undecidable, and refuses too.
#
#   classify_shipped_audit <exit status>  ->  clean | advisory | unanswered | undecidable <status>
classify_shipped_audit() {
  case "$1" in
    0) printf 'clean\n' ;;
    1) printf 'advisory\n' ;;
    2) printf 'unanswered\n' ;;
    *) printf 'undecidable %s\n' "${1:-nothing}" ;;
  esac
}

# Gate 7's loop: every tree of `lib/audit-trees.sh`, its PRODUCTION closure, through
# `audit-dependencies.sh`. Needs the caller's printers (`ok`, `refuse`, `hint`) and the table
# (`AUDIT_TREES`, `audit_flags`) loaded. `AUDIT_SCRIPT` replaces the audit (the self-test's fake).
#
# EVERY REFUSAL CARRIES ITS EVIDENCE: the audit's whole output, indented, for every verdict but
# `clean` - an advisory's package and path, or the line an unrecognised failure printed.
#
# AN OUTAGE IS ASKED ONCE PER TREE AFTER THE FIRST. Three attempts of up to five minutes each are
# worth spending on the first tree; once the registry has been silent for one, the rest are asked
# with `AUDIT_ATTEMPTS=1`, so an outage costs one tree's budget plus one attempt per other tree
# instead of eighty minutes. Its remedy is a rerun of this same run, which re-reads the same tag.
shipped_closure_gate() {
  local here audit tree flags out rc once=''
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  audit="${AUDIT_SCRIPT:-$here/../audit-dependencies.sh}"
  for tree in "${AUDIT_TREES[@]}"; do
    flags="$(audit_flags "$tree" production)" || { refuse "$tree has no audit setup in lib/audit-trees.sh"; continue; }
    rc=0
    # shellcheck disable=SC2086  # `$flags` is a word-split list by construction
    out="$(env REGISTRY_OUTAGE_IS_FAILURE=false ${once:+AUDIT_ATTEMPTS=1} bash "$audit" "$tree" $flags 2>&1)" || rc=$?
    case "$(classify_shipped_audit "$rc")" in
      clean)
        ok "$tree: no advisory in its production closure"
        continue
        ;;
      advisory)
        refuse "$tree: an advisory touches what this stable ships (audit output below)"
        hint 'Fix it (or measure it unreachable and add an ignore with its asserted premise, lib/audit-trees.sh),'
        hint 'then cut a NEW pre-release and its stable: a rerun re-reads this same commit.'
        ;;
      unanswered)
        refuse "$tree: the npm advisory endpoint never answered, so what this stable ships is unaudited"
        hint "Remedy: gh run rerun ${GITHUB_RUN_ID:-<this run>} once npm answers - it re-reads the same tag."
        [ -z "$once" ] && hint 'The trees after this one are asked once each: the registry is already known to be silent.'
        once=1
        ;;
      *)
        refuse "$tree: the audit exited $rc, which is no verdict (audit output below)"
        ;;
    esac
    while IFS= read -r line; do hint "  | $line"; done <<<"$out"
  done
}

# Gate 8, stables only: production MiConnect would take this release's authentik pin (review of
# #3486, 2026-11-19). A stable's MiConnect step runs in `serve-prod`, AFTER both stores took the
# version (`serve-prod` needs `android` and `ios`), so a refusal there leaves the stable HALF-SHIPPED.
# The verdict is already KNOWN before the bump: the daily `miconnect-preflight` job of `scheduled.yml`
# runs the deploy's read-only half (`deploy-stack.sh preflight`) against production every morning. It
# is carried here rather than learned again at the end of the release.
#
#   classify_miconnect_preflight <job conclusion> <pin the run judged> <pin this stable ships>
#     passed                    that run's verdict, success, on this very pin
#     failed <conclusion>       the run judged this pin, and refused (or did not finish)
#     stale <judged pin>        the run judged ANOTHER pin, so it says nothing about this one
#     absent                    no completed run found
#     undecidable <why>         a pin could not be read
# A PIN, NOT A DATE: the run is relevant when it judged the image this stable ships, whatever its age;
# production's running state can change by hand in between, and the stable's own step still asks then.
classify_miconnect_preflight() {
  local conclusion="$1" judged="$2" shipped="$3"
  if [ -z "$conclusion" ]; then printf 'absent\n'; return 0; fi
  if [ -z "$judged" ] || [ -z "$shipped" ]; then
    printf 'undecidable a pin could not be read (judged %s, shipped %s)\n' "${judged:-?}" "${shipped:-?}"
    return 0
  fi
  if [ "$judged" != "$shipped" ]; then printf 'stale %s\n' "$judged"; return 0; fi
  case "$conclusion" in
    success) printf 'passed\n' ;;
    *) printf 'failed %s\n' "$conclusion" ;;
  esac
}

# The job's name, as GitHub names its check run - read by gate 8, written by `scheduled.yml`.
MICONNECT_PREFLIGHT_CHECK="${MICONNECT_PREFLIGHT_CHECK:-MiConnect production preflight}"

# The workflow file whose job gate 8 believes - a check run of the same name from anywhere else is
# not its verdict.
MICONNECT_PREFLIGHT_WORKFLOW="${MICONNECT_PREFLIGHT_WORKFLOW:-.github/workflows/scheduled.yml}"

# miconnect_preflight_candidates <sha> - one line `<completed_at>\t<check run id>\t<conclusion>\t<url>`
# per check run of that job on that commit that RAN TO A VERDICT. Every run of `scheduled.yml` posts
# the job, and all but the 07:30 one and a dispatch post it `skipped` (measured on main 2026-11-19:
# started_at == completed_at, no runner, no step), so a skipped run is no verdict and never read.
# `filter=all`, not `latest`: `latest` keeps one run per name, and that one is the newest SKIPPED.
# Only `github-actions` writes it: another app may post a check run of any name.
# EVERY PAGE (fourth review, 2026-11-19): a commit that stays main's head collects one run of the
# job per scheduled run, so past 100 the newest verdict sits on a later page. `--paginate` applies
# the --jq to each page, so the selection is per page and the pick (the caller's sort) is across all
# of them. Each page also prints `page\t<total_count>\t<runs on it>`, and a listing whose pages add up
# to less than its own total is refused as incomplete rather than decided on what was read.
miconnect_preflight_candidates() {
  local out total=0 seen=0 got=0 kind a b
  out="$(gh api --paginate -X GET "repos/$REPO/commits/$1/check-runs" -f check_name="$MICONNECT_PREFLIGHT_CHECK" -f filter=all -f per_page=100 \
    --jq "\"page\t\(.total_count)\t\(.check_runs | length)\", (.check_runs[] | select(.name == \"$MICONNECT_PREFLIGHT_CHECK\" and .app.slug == \"github-actions\" and .status == \"completed\" and .conclusion != \"skipped\") | [.completed_at, .id, .conclusion, .html_url] | @tsv)")" || return 1
  out="${out//$'\r'/}" # a jq built for Windows ends its lines in CRLF; the counts below are arithmetic
  while IFS=$'\t' read -r kind a b _; do
    if [ "$kind" = page ]; then
      total="$a" seen=$((seen + b)) got=$((got + 1))
    fi
  done <<<"$out"
  if [ "$got" -eq 0 ] || [ "$seen" -lt "$total" ]; then
    printf 'incomplete\t%s of %s check runs read\n' "$seen" "$total"
    return 2
  fi
  grep -v '^page'$'\t' <<<"$out" || true
}

# Gate 8's reading. Prints ONE line:
#   run\t<conclusion>\t<url>\t<sha>   the newest verdict of the job
#   absent                            no run of it reached a verdict
#   error\t<what>                     an API call failed, and failing is not "no run"
# THE NEWEST BY completed_at ACROSS the stable's own commit (a run dispatched on the alpha's tag
# lands there) AND main's last 50 commits (the morning run lands on main's head of that moment),
# taken together: a commit's ancestry says nothing about what production can take, the pin the run
# judged does, and the gate compares that pin. So an old success on the stable's commit loses to a
# newer failure on main.
# THE JOB, NOT THE NAME (S3 of the third review, 2026-11-19): the check-run listing is per commit,
# which is how a verdict is tied to the pin it judged; the alternative, the workflow's run list, is
# paged by time and 96 runs a day of the 15-minute slot crowd the morning one out of a page. So the
# listing finds the candidates, and the winner is then resolved as a JOB: a check run of GitHub
# Actions has its job's id (measured), the job names its run, and the run names its workflow file,
# which must be `scheduled.yml`. A run cancelled before a runner took it (no `runner_name`) never
# judged anything and is passed over as absent; one cancelled while running is a refusal.
# A pure reader: the API is the `gh` on PATH (the self-test's fake runs these --jq through jq).
miconnect_preflight_reading() {
  local target="$1" shas sha lines="" more _completed id conclusion url job runner run_id job_name path
  if ! shas="$(gh api "repos/$REPO/commits?sha=main&per_page=50" --jq '.[].sha' 2>/dev/null)"; then
    printf 'error\tGET repos/%s/commits?sha=main failed\n' "$REPO"
    return 0
  fi
  for sha in $(printf '%s\n%s\n' "$target" "$shas" | awk 'NF && !seen[$0]++'); do
    more="$(miconnect_preflight_candidates "$sha" 2>/dev/null)"
    case $? in
      0) ;;
      2)
        printf 'error\tGET repos/%s/commits/%s/check-runs was incomplete: %s\n' "$REPO" "$sha" "${more#incomplete$'\t'}"
        return 0
        ;;
      *)
        printf 'error\tGET repos/%s/commits/%s/check-runs failed\n' "$REPO" "$sha"
        return 0
        ;;
    esac
    if [ -n "$more" ]; then lines+="$(awk -v s="$sha" 'NF { print $0 "\t" s }' <<<"$more")"$'\n'; fi
  done
  while IFS=$'\t' read -r _completed id conclusion url sha; do
    [ -n "$id" ] || continue
    # One field per line, never a tab-separated row: a tab is IFS whitespace, so an empty runner
    # between two tabs would collapse and hand its place to the next field.
    if ! job="$(gh api "repos/$REPO/actions/jobs/$id" --jq '.run_id, (.runner_name // ""), .name' 2>/dev/null)"; then
      printf 'error\tGET repos/%s/actions/jobs/%s failed\n' "$REPO" "$id"
      return 0
    fi
    job="${job//$'\r'/}"
    { read -r run_id; read -r runner; read -r job_name; } <<<"$job"
    if ! path="$(gh api "repos/$REPO/actions/runs/$run_id" --jq '.path' 2>/dev/null)"; then
      printf 'error\tGET repos/%s/actions/runs/%s failed\n' "$REPO" "$run_id"
      return 0
    fi
    if [ "$path" != "$MICONNECT_PREFLIGHT_WORKFLOW" ]; then
      printf "error\tthe newest '%s' check run (%s) is the job '%s' (id %s) of %s, not of %s - rename that job, two jobs must not share this name\n" \
        "$MICONNECT_PREFLIGHT_CHECK" "$url" "${job_name:-?}" "$id" "${path:-an unknown workflow}" "$MICONNECT_PREFLIGHT_WORKFLOW"
      return 0
    fi
    if [ "$conclusion" = cancelled ] && [ -z "$runner" ]; then continue; fi
    printf 'run\t%s\t%s\t%s\n' "$conclusion" "$url" "$sha"
    return 0
  done < <(sort -r <<<"$lines")
  printf 'absent\n'
}

# Gate 8's loop. Needs the caller's printers (`ok`, `refuse`, `hint`), `REPO`, `TARGET_SHA`, and the
# released tree checked out (its compose.yml is the pin this stable ships).
miconnect_preflight_gate() {
  local here reading kind conclusion url sha shipped judged tmp verdict
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  # shellcheck source-path=SCRIPTDIR source=../../../infrastructure/authentik/release-lib.sh
  source "$here/../../../infrastructure/authentik/release-lib.sh"
  shipped="$(ak_pin_image infrastructure/authentik/compose.yml 2>/dev/null)" || shipped=''
  reading="$(miconnect_preflight_reading "$TARGET_SHA")"
  IFS=$'\t' read -r kind conclusion url sha <<<"$reading"
  judged=''
  case "$kind" in
    run)
      tmp="$(mktemp)"
      if gh api "repos/$REPO/contents/infrastructure/authentik/compose.yml?ref=$sha" -H 'Accept: application/vnd.github.raw' >"$tmp" 2>/dev/null; then
        judged="$(ak_pin_image "$tmp" 2>/dev/null)" || judged=''
        verdict="$(classify_miconnect_preflight "$conclusion" "$judged" "$shipped")"
      else
        verdict="undecidable GET repos/$REPO/contents/infrastructure/authentik/compose.yml?ref=$sha failed"
      fi
      rm -f "$tmp"
      ;;
    absent) verdict=absent conclusion='' url='' ;;
    # An API failure is classified HERE, where it is known, never read later as "no run".
    error) verdict="undecidable $conclusion" url='' ;;
    *) verdict="undecidable the reading came back unparsed" url='' ;;
  esac
  case "$verdict" in
    passed)
      ok "production MiConnect would take $shipped: the preflight passed in $url"
      return 0
      ;;
    failed*)
      refuse "production MiConnect's preflight on $shipped concluded '${verdict#failed }' in $url"
      hint 'Its MiConnect step runs AFTER both stores took the version, so refusing there would ship half a'
      hint 'stable. Read that run: it names what blocks the upgrade and the exact hand command.'
      ;;
    stale*)
      refuse "the newest MiConnect preflight ($url) judged ${verdict#stale }, not the $shipped this stable ships"
      ;;
    absent)
      refuse "no '$MICONNECT_PREFLIGHT_CHECK' run reached a verdict on ${TARGET_SHA:0:8} nor on main's last 50 commits (skipped runs and runs cancelled before they started are not verdicts)"
      ;;
    *)
      refuse "could not decide - ${verdict#undecidable }${url:+ (run: $url)}"
      ;;
  esac
  # The tag gate 7 already resolved, named literally: a placeholder here is a command nobody can paste.
  if [ -n "${ALPHA_TAG:-}" ]; then
    hint "Ask it now for this commit: gh workflow run scheduled.yml --ref $ALPHA_TAG -f job=miconnect-preflight"
  else
    hint "Ask it on this version's latest pre-release once one exists (gate 7 found none): gh workflow run scheduled.yml --ref <that tag> -f job=miconnect-preflight"
  fi
  hint "then re-run this release's preflight once it is green: gh run rerun ${GITHUB_RUN_ID:-<this run>}"
}

# Gate 9's loop (owner, 2026-12-11: a stable must not ship while a reading is owed). The backlog's
# readings are entries titled `Reading owed - ...` that target a version; a stable ships the latest
# alpha of its version, so one still open against it would ship unread. `plan.mjs --owed` reads the
# TREE this script runs in (the alpha's, since gate 4 asserted the stable builds exactly that
# commit), prints one `FAIL <version> still owes a reading: <file>` line per entry and exits 1.
# `PLAN_SCRIPT` exists so the self-test can point it at a scratch tree. Needs the caller's printers
# (`ok`, `refuse`, `hint`) and `VERSION`; any exit other than 0 and 1 (bun missing, a crash) is a
# refusal too, because an unanswered question is not permission.
owed_readings_gate() {
  local script out rc line named=0
  script="${PLAN_SCRIPT:-tools/backlog-plan/plan.mjs}"
  out="$(bun "$script" --owed "$VERSION" 2>&1)"
  rc=$?
  case "$rc" in
    0)
      ok "$(tail -1 <<<"$out")"
      ;;
    1)
      while IFS= read -r line; do
        case "$line" in
          FAIL*) refuse "${line#FAIL }"; named=$((named + 1)) ;;
        esac
      done <<<"$out"
      # bun ALSO exits 1 for a script it cannot load, and that says nothing about readings: an exit 1
      # that named no entry is an unanswered question, refused as such.
      if [ "$named" -eq 0 ]; then
        refuse "could not decide - plan.mjs --owed exited 1 and named no entry: $(tr '\n' ' ' <<<"$out" | cut -c1-300)"
        return 0
      fi
      hint 'A stable ships its latest pre-release as it stands, so a reading still owed against this'
      hint 'version would ship unread. Take it (the checklist is docs/wiki/plan.md, "Readings owed"),'
      hint 'then delete the entry or re-target it to a later version in a pull request, and cut a NEW'
      hint 'pre-release: the stable is built from the alpha tree, so a fix on main reaches it only that way.'
      ;;
    *)
      refuse "could not decide - plan.mjs --owed exited $rc: $(tr '\n' ' ' <<<"$out" | cut -c1-300)"
      ;;
  esac
}
