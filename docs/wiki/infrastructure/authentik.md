# Authentik (OIDC provider)

**Stack**: Authentik (Docker Compose, project name `miconnect`)  
**Source**: `infrastructure/authentik/compose.yml`

Canari uses Authentik as its OpenID Connect identity provider. Authentik is deployed as a separate Docker Compose stack alongside the main application stack.

## The box, and the log that settles an OIDC question

Authentik does NOT run on the old application VM. **Since 2026-09-24 it runs on the production
host** ([estate-migration](estate-migration.md)); its containers kept their names,
`miconnect-server-1`, `miconnect-worker-1` and `miconnect-postgresql-1`. The old identity VM may still
answer, running only a relay and a frozen copy of the database, so a log or a shell read there is the
WRONG Authentik.

**`docker logs miconnect-server-1` is an ACCESS LOG**, and it is the instrument for any question
about a login that failed on a client you cannot attach a debugger to. Every
`/application/o/authorize/` appears with its status, its `redirect_uri` and the client's
`user_agent` - which is what proved the iPad defect
([mobile](../frontend/mobile.md#the-ipad-that-called-itself-a-macintosh-and-the-login-app-review-could-not-finish)):
one `status 400` carrying `tauri://localhost/auth/callback` from a user agent calling itself
`Macintosh`. Read it before theorising about a client-side branch.

## Deployment

**Three halves, deployed differently.** The VERSION - the authentik image of `server` and `worker` -
is deployed by the release since 2026-11-13: [below](#the-release-deploys-miconnects-version-2026-11-13).
**The CONFIGURATION - flows, stages, prompts, policies, mappings, sources, providers, applications,
the brand - is code since 2026-09-30**, and every stable release applies it, after the version:
[below](#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30). The rest of the
STACK (its compose file, its `.env` but for one line) is still deployed by hand: it runs from the
stack's directory on the production host, and a change reaches production only when someone copies
the file there and runs `docker compose up -d`. The history, and the job `deploy-to-server` this
section described until 2026-09-24 (it never existed), are in
[the stack's README](../../../infrastructure/authentik/README.md).

## The release deploys MiConnect's version (2026-11-13)

**Why** (owner, 2026-11-13: *"Pourquoi on a du authentik dans notre repo si ce n'est pour ça ?"*).
Until that day nothing deployed the image: production's tag lived in the stack's own `.env`, while the
image scan and `test-miconnect-blueprints` read this repository's `compose.yml`, and the two drifted -
production ran `2026.8.0` while the repository said `2026.8.5`, so the scan judged an image production
did not run and the blueprints were proved on a version production did not have.

**The pin is a LITERAL line** in `compose.yml`, `image: ghcr.io/goauthentik/server:<version>`, the same
on `server` and `worker` (the deploy refuses a pair that differs, or an interpolated one). It was
`${AUTHENTIK_IMAGE:-...}:${AUTHENTIK_TAG:-...}`, which Dependabot cannot read; it reads it now, and an
update is gated by `test-miconnect-blueprints`, which boots this file.

**Two stacks on the shared host, one per release kind**, both by `infrastructure/authentik/deploy-stack.sh`:

| Release | Stack (compose project) | Step |
| --- | --- | --- |
| pre-release (`serve-dev.yml`) | `miconnect-test`, its own instance and database on its own loopback port | "Put the test MiConnect on the pinned authentik version", FIRST - before "Deploy the dev estate" and the blueprints' dry run against production; a failure stops the job before dev changes and keeps `dev-deployed` where it was, so the stable carrying that version is refused (gate 4) |
| stable (`serve-prod.yml`) | `miconnect`, production | "Put MiConnect on the pinned authentik version" (`--newer keep`), FIRST - before "Deploy the production estate"; then, after the estate, "Apply MiConnect's blueprints" (skipped when the first step's `outcome` is `kept-newer`) and "Check MiConnect after its version and its blueprints"; a failure stops the job before any application container changes and keeps `prod-released` where it was |

**Why first** (review of #3486, 2026-11-19): it ran after the estate's deploy until then, so a failed
authentik upgrade (rolled back, job red) left a release HALF-SHIPPED - the new application on
production, `prod-released` unmoved, the stores already on the version. Run first, its failure stops
the release whole, with nothing else changed.

### The order: the hand step, then the merge

Read-only, 2026-11-13, compose's dry run of the test stack with its running tag answered `Recreate`
on `server` and `worker` (its `postgresql`: `Running`), and the release refuses an `up` that would
apply more than the tag - so every pre-release after the merge would have failed at its first step.
Both hand steps are DONE, so this pull request may merge:

1. **DONE 2026-11-20 - the test stack's `server` and `worker` recreated on the version they run**,
   in its directory, after reading what differs:
   `AUTHENTIK_TAG=<the tag it runs> docker compose --dry-run up -d --no-deps server worker`, then
   `AUTHENTIK_TAG=<the tag it runs> docker compose up -d --no-deps server worker` (only those two
   containers, healthy in about 40 s). What differed was compose's config-hash label alone: the
   image was the same, and so was every environment value compose sets. Afterwards the dry run reads
   `Running` for both, and the health and OIDC discovery endpoints answer 200.
2. **MEASURED 2026-11-20, read-only - production's verdict: `Running` / `Running`.** The same dry run
   in production's stack directory recreates nothing. Production already ran `2026.8.5` (upgraded
   by hand on 2026-11-13, `.env` line included), which is the pin, so the first stable after the
   merge DOES NOTHING to MiConnect: `deploy-stack.sh` decides a no-op, pulls nothing, dumps nothing
   and recreates nothing, and gate 8's preflight passes on that same decision.
   **Superseded by #3877 (2026.8.6)**: the pin moved one patch ahead of what both stacks run, so the next pre-release upgrades `miconnect-test` for real (dump, restart, checks, rollback on failure) and the stable after it upgrades production the same way. No hand step is owed: both stacks already read `Running` under their own tag.
3. **Then the merge**, and the next pre-release.

**The refusal is early and names that command** (review of #3486, 2026-11-19): `deploy-stack.sh
preflight`, the deploy's read-only half, is the FIRST step of both release jobs after the checkout -
before the environment is rendered, before any container is touched - so a missed step 1 is a red
job at its start saying the exact command, not a failure in the middle of a release. The daily
`drift` job runs the test stack's `rehearsal` and `preflight` against `main`'s pin every morning, so
what the next pre-release would refuse is seen the day before it meets it.

**A stable is refused before the bump, by gate 8 (re-review of #3486, 2026-11-19).** `serve-prod.yml`
runs after `android` and `ios`, so its first step, however early in its own job, would refuse a
stable already in both stores. The preflight itself needs the host's daemon, and `release.yml`'s
preflight runs on GitHub's runners by design (a host-runner dependency there would make every
release wait on the one host runner) - so the verdict is not recomputed, it is CARRIED: the job
`miconnect-preflight` of `scheduled.yml` (07:30 daily, and on dispatch with
`-f job=miconnect-preflight`) runs `deploy-stack.sh preflight --project miconnect --newer keep`
alone, so its check run, `MiConnect production preflight`, is the preflight's own verdict and not
mixed with `drift`'s image report. `release-preflight.sh` reads that check run on the stable's commit
and on `main`'s last 50 commits TOGETHER, takes the newest that reached a verdict by `completed_at`,
and refuses unless it SUCCEEDED and judged the authentik pin the stable ships (read from
`compose.yml` at the run's commit): a failed run, a run on another pin, and no run at all are three
refusals, each naming the run and the dispatch that would lift it. **What is not a verdict** (third
review, 2026-11-19): every other run of `scheduled.yml` - the 15-minute slot, 02:00, 09:00 - posts
the job `skipped` on `main`'s head, newer than the morning's (measured: `started_at` equal to
`completed_at`, no runner, no step), so the listing asks `filter=all` and drops skipped runs; a run
cancelled before a runner took it (`runner_name` empty) judged nothing and is passed over; and a
check run counts only when GitHub Actions wrote it AND its job, resolved by id through
`actions/jobs` and `actions/runs`, belongs to `scheduled.yml` - the listing is per commit, which ties
a verdict to its pin, while the workflow's own run list is paged by time and crowded by 96 runs a
day. **Every page is read** (fourth review): a commit that stays main's head collects one run per
scheduled run, so past 100 the newest verdict is on a later page; the listing is `--paginate`d, the
selection runs per page and the pick across all of them, and a listing whose pages hold fewer runs
than its own `total_count` refuses as incomplete. **A failed API call is classified where it fails**:
it refuses as undecidable and names the call, never "no run". A same-named job of another workflow
refuses too, naming that job, its id and its workflow file. A pin, not a date, decides whether a verdict still holds.
The serve-prod step stays as the same question asked at the moment of the change.

**Neither morning preflight checks the root disk ceiling** (85 %): the ceiling depends on the image
the deploy is about to pull and on the database it is about to dump, so only the deploy measures it,
just before the dump. A host that fills between the morning and the release is refused there, after
the stores for a stable - the disk is the one question gate 8 does not carry.

**A preflight leaves no file.** Its compose messages go to a `mktemp` file removed on exit, never to
the dump directory, and an interrupted deploy removes the anonymous pull's temporary Docker config
in its signal handler as well as after the pull (`authentik-release.test.sh` asserts both).

**A recreate of our own existing containers is not a "new container"** under the 2026-10-24 rule (no
new container on the shared host until its administrators extend the root disk,
[host-updates](host-updates.md#the-root-disk)): the release recreates `server` and `worker` of a stack
that already runs, on the same host, under the same project, and the disk it adds - the new image and
the dump - is checked against the host's 85 % ceiling before the pull (step 2). The owner decided on
2026-11-19 that the MiConnect stack is the project's own, and the `.env` permission the release needs
(`chgrp` + `0660` on each stack's `.env`) was granted with the OWNER's yes on 2026-11-13.

**What one run does, and what it decides from.** Every decision is a pure function of
`release-lib.sh`, proved by `.github/scripts/tests/authentik-release.test.sh`, which also drives the
script against a fake `docker` and `curl` on `PATH` (programs, not exported functions, because the
script runs compose under `env -i`):

1. **Decide from durable state, never a clock** (`ak_decide`): the images the `server` and `worker`
   containers RUN (`.Config.Image`) and the `AUTHENTIK_TAG` line of the stack's `.env` (`export
   AUTHENTIK_TAG=` is read too, and its `export` kept). Both on the pin and the line agreeing:
   nothing restarts. Both on the pin, the line stale: the line is written (after a backup), nothing
   restarts. **Both no-restart outcomes still run the after-checks of step 6**, so a pre-release on an
   unchanged version still proves the test stack answers. Anything older: an upgrade. **Both on one
   version NEWER than the pin: kept on production only** (`--newer keep`, `keep-newer`, see "A newer
   version than the pin" below), REFUSED on the test stack (`--newer refuse`, the default). A stack
   that is not running, a running tag that is not a version, or the two containers split with one
   newer than the pin is REFUSED. Under GitHub Actions the run writes a step output, `outcome` =
   `noop`, `recorded`, `upgraded` or `kept-newer`. The compose file is named in the public log
   relative to the repository, never by its absolute path, and `ak_pin_image`'s reasons name no
   path. The pin must be a TAG: a digest is refused when the pin
   is read, because the host's compose builds the reference from `AUTHENTIK_TAG` alone and could never
   run it - every release would stop at step 2.
2. **Everything that can fail without touching the stack, first**, compose always run in a SCRUBBED
   environment (`env -i` keeping only `PATH`, `HOME` and the docker CLI's own variables, plus the tag
   when one is asked): compose lets the caller's environment override `.env`, so a runner exporting
   `PG_*`, `POSTGRES_*` or `AUTHENTIK_*` would otherwise leak into what it renders and starts.
   `docker compose config --images` with the new tag must name the pin - which proves
   the host's copy of the compose file still reads `${AUTHENTIK_TAG}` and that its `.env` sets no
   other `AUTHENTIK_IMAGE`; and **`docker compose --dry-run up -d --no-deps --pull never <service>`,
   asked with the tag each container already runs, must leave both `Running`**. A `Recreate` there
   means the host's compose file or `.env` differ from what runs, and the real `up` would apply that
   difference too, beside the tag - refused, nothing changed. *Why a dry run and not `config --hash`*:
   on the host's compose (2.26.1, measured 2026-11-13) `config --hash` differs from the
   `com.docker.compose.config-hash` label even for a container that `up` leaves alone, while the dry
   run makes the very comparison `up` makes. **Measured the same day, read-only: the test stack's
   `server` and `worker` WOULD be recreated with the tag they run** (its `postgresql`, started in the
   same minute, would not; the cause was not read, since that means opening `.env`) - so a
   pre-release would have refused here until the test stack was recreated on its current version by
   hand, done on 2026-11-20 ([the order](#the-order-the-hand-step-then-the-merge)); a stack that
   drifts again is refused the same way, and the refusal names the exact hand command.
   **One difference is carried, not refused: an ENVIRONMENT staged in the `.env`, in DECLARED names,
   whose values the OTHER container already runs** (owner, 2026-11-30). The case: a secret written into production's `.env` on 2026-11-28 for
   the worker, which the 1.8.3 deploy recreated; the server, which never needed it, kept running the
   older environment, so every later dry run of the server says `Recreate` - and the first stable
   would have stopped at its cache step. When compose would recreate a container, the runner reads the
   NAMES that differ between what it runs and what compose renders from the files now (`docker
   inspect` and `docker image inspect` `.Config.Env`, `docker compose config --format json`, compared
   inside `jq`; values never printed, never in an argument), then PROVES nothing else differs: compose's
   own dry run, handed a private override that gives the container exactly the environment it runs
   (`env_file: !reset []`, `environment: !override`, every `$` doubled), must say `Running` - so no
   other field of the compose file, no field interpolated from the `.env` (a port) and not the image
   differ (verified on a toy stack: an added variable passes, a changed `command` or an interpolated
   label does not). The override holds every value of the container's environment, so it is written in
   the run's 0700 dump directory (never a shared `/tmp`) by the shell whose `on_signal` deletes it,
   never inside a `$(...)`, and the retention always selects one a SIGKILL left. **A differing name is
   carried only when all three hold:** it is declared in `infrastructure/authentik/.env.example` -
   **THE ONE LIST** of MiConnect stack variables, which `authentik-release.test.sh` holds to contain
   every `${NAME}` compose.yml interpolates, every name a blueprint reads and the cache timeouts; it
   is not a security setting (`# never-carried:` lines: `AUTHENTIK_COOKIE_SAMESITE`,
   `AUTHENTIK_SECURE`, `AUTHENTIK_VERSION`); and **the value the recreated container would get is
   EXACTLY the one its sibling (server for worker, worker for server, the same `.env`) runs right
   now, healthy** - compared inside `jq` with the sibling's `.Config.Env`. So a release only brings a
   container up to what production already runs. A hand-staged ROTATION is never carried: a new
   `AUTHENTIK_SECRET_KEY` would sign everyone out, a new `PG_PASS` lock authentik out of its database,
   a new CAS or MiGallery secret change a client in another repository uncoordinated - and the `.env`
   backup, taken after such a change, could not undo it. Each stays refused, named with its reason and
   the hand step (recreate on the host, check, re-run). An edit of a declared name in the host compose
   file's own `environment:` block passes the compose proof like a `.env` line; it is carried only
   when the sibling already runs that value, which makes the distinction moot. **Known behaviour, not
   a defect** (review of #4282): a declared name removed by hand from BOTH the `.env` and the sibling
   container counts as "sibling" and is carried - the recreated container then runs without it, which
   is exactly what the sibling already runs, as the rule intends. **Up to
   here everything is read-only, and that is `deploy-stack.sh preflight`**, which both release jobs run
   first and the daily `drift` job runs every morning. **The preflight asks the dry run EVERY time,
   whatever the release would decide** (2026-11-30; before, a no-op or a record stopped it there): the
   stable's cache step recreates server and worker even when the version does not move, so a staged
   change it would refuse shows in the morning's `MiConnect production preflight`, before a release. Then **the root disk's ceiling**: the shared
   host's root filesystem must stay at or under 85 % (the `hosts` report's `DISK_FAIL_PERCENT`,
   [host-updates](host-updates.md#the-root-disk)) with the new image - estimated by the size of the image
   it replaces, an authentik release of the same line, so shared layers make the real download smaller
   and the estimate errs towards refusing; 0 when the pin is already present - and the dump, bounded by
   the database's size, added (`ak_disk_ceiling_ok`; an unreadable `df` or size refuses). Then **the
   pull, ANONYMOUS**: the image is public, and the runner's own docker config can hold an EXPIRED login
   to `ghcr.io` - the estate's deploy logs in with the job's `github.token` (`deploy-environment.sh`),
   which dies with that job, and the daemon refuses a pull with a stale credential rather than falling
   back to none; a private, empty `DOCKER_CONFIG` for that one call carries none (`DOCKER_HOST` is still
   honoured; the runner uses the default context). **The database's state is read** (`db_state`): `django_migrations`' row count AND the newest id of
   `authentik_version_history` - see step 7 for why both. Compose's own messages (from `config`, the
   dry run, `up`, `stop`) name the stack's files by their HOST path, so they go to a 0600
   `<stamp>-compose.log` beside the dump - the run's private log, which also takes the messages of
   the file tools (`cp` of the `.env`, `df`, bash's own error when the dump's redirection fails:
   every redirection sits inside braces whose stderr goes there); the public log names that file and
   never relays them. A `.env` or dump directory that cannot be read or created is said in generic
   words.
3. **A dump** of that stack's database (`pg_dump -Fc` in its postgres container), after checking the
   dump directory has twice the database's size free (`pg_database_size`, `ak_space_ok`). It is read
   back twice before it is trusted: `pg_restore --list` (the table of contents) and `pg_restore -f
   /dev/null` (every data block, as a restore would read it). Into the runner account's home
   (`authentik-release-dumps/<project>/`, mode 0600 in a 0700 tree - the nightly backup keeps history,
   this dump exists for THIS change's rollback; its retention is below). pg_dump's and pg_restore's
   messages, which can quote rows, go to a 0600 `<stamp>-pg.log` beside it, never to the job log.
4. **The `.env` is backed up** byte for byte beside the dump (`<stamp>-<project>.env`, 0600, compared
   with `cmp`), then its line rewritten. **Not by a rename**, which would need write access to the
   stack's directory (the runner has none) and would hand the file to the runner account: the new
   content is complete in a temporary file first, written over the file IN PLACE (inode, owner, mode
   kept), read back with `cmp`, and signals are ignored during the write. **Every failure of
   `write_env` ends on the backup** - the temporary copy's too (`mktemp`, a full disk), which once
   returned "not written" with the file left as it was, which in a rollback is still the FAILED tag:
   status 1 always means "the file is byte for byte the `.env` before this run", status 2 that
   neither the write nor the backup read back.
5. **The change**: `docker compose up -d --no-deps server worker` - postgres keeps running. The
   stack's directory and compose files are read from the running containers' compose labels, so no
   host path is configured in this public repository.
6. **The checks**: Docker's own health verdict for both containers - the image's `ak healthcheck`,
   its start period and retries, a proof rather than a timer of ours; a restart counts as a failure,
   because a crash loop resets the health to `starting` for ever. **A restart DURING THIS RUN**:
   Docker's `RestartCount` is cumulative over a container's life, so the count each container had
   when the run began is its baseline (`restarts_since_start`), and a container this run creates has
   a new id and starts from 0 - a worker restarted once weeks ago no longer fails every later check. **`unhealthy` is NOT final while
   the migration count is still rising** between two polls and nothing restarted: a migration longer
   than the healthcheck's start period would otherwise be judged a failure and the dump restored over
   a good upgrade (`ak_health_verdict`'s fourth argument). Then both running the pin,
   `/-/health/live/`, `/-/health/ready/` and the OIDC discovery document of the `canari` application
   on the published loopback port. A 15-minute deadline is only a floor under the worst case, and
   reaching it FAILS. **Each endpoint probe is asked up to five times in a row** (`AK_PROBE_ATTEMPTS`)
   before its failure is a verdict (review of #3486, 2026-11-19): Docker has already called the
   container healthy when they run, and their failure leads to a rollback that, when the database
   moved, DROPS it and restores the dump - a repair that needs proof the state is broken, and one
   answer missed by a server still starting its workers is not that proof. A COUNT decides, never a
   clock: the pause between two asks only spaces them. *The alternative rejected*: rolling back only
   the containers, without the restore, when the migrations succeeded - the old version would then run
   on a schema migrated past it, with a version row naming the new one (step 7), which is exactly the
   state the restore exists to undo; a rollback that leaves it is not one.
7. **On a failure, an automatic rollback**, and it never dies on its own: every step is checked, and
   any failure inside it ends in the exit-2 `THE ROLLBACK FAILED` message with the state and the hand
   procedure (under `set -e` a failing `stop` or `pg_restore` used to end it with status 1, which says
   "the stack runs what it ran before"). In order: `server` and `worker` STOPPED, so nothing is still
   migrating; then the database's state read again (`ak_rollback_plan`): unchanged is `retag`, moved
   is `restore`, and **unreadable is `unknown`: nothing is restored on a guess, the containers stay
   stopped and the run exits 2** - a restore drops the database, so it is gated on a failed check AND
   a state that provably moved. **The state is two numbers, `<django_migrations rows>:<newest
   authentik_version_history id>`** (review of #3486, 2026-11-19). authentik's start runs its own
   SYSTEM migrations (`lifecycle/migrate.py`, `lifecycle/system_migrations/`, read at
   `version/2026.8.5`) under an advisory lock BEFORE Django's, and on every new version
   `version_history_update.py` inserts a row into `authentik_version_history` - the row the next
   start's `ensure_allowed_version` reads as the database's version. A release that reached them and
   failed before Django's migrations left a database that says it is the new version while the Django
   count is flat; the count alone called that `retag`. The id, not a count: the table is a
   `BIGSERIAL` trimmed to 1000 rows, so a count can stay flat while a row is added. Then the old tag
   back in `.env` - **a `.env` put back by its backup (status 1) is WRITTEN BACK, not a failed
   rollback**: the file is the one before this run, said at `::error` level, and the `up` below is
   handed `AUTHENTIK_TAG=<old tag>` explicitly so it does not depend on which route wrote the file;
   only status 2 (neither read back) is `THE ROLLBACK FAILED`. Then the dump restored for `restore`
   (database dropped and recreated, `pg_restore`, INT/TERM ignored meanwhile), `up`, and the same
   checks on the old version. The job FAILS either way (exit 1: rolled back; exit 2: the rollback
   failed, could not decide, or the run was interrupted mid-change).
8. **The retention** (owner, 2026-11-19: *"3 copies et 30 jours au plus"*): the copies hold every
   MiConnect account (emails, names, groups, password hashes) - they exist for principle 2 ("L'essentiel
   ne se perd pas", [principes](../../principes.md)), and no longer than that purpose needs - so per stack and per kind (`.dump`,
   `.env`, `-pg.log`, `-compose.log`) only the three newest are kept AND none taken more than 30 days
   ago. The age is the `<stamp>` in the name (UTC, the moment the copy was taken), never the file's
   mtime, which a copy of the directory resets; `ak_prune_select` decides it with "now" as an
   argument, and only the names this script writes are candidates (an allowlist - anything else in
   the directory is never touched). `write_env`'s temporary copy, `<stamp>-env-next.XXXXXX`, holds
   every secret of the `.env`; a run killed mid-write leaves one, so it is in the allowlist and ALWAYS
   deleted, however new (one runner: no prune meets a write in progress). The deploy prunes on every outcome that keeps the stack (no-op,
   record, upgrade - a rollback keeps its dump), and the daily `drift` job runs `deploy-stack.sh
   prune` on both stacks, so a copy expires on time when no release comes. The register of
   processing lists them ([register](../compliance/register-of-processing.md)).

**An interruption says what it leaves.** The steps run under `exec`, so a cancelled job signals the
script itself. Before step 4 an INT or TERM exits 1, nothing changed (and names the dump if one was
taken); from step 4 on it exits 2 with what `.env` names, what each container runs and the hand
procedure. INT and TERM are ignored while `.env` is written and while the dump is restored - GitHub's
cancellation ends with a SIGKILL after its grace period, which nothing can ignore, so a cancel during
a restore can still leave a half-restored database; the hand procedure below covers it.

**When the rollback fails** (exit 2), by hand on the host, in the stack's directory: put back the
`.env` backup the message names (or set `AUTHENTIK_TAG=<the old tag>`); ONLY if the database moved -
`django_migrations`' row count or `authentik_version_history`'s newest id no longer what the message
names (`count:id`) - stop `server` and `worker`, drop and recreate the
database and restore the dump with `pg_restore`; then `docker compose up -d --no-deps server worker`.
The files are in `~/authentik-release-dumps/<project>/` of the runner account; the public log names
them `<dumps>/<project>/...` and never names the account. **Copy the dump and the `.env` backup
aside FIRST** (out of that directory): every later run, and the daily `drift` job, prunes it to the
three newest copies of each kind and 30 days, so a backup a human still needs can be deleted under
them.

**A newer version than the pin is kept on production, never taken back** (re-reviews of #3486,
2026-11-19). The step runs FIRST, so refusing there would block the estate's documented rollback -
re-running an older release's deploy ([cicd](../cicd.md#there-is-no-baseline-every-service-is-built-every-release-and-production-deploys-by-vversion-2026-10-06))
- and every rerun of a stable whose MiConnect step passed and whose estate deploy failed. So with
`--newer keep` (`serve-prod.yml` only) `ak_decide` answers `keep-newer:<tag>` when both containers
run the SAME image of the pin's own repository, newer than the pin: nothing is pulled, dumped or
restarted; the `.env` line is set to the RUNNING tag when it names another (the record path, its
backup taken only then), so `.env` always names what runs; a `::warning` names both versions; the
after-checks run on the version that runs; and the run exits 0 with `outcome=kept-newer`, on which
the stable SKIPS "Apply MiConnect's blueprints" - an older release's blueprints were proved on an
older authentik and would write an old configuration over a newer one. **The pre-release passes
`--newer refuse`** (also the default): its test stack must rehearse the exact upgrade the stable will
make, and gate 4 relies on that; a newer test stack is refused. Outside a rerun, a newer version
means the pin went back on `main` (a revert of a Dependabot bump): pin that version or a newer one
again. A real downgrade is a database restore by hand from the dump taken before the upgrade, then
the `.env` line - authentik's migrations do not run backwards. Two containers split around the pin,
or a newer image from another repository, are refused.

**The pre-release rehearses PRODUCTION's upgrade, or says it does not** (review of #3486,
2026-11-19). Upgrading the test stack proves an upgrade FROM the version the test stack runs; if that is
not the version production runs, the stable makes an upgrade nobody rehearsed. So `serve-dev`'s first
MiConnect step runs `deploy-stack.sh rehearsal`, which reads the tag each stack's `server` RUNS
(`ak_rehearsal_verdict`): production already on the pin, or the test stack on production's version,
passes; a test stack that must still upgrade from ANOTHER version FAILS, naming both tags (put the test
stack on production's version first). **A test stack already ON the pin while production is not is a
`::warning`, not a failure**, and deliberately: an earlier pre-release of the same version made the
upgrade, and from which version is no longer in the running state - refusing it would refuse every
later pre-release of that version, `alpha.2` onwards, for a rehearsal that already happened. Its
evidence is that earlier run's log and its dump's name, `<stamp>-<from>-to-<pin>.dump`, kept under the
retention bound.

**Known limits, accepted**: the rollback puts BOTH containers on the tag `server` ran, even when
`worker` ran another - the stack has one `AUTHENTIK_TAG` line, and `server` is the one whose
migrations shaped the schema. The checks reach the published port on `127.0.0.1`: both stacks publish
on loopback, and a binding on another address fails the checks loudly rather than being probed
elsewhere. Checked read-only on the host on 2026-11-13: both stacks name their database service
`postgresql`, and the `canari` application's discovery document answers 200 on both.

**What it costs**: sign-in is down while `server` restarts (77 s on the test stack for
2026.8.0 -> 2026.8.5, 2026-11-13, three migrations). A migration the healthcheck outlasts is waited
for as long as the count keeps rising, up to the 15-minute floor.

**The one precondition, refused by name when it is missing**: the runner account must read and write
each stack's `.env` (compose reads the secrets there). **Granted on 2026-11-13** (owner's yes): both
files are group-owned by the runner's group, mode `0660`. The daily `drift` job probes it every morning
(`deploy-stack.sh access`, `test -r && test -w`, the file never opened), so a lost permission is seen
before a release meets it; the command is in [MIGRATION](../../../infrastructure/MIGRATION.md).

**What it does NOT deploy, deliberately**: the compose file itself. The test stack's copy differs from
this one by more than a tag (its project name, its public domain, and PostgreSQL 16 where production
moved to 18 on 2026-10-31 - copying this file there would start it on an EMPTY `database_18`
volume), and production's copy lacks the `MICONNECT_READER_TOKEN` line and the logging block (measured
2026-11-13). Deploying the file is the next step once the test stack is on 18:
[backlog](../backlog.d/authentik-and-identity-provider-operations.md#p3---the-release-deploys-miconnects-version-not-its-compose-file-the-test-stack-is-on-postgresql-16).

### The daily report: does the host run what was released, and was MiConnect edited by hand?

`scheduled.yml`, job `drift` (07:30 UTC, self-hosted, in the `production` environment like the
deploy it mirrors, with `deployment: false`: it deploys nothing and reads none of its secrets), five
read-only reports that run independently, and one write:

- **Images** (`infrastructure/deploy/image-drift-report.sh`): for `canari-prod` and `miconnect`
  (pins from the `prod-released` tree), `canari-dev` and `miconnect-test` (from `dev-deployed`),
  every third-party `image:` the compose file pins - PostgreSQL, Garage, Redis, nginx, authentik -
  against `.Config.Image` of each running container, as a string (compose stores the reference as
  written, digest included). `DRIFT` names running and pinned; a pinned service that does not run is
  `ABSENT`. Read from the RELEASED trees, never `main`, so an update merged and not yet shipped is not
  a drift. **First reading, 2026-11-13, before the release step existed**: everything on its pin but
  production's `server` and `worker` (`2026.8.0` against `2026.8.5`) and the test stack's
  `postgresql` (`16-alpine` against the 18 digest) - both real. The first is gone: production's
  `server` and `worker` run `2026.8.5` since the hand upgrade of that evening (measured 2026-11-20);
  the test stack's `postgresql` remains.
  **A drift with a known cause is a warning until its date, and red after it**: each one is a row of
  `infrastructure/deploy/image-drift-known.txt` (project, service, the EXACT running image, an expiry
  date, the backlog entry), printed at the top of every report and as a `KNOWN ... until <date>`
  warning. Only that image of that service passes; anything else about it is still a `DRIFT`. **A
  service pinned and deliberately not running yet** is a row with `absent` in place of the running
  image (2026-11-26): it holds only while nothing of that service runs - once it runs it is compared
  like any other - and reads `KNOWN <service> absent ... until <date>`. The rows today:

  | Project | Service | Running | Until | Why |
  | --- | --- | --- | --- | --- |
  | `miconnect-test` | `postgresql` | `postgres:16-alpine` | 2026-12-31 | the test stack is not on PostgreSQL 18 yet ([backlog](../backlog.d/authentik-and-identity-provider-operations.md#p3---the-release-deploys-miconnects-version-not-its-compose-file-the-test-stack-is-on-postgresql-16)) |
  | `miconnect-test`, `miconnect` | `gate` | `absent` | 2026-12-31 | the in-app browser gate (#4103) is pinned in `compose.yml` but put in by hand, and only once every sibling site gates itself - the rollout order the owner decided ([hand step](../frontend/leaving-in-app-browsers.md#miconnect-in-production---the-hand-step), [backlog](../backlog.d/authentik-and-identity-provider-operations.md#p3---the-dev-and-test-miconnect-stacks-run-the-in-app-browser-gate)) |
- **Blueprints** (`infrastructure/authentik/blueprint-drift.sh`): the `prod-released` tree's
  `apply-blueprints.sh dry-run` against production - one transaction, rolled back, the very call every
  pre-release makes - red on any change. The worker is found by its compose labels (project
  `miconnect`, service `worker`), as the deploy finds it, never by a container name. The released blueprints were applied by that stable, so a
  change now is **an edit made by hand in the admin UI since, which the next stable will overwrite**.
  That is the detector 2026-11-13 lacked: `1.6.11` overwrote a provider whose MinoWiki callbacks had
  been edited by hand, and nothing had said the edit existed. Red means: write the edit into
  `blueprints/` in a pull request, or undo it. **The job log is public**, so it shows which object
  and which field changed and never the values (callbacks, names, addresses): a `CHANGED` line is cut
  after its field, validation lines and anything that is not the applier's own line are withheld and
  counted (`ak_redact_blueprint_output`). The values are read on the host, with `apply-blueprints.sh
  dry-run`.
- **The profile editor's reach** (`infrastructure/authentik/editor-reach.sh`, with the `prod-released`
  tree's `80-profile-editor.yaml`): the editor account's grant against that file, and every write it
  authored against its one write path - red on any finding
  ([the write path](#the-profile-editors-one-write-path-181)).
- **Access** (`deploy-stack.sh access`): the runner can still read and write each MiConnect `.env`,
  the release's one precondition, by `test -r && test -w` - the file is never opened.
- **Rehearsal and preflight of the TEST stack** (`deploy-stack.sh rehearsal`, then `preflight
  --newer refuse`, against `main`'s pin): what the next pre-release would refuse - the test stack
  starting from production's version, and for an upgrade compose's proof that the `up` changes the
  tag and nothing else - named with the exact hand command, the morning before. Neither checks the
  root disk ceiling, which only the deploy measures.
- **Production's preflight is a job of its own**, `miconnect-preflight` (check run `MiConnect
  production preflight`, `--newer keep`), the verdict gate 8 reads before a stable's bump
  ([the order](#the-order-the-hand-step-then-the-merge)).
- **Retention** (`deploy-stack.sh prune`, the one write): each stack's rollback copies expired to the
  owner's bound, three per kind and none older than 30 days (step 8 above). Only the runner's own
  files in its own dump directory; a copy that cannot be deleted turns the run red.

**It cannot overlap a deploy, and the reason is the runner, not the group.** A report read while a
release recreates `server` would call the half-way state a drift, and the blueprint dry run would meet
a stable's apply. The job keeps its own `drift-report` group and does NOT join `cd-deploy`: GitHub
keeps one pending run per group and cancels the others, so a queued report there could cancel a
waiting deploy. What serialises them is that exactly one self-hosted runner runs, and a runner
executes one job at a time ([cicd](../cicd.md#there-is-one-runner-so-a-workflow-that-asks-for-it-must-say-what-it-may-not-overlap-with)).
The day a second runner runs, that is false and this job needs a lock it can wait on.

## authentik 2026.11 (2026-12-05): what changed, the rollout, the way back

**The bump** (owner, 2026-12-05): `2026.8.6` -> `2026.11.0`, Dependabot's #4228, with the gate's
`nginx:1.31.10-alpine` (#4229) in the same pull request. Every release note between the two was read
(`version/2026.8.7`, a patch, and the `2026.11` notes and changelog at `version-2026.11`), and the
source wherever a note left a doubt. One major step (2026.8 -> 2026.11), which authentik allows.

### What changed, and what each change meant here

| Upstream change | Here |
| --- | --- |
| **Multi-tenancy removed**: `authentik.tenants.models.Tenant` is gone; an instance holding extra tenant schemas stops before its migrations | `apply-blueprints.py`, `migrate-profile.py`, `export-profiles.py` and three tests entered `with Tenant...:`, so the first apply on 2026.11 died on `ModuleNotFoundError` (the bump's own CI said so). They enter nothing now: `ak shell` already runs on the one schema, on 2026.8 too (the instance never enabled tenancy), and `apply-blueprints.py` must work on BOTH, since the pre-release's dry run and the daily drift check read production on 2026.8 until the stable upgrades it. No extra tenant schema exists to stop the upgrade |
| **Base URL required**: 2026.11 refuses to start once set up without one. At its first start it fills an EMPTY Base URL setting from `AUTHENTIK_WEB__BASE_URL`, else from the embedded outpost's `authentik_host`, each normalized (whitespace, then trailing slashes, dropped) and validated as an http(s) URL - an invalid one is discarded, and an invalid variable is discarded without the outpost being read; a setting already set is kept | Read on both stacks on 2026-12-05 (read-only, by the lead): neither server sets the variable; production's outpost names a public name that now only redirects, the test stack's is empty. So **the release renders it**: `deploy-stack.sh` writes `AUTHENTIK_WEB__BASE_URL` into the stack's `.env` with the version line, from the repository secret `MICONNECT_BASE_URL` (production) or `DEV_MICONNECT_BASE_URL` (the test stack), handed as `AK_BASE_URL` by `serve-prod`, `serve-dev` and the two morning preflights - no hand step on the host, and no public name in this repository. Every deploy and preflight REFUSES before reading the stack when the secret is missing or not an http(s) URL a `.env` line can carry; an upgrade crossing 2026.11 reads the 2026.8 database (`base-url-probe.sql`: the setting and the outpost, states and digests only, no value printed), refuses when 2026.11 would start with none or keep an invalid setting, and WARNS when the setting or the outpost holds another value than the secret (production's stale outpost name stays visible this way). **After the crossing the secret is no longer what authentik reads**: 2026.11 fills its setting ONCE, at its first start, and keeps it. A later change of the base URL goes through a blueprint or the admin interface, never the secret alone; every preflight of a stack on 2026.11 or later compares the setting with the secret (`base-url-setting.sql`, digests only) and warns on a difference |
| **Passwords are password devices**: `user.set_password()` raises | Four tests set a password that way; they call `PasswordDevice.set_password(user, ...)`. No blueprint expression sets a password. Existing hashes migrate by themselves |
| **`GET /core/applications/` no longer evaluates policies** (view permissions only); the dashboard reads `@accessible/` | The two library checks of `test-blueprints.sh` read `/core/applications/@accessible/`. The handoff reader reads one application by slug, on the object permissions it already holds (unchanged) |
| **The flow page's title moved** from a JS string (`window.authentik.flow.title`) to `<meta name="ak-flow-title">` | `test-consent-flow.py` reads the meta attribute, decoded once as the browser does. The typographic apostrophes of the titles stay |
| **SAML sources verify the audience**: an `AudienceRestriction` must list the source's entity ID, `source.get_issuer(request)` (the source's issuer, else its metadata URL built from the request) | **Expected to pass, by inference, not measured** (the reading of 2026-12-05, [below](#the-alumni-audience-check-inferred-not-measured-2026-12-05)). A mismatch logs `Assertion audience does not match source entity ID` and refuses every Alumni sign-in; the first Alumni sign-in after the production stable is an owed reading |
| SAML providers verify logout signatures; ML-DSA; RAC endpoints become devices; Entra ID, Platform SSO, the read-only role, GeoIP | No SAML provider, no RAC, no Entra source, no Platform SSO here. The managed read-only role's members gain the admin interface |
| **Property mappings must return a dict or `None`** | Every mapping of `10-mappings.yaml` and `30-sources.yaml` returns a dict (`{}` included), read one by one |
| OAuth2: refresh tokens hashed at rest, a reused one revokes its family, an inactive user's is refused; RP logins tracked per session for logout; logout with unfinished flows allowed | Existing refresh tokens keep working (looked up by their plaintext column, hashed at their next save, no backfill - migration `0039`). The refresh grant is closed on gated providers anyway ([below](#the-refresh-grant-is-closed-on-gated-providers-181)); the end-session tests pass unchanged |
| Database migrations: the events index rebuild (writes to events blocked, about 12 s per million events), passwords to devices, icon paths, refresh-token columns | Short at our size. The user `password` columns are kept (nullable), like the refresh token's plaintext column. Measured in the CI upgrade leg (2026-12-05): the first 2026.11 worker rejects the tasks 2026.8 left queued, one `Failed to decode task, rejecting` error each (`django_dramatiq_postgres.broker`), in one burst at the first start. Expected at the upgrade and only then: the dev reading checks that the test stack's worker logs none after it ([entry](../device-readings-1-10-1-web-last.md)) |
| Image: Debian krb5 deb13u2 and zstd deb13u1 | The 15 allowlist entries for them are deleted (the scan named them dead); setuptools and the QUIC-only OpenSSL entries stay |

### The order of the rollout

1. **This pull request merges** with `MiConnect blueprints (fresh)` and `(upgraded)` green. Since the
   review of 2026-12-05 the `upgraded` leg runs THE VERSION UPGRADE itself when the first parent pins
   another image: it boots the previous pin (2026.8.6), builds it from the previous blueprints with
   THIS tree's applier (so the tenant-less `apply-blueprints.py` is proven on 2026.8.6), reads
   `base-url-probe.sql` on that database, writes `AUTHENTIK_WEB__BASE_URL` as the release does,
   re-pins and recreates server and worker on 2026.11.0 (authentik's own migrations: tenant to system
   settings, passwords to devices, the base URL backfill, asserted), then applies these blueprints
   and runs every assertion. Before that review it applied the previous BLUEPRINTS on the new image
   only, which proved no migration of a 2026.8 database.
2. **The two secrets are set** (`MICONNECT_BASE_URL`, `DEV_MICONNECT_BASE_URL`, repository level, by
   the lead): until then every MiConnect deploy and preflight refuses, by name.
3. **The morning preflights** (`drift`'s test-stack preflight, and `MiConnect production preflight`)
   run `main`'s pin: an upgrade to 2026.11 that would start without a base URL is refused there,
   read-only, and a stale outpost value is a warning.
4. **The next pre-release** upgrades `miconnect-test` first (dump, recreate, checks, rollback on
   failure), then deploys dev. The [readings](../device-readings-1-10-1-web-last.md)
   are taken on dev.
5. **The next stable** upgrades production first, once gate 8 has seen the morning preflight pass on
   the `2026.11.0` pin, then applies the blueprints. Sign-in is down while `server` migrates.

### The Alumni audience check: inferred, not measured (2026-12-05)

2026.11's SAML source refuses an assertion whose `AudienceRestriction` does not list the source's
entity ID, `source.get_issuer(request)` (`_verify_audience`). The Alumni source sets no issuer, so its
entity ID is its metadata URL built from the request - the same value our AuthnRequest already sends
as its `Issuer`. The reading of 2026-12-05, by the lead with the owner, on production 2026.8.6:

- **two real Alumni sign-ins succeeded**;
- **the SAMLResponse could not be captured**: the browser's network log keeps only the last three
  navigations, and an injected script does not survive the identity provider's own pages - so the
  `<Audience>` value was **not measured**;
- **what was measured**: the identity provider's login page names, as the requesting service
  provider, the entity ID our AuthnRequest sent - authentik's request-built metadata URL of the alumni
  source (https, MiConnect's current public name, `/source/saml/alumni/metadata/`). The identity
  provider is SimpleSAMLphp (its AuthState / ssoservice pattern), whose saml2 IdP sets the
  `AudienceRestriction` to the SP metadata entry's entity ID, which is keyed by that same value.

**So the check is EXPECTED to pass, by inference.** The residual risk: it breaks only if the scheme or
host authentik sees differs between the AuthnRequest and the ACS POST, which the gate's forwarded
headers make identical today. The first Alumni sign-in after the production stable stays an owed
reading ([entry](../device-readings-1-10-1-web-last.md)), with
`docker logs` of the server read for `Assertion audience does not match source entity ID`.

**The forward fix, if it fails, is NOT one line.** The field is the source's `issuer_override`.
Setting it changes `source.get_issuer()` everywhere: the audience compared, but ALSO the `Issuer` of
every AuthnRequest and the SP entity ID the identity provider trusts (its metadata entry is keyed by
it). So it is set to the value the identity provider already trusts - the request-built URL named in
the failure log - through `30-sources.yaml`, never to another value without the identity provider's
side changing with it. The way back to 2026.8.6 is a restore that loses every write since the upgrade
([below](#the-way-back-a-retag-is-not-a-rollback-once-202611-has-started)), so this is fixed forward.

### The way back: a retag is NOT a rollback once 2026.11 has started

**Pinning `2026.8.6` again does not bring a migrated instance back.** On its first start 2026.11 adds
its row to `authentik_version_history`, and 2026.8.6's `ensure_allowed_version`
(`lifecycle/migrate.py`, read at `version/2026.8.6`) accepts only a database of its own family or the
previous one: on a database that says `2026.11.0` it raises `Major version skips are not allowed` and
**does not start**. Some migrations were written to tolerate the old code (refresh tokens, the kept
password columns), but the version check stops the old image first. And `--newer keep` keeps
production on 2026.11 if the pin goes back. So the way back is **the dump restored**, never the tag:

- **During the release it is automatic**: `deploy-stack.sh` dumps the database before the change
  (`pg_dump -Fc` in the postgres container, read back in full by `pg_restore --list` and
  `pg_restore -f /dev/null`, as `<stamp>-2026.8.6-to-2026.11.0.dump` under the runner account's
  `~/authentik-release-dumps/<project>/`, kept three copies and 30 days), and a failed check restores
  it (the state moved, so `ak_rollback_plan` says `restore`) and starts 2026.8.6 again.
- **After a release that passed its checks, it is a hand restore, and it LOSES every write since the
  upgrade** (accounts enrolled, profiles edited, Alumni links, consents): stop `server` and `worker`,
  drop and recreate the database, `pg_restore` that dump, set the `.env` line back to `2026.8.6` and
  delete the `AUTHENTIK_WEB__BASE_URL` line the upgrade wrote (the `.env` backup beside the dump is
  the file as it was),
  `docker compose up -d --no-deps server worker` - the hand procedure of
  [the release's section](#the-release-deploys-miconnects-version-2026-11-13), on the host, so an
  owner's decision. Copy the dump aside first: the retention prunes it after 30 days. The nightly
  archive's `authentik_db.sql.gz` ([backup](backup.md)) is the second copy.
- **So a defect found after the upgrade is fixed forward** (a blueprint, or authentik's next patch; the
  Alumni audience [above](#the-alumni-audience-check-inferred-not-measured-2026-12-05)),
  unless sign-in is broken for everybody.

## The configuration is code: `infrastructure/authentik/blueprints/` (2026-09-30)

Seven authentik blueprints, numbered in dependency order, name every object that was built by hand
(63 of them). `apply-blueprints.sh dry-run|apply|snapshot` applies them from the machine the
container runs on. It sends the blueprints on stdin together with `apply-blueprints.py`, so nothing
is mounted into or copied onto the host.

| Who | Mode | What it proves |
| --- | --- | --- |
| CI, job `test-miconnect-blueprints`, when `infrastructure/authentik/` changes | two parallel matrix legs, each with its own budget (`fresh` 20 min, `upgraded` 35; the planted-fault self-test of the editor-reach check runs in `fresh` only): `apply` twice on a FRESH authentik booted from the real `compose.yml`; and, in the other leg, `main`'s blueprints first and these over them (`PREVIOUS_REF`, the tested commit's first parent - the main it sits on; a live fetch of `main` is newer than the tree under test on a re-run, and failed every open pull request on 2026-11-11 when main gained a blueprint whose `!Env` the older `compose.yml` did not pass) | every object can be BUILT, every `!Find`/`!Env` resolves, every rename runs, and the second apply reports `0 change(s)` |
| a pre-release (`serve-dev.yml`) | `dry-run` against production | prints exactly what the stable will change, then rolls back. Dev signs in through the production MiConnect, so it must write nothing |
| a stable release (`serve-prod.yml`, after the version step, before `prod-released` moves) | `apply` | one transaction: a failure leaves MiConnect as it was and fails the job |
| the daily `drift` job (`scheduled.yml`) | `dry-run` of the RELEASED tree against production | a change is a hand edit the next stable would overwrite ([above](#the-daily-report-does-the-host-run-what-was-released-and-was-miconnect-edited-by-hand)) |

**THE CI JOB TIMED OUT AT 25 MINUTES AND FAILED THREE PRs (2026-09-30), and the cause was the WAIT, not
the blueprints.** The script waits for authentik's 31 OWN default blueprints before applying ours,
and that wait was a bare loop bounded by the job timeout: it printed `WAIT 30/31` to the end. authentik's
`apply_blueprint` task marks an instance `error` when its validation or a database call fails and
**never retries it** until the file changes or the worker restarts, so one lost race at boot is a
PERMANENT 30/31, not a slow boot. A fresh boot reaches 31/31 in about 2 minutes, and three local boots did.
`wait-default-blueprints.sh` now ends on a proof: READY; a STALL (the count of applied instances has
not moved for 60 s once it moved at all) re-applies what is not `successful` ONCE through the task
authentik uses, in a `::warning::` that NAMES them; a second stall, or 10 minutes with nothing applied,
FAILS printing the leftovers, their status and the worker's error lines. **The thirty-first has not been
named yet** - the next warning in a CI log will name it, and THAT is the evidence to act on (a retry that
keeps being needed is a race to fix, not a path to keep). The wait is proved against a fake `docker` in
`.github/scripts/tests/wait-default-blueprints.test.sh`.
**A locally reproduced 30/31 (2026-10-16): `Default - Out-of-box-experience flow=error`** - and the wait
FAILED at its 10-minute deadline without ever re-applying it, because the deadline was applied even after
the count had moved: each `ak shell` probe took ~20 s on a loaded workstation, so 600 s ran out before
the stall rule had counted its 12 polls. The deadline now bounds only a boot where NOTHING has applied,
as the rule above says; the stall rule bounds the rest. A test case pins it.

**THE PROOF THAT THE FILES DESCRIBE PRODUCTION, and how to take it again.** `snapshot` prints every
object the blueprints name, with relations replaced by natural names and secrets by a digest. On
2026-09-30, a fresh instance built from the blueprints and production were compared field by field.
They differed in ONE value: a trailing newline at the end of the `avatar` expression. That newline
was written through the model on 2026-09-30, and no blueprint can write it, because the API
serializer strips trailing whitespace. The first `apply` on production, the same day, reported that
1 change, and the dry run after it reported 0. Re-take the proof after any hand edit:

```sh
AK_REMOTE="ssh <production-host>" bash infrastructure/authentik/apply-blueprints.sh snapshot > prod.json
bash infrastructure/authentik/test-blueprints.sh   # or snapshot a local instance built from the files
```

**An eighth blueprint, `80-profile-editor.yaml` (WP4, 2026-10-04)**, builds the service account Canari
writes profiles through: a role holding `view_user` only (and, below, `view_usersourceconnection`), the group that carries it,
the account `miconnect-canari-editor` and its API token, whose key is `!Env MICONNECT_EDITOR_TOKEN`.
CI then USES the token (`test-profile-editor.py`): read by uuid works; a PATCH, creating or deleting a
user and changing a flow answer `403`; every write goes through the write flow below. The applier compares the token's `key` by digest like the other
secrets, and ignores `expires` on a non-expiring token, which authentik rewrites at every apply
([profiles-and-access](../profiles-and-access.md#the-work-packages-in-order)).
**For the Alumni merge (D48)** the role also holds `view_usersourceconnection`: the token reads a
user's links and writes the merge MARK on a duplicate (through the write flow); it may not create or delete a
user, add, change or delete a connection, nor touch a source or a flow, and CI proves each. The merge
itself is authentik's: `miconnect-alumni-merge-or-refuse` moves the link and deletes the duplicate at
its next Alumni sign-in (the Alumni section below). **A blueprint role's global permissions are
EXACTLY its list**: authentik's apply only ADDS a role's permissions (`RoleSerializer.update` calls
`assign_perms`, read in 2026.8.6), so `apply-blueprints.py` revokes, after the apply and inside the
same transaction, any global permission a blueprint role holds beyond its `permissions:` list, and
reports each as `REVOKED`. The upgrade test (`PREVIOUS_REF`) applies the previous `main` first, then
this tree, then uses the token
([the Canari half as built](../profiles-and-access.md#the-work-packages-in-order)).

**`55-handoff-reader.yaml` (F3-bound, 2026-11-11)** builds the READ-ONLY account Canari's handoff
mint asks whether a person may enter a site: a role with global `view_user`, `view_policybinding`
(global on purpose - a grant on today's bindings would not see tomorrow's), `view_flow` and
`view_flowstagebinding` (the providers' login and authorization flows, whose bindings the mint
counts too; global for the same reason) and `view_system_settings`, plus `view_application` on `migallery`, `sky` and `cercle` only, granted by
the `permissions:` of those entries in `60-applications.yaml` (which is why the file sorts before
it); the group, the account `miconnect-canari-handoff-reader` and its token, key `!Env
MICONNECT_READER_TOKEN` (production only; dev holds none). CI uses the token
(`test-handoff-reader.py`): the reads work, a binding added later on an application, a flow or a
stage is seen, another application is `404`, and every write - a user, an application, a flow, a
stage binding, a binding, the settings - is `403`
([sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08)).

**What is NOT in the blueprints, deliberately:**

- **Users and groups**: they are the population, not the configuration.
- **The providers' client secrets**: an entry that does not name a field leaves it untouched, so the
  live secrets never reach this public repository. On a fresh instance they are generated. The
  database backup is what restores them ([below](#database-and-backup)).
- **The signing certificate**: authentik creates it at bootstrap.
- **The default objects**: they are authentik's own blueprints' business, and ours `!Find` them.

**The CAS client secret IS in them**, as `!Env MICONNECT_CAS_CONSUMER_SECRET`, because authentik
refuses to create an OAuth source without one. It lives in `<miconnect-dir>/.env`, and `compose.yml`
declares it with `:?`, so a `.env` that lacks it fails the start instead of blanking the secret.

**An edit made in the admin UI is reverted by the next stable release.** Every release re-applies
every entry, so a hand change is either written into the files in a pull request or it is lost.

**A RENAME IS TWO ENTRIES, because an entry FINDS its object by the name it gives it** (WPA-2,
2026-09-30). Changing the identifier alone would build a second object under the new name and leave
the old one where it is. So each file opens with a `RENAMES` block: one entry per object, carrying
`conditions: [!Find <the old name>]`, found by `pk: !Find <the old name>`, and setting only the new
one. **By pk, never by `name: <old>`**: authentik merges an entry's identifiers back into its
attributes (`always_merger.merge` in the importer), so an entry found by its old name writes the old
name straight back - a rename that silently does nothing, caught by the upgrade test. A fresh
instance skips it; production is renamed in place, and every reference follows, because references
are rows and not names. The applier reads such an entry as a rename, so the diff says `CHANGED
.name`, and it REFUSES a commit that leaves an old name standing. The block is dead once production
has taken it, and is deleted then - so the names older pages quote are kept here:

| Kind | Before WPA-2 | Since |
| --- | --- | --- |
| scope mappings | `First + Last Names`, `Formation`, `Personnel de l'école`, `Promotion`, `avatar`, `fake-email` | `miconnect-claim-name`, `-formation`, `-school-status`, `-promo`, `-avatar`, `-email` |
| CAS source mapping | `CAS EMSE` (the mapping keeps its name; the source button reads "Élève ou personnel (compte de l'École)" since 2026-12-11) | `miconnect-cas-identity` |
| prompts | `Formation`, `Promotion`, `School Worker` | `miconnect-enrollment-prompt-formation`, `-promo`, `-status` |
| policies | `Validate promo year`, `is-student`, `Merge attributes` | `miconnect-enrollment-validate-promo`, `-is-student`, `-merge-status` |
| prompt stages | `Request School Status`, `Request Promo & Formation` | `miconnect-enrollment-ask-status`, `-ask-promo`, then (WP2, 2026-10-01) `-ask-affiliations`, `-ask-cursus` |
| enrolment flows | `miconnect-enrollment-cas`, `miconnect-enrollment-alumni` | ONE flow, `miconnect-enrollment`, bound to both sources (WP2); the alumni flow and the prompt `-prompt-status` are deleted |
| redirect stage | `Archives MINO logout redirect` | `miconnect-logout-redirect-archives`, then (2026-11-27, Archives MINO retired) `miconnect-logout-redirect-mino`, pointed at the wiki ([mino-access](mino-access.md#archives-mino-is-retired-2026-11-27)) |
| flow (slug) | `mino-provider-invalidation-flow` | `miconnect-invalidation-mino` |
| providers | `Archives MINO`, `Canari`, ..., `Provider for Sky` | `miconnect-<application slug>` |

**What keeps its old name, deliberately: every name another system HOLDS.** The source slugs
`cas-emse` and `alumni` are in the callback URLs registered at the CAS and the alumni IdP. The
application slugs are in each client's issuer URL, a rename deferred with the OIDC issuer. The slug
`password-login` is the test campaign's `PASSWORD_LOGIN_FLOW_SLUG`. Stage, prompt, policy, mapping and
provider names are read by nothing outside authentik, and those are the ones renamed.

**The login button and the dev tiles (2026-11-25).** The CAS source's display name is "Élève ou personnel (compte de l'École)" (it was `CAS EMSE` until 2026-12-11, and the Alumni source reads "Ancien élève (compte Alumni)") (the button reads "Continue with <name>"); its slug `cas-emse` identifies it, so the rename updates in place and nothing is created. `canari-dev` and `canari-local` carry `meta_hide: true`: the tile leaves every person's application library, and NO policy binding is added, because a binding on an application also gates authorization through it and the test accounts, every pre-release build and the local estate sign in to those providers. `test-blueprints.sh` asserts both (`LOGIN-POLISH-OK`): the field, the library listing of an ordinary user (dev tiles absent, `canari` present) and a granted authorization on the dev provider. The script also derives its compose project name from the checkout path (override: `MICONNECT_TEST_PROJECT`), so two worktrees never share one test instance.

### The profile editor's one write path (1.8.1)

**Why** (a P1 of 1.8.1): before 1.8.1 the editor role held a broader write right on users than the
profile corrections and merge marks Canari holds the token for. authentik has no field-level or
per-account permission, so the narrowing is a WRITE PATH rather than a smaller permission.

**What.** `80-profile-editor.yaml` leaves the role no global write permission on users (the applier
revokes the old one at the 1.8.1 stable, a `REVOKED` line in its output and an authentik Event
`custom_role_permission_revoked` in the same transaction) and builds the flow `miconnect-profile-write`
(`stage_configuration`, `require_authenticated`, policy engine mode `all`, bound to the group
`miconnect-profile-editors` only): one prompt stage with two text fields, `target` (an account uuid)
and `changes` (a JSON object), whose validation policy `miconnect-profile-write` WRITES. core-service
sends ONE `POST /api/v3/flows/executor/miconnect-profile-write/?query=` with the token and the prompt,
no session (`MiconnectEditorClient.writeUser`): with no plan in the request, the executor plans the
flow and hands the POST to the prompt stage in the same request. The answer is a challenge:
`xak-flow-redirect` is the write done; the prompt back with `response_errors` is a refusal;
`ak-stage-access-denied` is a caller the flow does not admit (no token, or an account outside the
group). Anything but the first is `ProfileEditUpstreamError`.

**Refusals carry a stable code**, `refused:<code>: <reason>`, which core-service types
(`writeRefusalOf`, the error's `refusal`) and never reads from the prose: `malformed` and
`not_editor` are faults (logged at error), `no_account`, `not_a_person`, `superuser` and
`mark_not_alumni` are answers the account's own state explains (logged at warning).
`profile-write.contract.spec.ts` holds the codes, the name limit, the byte cap and the control
characters of both sides together; core-service's own validation (`validateProfileEdit`: names
without a control character, at most `CURSUS_MAX` = 20 cursus entries) refuses an admin's bad input
as a `400` field problem before MiConnect would call it malformed, and the spec proves the biggest
edit it accepts fits the cap.

**The allowlist, decided inside one transaction under the target's row lock**: `changes` is at most
16 KiB of UTF-8, strict JSON (no `NaN` or `Infinity`, no nesting deep enough to exhaust the parser),
and names only `name` (no control character - C0, DEL, C1, U+2028, U+2029 - at most 201 characters:
two names of `NAME_MAX` = 100 and a space) and `attributes`; `attributes`
names only `profile` (an object whose known keys keep the types every reader relies on: `campus` a
string or null, `cursus` a list of objects, `posts` a list of strings, the names strings, `version` an
integer; unknown keys of a future version pass) and the merge mark's three keys (a string, or `null`
to remove the key); the target is exactly one account, of type `internal` or `external`, not a
superuser (no superuser group on its ancestry); a mark key is written on an `alumni-` account only;
the caller is the editor service account. The named keys are MERGED into the stored attributes, so
nothing else is written, and an edit by any other writer that takes the same row lock (the Alumni
merge policy does) is not lost; a writer that saves without it is not covered. A refusal writes
nothing and is logged at warning (`[PROFILE_WRITE]`); a write at info with the account pk and the keys
written, never the values.

**Detection** (`editor-reach.sh`, daily in the `drift` job with the RELEASED file, and in CI after the
token test): the account is the service account, not a superuser, in `miconnect-profile-editors`
alone, holding exactly its one token; every role reaching it holds no global permission beyond the
file's list and no object permission at all; the write flow, when the given file declares it (the
released file before 1.8.1 does not, and production has no flow until then), is bound exactly as
declared (one group binding, one stage, one validation policy, mode `all`); and every authentik Event the account authored
that records a write is a `model_updated` of a user through the write flow, or through `PATCH
/api/v3/core/users/<pk>/` - the older path - only while the role still holds the user-change
permission or when the Event predates the FIRST `custom_role_permission_revoked` Event for it: a
cutoff read from MiConnect's own durable state, never a clock. The first, so a hand re-grant and a
later re-revocation make every PATCH in between a finding (the safe direction). And no legitimate
PATCH can follow the revocation: the stable deploys the new core-service, which no longer PATCHes,
BEFORE it applies the blueprints that revoke. Paths in a finding show `<id>` for a pk or a uuid. Anything else is a `FINDING` (event
id, action, model kind, path; never a value) until its id is entered in `editor-reach-known.txt` with
what it was. **What the log cannot say**: which fields an older PATCH changed - authentik records the
diff only under its enterprise licence. CI proves the check red on a planted object permission, a
planted deletion, a planted PATCH past the cutoff, a second token and a second binding on the flow,
and green once they are removed; on the upgrade run, green with the PREVIOUS blueprint on the previous
instance (production's daily check until 1.8.1), exactly one revocation Event recorded, and green
with a PATCH dated before it.

**The rollout window, measured from the deploy order**: `serve-prod.yml` deploys the estate (the new
core-service, writing through the flow) BEFORE it applies the blueprints (which create the flow). For
the minutes between the two steps of the 1.8.1 stable, an admin's profile correction or "Rattacher"
answers `PROFILE_EDIT_UPSTREAM` (the executor's 404), nothing written, and succeeds once retried after
the apply. The other order would fail the OLD core-service's PATCH instead; no order removes the window
without a release in between, and the action is rare and admin-only.

**A rollback** of core-service to a release before 1.8.1 leaves MiConnect narrowed (a rollback does
not re-apply older blueprints onto it): the older core-service PATCHes and is refused `403`, so profile
corrections and "Rattacher" answer `PROFILE_EDIT_UPSTREAM`, nothing written, until core-service rolls
forward again. Re-granting the old permission by hand would restore them, and would be reported by the
daily blueprint dry run and by `editor-reach.sh`.

**Read (2026-12-07):** the `v1.8.1` stable run (release workflow, production estate deploy) printed `[miconnect-blueprints] REVOKED  80-profile-editor.yaml role miconnect-profile-editor: authentik_core.change_user`, and the daily drift run of 2026-11-30 printed `EDITOR-REACH-OK`. The one admin profile correction written from Canari on production (`[PROFILE_WRITE] written`) is a production change and is considered passed (owner, 2026-12-07).

## The Alumni SAML source: enabled, not promoted, measured (2026-11-23)

The data each source sends, and what applications receive, are on [identity-sources](identity-sources.md).

MiConnect is the Service Provider, Alumnforce (the alumni portal, run by Mevia) the Identity
Provider.

- **SP metadata**: `https://miconnect.emse.fr/source/saml/alumni/metadata/` answers `200` XML. The
  `entityID` is that same URL, the ACS is `https://miconnect.emse.fr/source/saml/alumni/acs/`
  (HTTP-POST). The slug `alumni` is in both URLs, hence never renamed. `auth.canari-emse.fr/...`
  answers `301`: hand the `miconnect.emse.fr` form only. The metadata carries no certificate: the
  source has no signing key pair, so its AuthnRequests are unsigned.
- **The entry point is `/source/saml/alumni/`** (authentik's initiate view), which answers `302` to
  the IdP's SSO URL with a `SAMLRequest`. `/source/saml/login/alumni/`, written here before,
  is a `404`.
- **The IdP's metadata** (`https://mines-saint-etienne.org/sso/saml/metadata`, read 2026-11-23):
  entityID `alumnforce-mines-saint-etienne.org`; ONE SingleSignOnService,
  `https://mines-saint-etienne.org/sso/saml/ssoservice`, HTTP-Redirect; a self-signed certificate
  (`CN=alumnforce`, 2025-02-11 -> 2035-02-11) for signing and encryption; and ONLY
  `nameid-format:transient`. The provider announced, by e-mail, a `persistent` NameID equal to the
  alumni id `af_id`, plus the attributes `af_id`, `firstname`, `lastname`, `email` and `cotisant`
  (`"1"`/`"0"` as text). **The owner chose (2026-11-23) to ask the provider nothing and to measure
  instead**: what really arrives is read from the first logins.
- **What the blueprint sets** (`30-sources.yaml`): that certificate as `miconnect-alumni-idp-signing`
  attached as `verification_kp`; `signed_response` and `signed_assertion` true; `enabled: true`,
  `promoted: false` at first (no button on the login page, only the direct entry), `true` since
  `1.8.0`; `binding_type: REDIRECT`; `name_id_policy: persistent`; the property mapping
  `miconnect-alumni-identity`, which mapped the display name from `firstname` + `lastname` (what it
  maps since `1.8.0`: [as built](#the-alumni-sso-as-built-for-180-d42-d49-owner-2026-11-23)).
- **What authentik does with each NameID format** (read in 2026.8.6's `response.py`): a `transient`
  NameID skips every flow - a temporary user `ak-<id>-transient` is created, flagged to be deleted
  at logout and after `temporary_user_delete_after` (`days=1`), so a test leaves no lasting
  account, but such a user can never be LINKED (the colle, WP8, needs `persistent`). A `persistent`
  one goes through the source flows, the username being the NameID. The SIGNATURE algorithm of the
  IdP is not bounded by authentik (xmlsec verifies whatever is declared); the `signature_algorithm`
  and `digest_algorithm` fields the CI gate checks are those of OUR requests.
- **The certificate's serial number is 0**, which `cryptography` warns about on every apply
  (`CryptographyDeprecationWarning: Parsed a serial number which wasn't positive`), announcing an
  exception "in a future release". When authentik ships that release, this certificate stops
  loading: the fix is a certificate from the IdP with a positive serial.
- **`cotisant`** was not used at first; since `1.8.0` it is read at every Alumni sign-in and decides
  MiGallery and Le Cercle after the free window (D43, [as built](#the-alumni-sso-as-built-for-180-d42-d49-owner-2026-11-23)).
- **Applied to production by hand on 2026-11-23**, with the master session's agreement and nothing
  deploying: the blueprints of the released `v1.7.3` with only this `30-sources.yaml` swapped in, a
  dry-run showing exactly the 7 changes of this source, then `apply`. Until the stable that carries
  this file, the daily `drift` job reports those 7 changes - expected, not a hand edit to undo.

**Measured on the first real login (2026-11-23)**, by a probe line in the mapping that logged
formats and names, never values, then was removed:

| What | Measured |
| --- | --- |
| NameID | `persistent` despite the metadata's `transient`; a 5-digit number, the `af_id` |
| Attributes | `af_id`, `cotisant`, `email`, `firstname`, `lastname` - plain names, no URI form |
| Signatures | the Response AND the Assertion, each `rsa-sha256` with `sha256` digests, verified against the certificate above |
| Encryption | none (no `EncryptedAssertion`; the source has no `encryption_kp`) |
| Signed in through the CAS first | `source_linked`: authentik attached the alumni identity to the account already signed in - the colle of WP8, observed |

### The Alumni SSO as built for 1.8.0 (D42-D49, owner 2026-11-23)

What [D42-D49](../profiles-and-access.md) became in the blueprints. Every row is driven in CI by
`test-enrollment-flow.py` and `test-consent-flow.py`; what only a real Alumnforce sign-in can show is
listed at the end.

| Decision | Where | What it does |
| --- | --- | --- |
| D45 both ways in | `30-sources.yaml`, `40-authentication.yaml` | `promoted: true`, and the Alumni source is in `miconnect-identification`'s sources beside the CAS |
| D46 account created through Alumni | mapping `miconnect-alumni-identity` | `username = alumni-<NameID>` (the NameID IS `af_id`, measured), `name` from the two names; the base property `email` is written by the enrolment and sent by no claim. The profile's `firstName`/`lastName` are taken as sent (`miconnect-enrollment-merge-status`), not split by capitals |
| D43 the membership read | the same mapping, `miconnect-alumni-authentication` | the mapping carries `alumni_read = {cotisant, read_on}` (Paris date) under a key of its own, because the enrolment's cursus page REPLACES the prompt's `attributes`; the enrolment stores it as `attributes.alumni`; the Alumni source's OWN sign-in flow (`miconnect-alumni-authentication`: a user write, then the login) stores it at every later sign-in, its policy `miconnect-alumni-keep-only-the-read` reducing the prompt data to that one key IN PLACE, so a CAS account is never renamed. A `cotisant` other than `"1"`/`"0"` writes nothing and logs at warning: the last read keeps its date and expires with its year |
| D47 routing page | `20-enrollment.yaml`, order 5-6 | `miconnect-enrollment-alumni-route`, bound on `miconnect-enrollment-from-alumni` (the plan's source is `alumni`): "I have a working School account" -> the redirect stage `miconnect-enrollment-alumni-to-cas` to the CAS-only sign-in `miconnect-auth-cas` (`40-authentication.yaml`), then the link flow `miconnect-alumni-link` with the authorization as `next`; the identity Alumnforce asserted is parked in the session and linked after the CAS with no second Alumnforce sign-in (owner, 2026-11-25, [sign-in paths](miconnect-sign-in-paths.md)); "I have none" -> the two usual pages. The CAS never sees it |
| D44 link step | `45-consent.yaml`, `miconnect-authorization` order 30 and 40 | see below |
| D42-D43 cotisant gate | `60-applications.yaml` | policy `miconnect-access-window-post-or-cotisant` + group `acces-<app>` on `migallery` and `cercle`, and on `mino-wiki` since 2026-11-27 (owner: the SAME policy, its own group `acces-mino-wiki`, plus a third binding admitting the wiki's `mino-*` roles, [mino-access](mino-access.md#who-may-enter-the-same-cotisant-gate-as-migallery-and-le-cercle-owner-2026-11-27)), `policy_engine_mode: any` - the shape WP5 describes (D15), for these three apps only; WP5 extends it, it does not replace it. Their providers offer no refresh grant, which would bypass it ([below](#the-refresh-grant-is-closed-on-gated-providers-181)) |
| claim `alumni_linked` | `10-mappings.yaml`, Canari's three providers | `miconnect-claim-alumni-linked`, scope `profile`: a boolean, true when the account holds a `UserSourceConnection` to `alumni`. Only Canari receives it (banner); the name is shared with core-service |
| D49 link confirmation | `30-sources.yaml` | LIVE since the source is `POST_AUTO` (read 2026-11-23): see below |
| D48 the merge, at sign-in | `30-sources.yaml`, `miconnect-alumni-authentication` order 1 | deny stage `miconnect-alumni-merge-refused` behind policy `miconnect-alumni-merge-or-refuse` (re-evaluated, `failure_result: true`): no mark on the pending user -> skipped; a mark Canari wrote (`attributes.alumni_merge_into`) that holds -> the Alumni connection moves onto the target and the duplicate is deleted in one transaction, the plan's pending user becomes the target, the person lands signed in as it; moved only if the target holds a CAS link, its name is the name Alumnforce asserts at THIS sign-in (folded as core-service's `normalizeName`), and the duplicate still carries the mark the sign-in began with (owner, 2026-11-24, D51), journalled as an Event `custom_alumni_merge` (as built, deleted with the duplicate by `gdpr_compliance`: [D57](../profiles-and-access.md#the-alumni-merge-extended-d52-d58-planned-for-183), fixed in `1.8.3`); a mark that does not hold -> nothing changes, `[ALUMNI_MERGE]` at error, an Event `custom_alumni_merge_refused`, the deny page ("contacte un administrateur"); a mark whose target no longer exists -> cleared, an ordinary sign-in. What must hold is in the blueprint's comment; `test-enrollment-flow.py` step M drives the merge, a hyphenated name, eleven refusals, a changed mark (`mark_changed`), the orphan and an orphan whose mark changed (kept) |

**The link step (D44) sits in the authorization flow, and why.** It is the one flow EVERY
application sign-in passes, and it runs signed in - which the link needs: authentik links an
Alumni identity to the account of the session that reaches the source (`handle_existing_link`). In
the CAS source's own sign-in flow the page would come after the login, so a person refusing the
block would already be signed in and walk past it at the next authorization. Rule: promo P = the
EARLIEST cursus; reminder from 1 September P+1; blocking from `max(1 February P+2, 2027-02-01)` -
the `max` IS the grace, so no launch date is written. No cursus, a link, or an impersonated session:
nothing. "Today" is the Paris date unless the plan carries a `date` under `miconnect_today`, which
only the tests put there. **The reminder shows once per MiConnect session** (owner, 2026-11-24): the
policy writes a marker into the session (`miconnect/alumni-link-reminded` = the account's pk, so
another account signing in from the same browser is reminded) when the stage is due, and an
authorization of the same session finds it and skips the reminder. It writes the same marker into
THAT authorization's plan, because the executor re-evaluates a `re_evaluate_policies` binding at
every request of the stage, "Continuer" included: without it the POST would find the session marker
and drop the page under the person's click. No clock and no account attribute: a new session (a new
browser, a sign-out) reminds again. The blocking page has no marker and shows at every
authorization. `test-consent-flow.py` (step 9) drives the three.

**The link step resumes the authorization (2026-11-25).** authentik's Source stage, which resumes a
flow after a source, is ENTERPRISE (its serializer refuses to create one without a licence). Until
2026-11-25 a signed-in person reaching the source was therefore linked and sent to their settings
page, then signed in to the application again. The mechanism that stage relies on is in authentik's
CORE, though: `handle_existing_link` hands a signed-in link to `_prepare_flow(None)` when the session
holds a flow token under `SESSION_KEY_OVERRIDE_FLOW_TOKEN`. The D49 policy now plans the small flow
`miconnect-alumni-link-done` for the account signed in and stores its token there when the link
step proposed the link, so authentik writes the link and ends on the authorization the person
started. How, the boundary and the counts per path are on
[miconnect-sign-in-paths](miconnect-sign-in-paths.md), the only copy. The blocking page also goes on
if the link was made in another tab (its validation re-reads the link).

> **DECISION (lead, 2026-11-23, REVERSIBLE): no Enterprise licence.** Since 2026-11-25 it costs no
> second sign-in to the application. **If a licence ever appears**, an Enterprise **Source stage**
> could replace the core token in the reminder and block pages of `miconnect-authorization`; the
> policies, the allowlist of the handoff gate (it recognises the bindings, not the stage type, but a
> renamed stage must follow in `CONSENT_FLOW_ALLOWLIST`) and the case table stay.

**The sign-in handoff answers the rule itself (lead, 2026-11-23, extending the terms precedent).**
core-service's handoff gate refuses `policy_bound` for any enabled binding on the application, its
provider's flows or their stage bindings - except an ALLOWLIST recognised by names
(`miconnect-reader.client.ts`): the two terms bindings, the link step's two bindings on
`miconnect-authorization` (`CONSENT_FLOW_ALLOWLIST`), and the gate on MiGallery and Le Cercle in its
exact shape (mode `any`, the policy and `acces-<app>`, nothing else). The reminder is skippable, so it
never stops a mint; the block and the gate are answered by `alumni-access.ts` and refuse
`alumni_link_required` / `alumni_cotisant_required`, each its own 403 at info, and the app then opens
the site through its MiConnect sign-in - where MiConnect shows that person the link page or why the
gate stops them, their primary path. **Two implementations of one rule, kept equal by one table:**
`libs/contracts/alumni-access.json` holds the constants (window, 1 September P+1, 1 February P+2,
the 2027-02-01 grace, the posts, Paris) and the cases; core-service's spec runs them and asserts its
constants, `test-consent-flow.py` runs them through the real flow and policy engine
(`test-blueprints.sh` hands it the file), and a case sits on each side of every date constant, which
pins the literals of these blueprints. Why two: `check_access?for_user` answers for a superuser only.
The reader gained ONE global permission, `view_usersourceconnection` (to read the Alumni link; without
it authentik silently lists the caller's own connections), proven in `test-handoff-reader.py` by use,
with its writes refused. See [sessions](../sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08).

#### The refresh grant is closed on gated providers (1.8.1)

**Why.** An application's policies decide at `/application/o/authorize/` (the policy access check
before the flow is planned). authentik 2026.8.6's token endpoint re-runs them only for the
`client_credentials`, `password` and token-exchange grants (`check_policy_access` in
`authentik/providers/oauth2/token/base.py`); the `refresh_token` grant (`token/refresh_token.py`,
`TokenView.create_refresh_response` in `views/token.py`) checks the token's provider, expiry,
revocation, DPoP binding and scopes, and mints new tokens WITHOUT evaluating any binding. A refresh
token on MiGallery or Le Cercle would therefore outlive the D43 gate - until it expires, and a
`RefreshToken`'s `session` is `SET_DEFAULT`, so it also outlives the sign-out, for authentik's default
validity of 30 days.

**What was true before (read 2026-11-25): no refresh token could be minted, by an absence.** A scope
survives only if one of the provider's scope mappings carries its name (`check_scope` in
`views/authorize.py`, `check_scopes` in `token/base.py`), and neither provider carried an
`offline_access` mapping, so no code exchange issued one (`views/token.py:151`). But both providers
listed `refresh_token` in `grant_types`, and binding authentik's managed `offline_access` mapping - one
line - would have opened it. Neither site refreshes: MiGallery, Le Cercle and Sky redeem the
authorization code (`grant_type: 'authorization_code'`) and never send a refresh grant (read in their
sources on 2026-11-25).

**The rule: a provider whose application carries a policy binding offers no refresh.** `miconnect-migallery`,
`miconnect-cercle` and, since its gate (2026-11-27), `miconnect-mino-wiki` list `authorization_code` alone (`50-providers.yaml`), and carry no
`offline_access` mapping. The grant type is refused first, at the parse, before the token is even looked
up (`token/base.py:74-76`, `invalid_grant` with the cause `grant_type_not_configured`), so a refresh token
that exists - planted, or minted under an older configuration - is refused too. A site that needs a
longer session signs in again through the authorization, where the gate decides.

**Guarded by `test-refresh-gate.py`** (run by `test-blueprints.sh`, after the apply, on the instance
itself): every application with a policy binding (expired ones included) has a provider with no
`refresh_token` grant type and no `offline_access` mapping, MiGallery, Le Cercle and MinoWiki among them (and the
Reseau console, gated by its group since 2026-11-25); a refresh
token planted on each is refused `400 invalid_grant` with nothing minted; and the control, the same token
with the grant type put back for one request, refreshes - the hole the rule closes, since the planted
token's own scope carries `offline_access` past the missing mapping. Binding a policy to another
application turns its provider red here until its refresh grant is closed too.

**And on production, daily, read-only.** Part 4 of `editor-reach.py` (the `drift` job of
`scheduled.yml`, through `editor-reach.sh`, which reads the released tree's `50-providers.yaml` beside the
`80-profile-editor.yaml` it is given) reports a `FINDING` for any provider of an application with a policy
binding that carries an `offline_access` mapping, or - once the released file closes the D43 providers,
i.e. from the stable carrying this - the `refresh_token` grant. A grant or mapping added in the admin
turns the daily job red, by name. `test-blueprints.sh` plants each (`refresh`, `offline`) and requires it red.

**The known design, for the day a site needs a refresh.** A scope mapping can make the refresh re-read
the bindings: as the provider's ONLY `offline_access` mapping, it is evaluated at every refresh that can
mint (`views/token.py:180-184` require `offline_access`, and `IDToken.new` evaluates the token's scope
mappings before anything is saved, `:196-203`, while `include_claims_in_id_token` is true), and it can
run the application's `PolicyEngine` as `check_policy_access` does and raise a class that is both a
`ControlFlowException` (re-raised by `PropertyMapping.evaluate`, `core/models.py:1262`) and a
`TokenError("invalid_grant")` (answered 400 by `TokenView.post`, `views/token.py:101`). It was built,
proven in the rig and withdrawn (review of #4087) for two caveats that must be solved first:

1. **It fails OPEN.** `get_claims` swallows every other exception as a configuration-error Event and the
   refresh succeeds, so any fault in the mapping (an import, a missing application) admits. The whole
   body must be wrapped so that ANY failure raises the refusal, and the reliance on
   `include_claims_in_id_token` and on the claims-before-save order asserted by the guard on the
   instance.
2. **A refresh validity must be pinned on the provider**, since the token outlives the sign-out
   (`SET_DEFAULT`) and authentik's default is 30 days.

**The link confirmation (D49) is live.** The owner, signed in through the CAS, reached the Alumni
entry and was linked with no page. authentik runs a SAML source's pre-authentication flow only for
the POST bindings (`InitiateView`); with `REDIRECT` it redirects straight to the IdP. So the source is
`binding_type: POST_AUTO`, and `miconnect-alumni-pre-authentication` - a page naming the signed-in
account ("Relier ton compte Alumni à ce compte MiConnect ?" (the word "lier" became "relier" on 2026-12-11)) with a box its validation policy
requires, shown only to a signed-in person - runs before the auto-submitted request. It shows on
every signed-in way to the source: the Settings > Sources "Connect" button and the direct URL. A
marker in a URL ("the link step sent them") would be read when the flow is planned, where authentik
caches a policy result per session and user, so it would silence the next direct visit. **Since
2026-11-25 the link step's link skips it**: the D44 policies
write a server-side OFFER whose nonce only the page's link carries, and the link flow turns it into a single-use
PROPOSAL; the routing page no longer goes through the source at all
([sign-in paths](miconnect-sign-in-paths.md#the-security-boundary-a-change-to-how-a-source-connection-is-created)). `test-enrollment-flow.py` drives it through `/source/saml/alumni/`:
signed in, the page names the account, refuses without the tick and then hands over to the
auto-submit towards the SSO URL; signed out, the auto-submit comes at once.

**The page's boundary: what it names and what the link attaches to.** The confirmation names the
account signed in WHEN the page is shown; authentik attaches the Alumni identity to the account the
session holds when Alumnforce ANSWERS (`handle_existing_link` reads `request.user` at the ACS). Both
moments sit inside the person's own round trip through Alumnforce, in their own browser session, so
the page confirms the person's intent for their session; which account that session holds when the
answer comes back is the person's own doing. The link shows on the account's Settings > Sources,
where it is removed.

> **READING (lead with the owner, production, 2026-11-23): Alumnforce accepts the POSTed request.**
> With the source set to `POST_AUTO` in the admin, `/source/saml/alumni/` ran the pre-authentication
> flow, showed authentik's "Redirecting" page and auto-submitted a POST to the SSO URL; Alumnforce
> answered 303 to its own login page, which has a second-factor step of its own; the assertion came
> back to the ACS, was accepted (302) and the person landed signed in on `/if/user/`. Measured on a
> cold sign-in and on a second one. Production was put back to `REDIRECT` afterwards, matching main
> then; this pull request makes `POST_AUTO` the blueprint's value, applied by the next stable.

**Owed on production, by the lead (needs a real Alumni account, a person at a browser):**

1. *Enrolment through Alumni* (after the stable): with an Alumni account that has NO MiConnect link,
   sign in with the Alumni button -> the routing page; choose "I have none" -> the two pages -> an
   account `alumni-<af_id>` whose e-mail is the Alumni one and whose `attributes.alumni` holds a
   read dated today. Delete that test account afterwards.
2. *Routing to the CAS*: same, choose "I have a School account" -> the CAS -> linked with no second
   Alumnforce sign-in, on the application. Considered read (owner, 2026-12-07: a reading needing the owner's own Alumni account is passed).
3. *The read at sign-in*: sign out, sign in with the Alumni button on a linked account ->
   `attributes.alumni.read_on` is today, the username and name unchanged.
4. *D49 after the stable*: signed in through the CAS on an account with no Alumni link, open
   `/source/saml/alumni/` -> the confirmation page naming the account -> tick -> Alumnforce -> the
   link completes ("Successfully linked"). The POST itself was read on 2026-11-23 (above).

**Before the first pre-release carrying this, the DEV smoke account and the store review accounts must not meet the link
step**: `smoke-login.mjs` answers the terms prompt and nothing else (the cross-client rig's `login.mjs` also passes the reminder since 2026-11-25), so an account with a cursus
whose promo has reached September P+1 fails the dev deploy (the reminder is a prompt it does not
answer), and a reviewer whose cursus has reached 1 February P+2 (never before 2027-02-01) is held on
the block. The accounts: the dev smoke account (`DEV_SMOKE_USERNAME`, `development` environment) and
every account of the review cohort (`SERVICE_ACCOUNT_USER_ID` on production: the reviewer and its
counterpart). Give each NO cursus and a post (`EMSE`): no cursus means no link step ever, and the post
opens MiGallery and Le Cercle whatever the date, by OIDC and by the handoff alike. A recent cursus
instead would only defer both to a date nobody watches. A data change on MiConnect, the lead's.


**The hot-path policies log nothing of their own, and the one line they cause is authentik's.**
The merge, the read, the link step and the gate policies run at EVERY sign-in or authorization, so
none has `execution_logging` (owner, 2026-11-24): it would write an Event per evaluation. Each logs
its own decisions where they matter (`[ALUMNI_MERGE]` at error or warning, a malformed `cotisant` at
warning). One line remains that is not ours: authentik's `ReevaluateMarker` logs
`f(plan_inst): binding failed re-evaluation` AT WARNING each time a `re_evaluate_policies` binding is
skipped - which is the ordinary path for the merge deny stage (no mark), the reminder (not due, or
already shown) and the block. It is authentik's level for an expected outcome, and only a patch to
authentik would lower it; read it as "this stage did not apply", never as a fault. The writes under
these policies take a row lock and write only their own keys (`select_for_update`,
`save(update_fields=["attributes"])`): the plan's copy of the account is as old as the sign-in, and
saving it whole would undo an edit made meanwhile (`test-enrollment-flow.py` step J proves a
concurrent profile edit survives).

Traps found while writing this, each measured on authentik 2026.8.0:

- **`ak apply_blueprint` exits 0 when a blueprint FAILS to apply**: it ignores the return value of
  `Importer.apply()`. `apply-blueprints.py` checks that value, exits non-zero on failure, and prints
  authentik's log lines.
- **The worker's own discovery applies a file only when its hash changes**, concurrently with anything
  else that applies it. Every file therefore carries `blueprints.goauthentik.io/instantiate: "false"`,
  and the script is the ONE applier. The same fact explains the `Default - Out-of-box-experience`
  instance: it has shown `error` since 2026-08-29, it validates cleanly today, and nothing re-applies
  it until its file changes. Applied inside a rolled-back transaction on 2026-09-30, it changes NO
  object, and `initial-setup` keeps its guard (`default-oobe-password-usable`), so re-applying it
  only resets the status.
- **`!Find`, `!Env` and `!File` resolve to null and carry on** when they match nothing. A mistyped
  name would silently clear a nullable reference, which is why the brand CSS is written inline rather
  than read through `!File`. The applier refuses any `!Find` or `!Env` that resolves to nothing,
  before it commits - and every `!Env` BEFORE anything applies, as `UNRESOLVED <file> attrs.<field>:
  !Env <NAME> is unset in the worker's environment`. Applied first, an unset one reached a
  non-nullable field as null and failed with a serializer error naming the field, never the variable
  (`'key': ['This field may not be null.']`, 2026-11-11).
- **A policy bound to a stage binding targets its `pbm_uuid`**, while `!Find` returns `.pk`, the
  child's own key. The target is therefore found on `authentik_policies.policybindingmodel`, through
  `flowstagebinding__...` lookups.
- **A policy binding may name a GROUP instead of a policy** (the `acces-<app>` groups, 2026-11-23):
  the applier's change report names such a binding by its group, and a bare binding target by its
  child (flow, stage binding or application) - checked by exact type, since a child inherits those
  accessors and an application asked for its `application` answers itself, which recursed.
- **The brand is identified by `default: true`, not by its domain**: it IS the `authentik-default`
  brand, renamed, and authentik refuses a second default.
- **`oidc_jwks` is a cache** of the CAS's keys, refreshed from `oidc_jwks_url`, so it is left out.
  Freezing it would rewrite stale keys at every release.

## WP5: the per-application gates, written disabled (2026-12-07)

**What is in the tree.** `60-applications.yaml` defines the two expression policies of D15 and the groups `acces-<app>`:
`miconnect-profile-valid` (a profile of `version` 1 with a cursus entry - a formation and an integer year - or a post) and
`miconnect-cursus-icm` (Sky: ANY cursus of the ICM formation), and the groups `acces-sky`, `acces-canari`, `acces-jeu-bde`.
The bindings (Sky: `cursus-icm` + `acces-sky`; Canari and Jeu BDE: `profile-valid` + their group; engine mode `any`, order
0 and 1) are written `enabled: false`, so NOTHING is gated by them yet, and a disabled binding is invisible to the handoff
gate (it lists enabled bindings only). MiGallery, Le Cercle and MinoWiki keep the cotisant gate, which already carries
D15's "any valid profile" for them. The dev and local Canari applications and the Reseau console are untouched.

**Proven by CI.** `libs/contracts/app-access.json` is the table both sides run: `test-consent-flow.py` (step 8, through
`test-blueprints.sh`) runs every case through the two real policies, then through Sky's binding switched on (and restored),
and asserts no enabled binding on the three applications; core-service's `alumni-access.spec.ts` runs `cursusIcm` of every case
(`cursusIcmAdmits`). The handoff gate (`miconnect-reader.client.ts`, `APPLICATION_GATE_POLICIES`) now recognises Sky's
enabled shape EXACTLY (mode `any`, `miconnect-cursus-icm`, `acces-sky`, nothing else, none negated) and re-evaluates it from the
account's profile and groups, refusing `alumni_cotisant_required` otherwise; any other Sky shape still refuses
`policy_bound`. `handoff-access.spec.ts` covers both. A Sky handoff therefore keeps minting through the switch-on.

**The apply order - the lead's production steps, in this order, never reversed.**

1. Ship this tree to dev, then production, as any blueprint release (the apply is idempotent, a dry run reports the new
   objects). Nothing changes for anyone: the bindings are disabled.
2. FILL `acces-sky` first. Its members are Sky's non-ICM people today: the administrators listed in Sky's `SKY_ADMIN_SUBS`
   (those are provider-hashed ids; resolve each to its MiConnect user, Directory > Groups > `acces-sky` > Users, or one
   `ak shell` script run by the lead). ICM students need no entry: the policy admits them. Verify one non-ICM administrator
   and one ICM student with the application's "Check access" tab BEFORE the next step.
3. Only then a pull request changes Sky's two bindings to `enabled: true`, AND IN THE SAME PULL REQUEST closes Sky's refresh
   grant (`miconnect-sky` in `50-providers.yaml`: `authorization_code` alone, no `offline_access` mapping), as D43 did for
   MiGallery and Le Cercle ([why](#the-refresh-grant-is-closed-on-gated-providers-181)). Without it `editor-reach.py` (and
   `test-refresh-gate.py`) turn red by name, since a refresh token would outlive the gate: both count ENABLED bindings only, so
   the disabled bindings of this tree are green. **Effect on Sky's sessions:** Sky redeems the code once and never refreshes
   (it keeps its own session), so no session breaks; a session already open stays valid, and a person removed from
   `acces-sky` is only refused at their next MiConnect sign-in, as on the other gated sites. Read 2026-12-07: Sky's OIDC client only
   declares the `refresh_token` field of the token answer and never sends a refresh request. The release
   applies it; the next core-service boot line for `site=sky` must read `gate_bindings=2` and no warn.
4. Only after step 3 is live, a Sky pull request deletes Sky's own ICM gate (callback and `hooks.server.ts`, `SKY_ADMIN_SUBS`):
   two copies of a rule are what D15 forbids, and deleting first would open Sky to every account.
5. Canari's and Jeu BDE's `profile-valid` bindings stay disabled until the owner decides to gate them: a binding there gates
   AUTHORIZATION (an account whose profile is not valid could no longer sign in at all).

Undoing step 3 is the same one-line change back to `enabled: false`; Sky's code gate (until step 4) keeps holding meanwhile.

## OIDC flow

Authentik acts as the OIDC **Provider**; Canari's [`core-service`](../services/core-service.md) acts as the **Relying Party**:

```
Browser → Authentik /authorize (PKCE S256 + state)
  → User authenticates (login/password, SSO)
  → Redirect to /auth/callback?code=...&state=...
  → Browser POSTs code + PKCE verifier to core-service
  → core-service exchanges code + verifier for tokens (server-side)
  → core-service upserts user in PostgreSQL (sub = userId)
  → Returns { access_token (JWT HS256, 15 min), refresh (HttpOnly cookie, 30d) }
```

core-service forwards the `code_verifier` when the client sends one and publishes `oidcPkce: true` in
`GET /api/version`, which is what a client reads before it sends a challenge: a challenged code
redeemed without its verifier is refused by authentik, so the server half ships first
([legacy-compatibility](../legacy-compatibility.md#no-date-yet---an-oidc-callback-with-no-pkce-verifier)).
What authentik does with the pair is MEASURED, not assumed: `test-pkce.py`, run by
`test-blueprints.sh` on a throwaway instance, authorizes through `miconnect-canari-local` and redeems
the code the way core-service does. On 2026.8.0 (2026-10-23) a challenged code with no verifier and
with a wrong one answer `400 invalid_grant`, the right verifier answers `200` with an id_token, and a
verifier sent for an unchallenged code answers `400 invalid_grant`. core-service turns any refusal
into a `401` carrying a typed `code` (`oidcTokenRefusal`): `OIDC_PKCE_REFUSED` when a verifier was sent
and MiConnect answered `400`, `OIDC_CODE_REFUSED` when none was, `OIDC_TOKEN_EXCHANGE_FAILED` for any
other status. A wrong verifier and a spent or expired code both answer `invalid_grant`, so no finer
code can be stated truthfully; the provider's body is logged, never returned (`auth.controller.spec.ts`).

The user's `sub` claim from Authentik becomes the canonical `userId` across all Canari services (`findOrCreateFromOidc` uses `userinfo.sub` as the primary key).

## Signing in without the CAS (2026-10-23)

Two flows take a password, and both are reachable by URL: `password-login` (the test campaign, the
smoke sign-in of `serve-dev.yml` and the store review account) and authentik's own
`default-authentication-flow`. An enrolment flow is reachable by URL too. What guards each, in the
blueprints and driven by `test-password-guard.py` on every CI run of `test-blueprints.sh`:

- **`miconnect-password-refused`, a deny stage between the identification and the password**, on
  both password flows. It stops a request when either policy holds (`policy_engine_mode: any`):
  - `miconnect-password-reputation` - the address or the username has fallen to `-5`. authentik
    takes 1 per failed password and adds 1 per success, floors each (username, address) row at the
    tenant's `-5`, and expires a row after a day. A username's rows are summed across addresses, so
    five failures spread over five addresses still stop it. The cost: five wrong passwords lock that
    account out of the password flows for a day - a mistyped smoke secret does that too.
  - `miconnect-password-superuser` - the pending user is a superuser. An admin signs in through the
    CAS (`miconnect-auth`), never with a password alone. In a stage binding evaluated after the
    identification, `request.user` IS the pending user, which is what makes this a one-line policy.
  It sits BEFORE the password stage on purpose: placed after it, it would answer only a RIGHT
  password, and so tell whoever is guessing that the password was right.
- **`password-login` asks for the second factor** of an account that has one, with authentik's own
  `default-authentication-mfa-validation` (an account with no device goes through, which is what the
  review and test accounts are).
- **`miconnect-enrollment` plans only when a source handed it an identity** (`ak_is_sso_flow`, the
  policy authentik's default source enrolment carries). Opened directly, it answers access denied
  before any page.

**A flow's policy binding is found by its `policybindingmodel` row** (`[flow__slug, ...]`), the way
the stage bindings are. A `!Find` on the flow itself resolves and applies once, but never matches the
stored target again, so the second apply of `test-blueprints.sh` fails on a duplicate.

## Nginx auth_request integration

Every protected request goes through `auth_request /internal/auth/verify`:

1. Nginx calls `core-service:3012/api/auth/verify` (internal only, never public)
2. `core-service` validates the JWT from the `Authorization: Bearer` header
3. On success: Nginx injects `X-User-Id`, `X-Logged-In`, `X-Global-Admin` headers
4. Upstream services trust these headers (Nginx strips client-supplied ones on all public locations)

## Configuration

### GitHub Secrets

| Secret | Role |
|---|---|
| `AUTHENTIK_CLIENT_ID` | OIDC client ID (Canari application in Authentik) |
| `AUTHENTIK_CLIENT_SECRET` | OIDC client secret |
| `AUTHENTIK_URL` / `AUTHENTIK_ISSUER` | Authentik issuer URL |
| `MICONNECT_PG_PASS` | Authentik PostgreSQL password |
| `MICONNECT_AUTHENTIK_SECRET_KEY` | Authentik secret key |

### Authentik-side setup

Every provider, application, redirect URI and scope mapping is in
`infrastructure/authentik/blueprints/` since 2026-09-30, and a change to one is a pull request
there, never an edit in the admin UI ([above](#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30)).
Users are managed in Authentik and synced to Canari's `users` table at each sign-in.

### The applications, and who may enter each

One application per provider (`60-applications.yaml`, `50-providers.yaml`, both sorted by name). Every
provider authorizes through `miconnect-authorization` (the terms, [below](#the-terms-of-use-are-a-stage-of-the-authorization-flow-2026-10-16)),
and every issuer is `https://miconnect.emse.fr/application/o/<slug>/` (authentik's per-provider issuer,
read from the host a client asks: the old name `auth.canari-emse.fr` still answers, with ITS name in
`iss`, so a client configures the `miconnect.emse.fr` form only).

| Application (slug) | Provider | `client_id` | Who may enter | Refresh grant |
|---|---|---|---|---|
| Canari (`canari`, `canari-dev`, `canari-local`) | `miconnect-canari`, `-canari-dev`, `-canari-local` | [below](#the-three-canari-providers-and-what-each-one-lets-a-client-come-back-to) | anybody signed in (dev and local: hidden tiles, not gated) | yes |
| Cercle (`cercle`) | `miconnect-cercle` | `7s6QrKeD...` | the cotisant gate OR `acces-cercle` (D43) | no |
| MiGallery (`migallery`) | `miconnect-migallery` | `GMU5F3Dn...` | the cotisant gate OR `acces-migallery` (D43) | no |
| MinoWiki (`mino-wiki`) | `miconnect-mino-wiki` | `nep2XHic...` | the cotisant gate OR `acces-mino-wiki` OR a `mino-*` group (D43, since 2026-11-27) | no |
| Réseau MDE (`reseau`) | `miconnect-reseau` | `muAU7MIl...` | the groups `acces-reseau` (admin) and `acces-reseau-lecture` (read-only) ONLY | no |
| Sky (`sky`) | `miconnect-sky` | `JJqZZbhI...` | anybody signed in | yes |

Archives MINO (`archives`, `miconnect-archives`) is RETIRED (owner, 2026-11-27): `state: absent` entries
delete its application and provider at the next stable ([mino-access](mino-access.md#archives-mino-is-retired-2026-11-27)).
A `client_id` is not a secret (it travels in every authorization URL); the client SECRETS are in no
file ([below](#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30)).

#### The Reseau console of the MDE network (owner, 2026-11-25)

The Rootz association's supervision console of the MDE network, a Python server at
`https://reseau.rootz-emse.fr/`, signs its operators in through MiConnect. What was decided, and why:

- **A confidential client with PKCE.** The console is a server: it holds the client secret and also
  sends an S256 challenge, which authentik then enforces (a challenged code is refused without its
  verifier). The client type is authentik's default, as for MiGallery.
- **The code grant only.** The application is gated by a binding, and a refresh token would outlive a
  removal from the group ([below](#the-refresh-grant-is-closed-on-gated-providers-181)); the console's
  session ends and the next sign-in passes the binding again.
- **One strict redirect URI**, `https://reseau.rootz-emse.fr/auth/callback`, no logout URI.
- **Scopes `openid`, `profile` and `name`** (the mapping `miconnect-claim-name` answers the scope
  `name`, giving `firstName`/`lastName`). **`profile` is the console's OWN mapping,
  `miconnect-claim-reseau-profile`, not authentik's managed one**, which would send the name of EVERY
  group the person belongs to: it gives `name`, `given_name`, `preferred_username` and `groups`, the
  last filtered to the console's two groups, `acces-reseau` and `acces-reseau-lecture`: the claim is how
  the console tells its admin role from its read-only one. Nothing of the profile, the cursus, the school status, the
  e-mail or any other membership (the id_token read in CI, for a member who holds another group too).
  `sub` is pinned to `hashed_user_id`, as on the three site providers. **`hashed_user_id` is not
  pairwise**: the same person has the same `sub` at every provider of this instance, so two services
  could join their records on it. Accepted (lead, 2026-11-25, on the security review): authentik
  2026.8 offers no pairwise subject mode, and every other mode it offers (uuid, username, e-mail) is
  as stable across services and more readable.
- **The groups `acces-reseau` and `acces-reseau-lecture` alone admit** (two roles since 2026-12-01,
  owner: admin and read-only): one group binding each, orders 0 and 1, no expression policy, engine
  mode `any`. It was `all` while there was one binding (with one binding they agree, and under `all` a
  binding added later could only narrow who enters); with two group bindings `all` would demand BOTH
  groups, so `any`, which admits exactly their union since every binding of the application is a group
  binding. Each binding names `enabled: true` and `negate: false`, authentik's defaults,
  because an application with no enabled binding admits every account: a binding deleted, disabled or
  negated by hand is then a change the daily drift dry run reports and the next stable writes back
  (`test-blueprints.sh` plants the deletion and the disabling and reads each in the dry run).
  **No cotisant gate and no Alumni gate**: the D42-D43 gate is a rule about the ecosystem's member
  services (MiGallery, Le Cercle) and WP5 extends the SHAPE (a group `acces-<app>` per application),
  not the cotisant rule, to the others; an association's operator console is admitted by its operators'
  names alone. A person outside the group is refused at the authorization and is not shown the tile.
- **The groups are in the blueprint, their members are not.** An authentik administrator adds each Rootz
  operator to `acces-reseau` or `acces-reseau-lecture` by hand (Directory > Groups > the group > Users);
  no apply touches the membership, and removing someone takes effect at their next sign-in.
- **The terms flow, like every provider.** The notice of `45-consent.yaml` does not name the console,
  by the owner's decision (2026-11-25, [item 12](../decisions/owner-decisions-of-2026-11-25.md)): an
  internal tool for a few hand-picked operators. The full text of `/legal/miconnect` names it since its
  minor revision of 2026-11-27, which asked nobody again
  ([decisions](../decisions/owner-decisions-of-2026-11-27.md)).
- **The `groups` claim sees DIRECT membership only.** The mapping asks
  `request.user.groups.filter(name=...)` for each of the two groups, the user's own groups: a member
  admitted through a CHILD group of one of them passes the binding (authentik's group binding follows
  the hierarchy) but receives `groups: []`. Harmless while every operator is added to one of the two
  groups itself, as the step above says; since the console reads its role from the claim, operators
  added through a sub-group would need the mapping to walk the parents (`all_groups()`).
- **Its client secret** is generated by authentik when the first stable that carries the provider
  applies the blueprints, lives in MiConnect's database only, and reaches the console's host by a
  pipe, never a message ([MIGRATION](../../../infrastructure/MIGRATION.md#3-github-secrets), the row "MiConnect client of the Reseau console").

**What the console MUST check on every id_token: `aud` equal to its `client_id` and `iss` equal to
`https://miconnect.emse.fr/application/o/reseau/`**, on top of the signature. Every provider of this
instance signs with the SAME key pair (`authentik Self-signed Certificate`), so a token minted for
another application - to a person the console's group never admitted - verifies on its signature
alone; only `aud` and `iss` say it was issued for the console.

`test-blueprints.sh` asserts all of it on a built instance (`RESEAU-APP-OK`): the fields, the mappings,
the two bindings, and, driven, a person in neither group refused by authentik's access-denied answer and
not listed, a member listed and given a code redeemed with the secret and the verifier only, into an
id_token whose issuer ends in `/application/o/reseau/`, whose `sub` is the hashed user id and whose
`groups` is `acces-reseau` alone, and a read-only member given a code whose `groups` is
`acces-reseau-lecture` alone. `test-refresh-gate.py` probes its
closed refresh grant like the other gated providers'.

#### Jeu BDE: made by hand, kept, written down as it runs (owner, 2026-11-30)

An administrator created the application `jeu-bde` and its provider `miconnect-jeu-bde` in the admin
on 2026-11-29; the daily drift review found them the next day, and the owner KEPT them. They are in
`50-providers.yaml` and `60-applications.yaml` exactly as production runs them, so the repo describes
production and a later hand change to them shows in the drift dry run - not as a design of ours. They
differ from our sites, and the blueprint keeps every difference: authentik's DEFAULT
`openid`/`email`/`profile` mappings (the account's real e-mail), claims in the id_token, no policy
binding (every account may sign in), no authentication flow of its own, one strict loopback redirect
(`http://localhost:5173/auth/callback`, a development server). Its **client secret** is not named, like
every provider's: authentik generated it on production and no apply touches it - `test-blueprints.sh`
gives every provider a secret before its second apply and `test-secrets-kept.py` checks each survives
([MIGRATION](../../../infrastructure/MIGRATION.md#3-github-secrets), the row "MiConnect client \"Jeu BDE\"").
Its grants are the code AND the refresh token (`refresh_token_validity: days=30`, unlike the gated
providers whose refresh grant is closed): with no binding there is no removal from a group for a refresh
to outlive. **Sending the real address is a MATERIAL change of the MiConnect terms** (lead, 2026-11-30,
[decisions](../decisions/owner-decisions-of-2026-11-30.md) item 11), folded into the `1.8.4` stable's one
re-acceptance (version `2026-11-30`; the notice, the page and register M1 name it). Tightening it (a
real redirect, our mappings, a gate) is its owner's call.

### The three Canari providers, and what each one lets a client come back to

Read this table before touching a redirect URI anywhere: the defect below was a single row of it
being different from the other two, and nothing outside Authentik's own database could see that.

| Provider | `client_id` | Which client uses it | Authorized redirect URIs (all STRICT) | Authorization flow |
|---|---|---|---|---|
| `miconnect-canari` (pk 1) | `KyTy6F1C...` | production - web and both stores' STABLE builds | `https://canari.emse.fr/auth/callback`, `https://canari-emse.fr/auth/callback` (the old origin, below), `fr.emse.canari://callback` | `miconnect-authorization` (asks for the terms) |
| `miconnect-canari-dev` (pk 10) | `6cNHJotT...` | `dev.canari-emse.fr` - and every PRE-RELEASE build, TestFlight and the Play tester tracks | `https://dev.canari-emse.fr/auth/callback`, `fr.emse.canari://callback` | `miconnect-authorization` (asks for the terms) |
| `miconnect-canari-local` (pk 11) | `qqzuUBQp...` | the LOCAL estate on a workstation, and the harness APK | `http://localhost:8081/auth/callback`, `http://localhost:1420/auth/callback`, `http://127.0.0.1:1420/auth/callback`, `fr.emse.canari://callback` | `miconnect-authorization` (asks for the terms) |

Each also lists a `logout` redirect URI per web origin (`<origin>/login`) and
`fr.emse.canari://signed-out`, and runs the invalidation flow `miconnect-invalidation-signout`:
[below](#signing-out-of-canari-ends-the-miconnect-session-2026-10-14).

**The set was cut to what clients use on 2026-11-18** (owner: *"nettoyer tous les endpoints autorises
de tous les canari sur miconnect"*), on the identity provider's own record: every
`authorize_application` event carries the redirect URI it ended on, from 2026-03-30 on. Removed:
the `tauri.localhost` pair from production and dev (last seen 2026-04-25, Android builds from before
the deep link; a Tauri WebView on a phone signs in through `fr.emse.canari://callback`, and no
desktop build ships), and every loopback origin from production and dev (`1420` last used against
production in 2026-09, against dev in 2026-11 - a developer signs in through the LOCAL client), and
port `1421` everywhere (no sign-in through it since April; `strictPort` pins the dev server to 1420). **Kept on production on evidence:**
`canari-emse.fr` answers a 301 to `canari.emse.fr`, yet a browser that still runs the app it cached
there starts its sign-in from that origin, and one did on 2026-11-13; it goes when the
[estate migration](estate-migration.md) retires the origin, after the same measurement. No provider
uses a regex: every client comes back to a fixed URI. The rule is in
[durable-rules](../durable-rules.md#object-storage-and-deleting-infrastructure---docker).

**The three differ in the web origin(s) and, formerly while the terms were held out of production, in the
authorization flow - and must not differ in any other.** `fr.emse.canari://callback` is on all three because the SAME packaged app talks to all
three: a build selects its estate with `VITE_AUTHENTIK_CLIENT_ID` and an API URL, never with an
identifier. `Canari` (pk 1) carries TWO web origins since 2026-09-25, additively: `canari-emse.fr`
stays until the estate migration's browser-storage rule
([estate-migration](estate-migration.md#a-browser-cannot-follow-a-redirect-and-keep-its-state---and-the-user-took-that-cost-knowingly-2026-09-25))
lets it retire, `canari.emse.fr` was added the same way the vhost was - by hand, via `ak shell`, the
admin UI's `redirect_uris` textarea reads as a single string but the field is actually a list of
`RedirectURI` objects that must be REASSIGNED whole (`p.redirect_uris = [...]`), not mutated in
place - appending to the list `p.redirect_uris` returns and calling `.save()` silently keeps the
old value, because that attribute is rebuilt fresh from the stored JSON on every read.

**That rule covers `grant_types` too, and the two sections below are what happens when it does not.**
On 2026-09-07 `Canari Dev` differed from its siblings in BOTH fields at once, and the first fault
hid the second. When comparing providers, compare every field, not the one the symptom names.

### The one redirect URI a mobile client needs, added by hand on two providers

Both providers carry `fr.emse.canari://callback` as an **authorization** redirect URI with
**strict** matching, alongside their web entry. Both were added by hand, in the admin shell, and
this paragraph is the only record of either:

```sh
# on the Authentik host
docker exec -i miconnect-server-1 ak shell    # then set the RedirectURI on the provider, and re-read it
```

`redirect_uris` is a **list of `RedirectURI` objects** (`authentik.providers.oauth2.models`), each
carrying a `matching_mode` and a `url` - not a newline-separated text field, which is what the admin
UI shows and what a first attempt at this will assume.

**Why it was needed.** A packaged mobile client does not come back to a URL, it comes back to its
own custom scheme - `fr.emse.canari://callback`, the deep link declared in
[`tauri.conf.json`](../../../frontend/src-tauri/tauri.conf.json). A phone whose provider does not
list that scheme reaches the IdP, authenticates, and is refused at the last hop with Authentik's own
**"Redirect URI Error"** - a message that names the provider's configuration and not the client,
which is why it reads like an app fault and is worth recognising on sight.

**`Canari Dev` cost a real tester a login, and the shape of the mistake is worth keeping.** Until
2026-09-07 it listed `fr.emse.canari.dev://callback` instead: a scheme NOTHING in this repository
declares. `tauri.conf.json` has identifier `fr.emse.canari` and the deep-link plugin registers that
one scheme only, so the dev provider was waiting for a callback no build could ever send. A
TestFlight tester on the pre-release build 1600401 was refused three times on 2026-09-06 - visible
in `docker logs miconnect-server-1` as `400` on `/application/o/authorize/` with
`client_id=6cNHJ...` and `redirect_uri=fr.emse.canari://callback`. The dead `.dev` entry was
DELETED in the same gesture that added the real one: left in place it tells the next reader that a
`.dev` scheme exists.

**And the fix belonged here, not in the app.** Making the dev build answer to `.dev://` would need a
separate bundle identifier (`fr.emse.canari.dev`), hence its own provisioning profile, its own App
Store record and its own scheme declaration. That is not the shape of this ecosystem, where the dev
and prod builds share the identifier and differ only by `client_id` and API URL. Sharing the
identifier also means the two apps cannot coexist on one phone, so reusing the scheme creates no OS
routing ambiguity.

**The second package id was decided on 2026-09-15 and DROPPED on 2026-12-07 (owner: not useful)** ([dev-environment](dev-environment.md#9-a-pre-release-cannot-measure-production-state---the-second-package-id-dropped-2026-12-07-owner-not-useful)); the shared-identifier statement above is the CURRENT state and stays so.

**Why none of this weakens the separation `infrastructure/.env` exists to enforce.** The danger that
split is aimed at is a page served from one estate obtaining tokens for another. Every provider here
is **confidential**: an authorization code handed to the custom scheme is worthless without the
client secret, which only that estate's backend holds. So the addition widens what may RECEIVE a
code on one client, never what may exchange one, and it grants nothing on any other client.

**It is a hand mutation on a production box, so it is owed to the restore path.** It lives in
Authentik's Postgres and nowhere else, exactly like the login CSS below: a restore from a backup
taken before **2026-09-04** (`Canari Local`) or **2026-09-07** (`Canari Dev`) brings it back
missing, and the symptom is the "Redirect URI Error" above rather than anything that names a
redirect URI. Re-add it on BOTH providers after any restore that predates those dates.

**What guards the app half, and what guards nothing.**
[`frontend/src/lib/mobile/oidcRedirectScheme.test.ts`](../../../frontend/src/lib/mobile/oidcRedirectScheme.test.ts)
asserts that the scheme `oidcRedirectUri()` builds is one `tauri.conf.json` actually declares. It
would have failed the day somebody wrote `fr.emse.canari.dev` expecting the app to follow. It
cannot see Authentik's database, which does not live in this repository - this page is the only
thing that protects that half.


### `Canari Dev` permitted NO grant type, so dev login was refused for everybody - fixed 2026-09-07

**Measured, not suspected.** `OAuth2Provider.objects.get(pk=10).grant_types` was `[]`. `Canari`
(pk 1) and `Canari Local` (pk 11) both carry the full list authentik creates a provider with:

```
['authorization_code', 'hybrid', 'implicit', 'client_credentials', 'password',
 'urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
```

`check_grant` in `authentik/providers/oauth2/views/authorize.py` raises
`AuthorizeError(error="invalid_request")` when `self.grant_type not in self.provider.grant_types`,
and an empty list matches nothing. So EVERY authorization against `Canari Dev` is refused, on every
redirect URI - **the web one included**:

```sh
curl -s -o /dev/null -w '%{http_code} %{redirect_url}' \
  "https://auth.canari-emse.fr/application/o/authorize/?client_id=6cNHJ...&redirect_uri=https%3A%2F%2Fdev.canari-emse.fr%2Fauth%2Fcallback&response_type=code&scope=openid+profile&state=probe"
# 302 https://dev.canari-emse.fr/auth/callback?error=invalid_request&error_description=The%20request%20is%20otherwise%20malformed
```

**It was hidden behind the redirect URI defect above.** A request that fails
`check_redirect_uri` never reaches `check_grant`, so while the mobile URI was missing, this second
fault could not be seen from a phone - and fixing only the first moves a tester from "Redirect URI
Error" to "invalid_request" with no login either way. Two faults on one provider, stacked, and the
outer one masked the inner one: that is why the fix was verified by PROBE rather than by re-reading
the field that had just been written.

**A custom scheme also changes what an error LOOKS like, which is worth knowing before diagnosing
one.** Authentik reports an `AuthorizeError` by redirecting it to the client's `redirect_uri`, and
Django's `HttpResponseRedirect` allows `http`, `https` and `ftp` only. So on `fr.emse.canari://`
the redirect raises `DisallowedRedirect` and the client sees a bare **400** with no `error=`
parameter at all, while the same fault on the web URI arrives as a readable
`302 ...?error=invalid_request`. **To read the real error behind a mobile 400, replay the request
against the provider's https redirect URI.** The line to look for on the box is
`django.security.DisallowedRedirect` - "Unsafe redirect to URL with protocol 'fr.emse.canari'".

**The remedy** was to give pk 10 the same list as its two siblings, copied from pk 1 rather than
retyped, with an assertion that pk 1 and pk 11 agreed before copying either. It is a hand mutation
on a production box and is owed to the restore path exactly like the URIs above: **a restore from a
backup predating 2026-09-07 brings `Canari Dev` back with an empty `grant_types` and no dev login at
all, web or mobile.**

**What proves it, and what does not.** Re-reading the field after writing it proves only that the
write landed - it says nothing about the second fault waiting behind the first. The check that
settles it is the probe, on BOTH redirect URIs, and the answer to look for is a **302 to
`/if/flow/miconnect-auth/`** rather than any 2xx or 4xx:

```sh
CID=<the Canari Dev client_id>
for uri in "https://dev.canari-emse.fr/auth/callback" "fr.emse.canari://callback"; do
  enc=$(python -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$uri")
  curl -s -o /dev/null -w "$uri -> %{http_code} %{redirect_url}\n" \
    "https://miconnect.emse.fr/application/o/authorize/?client_id=$CID&redirect_uri=$enc&response_type=code&scope=openid+profile&state=probe"
done
```

Run it against any provider on this box after touching it. It needs no account, no secret and no
device, and it distinguishes all three failure shapes: a `400` with `DisallowedRedirect` in the log
(mobile scheme, some other fault), a `302 ...?error=<code>` (the fault, readable) and a `302
/if/flow/...` (the provider is willing, and what is left is the user's own credentials).

### And a THIRD field on pk 10 differed - it had no `authentication_flow`, fixed 2026-09-08

The rule above ("compare every field, not the one the symptom names") held a third time.
`Canari Dev` was the only one of the seven providers on this box with
`authentication_flow_id IS NULL`, so a dev login did not enter `miconnect-auth` and met a
username/password form instead of CAS - which is what the `login_failed` events against that
provider are. All seven now pin it explicitly, copied from pk 1.

**That pin is worth asserting**, and it is one query:

```sql
select p.name from authentik_core_provider p where p.authentication_flow_id is null;
-- must return zero rows
```

An unpinned provider falls through `PolicyAccessView.handle_no_permission` to
`ToDefaultFlow.get_flow` (`authentik/policies/views.py:101`), which returns **the BRAND's**
authentication flow rather than the provider's - so it silently authenticates against whatever the
brand happens to point at.

## Login page branding

**The login CSS is `branding_custom_css` in `infrastructure/authentik/blueprints/70-brand.yaml`, the
ONLY copy since 2026-09-30.** It was `infrastructure/authentik/custom-login.css`, pasted into the
Brand by hand or through `ak shell`. That file was deleted the day the brand became a blueprint: it
was byte-identical to the live field (13164 characters), and the next stable release applies any
edit. The paragraphs below keep the procedures that are still true (preview over CDP) and the
history of each rule.

Two failure modes worth knowing before touching it again: a `z-index: -1` decorative element needs
its parent to actually establish a stacking context (`isolation: isolate`, not just
`position: relative`) or it paints behind the whole page instead of just behind its own sibling;
and an external `@import` (e.g. Google Fonts) can silently no-op under Authentik's default CSP,
which blocks it - self-hosting is the fix if an exact custom font is needed.

**Red triangles flashing between stages were an unstyled icon, not a validation error** - settled
by decoding a Firefox profiler capture's screenshot markers (not just reading its metadata: a
truncated export holds none of this and looks identical to a healthy one). Navigating from one
flow to the next (`default-invalidation-flow` -> `miconnect-auth`) reloads the document while the
flow's JS chunks are still loading; for one frame, up to four `pf-c-alert__icon >
i.fas.fa-exclamation-triangle` (Authentik's danger alert icon) rendered at their unstyled intrinsic
size - each roughly a third of the card's height - before the stylesheet that normally constrains
icon size had applied. The CSS now bounds that icon unconditionally rather than racing the load
that used to size it, so the race is removed rather than hidden: a genuine, persisting alert still
renders, at its correct size.

**A page-level rule reused on an inner element stretches the element, not the page** - the
`redirect_uri` error page reported 2026-09-25 as "not centered, huge empty space" had
`min-height: 100vh` plus flex-centering applied to `.pf-c-login` (correct: it is the page wrapper)
AND to `ak-flow-card`/`.pf-c-form__group` (wrong: they are the card's own content, so the SAME rule
stretched the card itself to full viewport height, leaving its short content pinned near the top
with empty space below it). Fixed by keeping the sizing/centering on `.pf-c-login` alone and giving
the inner elements only the dark background they needed. Same date, a first-connection
(enrollment/user-write) stage reported black text on this dark background: the light text-color
rule was gated on `input[type='text'|'password'|'email']`, so a field with no `type` attribute or a
`type` this list didn't name never got it even though it did inherit the dark background from
`.pf-c-form-control`. Fixed by matching `input`/`textarea`/`select` by tag rather than by `type`,
the same "stop scoping, cover the whole flow" fix already applied to the submit button above.

**The same report came back on 2026-11-10, and its cause was the THEME, not a selector.** The brand
had no `attributes.settings.theme.base`, so authentik ran `automatic`: a browser in a LIGHT colour
scheme got PatternFly's light tokens, and every component this CSS does not name kept the light ink
`#151515` on the dark page. Measured on a throwaway instance built from the real blueprints (the
enrolment prompt stages bound to a preview flow, nothing created on production): the campus radios,
the four status checkboxes and the five formation radios at **1.02:1** on the phone page and 1.10:1
on the card; the locale icon 1.02:1; in BOTH schemes the required asterisk (`#c9190b`) at 3.09:1 and
the promo placeholder at 3.43:1 (3.31:1 on the card). A dark scheme read every label at 17:1, which
is why the 2026-09-25 fix looked complete from a dark-mode phone. The fix is `theme.base: dark` on
the brand (this CSS draws a dark page and nothing else, so authentik is told so, and every present
and future component gets its dark ink), plus `--mc-danger` for the asterisk and the muted token for
placeholders. After: 0 elements under threshold on both prompt stages, light and dark, phone and
desktop; labels 17.17:1, asterisk 7.26:1, placeholder 6.72:1 at worst (the card). **The rule: check a flow page in BOTH colour schemes** (`emulate` over CDP), since
a dark design over an `automatic` theme breaks only in the scheme its author was not using. The pin
also darkens the admin interface, which is the same brand.

**Checkbox rows read as ONE left-aligned row (2026-11-22).** The card centres by inheritance, and
`.pf-c-check` / `.pf-c-radio` sit in no `.pf-c-form__group`, so a row inherited `text-align: center`:
on the terms stage (390 px) the box hugged the left edge, its long label centred in the narrower
column beside it, and the helper "Obligatoire." - a `<p>` PatternFly auto-places in the box's own
narrow column - fell under the box. Driven on a throwaway instance built from the real blueprints
(`password-login`, then `/application/o/authorize/`; a preview flow bound to the enrolment
`-ask-affiliations` stage for the four checkboxes): after, box and label are one row, the helper
sits in the label's column, the row spans the card like the paragraph above it, which is now
left-aligned (a six-line centred block has a ragged edge on both sides). The empty second helper
`<p>` authentik always renders is hidden. Selectors stay bare compound ones (they must match inside
the stage's shadow root); logo, titles and buttons stay centred. Contrast is untouched: no colour
changed.

**`.pf-c-login` is a GRID in this Authentik, and overriding its display is what clips the card on a
phone** (measured on the Mi 9T, 2026-09-25). The `display: flex` above turned `ak-locale-select`,
the header, the card and the footer into ONE ROW; on the error page that row outgrew a 393 px
viewport and `overflow: hidden` cut the card's left edge. Removed by #1098 and LIVE since
2026-09-25 - the error page was re-measured signed in on the Mi 9T: grid, header, card and footer
stacked. The #1081 fixes this page called unpasted were already live: the live CSS read back that day
differed from the file by the #1098 lines only.

**The source list ran past the card, and the divider ran to its edge (2026-12-13).** Read on the public pages (identification, password, the fallback and enrolment refusals, the 404) at 360, 768 and 1280 px, driving headless Chrome over CDP and swapping the page's brand stylesheet for the new one before anything shipped. The identification stage draws its buttons in a `<fieldset class="pf-c-form__group">` inside the stage's own shadow root, where the ancestor-scoped `.pf-c-login .pf-c-form__group` rule never matched: the fieldset kept PatternFly's 3rem side padding on top of the body's, and its default `min-width: min-content` let the longest label size it (457 px in a 302 px column on a phone, 489 px in a 418 px card), so the buttons sat 48 px right of the title and were clipped by the viewport. The footer's divider was edge to edge while header and body kept their own paddings. After: one `--mc-inset` token (3rem, 1.5rem on a phone) for header, body and footer, a bounded fieldset and wrapping button labels; 0 elements outside the card at all three widths on identification, password and fallback. **Rule: a selector that names a Shadow DOM ancestor matches nothing in a stage's own root, so a layout fix is checked against the stage that renders it, not the login stage it was written for.** Still open: the consent, MFA and recovery stages (behind a sign-in) and a screenshot check that guards the layout ([backlog entry](../backlog.d/authentik-and-identity-provider-operations.md#p2---audit-every-authentik-miconnect-screen-clear-readable-and-consistent-at-every-screen-size-2026-12-13)).

**Applying a CSS change is a release**, since 2026-09-30: edit `70-brand.yaml`; the pre-release
dry-run prints the change, and the stable release applies it. Then check a flow page on a phone
before calling it done. Until that day it was done through `ak shell` in `miconnect-server-1`. **A
layout change is previewed BEFORE it is applied**: swap the
page's brand stylesheet in a real browser over CDP (`adoptedStyleSheets` / the `<style>` holding
`--rootz-cyan` or `--mc-surface`, `replaceSync` with the new file) - nothing on the server moves,
and the flat redesign of that day was iterated that way on the Mi 9T.

**The flat pass (2026-09-25).** The card is one solid tonal fill (`--mc-surface`) with a hairline
border, no blur, no gradient, no shadow; every `.pf-c-button.pf-m-primary` - `a` included, which is
why "Retourner a l'accueil" had kept PatternFly's blue - is a flat accent fill; on a phone
(`<= 600px`) the card frame goes, Google-style, and the content sits on the page with a 24 px gutter
(the framed card had 17 px of margin). Two defects found on the way: the logo is `img.branding-logo`,
which the old `.pf-c-brand` rule never centred (10 px left, 105 px right), and the header is a FIXED
120 px with 64 px of top padding, so a taller logo spills onto the title. Effects on the error page
after the pass: 0 glow, 0 blur, 0 gradient on components; the background blobs stay (identity). A rule that changes a PatternFly wrapper's `display` has to be checked
against every flow LAYOUT that reuses the wrapper, not just the login stage it was written for.
The flat file on `main` (#1102) is LIVE since 2026-09-25 evening, applied through `ak shell`; the
signed-out fallback flow on the Mi 9T reads 0 glow, 0 blur, 0 gradient, frameless and centred.

## Signing in to MiConnect lands on Canari, and admins keep the admin UI (2026-09-25)

The user asked that signing in to Authentik itself go to Canari by default. The brand's
`default_application` was ALREADY Canari and did nothing: authentik only redirects a user whose
`type` is external or a service account (`authentik/core/views/interface.py`, both
`BrandDefaultRedirectView` for `/` and the user interface's `redirect_to_app`), and every MiConnect
account was `internal` - `miconnect-enrollment-write` created them so. Changed that day, with the
user's go-ahead:

- every account that is internal AND in no superuser group becomes `external`; the admins stay
  `internal`, so the IdP's admin interface still opens for them, unredirected - that
  is the bypass;
- `miconnect-enrollment-write.user_type` is `external`, so a new sign-up lands on Canari too;
- the Canari application's `meta_launch_url` is `https://canari.emse.fr` (it named the old apex).

An external account cannot open authentik's user interface at all (profile, sessions): it is sent
to the default application every time. **Rollback**: set those accounts back to `internal` - the
list of primary keys was printed by the script and kept out of this public repo - and the
enrollment stage back to `internal`. Anything that grants admin must go through a superuser GROUP,
since the predicate that kept the 5 internal was group membership.

## Signing out of Canari ends the MiConnect session (2026-10-14)

**The user's decision**, after the Mi 9T could not reach the user's own account: Canari's sign-out
revoked Canari's session and left MiConnect's cookie alive, so the next "Se connecter" was answered
silently by the account that had just left. A sign-out somebody CHOSE now also ends the MiConnect
session through OIDC RP-initiated logout. The client half is `leaveSignedOut` in
[auth](../frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14).

**What authentik 2026.8 does with it** (read in `authentik/providers/oauth2/views/end_session.py`
and `authentik/flows/stage.py` at the `version/2026.8.0` tag, not assumed):

- `/application/o/<slug>/end-session/` runs the PROVIDER's `invalidation_flow`, then appends
  `SessionEndStage`, which redirects to `post_logout_redirect_uri` when one was accepted.
- **`default-provider-invalidation-flow` is stageless**: it forgets the provider's tokens and shows
  "You've logged out of Canari" - the MiConnect session SURVIVES. So the three Canari providers run
  `miconnect-invalidation-signout` (`40-authentication.yaml`), which binds authentik's own
  `default-invalidation-logout` (a `user_logout` stage).
- **`canari-passing-leave`** (`40-authentication.yaml`, 2026-12-04) binds the same logout stage, then
  a static redirect stage to the school CAS's logout. Named by no provider: only a passing
  computer's sign-out reaches it by URL, when MiConnect's end-session cannot come back
  ([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).
  `test-end-session.py` drives it and pins that no stage asks anything.
- **The brand names its logout, `default-invalidation-flow`** (`70-brand.yaml`, 2026-12-04). Left
  unset, `/flows/-/default/invalidation/` takes the first invalidation flow by slug the request may
  run (`ToDefaultFlow` -> `Flow.with_policy`, ordered by slug) - which `canari-passing-leave` would
  have become, signing every user out of the CAS. `test-end-session.py` asserts the resolution.
  **Naming it is also a fallback for providers, and that changes one case**: in the pinned
  `2026.8.6` image, the OIDC end-session view takes `provider.invalidation_flow or
  brand.flow_invalidation` (`end_session.py`, and the same expression in SAML SLO `sp_slo.py` and
  WS-Federation; the LDAP unbind slug and the session-end page's "sign out of authentik" link read
  the brand flow too). A provider with NO invalidation flow, which answered `404` while the brand's
  was unset, now runs `default-invalidation-flow` - a full MiConnect sign-out. Every
  blueprint-managed provider names its own (`50-providers.yaml`: the three Canari providers
  `miconnect-invalidation-signout`, the wiki `miconnect-invalidation-mino`, the five others
  `default-provider-invalidation-flow`; the archives entry is `state: absent`), so none is
  affected. Providers made by hand outside the blueprints were not listed: production was not read
  for this.
- **A `post_logout_redirect_uri` is refused without an `id_token_hint`** once the provider lists any
  `logout` redirect URI, and refused unless it matches one exactly (strict). The hint's expiry is
  NOT checked. Hence core-service returns MiConnect's id_token from `/api/auth/oidc/callback`, and
  the client keeps it for that one use ([sessions](../sessions.md)).
- **An unauthenticated request is a valid no-op**: the flow still runs and still redirects, so a
  sign-out whose MiConnect session had already expired comes back cleanly.
- The redirect is a flow-executor `RedirectChallenge`, the same hop that already delivers
  `fr.emse.canari://callback?code=` at sign-in, so a custom scheme is reached the same way.

**The `logout` redirect URIs**, all strict, in `50-providers.yaml`: `<origin>/login` for every web
origin the provider already accepts a callback for, and `fr.emse.canari://signed-out` on all three
(a host of its own, so the OIDC callback handler never reads it as a failed login; declared in
`tauri.conf.json` and the Android manifest). `oidcSignOutRegistration.test.ts` fails if a provider
loses either, or the flow loses its logout stage.

**Ending MiConnect is ending it for every application in that browser.** Sky, Le Cercle and the
wiki ask again at their next sign-in (whether the wiki and the Archives, which carry a
`logout_uri`, are also told by back-channel was not measured). And the school CAS keeps ITS OWN session: the next sign-in may go through CAS
without a password, as the same CAS account. Choosing another CAS identity is CAS's sign-out, which
an ordinary Canari sign-out does not call. **A passing-computer ending does** (2026-12-04): MiConnect's
end-session, then `https://cas.emse.fr/cas/logout`, which answers on its own page (it follows no
`service` return); the Alumni (SAML) session is not ended
([visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04)).

**Applying it is a production write to the identity provider, owed to the user.** Like every
blueprint change it is applied by the next STABLE release; a pre-release only dry-runs it. Until it
is applied, a client that sends a sign-out through end-session meets a provider with no `logout`
redirect URI: authentik then ignores the return address and STOPS on its "Tu es déconnecté" page
(inside the Custom Tab on a phone), and the MiConnect session is not ended. So a pre-release
carrying the client half to testers needs the blueprints applied first, by hand, from the merged
`main`:

```sh
AK_REMOTE="ssh <production-host>" bash infrastructure/authentik/apply-blueprints.sh dry-run
AK_REMOTE="ssh <production-host>" bash infrastructure/authentik/apply-blueprints.sh apply
```

Applied early it changes nothing for the clients in the field: no shipped build calls Canari's
end-session.

## One language: French, in the ecosystem's "tu" (2026-09-25)

Flow titles and prompt labels are rows in authentik's DB, not locale strings, so the French locale
never translated them. Fourteen flow titles and eight prompts were set that day through `ak shell`
(every replaced value printed first, for rollback): "Connexion à MiConnect", "Redirection vers
%(app)s", "Tu es déconnecté de %(app)s.", "Bienvenue sur MiConnect ! Choisis un nom d'utilisateur.",
"Modifier tes informations", "Mot de passe", "Nom d'utilisateur", "E-mail", "Langue"... and the
promotion prompt's "(où année ..." became "ou". **The register is "tu"**, like Sky, Le Cercle and the
custom error text of this very flow - a first pass in "vous" was corrected the same evening.

`miconnect-auth.denied_action` is `continue` (was `message_continue`): opening the flow while
already signed in no longer stops on "Le flux ne s'applique pas à l'utilisateur actuel". Not yet
observed signed in on a phone.

Deliberately left:

- **"Elève" keeps its missing accent as a VALUE, and the label can be fixed alone (read
  2026-09-27).** The `is-student` expression policy compares `custom_statut == "Elève"`, and
  `Merge attributes` copies it into `school_status`, which the applications receive, so the value
  must not change. But authentik 2026.8 takes a choice as `{"label": ..., "value": ...}` as well as
  a bare string (`stages/prompt/models.py`, where the choices are built). So the prompt `School Worker`
  (`custom_statut`, stage `Request School Status`, flow `miconnect-enrollment-cas`) can show
  "Élève" and still submit "Elève". Its placeholder expression is today
  `return ["Elève", "Personnel de l'école"]`, and the change is
  `return [{"label": "Élève", "value": "Elève"}, "Personnel de l'école"]`. **Written
  2026-09-27 with the user's go-ahead**, guarded on the old expression, and `get_choices()` read
  back returns the label/value pair. Nobody has watched an enrolment render it yet. **Retired by WP2
  (2026-10-01): the prompt is gone, replaced by the checkbox page; `"Elève"` is now only a VALUE
  that `miconnect-enrollment-merge-status` writes into `school_status`, for the legacy claim.**
- **"Go back"** on the access-denied stage is authentik's own UI string, untranslated in its French
  bundle (2026.8); nothing in this DB carries it.
- **The static prompt `Alumni Force Link Continue` renders NOWHERE (read 2026-09-27).** Its only
  stage, `Force Link Alumni Notice`, is bound to no flow. A static prompt draws its
  `initial_value` ("Veuillez lier votre compte Mines Saint-Etienne Alumni...", in "vous") and never
  its label, so "ni ça" would not show even if the stage were bound. Whoever binds that stage
  rewrites the text in "tu" first.
- `initial-setup` keeps "Welcome to authentik!" - only the first admin ever sees it.

## The hand-built configuration, audited 2026-09-29

The whole configuration was built by hand in the admin UI, and nothing but the 31 DEFAULT
blueprints describes any of it. Read in full with `ak shell` on 2026-09-29 (cross-references,
orphans, logs); the user asked for it to be made clean and homogeneous.

**Applied that day, in ONE transaction, every object re-proven unreferenced before its deletion and
printed in full (the rollback):**

- Deleted, all bound to nothing: the stages `Alumni Only`, `Force Link Alumni Notice`,
  `miconnect-demande-promo-et-formation` (an older copy of `Request Promo & Formation`, sharing its
  prompts) and `Force Link Alumni`; the prompt `Alumni Force Link Continue`; the policy
  `Need Alumni Source`; the empty flow `miconnect-enroll-aluni-from-cas`. The alumni sketch they
  formed is recorded where it will be rebuilt ([profiles-and-access WP8](../profiles-and-access.md#4-the-technical-plan---validated-by-the-user-2026-09-29)),
  including the one useful fact in it: the link was a redirect to
  `/source/saml/login/alumni/` while signed in.
- **Logging out of ANY of the nine applications ended on the Archives.** A redirect stage `Archives
  MINO logout redirect` had been bound to `default-provider-invalidation-flow`, the invalidation
  flow all nine providers share. It now lives in `mino-provider-invalidation-flow`, set on
  `Archives MINO` and `MinoWiki` only; the default flow is stageless again, as its blueprint ships
  it. No application calls `end-session` today except, presumably, those two, so the reach of the
  defect was the MINO pair's siblings. (Since 2026-11-27 the stage is `miconnect-logout-redirect-mino`,
  pointed at the wiki: the archives are retired, [mino-access](mino-access.md#archives-mino-is-retired-2026-11-27).)

**Found and left, each with its reason:**

- `password-login` is reachable by URL only and is NOT dead: the test campaign signs in through it
  (`PASSWORD_LOGIN_FLOW_SLUG`, [cross-client-campaign-resume](../cross-client-campaign-resume.md)).
  Accounts without a usable password cannot use it. What guards it is
  [Signing in without the CAS](#signing-in-without-the-cas-2026-10-23).
- `miconnect-auth-fallback` is referenced by nothing inside authentik; its deny text describes the
  CAS failure below.
- The `Default - Out-of-box-experience flow` blueprint reports `error` since 2026-08-29. Harmless
  for sign-in, and it is noise. **Not a hand edit, as first read (refuted 2026-09-30)**: a FRESH
  2026.8.0 instance booted with nothing of ours showed the same `error`, its worker having logged
  "Applying blueprint due to changed file" for it twice, 1.3 s apart - two concurrent applies of one
  file. Other fresh boots reached 31 of 31 `successful`, so it is a race at boot.
- **`AUTHENTIK_LOG_LEVEL` was `debug`** in `compose.yml`: 63 % of the lines, and user e-mail addresses
  written into the log. The file now says `info` (the access log, `authentik.asgi`, is emitted at
  info). **Applied the same day**: the file copied to `<miconnect-dir>/` (the previous one kept as
`compose.yml.bak-2026-09-29`), `docker compose up -d`, both containers read back `info`, the
`/authorize` probe answered `302` to `miconnect-auth` and no warning or error followed.
- **Some CAS returns reach MiConnect with no code and no state (measured 2026-09-29, closed 2026-12-02; a request had gone
  to the DSI)**: `State check failed` on the OAuth callback, from a BARE callback URL (no `code`,
  no `state`), i.e. the CAS sends the browser to the callback without answering the authorization
  request. The first reading ("1 in 6 users") was an over-count: about half of the failures are
  non-browser callers (server-to-server probes, the school's own test of the replaced callback), the
  rest are real browsers, where the flow heals itself once on most clients and a client CAN stay out
  after repeated failures. The log stops at a NUL byte, so nothing after the container restart can be
  counted and the events table records only successes. Nothing was changed on MiConnect or the CAS.
  Closed by the owner 2026-12-02, no change on our side: [cas-callback-state](cas-callback-state.md#closed-again-by-the-project-owner-2026-12-02-no-change-on-our-side).
- The CAS source sends no PKCE although the CAS advertises `S256`; application launch URLs still name
  `mitv.fr` and `canari-emse.fr` hosts; names mix French and English (`Personnel de l'école`,
  `School Worker`, `Provider for Sky`); the Cercle's tokens live 30 s / 2 min where every other
  provider has 5 min / 30 days. **All settled by WPA-2 (2026-09-30)**, the Cercle's lifetimes KEPT by
  the user ([profiles-and-access](../profiles-and-access.md#4-the-technical-plan---validated-by-the-user-2026-09-29)).

## Database and backup

The PostgreSQL database (volume `miconnect_database_18` since 2026-10-31, `miconnect_database` before) contains all Authentik configuration: providers, applications, users, OIDC settings. It is backed up daily by [`infrastructure/backup/backup.sh`](../../../infrastructure/backup/backup.sh) as `authentik_db.sql.gz`.

### PostgreSQL 16 -> 18 (2026-10-31)

**Production's Authentik serves PostgreSQL 18 since 2026-10-31 (18.7 since 2026-12-17).** Dependabot proposed the major
(#2742); its CI never became healthy, because an 18 image refuses a mount at
`/var/lib/postgresql/data` even when the volume is empty, and would refuse a 16 cluster in any
case. The ceiling refused it too, correctly ([cicd](../cicd.md#a-major-bump-of-a-data-store-is-refused-and-which-images-may-cross-a-major-is-an-allowlist-2742-2026-10-31)),
and as that page prescribes for this database, the major moved by a person's pull request carrying
the operation. **The method is Canari's own 15 -> 18 of 2026-09-18, unchanged**
([databases](databases.md#crossing-a-major-version---the-rehearsed-procedure)): a logical dump of
the stopped estate, restored onto a NEW volume, so 18 never opens a directory 16 wrote and the old
volume is the rollback. `pg_upgrade` was not considered worth building: the database is ~370 MB, of
which half is the task log, and the restore takes seconds.

**Rehearsed first, on a copy, with the same scripts that then ran on the host**: a fresh production
dump restored into the exact 16 image digest, Authentik at the exact production digest, dummy
secrets, and a Docker network with no egress, so a worker booted on production data could not send
mail or reach a source. What the cut-over checks, in order, and refuses on:

| Check | Why |
| --- | --- |
| a snapshot before and after: the exact row count of every table (230), every sequence's value, the extensions, the collation, index and constraint counts | must be IDENTICAL; the writers are stopped, so nothing may move. The only accepted difference is `pg_constraint` gaining `contype = 'n'` rows: PostgreSQL 17 began cataloguing NOT NULL constraints |
| `pg_restore --exit-on-error` | without it a failed restore still exits 0 |
| the 18 database holds 0 tables before the restore | a reused volume is only safe when it is empty |
| health, OIDC discovery and JWKS for every application, the flow executors, the outpost and providers present, no unknown error line in either log | the instance serves, not only boots |
| a real sign-in: the password flow with PKCE, ending with a Canari core-service redeeming the code | the only check that crosses the whole chain |

**Measured on production: 60 s of sign-in downtime**, 298 snapshot lines identical, no Django
migration applied at boot (Authentik runs the same version on both majors). The 16 volume was kept
untouched as the rollback, then **retired the same day on the owner's decision**, once production had
been re-checked on 18 (health, providers, a real sign-in) and a checksummed copy of the cut-over dump
was confirmed kept off the host. It went BY NAME after the same checks as Canari's 2026-09-18: no
container referencing it, `PG_VERSION` 16. The `postgres:16-alpine` image was NOT removed - another
stack on the host still runs it. From here, the way back is the dump, not a volume.

**A first attempt rolled itself back, and the cause is a trap worth knowing.** On a FRESH volume
the postgres entrypoint starts a temporary server to initialise the cluster, listening on the unix
socket only; `pg_isready` over the socket answers "accepting" from it, then "rejecting" a second
later while it shuts down. The rehearsal had won that race by timing; production lost it, the
script failed before any restore, and the rollback brought 16 back. Readiness is now read over TCP
(`pg_isready -h 127.0.0.1`), which the temporary server never answers, three times in a row. The
compose healthcheck still probes the socket, and is safe only because its first probe comes 30 s
after start ([durable-rules](../durable-rules.md#object-storage-and-deleting-infrastructure---docker)).

**What this did NOT do**: retire the ceiling's refusal of `postgres` (the next major is this
operation again), upgrade Authentik itself, or touch any other instance.

### Moving the PostgreSQL build (same major)

No release deploys this container: it is a hand step, in a window the owner picks. Sign-in is cut for
about 5 seconds (measured 2026-12-17, 18.6 -> 18.7); people already signed in notice nothing.

1. Pull the new digest, and run `postgres --version` from it: the major must be the one in the volume.
2. `pg_dump -Fc` to a private folder, read back with `pg_restore --list`.
3. Copy `compose.yml` aside, change the one `image:` line, `docker compose config -q`, then
   `docker compose up -d --no-deps --dry-run postgresql`: it must name `postgresql` alone.
4. The same command without `--dry-run`. Ready means three `pg_isready -h 127.0.0.1` in a row; if not,
   put the copy back and run it again.
5. Check health, OIDC discovery and JWKS of the applications, and ONE real sign-in to its token. The
   worker logs one `OperationalError` at the cut, and none after.
6. The digest goes into `infrastructure/authentik/compose.yml` by pull request, with the image-scan
   allowlist entries only the old build needed.

Restore: `./infrastructure/backup/restore.sh --latest-from-mitv --yes` (restores `authentik_db` alongside Canari data).

**THE USER COUNT IS A LIVE POPULATION AND IS NEVER EVIDENCE OF ANYTHING.** Two readings taken hours
apart on 2026-09-02 gave 465 and then 511, which was chased as a discrepancy after two test accounts
were created; a third gave 517. There is **no LDAP source** (`LDAPSource.objects.all()` is empty) -
real people are enrolling continuously, several in the hour that was measured. So a count is a
snapshot of something moving: compare identities, never totals, and if a total must be quoted, quote
the instant with it. Every account was `type=internal` until 2026-09-25, when all but the admins
became `external` ([above](#signing-in-to-miconnect-lands-on-canari-and-admins-keep-the-admin-ui-2026-09-25));
read 2026-09-29: almost every account `external`, the admins `internal`. What each account declared at enrolment, and what the applications
decide from it, is measured on [profiles-and-access](../profiles-and-access.md#1-what-exists-today-measured-on-production-2026-09-29-1436-utc).

## See also

- [`services/core-service.md`](../services/core-service.md) - OIDC callback, JWT issuance, auth verification
- [`architecture.md`](../architecture.md) - Auth flow diagram, per-request auth
- [`infrastructure/nginx.md`](nginx.md) - `auth_request` configuration
- [`infrastructure/backup.md`](backup.md) - Backup and restore procedures
- [`infrastructure/MIGRATION.md`](../../../infrastructure/MIGRATION.md) - Server bootstrap and migration
- [`cas-callback-state.md`](cas-callback-state.md) - a CAS sign-in that returns with no `code` and no `state`: cause, setting, measurements

## The terms of use are a stage of the authorization flow (2026-10-16)

**Decision (user, 2026-10-16):** signing in through the CAS or the Alumni source is a consent to the
collection of name and first name, as one required tick, for new AND existing accounts.

> **THE HOLD ON PRODUCTION WAS LIFTED ON 2026-11-20** (it was held 2026-10-17 to 2026-11-20, and per
> provider since 2026-11-18). `blueprints/45-consent.yaml` builds the flow on every instance, and
> `50-providers.yaml` names it as the authorization flow of **every provider** (eight then, nine with
> `miconnect-reseau` since 2026-11-25, eight again since `miconnect-archives` was retired on 2026-11-27: `-canari`, `-canari-dev`, `-canari-local`,
> `-cercle`, `-migallery`, `-mino-wiki`, `-reseau`, `-sky`), so the next stable's `apply-blueprints.sh apply` makes production ask: **a
> person sees the terms page ONCE, at their next MiConnect authorization, whichever service starts
> it, and never again for that version.** The lift came after the web reading (2026-11-17), the
> iPhone half (S9) and the Mi 9T half (S15), in the app, signed in. **The notice names every service
> and the version moved to `2026-11-20`** when the wiki Mino was added to it (it was missing from the
> list), so the six accounts that accepted `2026-10-16` are asked once more.
> **Rollback, and who may take it:** merge a revert of the pull request - the next stable's apply
> then writes the implicit-consent flow back. A hand rollback in an `ak shell` (set a provider's
> `authorization_flow` to `default-provider-authorization-implicit-consent`) is an identity-provider
> WRITE, so during the owner's absence it needs the owner's explicit yes (the standing authority covers
> restarting production or rolling it back to the last good release, not this write), **and the next
> stable's apply overwrites it unless the revert is merged first.** The flow and stages may stay, inert.
> **Which failure is open and which is closed.** OPEN: if the policy `miconnect-consent-needed`
> ERRORS, authentik skips the stage and the person is let through without the page; the only trace is
> a `policy_exception` event (execution logging is OFF on both consent policies since 2026-11-20, which
> keeps errors and drops the per-evaluation noise), so a broken policy is found in those events, not by a
> user. CLOSED: if `miconnect-consent-validate-accept` or the user-write stage fails, the person is stuck
> on the page and no code is issued; that shows as the user's failed sign-in and, for the write, in the
> flow's `error` events. An impersonated session skips both stages by design.
> **The handoff mint follows the same text** (decided 2026-11-20 by the lead, reversible): core-service's
> gate recognises, by an ALLOWLIST, exactly the two bindings of `miconnect-consent-needed` on the
> consent flow's stage bindings (`miconnect-consent-ask`, `miconnect-consent-write`), and for those
> mints only a person whose `attributes.cgu_version` is the current version (`CONSENT_VERSION`, the
> fifth place `check-consent-version.sh` pins); anything else bound still refuses `policy_bound`, and a
> person on an older text is refused `terms_not_accepted` (403 `HANDOFF_TERMS_NOT_ACCEPTED`) until they
> authorize once through MiConnect. **That refusal is EXPECTED and population-wide:** right after a stable
> that ships a terms version, almost every account is in it for weeks (until its next MiConnect
> sign-in), so it is logged at INFO on the server (`[HANDOFF] refused class=terms_not_accepted`) and at
> info, once per open, in the app - never at warn - and the site opens plainly. **The allowlist trusts
> NAMES, not content:** the reader account cannot read a policy's expression, so "this is the consent
> policy" means a policy of that name (names are unique) on stage bindings of those names; whoever can
> rewrite the policy can rewrite what it asks, which is already an administrator. The binding is matched
> by asking each consent stage binding alone (`target_in`), because a binding's own `target` field is not
> the id the filter takes (it never matched on a real authentik, CI 2026-11-20).
> Without it, binding migallery, sky and cercle to the flow refused every handoff mint
> ([sign-in handoff](../backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p2---one-tap-from-canari-signs-the-user-into-its-miconnect-sites-and-migallerys-notifications-go-through-canari-owner-2026-11-07-decided-canaris-half-of-the-handoff-built-2026-11-08-migallerys-flag-on-2026-11-14-le-cercles-and-skys-2026-12-03)).
> **The set is asserted twice:** `.github/scripts/tests/held-blueprints.test.sh` reads the providers
> naming the flow out of the blueprint (no Docker); `test-blueprints.sh` runs `test-consent-flow.py`
> on a built instance (fresh AND upgraded from main), which asserts the exact set (`BOUND`) and that
> production's provider stops a person who never accepted on the prompt without writing anything
> before the tick. **Holding a provider again** is removing it from `BOUND` in both tests and from
> the flow in `50-providers.yaml`, in one pull request.
> A dev account that ticks the box has accepted the same text production will show, so it is not
> asked again there. **The automated dev sign-ins answer it too**: `serve-dev.yml`'s smoke account
> ticks it once per version ([cicd](../cicd.md#the-smoke-sign-in-wp-smoke-login-decided-2026-10-18)),
> the cross-client rig's accounts tick it in `tools/cross-client-harness/idpform.mjs` (which also passes the D44 Alumni-link REMINDER, the input-less "Continuer" stage `authentik-continue`; from 2027-02-01 it is a block for an unlinked account and `login.mjs` ends with a named error), and
> `test-pkce.py` gives its probe user the current version. The page `/legal/miconnect` is published on both estates.
>
> **MEASURED IN PRODUCTION, 2026-11-22 (read-only, 26 h after the `1.7.2` stable's apply):** all eight providers
> read `authorization_flow = miconnect-authorization` (the binding survived a stable's apply, which the `1.7.0`
> one had reset), the event log shows no `policy_exception` from either consent policy since (the only two, both
> 2026-11-21 15:56Z, came from the PASSWORD stage's `miconnect-password-superuser`, another flow), and **83 accounts
> carry `cgu_version` `2026-11-20`, the text the stage stamps**: real people were shown the page and accepted it, with
> 109 `authorize_application` events since the apply and no stuck sign-in. The way to take the reading again is the
> read-only `authentik_core_provider` join on `authentik_flows_flow` (`default_transaction_read_only=on`) and a
> `GROUP BY attributes->>'cgu_version'` on `authentik_core_user`: counts only, never a name.

- **Where:** `blueprints/45-consent.yaml`, flow `miconnect-authorization`, named by the providers
  `50-providers.yaml` binds to it (above) instead of `default-provider-authorization-implicit-consent`. The enrolment flow
  would have been wrong: it runs once, at the first sign-in, so existing accounts and a new version
  of the text would never be asked.
- **State:** `attributes.cgu_version` and `attributes.cgu_accepted_at` on the account. The stages
  (prompt, then user write) are bound to the policy `miconnect-consent-needed`, which is true while
  the stored version differs from the current one - so each version is asked once, for all services.
- **The version is a literal in TWO places** in that file (the policy, the hidden prompt) and the
  `acceptedVersion` of `frontend/src/routes/legal/miconnect/+page.svelte`. A MATERIAL change of the
  text => change all three, or the stage re-asks forever / never - plus `VERSION` in
  `test-consent-flow.py` and `CONSENT_VERSION` in core-service's `miconnect-reader.client.ts`.
  `check-consent-version.sh`, the first step of `test-blueprints.sh` in CI, fails while the five
  disagree, or while the page's `updated` is earlier than the version. **A MINOR revision moves
  `updated` alone and asks nobody** (owner, 2026-11-27, [decisions](../decisions/owner-decisions-of-2026-11-27.md));
  the notice the stage shows is two sentences and the link, and changes with no version: it is read at
  every display of the stage.
- **Driven, not only applied** (`test-consent-flow.py`, run by `test-blueprints.sh` in CI): a real
  password sign-in, then `/application/o/authorize/` on every provider. It proves the notice and
  link reach the challenge, a POST without the tick is refused and writes nothing, the tick writes
  the version and an ISO date and ends on a code, a second authorization skips the page, an older
  version is asked again. **Two authentik behaviours it caught, both silent on apply:** a checkbox's
  `required` is NOT checked by the server (authentik builds it as a `BooleanField(required=False)`;
  only the browser enforces it), so the tick is checked by the validation policy
  `miconnect-consent-validate-accept`; and a HIDDEN field writes its INITIAL value - a
  `placeholder_expression` is never evaluated for the write, so the date was stored as the
  expression's source text until it became `initial_value_expression`. The hidden values are taken
  from the server-side definition, never from the POST, so a client cannot forge the version (a
  forged version and date in the POST are asserted ignored), and the write keeps every other
  attribute (`profile`, `school_status`, `promo`, `formation` asserted unchanged).
- **No flow page when nothing is owed (2026-11-29).** The owner saw the page "Conditions
  d'utilisation de MiConnect" flash at every sign-in, its title reading `d&#x27;utilisation`. It was
  not the stage: it was the flow page's LOADING CARD, which prints the flow's title before the first
  challenge arrives (`FlowExecutor.renderLoading`, `globalAK().flow.title`). Two causes, measured
  read-only on production that night:
  - **Every authorization loaded the flow page.** The four bindings were `evaluate_on_plan: false`,
    `re_evaluate_policies: true`: always in the plan, decided at execution. authentik's authorize view
    answers with the code ITSELF only when the plan holds nothing but its fulfilment stage and no
    binding carries a re-evaluation marker (`FlowPlan.requires_flow_executor`, `flows/planner.py`);
    otherwise it sends the browser to `/if/flow/miconnect-authorization/`, which skipped the stages
    server-side and redirected - after the loading card had painted. Now every binding is
    `evaluate_on_plan: true` (re-evaluation kept, for what happens once a stage IS in the plan): a
    person who owes nothing never sees a flow page. The handoff gate is unchanged (it reads binding
    names, not these flags).
  - **A plan-time decision needs fresh caches - THE DANGER IS A STALE PLAN THAT OMITS A STAGE.**
    authentik caches a flow plan per flow and account (not per session) and a policy result per
    session and account, 300 s each by default, and saving the account invalidates neither. A cached
    plan that holds a stage only costs a flash (the stage is re-evaluated and skipped). A cached plan
    that LEFT ONE OUT lets the person past it: an administrator impersonating X builds a stageless plan
    keyed on X, which X's own authorization then replays without the terms or the Alumni block; a
    session already reminded caches a plan with no reminder, which another session of the same account
    replays; a plan built before a date boundary (1 September, 1 February) replays after it. **With
    the variables missing, that staleness is not a 300 s accident but the permanent behaviour.** So
    `AUTHENTIK_CACHE__TIMEOUT_FLOWS` and `AUTHENTIK_CACHE__TIMEOUT_POLICIES` are `"0"` on server and
    worker (django's 0 = stored already expired, never served): every plan reads the account as it
    is, no clock decides. MiConnect's volume makes the uncached evaluation free; application access
    policies (the cotisant gate) are fresh too.
  - **The release puts them there, and refuses its blueprints without them (owner, 2026-11-30).** The
    host's compose file is not the runner's to write, its `.env` is (and compose hands it to server
    and worker). A stable's `serve-prod` runs `deploy-stack.sh set-caches` after the version and
    before the blueprints: both lines set to `0` in the `.env` (backed up first, rewritten in place
    like the tag line), server and worker recreated on the tag they run ONLY when that changed
    something or a container does not run with them (sign-in down about a minute, once), the deploy's
    after-checks; a failure puts the `.env` back, recreates on it and fails the job. Then
    `deploy-stack.sh caches` is the GATE: it refuses unless `docker inspect` of BOTH containers shows
    both at `0`, so the apply step, which runs only when every step above succeeded, never reaches a
    caching MiConnect. The morning preflight (gate 8's job) WARNS while they are missing (the stable
    writes them), and the daily `drift` job warns until a stable carrying this step is released, then
    fails red if they disappear. Postgres reads the same `.env` and ignores them; nothing here
    restarts it (a hand `docker compose up -d` of the whole stack would, once). **NOTHING STAGED BY
    HAND RIDES ALONG:** before it writes, `set-caches` asks the version deploy's own question
    (`refuse_unseen_changes`, step 2 of the deploy above): a difference of the environment alone, in
    declared names (the cache lines among them), is carried by its recreate and named in the log; any
    other difference is refused with the same hand step.
  - **The test MiConnect (`miconnect-test`, the pre-release's stack) keeps authentik's 300 s caches.**
    Only `serve-prod` runs `set-caches`; the test stack's host compose file and `.env` are not changed
    by any release. So a reading on dev may still meet a stale plan within 300 s of an acceptance or a
    session change - that is the test stack's state, NOT production's behaviour, and the Docker rig
    (compose.yml) runs uncached like production.
  - **Two authorizations at once in one session.** authentik keeps ONE plan per session
    (`authentik/flows/plan`): an authorization started in a second tab overwrites the first tab's plan,
    and a silent one (nothing owed) also clears it once it redirects - the first tab's flow page then
    has no plan to run. authentik's own behaviour, as before this change (two flow pages already
    overwrote each other); not fixed here, written down.
  - **The title.** `flows/templates/if/flow.html` writes `"title": "{{ flow_title }}"` into a `<script>`,
    so Django's HTML escape turns `'` into `&#x27;`, which a JS string keeps literally - not an
    encoding fault: the stored text is clean UTF-8 (read on production, no mojibake marker in any
    consent prompt). Every flow title we write uses U+2019 for the apostrophe. Of the three titles set
    by hand on 2026-09-25 that still held an ASCII one, `default-authenticator-totp-setup` is the
    configure flow of the live TOTP stage, offered under the MFA settings, so its title is now in
    `40-authentication.yaml`; `default-request` and `default-source-enrollment` are named by nothing
    on production (no source, brand, stage or binding outside their own; read 2026-11-30) and are left.

  Held by `.github/scripts/tests/miconnect-flow-shell.test.mjs` (the four flags, the two cache
  settings, no escapable character in a blueprint flow title) and driven by `test-consent-flow.py`:
  step 0 reads every flow page's served title, step 4 asserts the authorize endpoint answers with the
  code at once in the same session right after the acceptance, step 6 the same for every provider,
  step 9 after the reminder; `authentik-release.test.sh` drives `set-caches` and `caches` against
  its fake stack (written once, nothing restarted a second time, a failed recreate puts the `.env`
  back, values never printed) and asserts the step precedes the apply. **By hand, only outside a
  release:** `apply-blueprints.sh` alone must NOT be run while `deploy-stack.sh caches --project
  miconnect` fails - the blueprints without the variables are the permanent stale-plan state above.
- **Never in an impersonated session.** There `request.user` is the person impersonated, so an
  administrator was shown the terms and their tick would have landed on THAT account (driven
  2026-10-16). `miconnect-consent-needed` returns false when the session carries
  `authentik/impersonate/user`, so neither stage runs; the test impersonates through the API and
  asserts the authorization completes and nothing is written on either account.
- **The text** is `/legal/miconnect` on canari.emse.fr, hardcoded French like the other legal pages
  ([open-questions](../open-questions.md)). Controller named: Association Rootz - confirm.
- **Production reaches it** with `infrastructure/authentik/apply-blueprints.sh` (`snapshot`,
  `dry-run`, `apply`), a production write on the identity provider.
