# Authentik: how a release deploys MiConnect's version

Purpose: how the authentik image of the MiConnect stacks is upgraded by the release, checked every
morning, and rolled back. It is not the configuration (that is
[blueprints](authentik-blueprints.md)) and not the compose file, which is still deployed by hand (it takes `MICONNECT_PROJECT` and `AUTHENTIK_URL_DOMAIN` as defaulted parameters, so one file can serve both stacks; `authentik-compose-params.test.sh`).

## Where it lives

| Thing | Path |
| --- | --- |
| The pin: a LITERAL `image: ghcr.io/goauthentik/server:<version>@sha256:<digest>` on `server` and `worker` | `infrastructure/authentik/compose.yml` (a differing pair or an interpolated tag is refused; Dependabot reads it; `test-miconnect-blueprints` boots it) |
| The deploy | `infrastructure/authentik/deploy-stack.sh`, decisions in `release-lib.sh` |
| Its proof | `.github/scripts/tests/authentik-release.test.sh` (pure functions plus the script against a fake `docker` and `curl`) |
| The daily report | job `drift` of `scheduled.yml`; `infrastructure/deploy/image-drift-report.sh`, `image-drift-known.txt` |
| Gate 8's verdict | job `miconnect-preflight` of `scheduled.yml` (check run `MiConnect production preflight`) |

Two stacks on the shared host, one per release kind:

| Release | Stack | Step |
| --- | --- | --- |
| pre-release (`serve-dev.yml`) | `miconnect-test` (own instance, database and loopback port) | "Put the test MiConnect on the pinned authentik version", FIRST, before the dev estate and the blueprints' dry run |
| stable (`serve-prod.yml`) | `miconnect` (production) | "Put MiConnect on the pinned authentik version" (`--newer keep`), FIRST; then, after the estate, "Apply MiConnect's blueprints" and the after-check |

The stack's compose file and `.env` (but for the tag, base URL and cache lines) are NOT deployed by the
release: a change reaches the host only when someone copies the file and runs `docker compose up -d`.
The test stack's copy differs from the repository's more than by a tag, so it is not copied.

## What one run does

Every decision is a pure function of `release-lib.sh`. Compose always runs in a scrubbed environment
(`env -i`, keeping `PATH`, `HOME` and docker's own variables, plus the tag) because compose lets the
caller's environment override `.env`.

1. **Decide from durable state** (`ak_decide`): the images the containers RUN and the `AUTHENTIK_TAG`
   line of `.env`. Both on the pin and the line agreeing: nothing restarts. Line stale: the line is
   written after a backup. Anything older: an upgrade. Both on one version newer than the pin:
   `keep-newer` on production (`--newer keep`), refused on the test stack (`--newer refuse`, default).
   A stack not running, a tag that is not a version, or two containers split around the pin is
   refused. The no-restart outcomes still run the after-checks.
   **The digest travels in `AUTHENTIK_TAG`** (`ak_tag_of`): the host's compose appends the line to the
   repository after a `:`, so `<version>@sha256:<digest>` renders the pinned reference and neither that
   file nor `deploy-stack.sh` had to change. Versions are ordered with the digest left out
   (`ak_is_version`, `ak_version_gt`, `ak_rehearsal_verdict`); the same version under another digest,
   or by tag alone, is an UPGRADE (dump, recreate, checks), because what runs differs from the pin.
   So a digest-only bump recreates `server` and `worker` at the next release (dump first, about a minute of
   sign-in down). The weekly scan keys its issues by the exact image name: one opened under a version-only
   name never closes by itself once the pin carries a digest (none was open at the switch).
2. **Everything that can fail without touching the stack** (this is `deploy-stack.sh preflight`, read
   only): `docker compose config --images` with the new tag names the pin; **a dry run asked with the
   tag each container already runs must leave both `Running`**, else the host's compose file or `.env`
   differ from what runs and the real `up` would apply that too (refused, with the exact hand command).
   One difference is carried: an environment staged in `.env` under a name declared in
   `.env.example` (the one list of stack variables), not marked `# never-carried:` there, whose value the sibling container already runs,
   and only after compose's dry run, given an override reproducing the running environment, says
   `Running`. A rotation (`AUTHENTIK_SECRET_KEY`, `PG_PASS`, a client secret) is never carried, and neither are the `# never-carried:` names (`AUTHENTIK_COOKIE_SAMESITE`, `AUTHENTIK_SECURE`, `AUTHENTIK_VERSION`), because a security setting changes by a decision, not by a carry (`release-lib.sh`).
   Then the root disk ceiling (85 %, estimated from the image it replaces plus the dump), the
   ANONYMOUS pull (a private empty `DOCKER_CONFIG`, since an expired `ghcr.io` login makes the daemon
   refuse), and the database state read as two numbers: `django_migrations` row count and the newest
   `authentik_version_history` id.
3. **A dump** (`pg_dump -Fc`), after checking twice the database's size is free, read back by
   `pg_restore --list` and `pg_restore -f /dev/null`, into `~/authentik-release-dumps/<project>/` of the
   runner account (0600 in a 0700 tree). Tool messages go to a 0600 log beside it, never the job log.
4. **The `.env` is backed up** byte for byte, then rewritten IN PLACE (never by rename: the runner has
   no write access to the directory, and inode, owner and mode must stay), read back with `cmp`.
   `write_env` status 1 always means the file is byte for byte as before; 2 that neither read back.
5. **The change**: `docker compose up -d --no-deps server worker`. The stack directory is read from
   the containers' compose labels, so no host path is in the repository.
   **Every other service of the stack follows** (owner, 2026-12-28; the `gate`'s nginx ran 1.31.9 for weeks
   while the tree pinned 1.31.11, because the decision above reads server and worker alone):
   `plan_other_services` compares, read-only and in `preflight` too, each service's running image
   reference with the repository's pin (the `--compose` file's line; for a service it does not name, what
   `compose config --format json` resolves on the host), sorted by name; a service with no running
   container is skipped, a release never creates one. **The host's compose file is a hand copy**, so a pin
   moved in the repository is also written on the service's `image:` line there (`persist_pin`: only that
   line, after the service converged, never for a database), or a hand `docker compose up -d` would put
   the old image back. The `.env` cannot carry it: server and worker take that whole file as their
   environment. A file the runner cannot write is a `::warning::` naming the line. A kept-newer run (an
   older release) recreates and writes nothing. A differing DATABASE (service or image
   named postgres, mariadb, mysql) is NEVER recreated and NEVER refuses the run (owner review,
   2026-12-28: a refusal would hold an authentik security upgrade behind a manual database recreate): it is
   a `::warning::` naming the running and the repository's pinned image and the hand command (on another
   major version: a data migration, [authentik](authentik.md#database-and-backup)), and the run goes on.
   The daily drift report's image compare names that drift every morning, which is the standing report.
   Any other differing service is recreated alone after server and worker are healthy, on every outcome
   that keeps the stack (no-op, record, keep-newer, upgrade): anonymous pull, `up -d --no-deps --pull never
   <service>`, then image, health and the front door are checked. A failure exits 1 naming the service and
   the hand command; the version upgrade stays, and the retention (step 8) still runs first.
   **Failure mode: the old container may be down.** Compose stops the old container before it creates the
   new one, so a failed `up` can leave the service (the gate: every sign-in) DOWN. The run then tries once
   `docker start` on the old container (it answers on the OLD image, said in the log); if that fails too,
   it names the hand command `docker compose up -d --no-deps <service>` in the stack's directory.
   A tag moved under the same reference is out of scope; a digest pin compares by its full reference.
6. **The checks**: Docker's health verdict (a restart DURING this run counts as failure, against a
   per-run baseline of `RestartCount`; `unhealthy` is not final while the migration count still rises),
   then both on the pin, `/-/health/live/`, `/-/health/ready/` and the discovery document of the
   `canari` application, each asked up to five times. A COUNT decides, never a clock; the 15-minute
   deadline is only a floor and reaching it fails.
7. **On failure, an automatic rollback** that never dies on its own: `server` and `worker` stopped;
   state read again (`ak_rollback_plan`): unchanged is `retag`, moved is `restore`, **unreadable is
   `unknown` and nothing is restored on a guess** (a restore drops the database); `.env` put back;
   dump restored when `restore`; `up`; the same checks on the old version. Exit 1 means rolled back,
   exit 2 means the rollback failed, could not decide or the run was interrupted mid-change.
8. **Retention**: per stack and kind (`.dump`, `.env`, logs) the three newest copies AND none older
   than 30 days, by the stamp in the name (never mtime), from an allowlist of the script's own names.
   They hold every account, so they live no longer than their purpose (principle 2, and the
   [register](../compliance/register-of-processing.md)). The deploy prunes on every outcome that keeps
   the stack; `drift` prunes daily.

Interruption: before step 4 an INT or TERM exits 1 with nothing changed; from step 4 it exits 2 saying
what `.env` names and what runs. INT and TERM are ignored while `.env` is written and a dump restored.

**When the rollback fails** (exit 2), by hand in the stack directory: put back the `.env` backup the
message names; ONLY if the database moved (the `count:id` no longer matches) stop `server` and
`worker`, drop and recreate the database, `pg_restore` the dump; then
`docker compose up -d --no-deps server worker`. Copy the dump and the `.env` backup out of the dump
directory FIRST: every run prunes it.

## Rules in force

- **The version step runs first in both release jobs**, because run after the estate a failed upgrade
  would leave a release half shipped (new application on production, stores already on the version).
- **A newer version than the pin is kept on production, never taken back** (`--newer keep`), because the
  estate's documented rollback is re-running an older release's deploy, and a rerun of a stable whose
  estate step failed must not be blocked. The stable then SKIPS "Apply MiConnect's blueprints" (older
  blueprints would be written over a newer authentik). A real downgrade is a database restore by hand
  from the pre-upgrade dump; authentik's migrations do not run backwards.
- **A retag is NOT a rollback once a new major has started**: the new version adds its row to
  `authentik_version_history`, and the old image's `ensure_allowed_version` refuses a database of a
  newer family ("Major version skips are not allowed"). The way back is the dump restored: automatic
  during the release, by hand afterwards and it LOSES every write since the upgrade (copy the dump
  aside first; the nightly `authentik_db.sql.gz` of [backup](backup.md) is the second copy). So a
  defect found after an upgrade is fixed forward unless sign-in is broken for everybody.
- **The rollback state is two numbers**, because authentik's system migrations and
  `version_history_update.py` write the version row before Django's migrations: a count alone calls
  "database already says it is the new version, migrations flat" a `retag`.
- **A restore is gated on a failed check AND a state that provably moved**, because it drops the
  database. A single missed probe is not that proof, hence five asks.
- **The pre-release rehearses PRODUCTION's upgrade, or says it does not** (`deploy-stack.sh rehearsal`,
  `ak_rehearsal_verdict`): production on the pin, or the test stack on production's version, passes;
  a test stack that must upgrade from another version FAILS naming both tags. A test stack already on
  the pin while production is not is a warning only, since an earlier pre-release of the version made
  the upgrade.
- **Gate 8 carries a verdict, it does not recompute it**: `release.yml`'s preflight runs on GitHub's
  runners, the preflight needs the host's daemon. `release-preflight.sh` reads check run `MiConnect
  production preflight` on the stable's commit and `main`'s last 50 commits together, takes the newest
  that reached a verdict, and refuses unless it SUCCEEDED and judged the pin the stable ships. Skipped
  runs, runs cancelled before a runner, and same-named jobs of other workflows are not verdicts; every
  page of the listing is read; a failed API call refuses as undecidable. The serve-prod step asks the
  same question again at the moment of the change.
- **The root disk ceiling is measured only by the deploy**, just before the dump, because it depends on
  the image about to be pulled; it is the one question gate 8 does not carry.
- **A preflight leaves no file**: compose messages go to a `mktemp` file removed on exit.
- **Public logs name no host path, account or value**: the compose file is named relative to the
  repository; paths of the host go to the 0600 log.
- **The runner account must read and write each stack's `.env`** (group-owned, `0660`); `deploy-stack.sh
  access` probes it daily (`test -r && test -w`, never opening the file).
- **A recreate of our own existing containers is not a "new container"** under the shared host's rule
  ([host-updates](host-updates.md#the-root-disk)); the disk it adds is checked against the 85 % ceiling.
- **The base URL is rendered by the release**: authentik 2026.11 refuses to start without one and fills
  it once at first start. `deploy-stack.sh` writes `AUTHENTIK_WEB__BASE_URL` into the `.env` with the
  version line, from the repository secret `MICONNECT_BASE_URL` (production) or `DEV_MICONNECT_BASE_URL`
  (test), and refuses when it is missing or not an http(s) URL. A crossing of 2026.11 reads the old
  database (`base-url-probe.sql`, digests only) and refuses when it would start with no base URL. After
  the crossing the setting, not the secret, is what authentik reads: a later change goes through a
  blueprint or the admin UI; each preflight compares setting and secret (`base-url-setting.sql`) and
  warns on a difference.
- **The cache lines are set by the stable**: `AUTHENTIK_CACHE__TIMEOUT_FLOWS` and
  `AUTHENTIK_CACHE__TIMEOUT_POLICIES` are `"0"` on server and worker ([terms](authentik-terms-of-use.md#stale-plans-and-the-cache-lines)),
  written by `deploy-stack.sh set-caches` after the version and before the blueprints; `deploy-stack.sh
  caches` is the GATE that refuses the apply unless `docker inspect` shows both at 0. The test stack
  keeps authentik's 300 s defaults. Never run `apply-blueprints.sh` by hand while `deploy-stack.sh
  caches --project miconnect` fails.

Known limits: the rollback puts BOTH containers on the tag `server` ran (one `AUTHENTIK_TAG` line); the
checks reach the published loopback port only; sign-in is down while `server` restarts (about a minute,
longer with migrations).

## The daily drift report

Job `drift` (07:30 UTC, self-hosted, `production` environment with `deployment: false`) reports, each
independently:

- **Images**: every third-party image pinned by the RELEASED trees (`prod-released`, `dev-deployed`,
  never `main`) against `.Config.Image` of the running containers; `DRIFT`, or `ABSENT` for a pinned
  service not running. A drift with a known cause is a warning until its date and red after it: a row
  of `image-drift-known.txt` (project, service, the exact running image or `absent`, expiry, backlog
  entry).
- **Hand-copied files** (`infrastructure/deploy/hand-copy-drift-report.sh`): the server's
  `/templates/if/error.html` and the gate's `nginx.conf` and `interstitial.html`, hashed inside each running
  container against the released tree; `absent`, `differs` or `unreadable` is red, and so is `copied, not
  restarted`: the page (the server caches templates) or `nginx.conf` (read at start or reload) whose mtime is
  after the container's `State.StartedAt`. The interstitial is read on each request. A reload does not move
  that time (restart), and a copy that kept an older mtime (`cp -p`) is not seen. A dated row of
  `image-drift-known.txt` (`<project> <service>:<path> <absent|differs|not-restarted>`) makes it a warning. A file the released tree
  does not carry yet, and a service not running, are skipped. Proved by `hand-copy-drift.test.sh`.
- **Blueprints** (`blueprint-drift.sh`): the released tree's `apply-blueprints.sh dry-run` against
  production, red on any change, which means **a hand edit in the admin UI that the next stable will
  overwrite**: write it into `blueprints/` in a pull request or undo it. The job log is public, so it
  shows object and field, never values (`ak_redact_blueprint_output`).
- **The profile editor's reach** (`editor-reach.sh`), see [blueprints](authentik-blueprints.md#the-profile-editors-one-write-path).
- **Access**, **rehearsal and preflight of the test stack** (what the next pre-release would refuse,
  with the hand command, the morning before), and **retention** (`prune`, the one write).

It cannot overlap a deploy because exactly one self-hosted runner runs one job at a time, not because of
a concurrency group (a `cd-deploy` group would let a queued report cancel a waiting deploy). With a
second runner it needs a lock ([cicd](../cicd.md#there-is-one-runner-so-a-workflow-that-asks-for-it-must-say-what-it-may-not-overlap-with)).

## How to verify

`bash .github/scripts/tests/authentik-release.test.sh`; the check run `MiConnect production preflight`;
the `drift` job output; `docker logs miconnect-server-1` after a release.

## See also

[authentik](authentik.md) · [blueprints](authentik-blueprints.md) · [backup](backup.md) ·
[host-updates](host-updates.md) · [cicd](../cicd.md) · `infrastructure/MIGRATION.md`
