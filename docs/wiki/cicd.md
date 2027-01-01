# CI/CD pipeline

Canari uses GitHub Actions for continuous integration and deployment. The pipeline lives in `.github/workflows/`.

## Workflows

### Package 1: opening a pull request (`ci.yml`)

**THE PIPELINE IS TWO PACKAGES, ONE PER HUMAN GESTURE** (user, 2026-09-03: _"Je veux une suite
d'evenements et d'etapes"_). This file is everything that happens when a pull request is opened;
`release.yml` is everything that happens when a release is published. There is no third file,
because a merge deploys nothing.

**It was `ci.yml` and `auto-merge.yml` until 2026-09-03** - two files listening for the SAME
`pull_request` event and never referring to each other, so the sequence a human wants to read was
split in half. The order, which the file's own header states:

| #   | job                  | what                                                                                                                                                                                       |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `changes`            | reads the modified paths and decides which of the jobs below run at all                                                                                                                    |
| 2   | the test jobs        | Rust, the four NestJS apps' real AppModule, TS, social-service's and chat-delivery's integration specs on a real PostgreSQL, frontend, the two self-test suites - in parallel, each behind its own path filter |
| 2b  | `dependency-ceiling` | ONLY on a Dependabot pull request: does a gate HERE exist that would see this update fail? A human's pull request carries no `updated-dependencies` block to decide on, so it skips        |
| 3   | `ci-passed`          | aggregates them. `success` AND `skipped` both pass. The ONE check the ruleset requires                                                                                                     |
| 4   | `arm-auto-merge`     | in **parallel** with 1-3, not after                                                                                                                                                        |

**SOCIAL-SERVICE'S `*.integration.spec.ts` RUN IN CI SINCE 2026-10-15** (`test-social-integration`,
a job in this file, not a fifth visible workflow). Each spec is gated on `SOCIAL_IT_DATABASE_URL`
and reports SKIPPED without it - and until that day nothing set it, so every one was skipped on
every pull request and `CI passed` was green for the reason that they had not run. The day the job
was written, the migration 082 spec turned out to have failed on EVERY run since its merge (#1913).
**Reproduce them locally on `postgres:18-alpine`, never 16**: CI (`ci.yml`) and both estates run PostgreSQL 18 ([databases](infrastructure/databases.md)), and some SQL uses 18-only syntax (`campus-trend.ts` reads `RETURNING OLD/NEW`), so on 16 `campus-trend.integration.spec.ts` fails 27 tests with `missing FROM-clause entry for table "new"` while CI and production are fine.
The job runs them in band against production's PostgreSQL, pinned by the digest the compose files
carry, and its last step FAILS unless jest ran as many suites as there are files on disk and skipped
none: a jest run that selects nothing is no longer a pass (the `test` scripts lost `--passWithNoTests` in WP-T2), but a gate that selects by name still needs its own count of what ran.
**PARALLEL LOCAL RUNS OF THE INTEGRATION SPECS ARE SAFE SINCE 2026-11-09** (`jest-global-setup.cjs`). One database serves every spec, and the specs are isolated by schema only - but an extension is database-wide: TypeORM's `CREATE EXTENSION IF NOT EXISTS "btree_gist"` (any DataSource whose entities include `Booking`) and `"uuid-ossp"` carry no SCHEMA, so on a database without them they landed in the FIRST schema of the spec's `search_path`, and that spec's `DROP SCHEMA ... CASCADE` took `bookings_live_no_overlap` and the UUID defaults out of every sibling spec's schema (measured with 3 workers: overlapping bookings both succeeded, 1 run in 11). CI's `--runInBand` order hid it. A jest `globalSetup` now creates both in `public` once, as production has them (migration 087); production is not affected.
**Every integration spec has a 60 s budget per test and hook, set once** by
`apps/social-service/jest-integration-budget.cjs` (selected by the same file name), not jest's 5 s:
a spec builds its schema in `beforeAll` on a server that may have just started, and on a fresh
container that took 0.17 s to 4.5 s (45 cold starts, 2026-10-22) - past 5 s every test of the file
fails as a hook timeout. A test needing more still names its own budget.
**Since 2026-10-21 the same job runs a REDIS too** (production's digest; `SOCIAL_IT_REDIS_URL`), for
`lives/live-seats.spec.ts`, selected by name and counted by the same check: its real-Redis half (the
viewer cap's atomicity, a live's viewer count, a seat's expiry) had been skipped on every run before.
`ci-passed-gate.test.mjs` asserts the image, the variable and the selection, and that every Redis
`ci.yml` runs is production's.
**CHAT-DELIVERY-SERVICE GOT THE SAME JOB ON 2026-10-22** (`test-chat-delivery-integration`,
`CHAT_DELIVERY_IT_DATABASE_URL`, same digest, same no-skip count), written with migration 034
([chat-delivery](services/chat-delivery.md#a-key-group-frame-is-stored-once-migration-034-2026-10-22)).
It also runs `seat-lock.integration.spec.ts`, the seat lock's orderings - a claim, an eviction, a
route and a send's queued rows against one per-group advisory lock - which no fake can judge
([channel-encryption](protocols/channel-encryption.md)). The gate test asserts its image, its
variable and its skip check.
**ONE spec is excluded from it, by name in both steps: `internal/account-erasure.integration.spec.ts`**,
which copies every social table out of `public` and so needs the schema `synchronize` builds; it runs
in `boot-nest-apps` right after the boot built that schema (2026-10-17, found by rebasing on the
merged account erasure: on this job's empty database it failed with "no table ... in public").
`ci-passed-gate.test.mjs` holds the rest - every job is a need of `ci-passed`, `ci-passed` keeps
`if: always()`, the aggregation refuses `failure` AND `cancelled` (run, not read), and the job's
image equals production's.

**`arm-auto-merge` HAS NO `needs:`, AND THAT IS DELIBERATE.** `--auto` hands the decision to
GitHub, which merges the instant the required check passes and never before, so arming is a
declaration of intent rather than a verdict. A job that waited for the suite would hold a runner
for its whole length and would still have to re-read the checks at the end - and a job that merges
on its OWN reading of "green" is a second opinion about which jobs matter. Measured: #332 sat armed
for the ten minutes its suite took, and merged the moment `CI passed` concluded.

**THE ONE EXCEPTION: A PULL REQUEST THAT IS ALREADY MERGEABLE IS MERGED, NOT ARMED (#3244, Canari
only).** GitHub refuses `--auto` on a pull request whose requirements are already met (#3202, marked
ready after its CI finished: "unstable status"), so the step reads `mergeStateStatus` and, when it is
`CLEAN`, `UNSTABLE` or `UNKNOWN`, merges at once with `--match-head-commit` on the judged head. **No ruleset
judges that merge**: `canari-auto-merge` is a bypass actor of ruleset `22152902` with
`bypass_mode: always` (it pushes the release bump), so a merge it makes directly is never refused for
a missing `CI passed` or a CodeQL finding. The step's reads ARE the gate, so each is strict:
`mergeStateStatus` is GitHub's evaluation of the ruleset ignoring the viewer's bypass (measured
2026-11-09: a pull request with `CI passed` pending reads `BLOCKED` to an admin, who can bypass); the
pull request must not be a draft again; and `CI passed` must be GitHub Actions' check run on that very
sha, the NEWEST of them, concluded `success` - not any app's, not one green among several. What is
left is the instant between those reads and the merge call (a re-run started on the same commit),
on a commit that was already green. `arm-auto-merge-app.test.sh` B33 pins each refusal.

**A BASE THAT MOVES UNDER THE ARMING IS A REASON TO ASK AGAIN, AND THE ONLY ONE (2026-11-14, Canari
only).** On a pull request that is already mergeable, `gh pr merge --auto` merges at once, and GitHub
refuses that merge when `main` took another one in the same seconds ("Base branch was modified",
measured on #3519, run 43605328429). The step used to treat it as final and to print a cause it had
not observed, so a ready, green pull request stayed unarmed. One attempt is now a function; the step
reads the tip of the base before and after it, **as data, never from the prose of the refusal**, and
asks again only when the pull request is still open, ready, on the judged head AND that tip changed.
Each further attempt therefore answers one observed change of that tip, there are four attempts at
most, and nothing waits. Every other refusal fails once and names what was read: the pull request's state and
merge state, whether its head moved, whether the base moved, and the `CI passed` reading when that
is what refused the immediate merge. A pull request found merged after a refusal ends the step
green. `arm-auto-merge-app.test.sh` B35 pins these with a fake whose refusal text never varies. 

**`UNKNOWN` IS "NOT COMPUTED YET", NOT AN ANSWER (2026-11-22, #3945).** Right after a base moves GitHub
recomputes the merge state and reads `UNKNOWN`; attempt 2 of #3945 failed a ready, green pull request
there. `UNKNOWN` now passes the same reads as `CLEAN` and `UNSTABLE` (open, not a draft, the judged
head, GitHub Actions' newest `CI passed` green on it) and is merged on directly: GitHub computes
mergeability synchronously on a merge request, so a real conflict is refused by GitHub with an answer,
and the ruleset never judged this merge anyway (its only required check is the one the step reads
itself). No wait, no poll. `BLOCKED`, `BEHIND`, `DIRTY` and `HAS_HOOKS` stay refusals. B33 and B35 pin it.

**THE ARMING IS GITHUB'S MUTATION, NEVER `gh pr merge --auto`: THE STEP CAN ARM, OR MERGE BEHIND ITS
OWN READS, AND NOTHING ELSE DECIDES (2026-11-14, Canari first).** `gh pr merge --auto` reads the merge
state itself and, when the pull request looks mergeable to it, sends `mergePullRequest` instead of
arming - the refusal measured on #3519 (run 43605328429, attempt 1) was signed `(mergePullRequest)` although the step had only
asked to arm. With an App that bypasses the ruleset, that merge was judged by `gh`'s reading alone,
beside the strict reads described above. The step now sends
[`enablePullRequestAutoMerge`](https://docs.github.com/en/graphql/reference/pulls) through
`gh api graphql`, with `mergeMethod: SQUASH` (the documented default is MERGE) and `expectedHeadOid`
set to the head the guard judged. That mutation arms or refuses. When it refuses, the step reads the
state as data, as before, and the ONLY merge it ever makes is the explicit
`gh pr merge --squash --match-head-commit` behind `mergeStateStatus` and its own `CI passed` read.
**What the documentation does not say**: what the mutation answers on a pull request that is already
mergeable. That it refuses is a measurement (#3202, "unstable status"), not a documented fact, and
the step does not depend on the wording: any refusal leads to the same reads.
**Observed on the first two real pull requests, both already mergeable when the step ran
(2026-11-14).** #3559, run 43637460344: the mutation was refused (`Pull request Pull request is in
unstable status`), the step logged `#3559 is already UNSTABLE and CI passed is green on eec504e... -
merging it now.` and its explicit merge landed. #3560, run 43637462313, met the same refusal and the
same read, then its explicit merge was refused, `Base branch was modified. Review and try the merge
again. (mergePullRequest)` - #3559 had just landed - so the step logged `main moved during attempt 1
(fe4a472... -> 5274f25...) and the pull request is not armed - asking again.`, and the second
attempt's mutation was ACCEPTED: `Auto-merge armed. GitHub will squash-merge #3560 as soon as CI
passed goes green.` GitHub merged it thirteen seconds after #3559. So each path was seen once: the
refusal followed by the gated merge, and the mutation arming; the retry was justified by a base tip
that had been read to move, not by a clock.
`arm-auto-merge-app.test.sh` B32 fails if a `gh pr merge --auto` comes back, and B36 that across
every case of the step none was sent, that an accepted arming merges nothing, and that a refused one
on a clean, green pull request is followed by exactly one explicit merge. **Sky, MiGallery and
Portail-etu still call `gh pr merge --auto`**: the line is a declared `# canari-only:shared`
difference until each takes this same step, in its own pull request.

**THE CEILING IS A CHECK SINCE 2026-09-03, AND THAT IS ONE HALF OF ONE MECHANISM FOR EVERY PULL
REQUEST** (user: _"le auto-merge et les CI doivent considerer toutes les PR, les miennes ou
dependabot"_). It was asked only inside `dependabot-auto-merge.yml` - a SECOND merge mechanism
beside GitHub's own auto-merge, so a Dependabot pull request and a human's took different routes to
`main`. **#309 is the case**: `postgres 15-alpine -> 18-alpine`, fully GREEN, correctly refused,
open for days.

**AND IT CORRECTS WHAT THIS PAGE FIRST SAID.** The refusal was NOT "recorded nowhere on the pull
request" - the sweep posts a `github-actions` comment naming the exact missing test, and it is a
good comment. What a CHECK adds is narrower and still worth the change: **a comment is ADVISORY.**
It is absent from the checks list, which is where a reader looks for what blocks a pull request; the
merge machinery cannot read it, so anything that armed GitHub's auto-merge would merge straight past
it; and it sat outside `ci-passed`, the one check the branch ruleset requires. Feeding `ci-passed`
is what makes the refusal BINDING - an update with no gate cannot merge by any route, armed or not.
**Measured on the rebased #309: `Dependency ceiling -> FAILURE`, then `CI passed -> FAILURE`.**

**STAGE TWO LANDED THE SAME DAY, AFTER THE BINDING HALF WAS OBSERVED and not before.** The order
was not a preference: arming a pull request whose ceiling refusal was not yet a required check
merges `postgres 18` on a green suite, which is exactly the 33 minutes of 2026-09-01. The
observation that unlocked it was `@dependabot rebase` on #309 - the only way a new job can reach an
existing pull request, since it is gated on `pull_request` - giving `Dependency ceiling -> FAILURE`
and then `CI passed -> FAILURE`.

**SO THE SWEEP ARMS AND NO LONGER MERGES**, and three things went with the merge:

| Gone                           | Why it existed                                                                      | Why it is gone                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| ~200 lines counting check-runs | to decide "is it green"                                                             | a SECOND OPINION about which jobs matter. `CI passed` is the ruleset's answer and is now the only one |
| `gh workflow run ci.yml`       | a `GITHUB_TOKEN` merge raises no `push`, so the merged combination was never tested | the App-token arming makes the merge raise it, exactly as for a human's pull request                  |
| the ceiling, and its comment   | to refuse what CI cannot judge                                                      | it is a binding CHECK now, and the annotation carries the same text the comment did                   |

**THE IDENTITY IS THE ONLY SILENT-WHEN-WRONG PART.** Auto-merge merges as whoever ARMED it, so a
`GITHUB_TOKEN` arming would raise no `push`, leave `main` without a `CI passed` check, and make
`release-preflight.sh`'s third gate refuse EVERY release - from a file that has nothing to do with
releasing. Four assertions hold it, two of them mutation-proved against exactly that swap.

**WHY THERE ARE TWO ARMING POINTS RATHER THAN ONE**, which is the one thing the "single mechanism"
goal does not get: **a `pull_request` run from Dependabot has no access to secrets** - GitHub runs
it as if it came from a fork - so the App token cannot be minted in `ci.yml` for those.
The sweep runs on `workflow_run` and a schedule, in the default-branch context where secrets exist.
One merge mechanism, two arming points, and the split is forced by where secrets live.

**AND THE SWEEP STILL HOLDS TWO PROPERTIES NOTHING ELSE DOES**, which is why deleting the file was
never the plan: CONVERGENCE (it enumerates every open Dependabot pull request, so the correct state
is reached from any starting state - seven mergeable green pull requests sat untouched on
2026-08-31 because an event-only automation acts on what it happened to catch) and STALENESS
(`lib/gate-moves.sh`, and asking Dependabot to rebuild a branch whose gates moved - the one thing
GitHub's auto-merge does not do, since it re-evaluates when the PULL REQUEST changes and never when
the BASE does).

**CLOSING A DEPENDABOT PULL REQUEST SUPPRESSES THAT VERSION, NOT THAT PACKAGE AND NOT ITS GROUP -
MEASURED 2026-09-18.** The question mattered because nine NestJS 12 pull requests were closed in ONE
batch on 2026-08-31, destroying the control case the plan had asked for (close ONE first, watch what
comes back). The answer arrived on its own: `@nestjs/schematics` 11.1.0 -> **12.0.0** was among the
closed singles (#266, #281), and when **12.0.1** was cut Dependabot proposed it again - #663 and
#666, opened and merged 2026-09-14. A closed pull request tells Dependabot "not this version";
the next version of the same package is a new proposal. **So a batch close costs nothing but the
measurement it destroys**, and the `openmls` four that were being held as a second control case are
moot: that train went in by hand as #680 on 2026-09-15, with the forward-compat gate that let it
merge.

**AND THEN STEP 6, WHICH IS WHY A RELEASE IS POSSIBLE AT ALL.** GitHub squash-merges, deletes the
branch (`delete_branch_on_merge`, set true on 2026-09-03; `--delete-branch` was passed until then
and did nothing, `gh` performing the deletion after a merge IT made and `--auto` making none, so
the flag is gone and the setting is inventoried in `infrastructure/MIGRATION.md` section 3bis with
`allow_auto_merge`, without which nothing arms at all), and
the merge raises a `push`, so this same file runs again on the merged `main`. That run is what puts
the `CI passed` check ON the commit of `main`, and `release-preflight.sh`'s third gate reads exactly
that check. An App token raises that event; `GITHUB_TOKEN` does not - so arming with the default
token would refuse every later release, from a file that has nothing to do with releasing.

Runs on every pull request to `main`, and again on every push to `main`:

| Job                  | What it checks                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rust tests**       | `cargo test` across all crates (`chat-gateway`, `call-service`, `mls-core`)                                                                                       |
| **TypeScript tests** | for each of the four NestJS services: `lint`, `format:check`, `typecheck`, `build`, `test`                                                                        |
| **Frontend tests**   | `vitest` in `frontend/`                                                                                                                                           |
| **Frontend lint**    | `oxlint` + `oxvelte` + `oxfmt --check` + `svelte-check` (0 errors required)                                                                                       |
| **Build**            | the generated sources first - [`.github/actions/build-mls-wasm`](../../.github/actions/build-mls-wasm/action.yml) then `bun run proto:gen` - then `bun run build` |
| **Call Service E2E** | `test-call-service-e2e`: the SFU binary, a throwaway coturn and two headless Chromes place an encrypted call ([call-service](services/call-service.md#the-end-to-end-call-in-ci)) |

**THE SFU'S CALL IS A JOB OF THIS FILE, AND IT RUNS ONLY WHEN WHAT IT READS CHANGED (owner decision
D3, 2026-11-01).** `test-call-service-e2e` fires on `changes`' `run-call-e2e`: `apps/call-service/`
(the harness lives in its `e2e/`), `tools/headless-chrome/`, the app's `encryption.worker.ts` and the
five `utils/` modules it and the page import, `rust-toolchain.toml` and `.bun-version`. A skipped run
is `skipped`, which `CI passed` accepts. It is a job, not a called workflow file:
`tools/ecosystem-shape/shape.mjs` refuses a workflow file it does not expect, and a job here is
already invisible in the Actions list and already a need of `CI passed`. Its coturn is a
`docker run --network host` step rather than a `services:` container, because a service container
takes no arguments and coturn is configured by its arguments alone.

**THE HARNESS SELF-TESTS ARE TRIGGERED BY THE APP'S MESSAGE FILE TOO, AND FOR TWELVE DAYS THEY WERE
NOT.** `changes` said the rig "reads its own sources and nothing else", so `tools/cross-client-harness/`
was the whole trigger. Two of those self-tests read the APP: `caption-selftest` resolves every
Paraglide key the rig spells against `frontend/messages/fr.json`, and `selector-selftest` imports
`frontend/src/lib/styles/markupSources.ts`. Both exist to catch a renamed key - so the one pull
request they had to run on, the one doing the renaming, is the one they were skipped on. #1006
rebuilt the poll composer, `channel_poll_add_option` and `channel_poll_option_placeholder` went
with it, and the rig could not compose a poll until 2026-09-24, when an unrelated workflow edit
made CI run everything and said so. The trigger now names the two app paths those tests read.
**And all of `tools/`, since 2026-11-14**: the recipe's second lint reads every directory under
`tools/`, and a pull request that edited `tools/ios-device/` alone merged a warning the gate never
saw - which then failed every later pull request that did trigger it. A trigger is what the recipe
READS, so it is `tools/` whole, and the lint configuration at the root.

**`typecheck` IS A SEPARATE STEP FROM `build`, AND THE DIFFERENCE IS THE TESTS.** `bun run build`
is `nest build`, which reads `tsconfig.build.json`; every service excludes `*.spec.ts` there. Jest
does not make up the difference - ts-jest transpiles without checking once `isolatedModules` is
set, which all four set - so until 2026-09-24 a service's own tests were typechecked by NOTHING
before the merge. One thing did check them, by accident:
`infrastructure/local/Dockerfile.social-service` compiled `tsconfig.json` where its three siblings
compile `tsconfig.build.json`. That is a gate on the wrong side of the merge. A type error in a
poll spec merged with #1006, `CI passed` went green on it, and the first thing to notice was the
`v0.18.22-alpha.1` release, whose `social-service` image build failed and stopped the pre-release.
The Dockerfile now matches its siblings, and `bun run typecheck` (`tsc -p tsconfig.json --noEmit`)
runs in CI for all four - unguarded, because a service that forgot the script is the very hole.

**The generated sources are not in git** (`frontend/src/lib/wasm/`, `src/lib/proto/canari.{js,d.ts}`),
so EVERY pipeline that ships a client builds them: `build.yml`, the three release workflows, and
`ci.yml` because the gates import them. One composite action, one pinned
`wasm-pack`, one cache key over `mls-wasm/**` + `mls-core/**` + `rust-toolchain.toml` - the
committed binary went a crypto fix stale precisely because only some pipelines rebuilt it
([mls-wasm](frontend/mls-wasm.md#why-it-is-not-committed)).

**The second trigger is what makes a merge on `main` mean something.** A pull request is tested
against its own head, so two pull requests that each pass can still break `main` between them; the
push run is the one that says whether the merged result is green. It also covers what a required
check cannot - an admin bypassing the ruleset for an emergency hotfix still gets told, on `main`,
what the bypass skipped. **THE `push` RUN ALSO BUILDS THE PRODUCTION FRONTEND, ONCE (2026-10-06)**:
the suite lints, type-checks and tests but built nothing, so the build-id defects of #1476 and #1498
(a bundle naming no commit, two ids in one output) showed only at a release tag. The
`test-frontend` job runs `BUILD_WEB=1 bun run build` on `push` only - pull requests skip it for cost -
then `.github/scripts/assert-frontend-build.mjs` checks the stamp names THIS commit, that the wasm
and protobuf module are in, and that the built server STARTS under node with no `node_modules`, as the SSR image runs it
([architecture](frontend/architecture.md#the-server-half-imports-no-package-2026-11-26)); `assert-frontend-build.test.mjs` pins each refusal and that `ci.yml`
calls it. **The same server is then ASKED for each kind of page (2026-12-05)**, because a build that compiles and a
server that answers are two facts and only the first was gated (audit of #2613, item 5): once
`ssrStartProblems` sees adapter-node's "Listening on" line, `.github/scripts/ssr-routes.mjs` asks that ONE
process (node, the temporary copy with no `node_modules`, `NODE_ENV=production`, `SOCIAL_SERVICE_URL`,
`CORE_SERVICE_URL`, `INTERNAL_SECRET` and `ORIGIN` removed from its environment) `/login`, `/posts`, `/`,
`/associations/x`, `/post/x`, `/profile/x`, `/c/join/x`, `/sitemap.xml`, `/robots.txt`, `/app-shell` and
`/_app/version.json` for a `200`, an unknown path for a `404`, and `/login` for a head whose SEO marker was
substituted. There is no second spawn, no poll loop and no ceiling of its own: the step's `timeout-minutes` is
the one bound. No backend is reachable, on purpose: the enriched pages must answer `200` with the generic head
(`serverSeo.ts`), since a page that answers `500` without a backend breaks whenever one is down. The server's own
output is printed in a collapsed group even when the gate passes, so a `[SEO] DEGRADED` line is read. `ssr-routes.test.mjs`
drives the judgement against stub servers (a `500`, an unsubstituted head, no SEO block) and the whole path through a stub
`build/`. The release does not reuse the artefact: each estate bakes its own `VITE_*` origins in
(`build.yml`), which `main`'s build has none of. **Nothing here deploys**, so a red run on `main` is a statement about the
repository and never about production, which is still serving the last release.

**THE FRONTEND SUITE IS FOUR SHARDS (2026-10-30).** Measured: `test-frontend` was 14.9 min, 13.3 of
them `vitest run --coverage`, the whole critical path of a pull request (median 14 min). The suite now
runs as `test-frontend-shards`, a 4-way matrix on `vitest --shard=i/4` (a deterministic split by
file); `test-frontend` keeps lint, type-check, format and the push-only build. Each shard repeats the
dependency/wasm/protobuf setup (about 1.5 min) instead of sharing an artefact, and uploads
`frontend-coverage-<i>`; no coverage threshold exists. `CI passed` needs the shard job by name
(`ci-passed-gate.test.mjs` enforces it). Raise N in `ci.yml` (the matrix and the `/4`) if a shard
drifts past ~5 min.

### Build and deploy an estate (`build.yml`, `serve-dev.yml`, `serve-prod.yml`)

**IT HAS NO TRIGGER AT ALL: it is `workflow_call` only, and `release.yml` is its one caller**
(user, 2026-09-02: _"Le deploiement (production, android, ios...) se fait au bump. Pas au push sur
main."_). A push to `main` deploys nothing, and there is no `workflow_dispatch` either - a dispatch
would simply be a second door. Retrying a half-failed deploy is "Re-run failed jobs" on the release
run that already exists.

**IT IS THEREFORE A JOB OF THE RELEASE RUN, WHICH HAS ONE CONSEQUENCE WORTH KNOWING:**
`gh run list --workflow build.yml` returns NOTHING. A called workflow's jobs belong to the caller's
run, so the run to read is the `Release` one, and the harness's `deploy.mjs` names `release.yml` for
that reason.

**WHICH ESTATE IS DECIDED BY THE RELEASE, NOT BY A BRANCH, AND NOT BY THIS FILE EITHER.** It is
told, as three inputs - `sha`, `version`, `prerelease` - resolved ONCE by the caller's `preflight`
job. Until 2026-09-03 it read `frontend/package.json` back off a checkout and decided for itself,
which is how three chains came to each re-derive the same fact:

| The release                     | What is deployed                                                    | Image tag it moves |
| ------------------------------- | ------------------------------------------------------------------- | ------------------ |
| `v0.15.0-alpha.1` (pre-release) | `dev.canari-emse.fr`, plus the Play _internal_ track and TestFlight | `:dev`             |
| `v0.15.0` (stable)              | production, deployed BY `:v0.15.0`                                  | `:latest`          |

1. `enumerate-services` names all eight services (no diff: every service is built every release)
2. Builds the frontend against that estate's `VITE_*` set, then every image → GHCR, each tagged `v<version>`
3. Self-hosted runner: sync `.env`, `docker compose pull`, then the database and its migrations BEFORE any application service (`deploy-environment.sh`: a service never meets a schema older than its code)
4. Every service replaced one at a time by `infrastructure/lib/rolling.sh` ([below](#a-deploy-replaces-nothing-a-member-is-talking-to)) - production by `--tag v<version>`, so re-running an old release's deploy is a ROLLBACK - across the replica lists too, because they rest naming each service by DNS ([why](#a-rollback-across-the-replica-lists)); then health checks
5. MiConnect's blueprints: a pre-release DRY-RUNS them against the production MiConnect, and a
   stable APPLIES them before `prod-released` moves. The same runner lives on MiConnect's host, so
   `apply-blueprints.sh` reaches the worker container directly. The fresh-instance gate before both
   is the CI job `test-miconnect-blueprints` ([authentik](infrastructure/authentik-blueprints.md)),
   a two-leg matrix since 2026-11-25 - `fresh` (an empty authentik, budget 40 min since 2026-11-29:
   its last ten runs took 12.8-18.1 min and two were cancelled at the old 20) and `upgraded` (main's
   blueprints first, budget 35 min, max 21.3 over the same runs) - in parallel,
   each with its own budget: as two steps of one job under 25 min the pair was cancelled at 25 once
   the editor's reach tests joined it. The job id is unchanged, so `CI passed` needs it as before and
   fails when either leg fails.

**THE CALLER DECIDES, ONCE, AND A HYPHEN IS STILL THE DEFINITION.** The reason this used to be
read out of the manifest here is worth keeping, because it explains what NOT to go back to:
`github.event.release.prerelease` does not exist in a `workflow_run` context - the event was the
bump run's completion, not the release - and `workflow_run.head_branch` carried the tag for a
release-triggered bump but said `main` when the bump was dispatched by hand, which would silently
have sent an alpha to production. So the manifest was the only honest source available _to a
workflow woken by another workflow_. Now that all three arms are CALLED, the honest source is the
caller: `release_kind()` in `.github/scripts/lib/release-preconditions.sh` answers stable-or-
prerelease once, off the version being released, and the same answer reaches the estate, the Play
track and the App Store channel. A hyphen in a semver version IS the definition, and there is now
exactly one implementation of that sentence.

`GITHUB_TOKEN` pushes from the version-bump workflow do **not** trigger `on: push`. CD is chained via `workflow_run` instead (no `branches:` filter - GitHub would silently drop release-triggered parents).

#### There is no baseline: every service is built every release, and production deploys by `v<version>` (2026-10-06)

The change detector (a baseline = the previous release of the same kind, a diff, a path-to-service
map) was deleted on 2026-09-03 because it saved nothing a release waits for and its failure mode was
silent. Eight images, three tags each (`<sha>`, `v<version>`, and the estate's moving tag), every
release. **That is what makes a rollback real**: production is deployed by `--tag v<version>`, which
exists for every service, so re-running an old release's `Deploy to Production Server` puts THAT
release back. It used to deploy `latest`, and v0.16.1's rerun redeployed v0.16.4 while passing twenty
steps (2026-09-06). `release-chain.test.sh` pins the pair; the GHCR prune keeps 30 pushes.
A rollback does not revert a migration the newer release applied: read it before rolling back across one. **Rollback floor for social-service (migration 213, `submissions.email` dropped)**: an image older than 1.10.1 still names the column and its submission inserts fail once 213 has run; the last good release, 1.10.2, is safe. **Rollback floor for chat-delivery (migration 244, `queued_message.content` dropped)**: an image older than 1.12.3 (on dev, older than 1.12.3-alpha.6) still names the column in every queue INSERT and SELECT, and those fail once 244 has run. **Rollback floor for chat-delivery (migration 245, `push_token."wakeCapable"` dropped)**: an image older than 1.12.4 (on dev, older than 1.12.4-alpha.1) still upserts the column on every push registration, and those fail once 245 has run. **Rollback floor for social-service (migration 253, `read_grant_readers` dropped)**: an image older than 1.12.3 (on dev, older than 1.12.3-alpha.4) still runs `DELETE FROM`/`UPDATE read_grant_readers` in the account-erasure transaction, so every erasure aborts once 253 has run; images before 1.12.2 also read it. **Rollback floor for social-service (migration 273, `spaces."openedAt"` dropped)**: an image older than 1.12.5 (on dev, older than 1.12.5-alpha.1) still maps the column in its `spaces` INSERTs and SELECTs, and those fail once 273 has run.
**Nor does it take MiConnect back**: its step runs first and finds authentik NEWER than the old
release's pin. Production's stable passes `--newer keep`, so it keeps it (`keep-newer`: a warning
naming both versions, the `.env` line set to the running tag, the checks on the running version,
exit 0) and the estate's rollback goes on - authentik's migrations do not run backwards. **The OLD
release's blueprints are then NOT applied** onto the newer authentik: the step's output is
`outcome=kept-newer`, and "Apply MiConnect's blueprints" is skipped on it (the health check after
still runs). A pre-release passes `--newer refuse`, so the test stack never skips rehearsing the
upgrade the stable will make ([authentik](infrastructure/authentik-release-deploy.md)).
**The guard exists only in releases that carry it**: a rollback to a release OLDER than the one that
introduced MiConnect's deploy (#3486) runs that release's own `serve-prod.yml`, which has no MiConnect
step and no `kept-newer` output, so its "Apply MiConnect's blueprints" writes its OLD blueprints onto
the newer authentik, unguarded. Before rolling back across that release, read what its blueprints
would change (`apply-blueprints.sh dry-run` with its tree, on the host), or skip that step by hand.
**A rollback to a build older than 2026-11-15 reopens the live seats' two-build window**, and so does the
re-deployment after it: a live served only by old instances is refused (`503`) to the viewers a new instance
serves; bound: the rolling replace, plus one segment ([lives](services/lives.md#no-seat-is-taken-on-a-closed-live-2026-11-15)).
A rollback also runs the services in the SAME order as a forward deploy (`replace-modes.py`, from
`depends_on`), so a contract a newer core-service serves and a newer social-service reads has a window
on the way back that it has not on the way forward: the older core-service is up while the newer
social-service still runs. **Known window (D32, 2026-11-14):** social-service reads `cursusViews` from
core-service's internal profile; across a rollback past the release carrying D32, every operation priced
on a profile (a form's `/check` and submit, a boutique purchase, a booking space's listing) answers
`503` with the typed code `PRICING_CORE_BEHIND` - logged `[PRICING] PRICING_CORE_BEHIND ... core-service
older than the cursus views` - for the minutes social-service's own replacement takes. Failing closed
is deliberate: pricing on no cursus would overcharge every student
([forms](frontend/modules/forms.md#pricing-is-a-matrix-so-no-priority-rule-exists-to-get-wrong)).

#### A migration the owner must approve is held (2026-11-01)

**Why.** `apply_migrations` (`infrastructure/lib/migrations.sh`, run by `deploy-environment.sh` and
by the dev reset) applies every file the `schema_migrations` ledger has not recorded. Migrations 034,
038 and 042 were each written as "owed the owner's yes" and reached production with the next
release anyway: the yes was a sentence in the backlog, never a gate. The owner's rule (2026-11-01): a
migration is applied only if it is additive, reviewed, and with a backup taken just before.

**What holds a migration** (`infrastructure/lib/migration-hold.sh`, the ONE judge, read by the deploy
and by the release preflight). A file is held when it carries the marker - a line
`-- canari:hold-for-owner`, any case, trailing text allowed (the author's call: a backfill, a lock on
a hot table) - when it contains a UTF-8 byte-order mark anywhere (one before `--` hides the marker
from the line match), or when its SQL, comments stripped, whitespace collapsed and cut into TOKENS,
contains a statement that is not plainly additive. **That list is an allowlist**: ANY `DROP` except
`DROP CONSTRAINT`, `DROP DEFAULT`, `DROP NOT NULL` and `DROP INDEX|TRIGGER <name>` (the re-create
idiom, a relaxed column), any `RENAME`, `TRUNCATE`, `DELETE FROM`, `MERGE` (its `WHEN MATCHED THEN
DELETE` deletes), a column `TYPE` change (`ALTER [COLUMN] x [SET DATA] TYPE`), `EXECUTE` of dynamic
SQL (`EXECUTE FUNCTION|PROCEDURE <name>(` of a trigger and `GRANT EXECUTE ON FUNCTION` are not),
`COPY ... PROGRAM` (a shell on the database host), `DETACH PARTITION`, `CREATE [OR REPLACE] RULE` (a
rule rewrites every later statement on its table), and **any backslash outside a string, a comment or a dollar quote**: the deploy pipes each file into
`psql`, which reads it as a meta-command (`\gexec` runs every row a query returns as SQL, `\!` runs a
shell). The first version matched spellings (`DROP TABLE|COLUMN`) and its review listed what walked
past it - `ALTER TABLE t DROP foo`, a statement split over lines, `DROP TYPE ... CASCADE`, a
materialized view, a sequence, `DROP OWNED`, `RENAME COLUMN`. The second matched the allowed forms as
string PREFIXES, and its review walked past them by naming a column after one - `DROP indexed_at`,
`DROP default_role`, `DROP trigger_count`, `DROP index2`, a PL/pgSQL `EXECUTE on_cmd`; the forms are
matched on WHOLE tokens now, and `INDEX`/`TRIGGER` (which PostgreSQL also accepts as column names)
only when a name other than `CASCADE`/`RESTRICT` follows. Every one of those is a row of
`deploy-migrations.test.sh`. Comments are stripped by a scanner that knows `'...'` strings (with `''`
and `E'\''`), `"..."` identifiers, nested `/* */` and dollar quotes (`$$`, `$tag$`), so a `--` inside
a string or a dollar quote does not eat the code after it (`SELECT $x$ -- $x$; DROP TABLE t;` was
plain to the first lexer); an unterminated string, comment or dollar quote is HELD, not guessed.
**Inside a string or a dollar-quoted body, `"` and `\` are text and leave the scanner as spaces**: the
token pass read a `"` in a string as the start of a quoted identifier and swallowed everything after
it (`COMMENT ON COLUMN t.size IS '... 6.1"';` then `DROP COLUMN email` was plain - final review).
**Where the scanner cannot be sure it cuts the text as psql does, it does not try - it HOLDS.** The
verification of that review found four places where the two disagree, each an unapproved `DROP`
called plain, and each is now a held row rather than a patched rule: a CR that does not end a line
(psql ends a `--` comment there, the scanner did not), a byte from 0x80 up OUTSIDE a string, a
comment, a quoted name or a dollar body (PostgreSQL reads it as a letter, so `$\xe9$` is a dollar tag
and `\xe9E'x'` is a name and a standard string, not an E-string), and any mention of
`standard_conforming_strings` (off, a backslash escapes a quote in every string). Non-ASCII inside a
comment or a string is read as before: the 7 of the 174 migrations that carry French text have it
only there, and all 174 keep their verdict (147 plain, 27 held). The scanner runs the same under
gawk, mawk 1.3.4 and busybox awk (188 verdicts compared, 2026-11-01).
**A dollar-quoted body is kept verbatim otherwise, comments included**: it may be code that runs
(`DO`, a function) or a literal, and no reader of the outer text can tell, so a `DROP` in a comment of
a body holds the file - a false hold, never a missed one. An `UPDATE` backfill is not matched: the
author marks it. The marker is read by ONE `grep` on the file - the first version piped
`tr | grep -q`, and under `pipefail` grep's early exit made the pipe report a miss on any file above
~64 KB (30 misses in 30).

**What lifts it.** A line `<repo-relative path> <sha256 of the file>` in
`infrastructure/migration-approvals.txt` (the hex compared case-insensitively), bound to the CONTENT:
a file edited after its approval is held again, and the refusal says so. Chosen over a release input
because `gh release create` carries none, and over an environment flag because a switch nobody reviews
is no approval.

**Who merges the approval line (owner, 2026-11-03: "Oui, après revue et dev").** The owner, or the lead agent under his delegation, on three conditions: an adversarial Opus review has passed, the migration has run on dev through a pre-release (which takes a backup right before it), and each such merge is reported on the owner's private tracking page ([decisions](decisions/owner-decisions-of-2026-11-03-evening.md)). Mechanics are unchanged: `arm-auto-merge.yml` still never arms such a pull request, and the lead merges it by hand with `gh pr merge --match-head-commit`. **The order the conditions run in (lead, 2026-11-22, reversible, [open question](open-questions.md#the-order-of-a-delegated-held-migrations-conditions-decided-2026-11-22-reversible)):** gate 6 refuses every pre-release while a held migration on `main` lacks its line, so "has run on dev" cannot come first: the approval line is merged after the Opus review, the next pre-release runs the migration on dev with its backup, and the lead measures it there read-only before any stable - production is reached only by a stable, which is refused unless dev served that alpha.

**A held migration on `main` BLOCKS EVERY RELEASE until it is approved or reverted.** The hold stops a
migration at the release and at the deploy, never at the merge: the pull request that adds one is an
ordinary pull request, armed and merged like any other (only the approvals file and what judges it
are the owner's, below). Once it is on `main`, every pre-release and every stable cut from there is
refused by gate 6 - and the deploy would refuse it anyway - until the owner merges its approval line
or the file is reverted. That is the design: the yes is asked where it can no longer be skipped.

**Never merged by automation - two locks, and what they do not cover.**
- **`arm-auto-merge.yml` never arms a pull request that touches the OWNER'S FILES**, whoever opened it
  (its first `canari-only` region): the approvals file, and everything that decides what a line in it
  means - the judge (`migration-hold.sh`), the loop that asks it (`migrations.sh`), the deploy that
  runs the loop and defines its backup (`deploy-environment.sh`), the dump (`dump-auth-db.sh`), the
  release gate (`release-preflight.sh`, `release-preconditions.sh`) and the workflow itself - plus the
  three places GitHub reads a CODEOWNERS from (the root, `.github/`, `docs/`), so a pull request
  bringing one back is never armed either (`release-chain.test.sh` refuses all three outright). A push
  that adds one of them to an armed pull request disarms it; an unreadable file list, or one at
  GitHub's 3000-file cap (which may be cut short), refuses and disarms. **The list is read by pull
  request number, so it describes whatever the head was at that read**: the head is read after it,
  and the run arms only while that head is still the event's own commit. A head that moved means a
  newer push, whose own `synchronize` run reads the new list (and disarms, if that push brought an
  owner's file). And the arming itself names that commit (`expectedHeadOid` on the
  `enablePullRequestAutoMerge` mutation; `--match-head-commit` on the explicit merge), so a push between the guard and the arming call makes GitHub
  refuse it: that run fails, and the run the push raised judges the new head.
- **An arming made by hand is undone too** (a fork's pull request is judged by the owner's-files guard as well, and a maintainer's own arming of one is otherwise left alone, 2026-12-17). The workflow listens to `auto_merge_enabled` (Canari only; `tools/ecosystem-shape` reads
  it as a declared `# canari-only:shared` line), so a writer's own `gh pr merge --auto` on such a pull
  request is disarmed again; elsewhere that event does nothing. Its concurrency group is its own, so
  the event the workflow's own arming raises cannot cancel the run that armed.
  `arm-auto-merge-app.test.sh` B32 pins the list, the head check, both events and that group.
- **`pull_request_target` runs `main`'s copy of the workflow**, so a pull request that CHANGES the
  guard is judged by the guard it replaces - and the one that introduced it (#2873) by none: taking it
  out of draft armed it, and its merge followed a green CI.
- **THE RESIDUAL RISK, ACCEPTED BY THE OWNER ON 2026-11-01: a person with write access can still merge
  one of those pull requests BY HAND.** The protection is "never armed by automation", not "only the
  owner". A CODEOWNERS file with the ruleset's "Require review from Code Owners" would close it, and
  was refused that day: agents open pull requests under the owner's account, GitHub never counts an
  author's own review, so every such merge would need his admin bypass - reserved for emergencies -
  and it would bring back the review requests he asked to be rid of on 2026-09-04 (below). A fork's
  pull request is never armed by the workflow and is merged by a maintainer's button (2026-12-17, below).

**Where it is asked, twice.**
- **Gate 6 of the release preflight** (`held_migrations_since` in `release-preconditions.sh`): every
  migration file ADDED, copied or renamed between the commit production SERVES and the released
  commit - the paths production's ledger has no row for - is judged against the approvals file of the
  released tree. A held, unapproved one refuses the TAG, before the bump and the store builds - pure
  repository, no database. **The base is `prod-released`**, the tag the production deploy moves
  itself once it has succeeded (after its migrations ran), so the gate asks the deploy's own question
  - "what has production's ledger not recorded?" - of the tree. The first version diffed from the
  latest stable TAG, which asks less: a stable whose deploy failed is in no ledger, and its held files
  passed. It also judged files only MODIFIED since then, which the deploy never re-applies (the
  changed checksum only warns), so it would have refused a release for a file nothing runs. For a
  pre-release, dev's ledger is at or ahead of production's, so it asks at least what the dev deploy
  will.
- **The deploy, and the dev reset**, on the files the ledger has not recorded - the last line. It logs
  every decision (`owner hold: N unrecorded file(s) examined, M held, A approved, R refused`).

**How it fails.** Closed and loud: one `::error::` per held file naming it, why it is held, and the
exact line to commit; then `NOTHING was applied`, and the deploy stops before any service is
replaced. An unreadable ledger refuses too, with its own accusing line, rather than reading as empty.
**Dev and production are held alike**, so the approval precedes the first estate it touches. **The
remedy is the owner's merge of the approval, then a NEW pre-release tag**: a rerun of the refused
release re-reads its own commit, which does not carry an approval merged after it.

**The backup right before.** When an approved held file is due, the loop calls the caller's
`migration_backup` right before applying it, and applies nothing more if it fails. The deploy's takes
the nightly backup's own dump (`dump_auth_db`, `infrastructure/backup/dump-auth-db.sh`, shared with
`backup.sh`, the stream checked with `gzip -t`, a failed dump deleted) into
`<backup dir>/pre-migration/<project>-<UTC time>-<migration>.sql.gz`. **The backup directory is read
from ONE place, the `BACKUP_DIR=` line of the runner account's crontab** (`canari_backup_dir`) - the
line cron hands the nightly `backup.sh`, and the one `backup-report.sh` and the host report read -
with NO default: the first version fell back to `/home/canari/backups`, a path of the box production
left on 2026-09-24, so an approved migration would have failed its `mkdir` on every deploy. An
unnamed directory is an `::error::`, and neither that file nor any after it is applied. The dumps are
kept until removed by hand, with no age rule ([backup](infrastructure/backup.md#retention) says why).
**A caller that defines no `migration_backup` - the dev reset, which truncates dev and holds only the
fictional seed - REFUSES THE WHOLE RUN when an approved held file is due**: nothing is applied, not
even the plain files before it, and the next deploy applies them all, with its backup.

**And the schema outside migrations is closed too.** TypeORM `synchronize` used to follow
`NODE_ENV !== 'production'`, and the production compose file defaults `${NODE_ENV:-production}`: one
wrong `.env` line and a service would have altered production's schema at boot, outside this gate. It
is now an explicit `TYPEORM_SYNCHRONIZE=1` (`typeorm-synchronize.ts`, one copy per TypeORM service,
declared duplicates), set only by the local stack and the CI boot probe, and a service refuses to
start with it next to `NODE_ENV=production`; `compose-wiring.test.sh` asserts neither deployed compose
file names it.

**`prod-deployed` is gone, and its replacement answers a different question.** That tag was the
change detector's INPUT; the detector reads releases now, so the tag survives only as `prod-released`

- the record of which commit production is serving, written by the deploy that made it true. The
  user took that deletion knowing its cost: **after an emergency push straight to `main`, nothing says
  which commit production is running** until the next release.

#### A deploy replaces nothing a member is talking to

**The defect (backlog P1, 2026-10-09):** a tab or app open across a production deploy got `502` for
the 1-2 minutes it took, and a send in that window showed "Échec de l'envoi". Two causes, both read
from the code: ONE `docker compose up -d` recreated every service whose image changed - and every
image changes every release - each one stopped BEFORE its successor started; and every service ran
as PID 1 with no `SIGTERM` handler, so each stop waited out the 10 s timeout and then killed whatever
was in flight. Nothing in the four visible workflows changed: the whole fix is inside the deploy
library's script, `infrastructure/deploy/deploy-environment.sh`.

**How a release replaces a service now** (`infrastructure/lib/rolling.sh`, one service at a time,
in `depends_on` order):

1. `up -d --no-deps --no-recreate --scale <svc>=2` starts the NEW replica beside the old one.
2. Wait for its healthcheck (`start_interval: 2s`, so a ready replica is seen in seconds, not at the
   next 30 s tick). An unhealthy replica is removed and the deploy STOPS - the old one never stopped
   serving (measured: 0 failed requests across a refused release).
3. **Take the old replica out of rotation** (since 2026-11-01). The nginx in front of the service -
   the frontend's for the five services it proxies, the edge's for the frontend, named by the label
   `canari.deploy.rotation: <proxy>:<port>` - sends the service's requests to a TARGET,
   `proxy_pass http://$target_<service>`, set by one line of the list `rolling.sh` writes into
   `infrastructure/edge/targets/<proxy>.conf`: `map "" $target_core_service { default
   core-service:3012; }`. The service's line is rewritten to the NEW replica's CONTAINER NAME
   (`canari-core-service-2:3012`, `rotation_take_out`), which Docker's DNS answers with that one
   container; every other line is carried over byte for byte. In each running replica of
   the proxy (no new container), the deploy asks `nginx -T` what it would load, reloads it, and waits
   for the pairing check below.
4. **Wait until nothing is queued on the old replica**: two consecutive reads of its own
   `/proc/net/tcp{,6}` with no half-open connection (`SYN_RECV`, state `03`) and every LISTEN row's
   `rx_queue` (its accept queue) at 0. What it has in flight is printed, and left to step 5. A read
   that fails - the `docker exec`, or a table with no header - is UNKNOWN, never clean, and reads
   that run out FAIL the deploy with the old replica still running.
5. `docker stop` the old replica: its `SIGTERM` handler closes the listener, answers what is in
   flight, exits (`drain-on-sigterm.ts` in the four NestJS services, `serve_until` in the gateway).
6. **The target goes back to rest** (`rotation_restore`): the service by its DNS name,
   `core-service:3012`, which now names the new replica alone. A failure anywhere after step 3
   restores it too, naming every replica still running - the old one included, since nothing stopped
   it - and fails the deploy.

**The lists have two forms, and the estate rests in the first.** Between deploys every target is its
service's DNS name - byte for byte the list the frontend image bakes for an estate with no such deploy
(`deploy-replace.test.sh` compares them). Only the ONE service being replaced is set to a container's name,
for the minute its replacement takes. Three things follow:

- **A sibling is never re-read.** The first version re-rendered every service behind a proxy from
  `running healthy` containers, so a sibling that was `starting` or `unhealthy` at that moment got a
  `down` placeholder and dropped out of rotation (2026-11-01 review). Now the health filter applies to
  the service being replaced, whose staying replica must be healthy or the deploy refuses, and a
  sibling's line is copied as the file holds it.
- **The lists exist before anything includes them.** The frontend's `include` and the edge's are
  unconditional, and the bind mount hides the image's own list, so a fresh host or a lost directory
  would leave both unable to start. `deploy-environment.sh` reads the plan and calls `rotation_seed`
  BEFORE its first `dc up`: every list written in the resting form (a list a killed deploy left
  mid-replacement is put back at rest too), and EVERY running proxy is reloaded on it, changed or not
  ([why](#a-rollback-across-the-replica-lists)). Two consequences, both deliberate (2026-11-01 third
  review):
  - **A proxy replica that is not running is skipped, at `::warning`.** `docker ps` lists restarting
    and paused containers, and an `exec` into one fails; refusing on it would stop the deploy before
    its migrations, so the release that fixes a crash-looping frontend could never ship. A restarting
    replica reads the list on disk when it starts, a paused one serves nothing. Only a plain reload
    skips: a take-out (mode `retiring`) still refuses a replica it cannot read.
  - **The seed's edge reload loads the edge's whole `edge/nginx.conf`, before the migrations.** The
    edge is bind-mounted from the checkout this deploy has just reset, so that file is already this
    release's. It would be loaded later in the same deploy anyway ("reloading the edge
    configuration"); the seed only moves the moment earlier, after the same `nginx -T` validation, so
    a configuration nginx refuses stops the deploy before a migration instead of after. Reloading
    only the frontend at the seed was considered and rejected: the edge's list names a FRONTEND
    replica, so an edge left on a container's name is the whole-site `502` a rollback would cause.
- **A rollback across the replica lists works** ([below](#a-rollback-across-the-replica-lists)).

**Before a reload, the proxy is asked what it would load.** `nginx -T` in the proxy's replica must
show `targets/<proxy>.conf` AND the line `# render <id>` this write put in it: a proxy that does not
include the file, or reads another one (a missing or misdirected mount), would reload, pass the check
and keep choosing the replica about to stop - so the deploy refuses. One proxy may read no target
list: a frontend image from before 2026-11-02, recognised by including no `targets/` file and naming
EVERY service routed through it by `<service>:<port>` - `set $upstream_x core-service:3012;` before any
list, `server core-service:3012 resolve;` in 1.6.2's `upstream` list at rest. Both re-resolve the name
every 2 s. It is the image the first deploy carrying the targets still finds running, and the one a
rollback brings back. It is drained exactly as every deploy drained before the lists - the retiring
replica stays up `ROLLING_RESOLVER_TTL_SECONDS + 1` (3 s) while that nginx re-resolves the name - with a
`::warning` naming it. A 1.6.2 list that names a CONTAINER (a 1.6.2 deploy killed mid-replacement)
is not a DNS name, and is refused: that proxy would keep choosing the container. Never a regression, never a refusal; the
next deploy runs no such image. Only a transition takes that path: the running image must be the
PREVIOUS release's - the plan carries each service's image, and THIS release's own frontend image
reading no list is a release built wrong, refused at `::error`
([legacy-compatibility](legacy-compatibility.md)). A reload nginx REFUSED after `nginx -T` accepted the files is read
from the proxy's own error log (`[emerg]` since the reload) the moment no new worker has appeared,
instead of being waited out for ten minutes.

**Why steps 3 and 4 exist - a 502 one release in thirty (main CI run 41311303760, 2026-11-01: 1 POST
in 346).** Closing a listener RESETS every connection still in its accept queue: handshakes the kernel
had completed and the process had not yet accepted. The nginx in front had already written the POST
into that connection, so it read the reset as `recv() failed (104: Connection reset by peer) while
reading response header from upstream`, and a POST that has been sent is the one request nginx may
not replay - `502`. A replica that closes its listener while it is still chosen cannot close that
window itself: a handshake can always complete between the last `accept()` and the `close()`, and the
window is as wide as the event loop is busy. So the replica leaves rotation first, provably, and is
told to stop after.

**The pairing check: what it proves, and what it does not.** A reload starts new workers on the new
list; the old workers keep the old list and every connection they hold - a reload never cuts one. An
old worker accepts nothing new, so it can only choose a replica for a request it was already
handling. So `rolling.sh` reads, inside each proxy container, every pre-reload worker's sockets
(`/proc/<pid>/fd`) joined to the TCP table, and the check holds once a new worker exists and, in each
old worker, the client connections (sockets on a port nginx listens on) are no more than its
ESTABLISHED upstream connections. Waiting for the old workers to EXIT instead would wait for the last
WebSocket opened before the release: a `/api/ws` lives an hour and is kept alive by its pings. The
test holds such a connection open across the release and asserts the check holds with that old
worker still alive. It is believed when it holds, and terminates when the requests do - never by a
clock; the read count bounds only a request that never ends.

**Old workers outlive a reload, and nothing cuts them.** A deploy reloads the frontend about nine
times (the seed, then a take-out and a restore per service it routes), and every reload leaves its
old workers alive until their last connection closes - for a WebSocket, until the client leaves or
its server replica is retired. There is deliberately no `worker_shutdown_timeout`. It would close
those connections on a clock, so every member would get a reconnect at a time the deploy did not
choose, and the pairing check would be proven against connections that were about to be cut anyway.
What it costs is memory: a few idle workers per reload, until those WebSockets end. The retirement of
`chat-gateway` closes most of them in the same deploy.

- **An `auth_request` subrequest pairs nothing** (2026-11-01 review). Every API location of the
  frontend asks core-service first, on an upstream connection of its own, BEFORE the request chooses
  where it goes; counted, that connection masked a request that had not chosen yet. `rolling.sh`
  reads, from the proxy's `nginx -T`, the port of every service an `auth_request` location proxies to
  (`rotation_subrequest_ports`: core-service's 3012 here) and never counts a connection to it. The
  cost: a main request to core-service also holds the check until it ends - by its own completion.
  An `auth_request` whose target it cannot place makes the deploy refuse rather than guess. The
  test holds a POST inside its `auth_request` across a release and asserts the check waits for it
  and the POST is answered `200` (without the exclusion it was a `502`).
- **No idle upstream connection exists to be counted: no list declares an `upstream` block**
  (2026-11-01, found in CI after the review; by construction since 2026-11-02). Since nginx 1.29.7
  an `upstream` block caches up to 32 idle connections per worker BY DEFAULT. An idle cached
  connection is ESTABLISHED and carries nothing - in `/proc` it is a request that has chosen. CI
  caught 13 of them pairing a POST still in its `auth_request`, which then answered `502`, one run in
  two (the old worker closes them when its graceful shutdown begins, and the read raced that close).
  The `upstream` lists answered it with `keepalive 0` in every http block; the target lists have no
  block at all, and a variable `proxy_pass` caches nothing (measured on 2026-11-01: no idle `:3001`
  in the same dump), so every upstream connection of an old worker belongs to a request in flight.
  The cost is a connection per proxied request between the frontend and the services, as before.
  `deploy-rolling.test.sh` asserts that the real frontend image and the running frontend declare no
  `upstream` block in their own `nginx -T` - not by counting sockets after a request: such a count
  also sees the upstream nginx is in the middle of closing (measured: 4, gone a second later), which
  no read tells from a cached one without a clock.
- **What it does not prove.** A request whose upstream FAILS after it was paired may choose again
  from the old list: `proxy_next_upstream` (an idempotent method only, nginx's own rule) or an
  `error_page` that proxies elsewhere (the frontend's all answer from nginx itself). That needs a
  replica the deploy has NOT touched to fail on its own, and lands on the retiring one only by that
  coincidence. It also assumes one upstream at a time per client connection (no `mirror`, no SSI in
  the frontend's configuration). Both are said, not waited for.
- **What it cannot read is unknown, never clean**: a table with no header prints `?`, a failed
  `docker exec` is a read that did not happen, and an old worker whose fd list reads EMPTY (a live
  worker always holds its listening socket) makes the read `?`. The cost of that rule, said: an old
  worker still alive with NO socket at all (shutting down, its listening socket closed, held only by
  a timer) also reads `?`, so the check never holds while it lives; if it outlives
  `ROLLING_ROTATION_READS` (10 minutes) the deploy fails with the old replica still serving - safe,
  never a 502.
- **The read runs as the workers' own uid** (`docker exec -u`, the uid read from
  `/proc/<worker>/status` before the reload). Found while fixing the review (2026-11-01): the first
  version read `/proc/<pid>/fd` as root, which for another user's process needs `CAP_SYS_PTRACE`, which
  an exec does not have - every fd list came back empty, no old worker ever showed a connection, and
  the check held VACUOUSLY on every deploy (the measured 0-in-1692 came from the take-out and the
  queue read, not from it). nginx keeps its workers dumpable, so their own uid reads them with no
  added capability.

**What the reload does to WebSockets and to the edge.** Nothing is cut by a reload, at either nginx:
a WebSocket stays on the old worker and on the replica it was opened to. It ends only when that
replica is retired - the gateway's, or the frontend's for the edge's streams - which is the drop the
list below already names. The edge's own end-of-deploy reload (its `nginx.conf` from the checkout)
reads the same `targets/edge.conf`, so it changes nothing about which frontend is chosen.

**What "out of rotation" could not be, measured on Docker 29 (2026-11-01):**

- **Docker's DNS.** It names a container for as long as it runs: an UNHEALTHY container and a PAUSED
  one are both still returned, so a "drain" health state would change nothing a proxy sees.
- **`docker network disconnect`.** It removes the address the requests in flight are answered on.
- **A retry at nginx** (`proxy_next_upstream non_idempotent`): it would replay a POST that WAS
  processed after any reset. The fix keeps nginx's rule and removes the reset.
- **A netfilter rule in the replica's own namespace** (the first version of this fix): sound, but a
  helper container, a ~450 MB image and a firewall rule on the shared host. The owner chose the
  replica lists instead (2026-11-01).

**Measured on the fixture, whose API is busy for 1.5 s when `SIGTERM` arrives** (it makes the reset a
certainty instead of a 1-in-30 race), concurrency 12: with the old replica kept in the list while it
stops, `502 x6` and one `ECONNRESET` (at the edge, the frontend's own queue) in 1540 POSTs; with
steps 3-4, 0 failures in 1692 and the longest request 172 ms. The ~2 s stall a proxy used to spend on
a retired replica's cached address is gone with the DNS rotation.

**A reload costs no window, because a target is a variable and not an `upstream { ... resolve }`**
(2026-11-02, the one `transport:ECONNRESET` of main-era run 41368923993, 1 self-test run in 58). The
lists were `upstream` blocks of `resolve` servers until then, and nginx does NOT resolve a `resolve`
server when it loads a list: the new worker starts with that server's peers EMPTY and fills them from
its own asynchronous DNS query, carrying addresses over a reload only for a name the zone already
resolved. The take-out renamed the service's server to a container and the restore renamed it back,
so after each of those reloads the new worker refused what it took before its resolver answered (`no
live upstreams`: a closed connection at the edge, a `502` at the frontend). Measured in isolation
(production's edge image, its own `stream` block, `connection: close` POSTs at concurrency 12): 252
resets in 103 895 POSTs across 300 renaming edge reloads, 0 across 300 that kept the name, 0 across 300
of a static `server`. A variable target has no peer list to start empty: it is a DNS name the
REQUEST waits on the resolver for - the service's at rest, the new replica's container name during a
take-out (0 failures in 257 914 POSTs across 300 edge reloads alternating a name and an address, the
first form built). The take-out names the container and not its address since the review of
2026-11-02: an address goes stale under a deploy killed before its trap ran or a replica restarted in
place, and a stale address is either a connect timeout or, once Docker hands it to another container,
a misroute - chat-gateway and frontend-ssr both listen on `:3000`, and the frontend sends
`X-Internal-Token` to both. A name follows a restart, and answers NXDOMAIN once its container is gone.
Rejected on the way, each for a reason that still holds:

- a `server` WITHOUT `resolve` for the container during a take-out: resolved when the file is loaded,
  so the take-out has no window, but the restore still renames back to a `resolve` server;
- keeping the service's name as `server <service>:<port> resolve down;` so its addresses carry over
  to the restore: they carry over STALE - the stopped replica's address, and a connection to a removed
  container's address on a Docker bridge is not refused, it times out, so every request choosing it
  stalls `proxy_connect_timeout` (2 s): a failure turned into a stall, healed by a clock;
- a `backup` line naming the new replica by address during the restore: a fallback path, and its
  removal by a later reload is safe only once the resolver has answered - the same unprovable wait;
- waiting `ROLLING_RESOLVER_TTL_SECONDS` before the restore: a clock.

**The test that closes it** is `deploy-rolling.test.sh`'s case 2b: each proxy reloaded 150 times
between its take-out list and its resting one (rendered by the library itself), under 12 concurrent
POSTers, every POST asserted `200`. The frontend's reloads are a real old -> new switch: a second API
replica runs beside the first, so the resting list reaches both and the take-out names the new one
alone, and the case ends as a release does - the old replica retired by the library, the list at rest.
Run on the `upstream` lists (2026-11-02), it failed: 7 `transport:ECONNRESET` in 23 068 POSTs across
its 300 reloads. On the targets with an address for the take-out: 0 failures in 33 496 POSTs across
300. On the targets with a container name and the API switch: 0 failures in 37 018 POSTs across
300. Case 2 alone crosses four such reloads, which is why the window showed once in 58 runs.

**The new replica is not chosen before it listens (2026-11-29).** Docker's DNS names a container from
its START, and the list at rest is the service's DNS name, so between `up --scale` and the first healthy
read a proxy could pick the new replica while its process still booted: `connect() failed (111)`, healed
by `proxy_next_upstream` (main CI run 46232910456 logged one on the retired frontend at the second the new
api started; the bridge hands a freed address to the next container, so the refused address was the new
replica's). `replace_overlap` now pins every proxy of the service by name, BEFORE starting the new
replica, to the FIRST old replica that is running and healthy (`rotation_take_out <service> <old> pin`,
logged as `<service>: pinning <proxies> to <name> (<id>) before the new replica starts`), and the take-out
that follows names the new one. Several old replicas (a deploy that failed in `retire` leaves two) are
pinned to one of them: all of them are retired after the take-out anyway. No healthy old replica, or one
whose state moves before the take-out reads it (it answers 2, having written nothing), means no pin and a
`::warning::` saying the new replica is in the DNS answer before it listens - never a failed repair deploy.
A failure after the pin puts the lists back at rest (`rotation_restore_in_flight`, whose line now says
the list named one replica instead of the service, true of a pin and of a take-out alike).

- **The pin costs a second pairing check per overlap service**, as long as the take-out's: an old worker
  holding a request that has not chosen its upstream (an upload, read in full first) holds the pin as it
  holds the take-out, up to `ROLLING_ROTATION_READS` each, so the worst case of a deploy is two such waits
  per service. It cannot be skipped: that request, choosing after `up`, would resolve the service's name
  and could land on the booting replica.
- **A stopped replica is removed before the scale** (exited, created or dead, this service and project
  only): `up --scale N --no-recreate` STARTS the stopped containers it finds, on the image they were
  created with, so a container a failed deploy left behind came back beside the new one. A `restarting`
  one is left to `retire`.
- **The proof.** In `deploy-rolling.test.sh` case 2 the new api listens four seconds after it starts
  (`LISTEN_DELAY_MS`, its health `starting` meanwhile), and the release asserts both pin lines and zero
  `connect() failed (111` in the retired frontend's log and in the edge's and the mesh's over the window.
  Case 5b is its control: the same late-listening replica started beside the running one by hand, with
  no pin, under the same load, MUST leave refused connects in the frontend's log.

**Read in production (2026-11-14, the `v1.6.12` deploy, read-only).** Across the deploy job
(about 09:07-09:14Z) and the six minutes after it, the production edge - the one proxy that stays up
through a release - logged 0 `no live upstreams`, 0 `connect() failed`, 0 resets and 0 lines of
error class, through 5 clean reloads while the `frontend` and `frontend-ssr` replicas were recreated.
Said with its limit: it is the edge's log, read after the fact; the retired replicas' own logs went
with them. An earlier attempt had found the `v1.6.11` window unreadable (the edge was recreated by
that deploy, and the archive is taken before the first `up -d`), which is why this one was taken on
a deploy that kept the edge.

**The load cases run the fixture frontend, not the real image** - a gap, said. The real
`Dockerfile.frontend` needs every service it routes to; the fixture (`rolling-fixture/frontend.conf`)
carries what decides a reload's behaviour: the `auth_request` every API location makes before choosing
its target, a variable target read from the mounted list, the same `resolver`, `resolver_timeout`,
`proxy_connect_timeout` and `proxy_next_upstream` lines, which `deploy-replace.test.sh` holds equal in
both. The real image is exercised statically under each list form: `nginx -t` and `nginx -T` with a
take-out and a resting list mounted (`deploy-rolling.test.sh` case 0), its `auth_request` subrequests
read as core-service's port, and every routed location parsed (`auth-request-coverage.test.mjs`).

**On a Windows workstation, a `transport:ConnectionRefused` with no nginx line is the host's port,
not a proxy.** A second local run on the targets failed case 2b on ONE `ConnectionRefused` in 22 134
POSTs, and neither proxy logged a `[warn]` or `[error]` - every refusal nginx makes (`connect()
failed`, `no live upstreams`) logs one, so the SYN never reached the edge. The control, the same
client at concurrency 12 against a static `stream` edge and `http` frontend published the same way,
with `docker exec` running beside it and NO reload: 4 554 `ConnectionRefused` in 536 531 POSTs in nine
minutes. Windows answers a SYN its full accept queue cannot take with a reset, which the client reads
as a refusal; Linux, where CI runs, drops the SYN and the client retransmits. The assertion stays
strict - a listener an nginx reload closed would fail the same way, and on Linux nothing else does -
so on Windows a lone `ConnectionRefused` with no proxy line is re-run, and anything else is read.

**What a variable target costs, said.** A request waits for a DNS answer once per `valid=2s` per
worker (Docker's resolver answers in well under a millisecond). A resolver that does not answer FAILS
the request after `resolver_timeout 2s`, set beside both resolvers (`deploy-replace.test.sh` holds it):
nginx's default is 30 s, which would have held every new connection to the site that long. That is a
regression against both earlier designs, said: the edge before 2026-11-01 failed such a connection
after the same 2 s, but 1.6.2's `upstream` lists did not fail it at all - a `resolve` server keeps
serving the last addresses it knew while its resolver is silent. Nothing in this estate has shown a
silent Docker resolver; the daily `resolver` job of `scheduled.yml` (`resolver-report.sh`) counts the
edge's and the frontend's `could not be resolved` lines and goes red on any that no design explains -
a timeout or server failure, an overlap service or a take-out's container name not found - so the
day it happens is read rather than inferred. An exclusive service's own gap (adminer, recreated in place)
is printed with its count. And the URI, Host, keep-alive and
WebSocket behaviour of every location is unchanged: each `proxy_pass` was already a variable
(`set $upstream_x <service>; proxy_pass http://$upstream_x...;`, the value naming the `upstream` group),
so nginx already passed the URI the variable form passes, every proxied location already sets
`Host $host` and the WebSocket upgrade itself, and no list caches a connection. The only header that
moves is the default `Host` of the two internal `auth_request` locations, which set none: it was
`core-service`, it is now `core-service:3012` (a container's name during a take-out), and no service
reads it.

**Every service declares how it may be replaced**, as the label `canari.deploy.replace`, and
`infrastructure/lib/replace-modes.py` refuses the compose file BEFORE anything changes when a
declaration cannot hold:

| Mode        | Meaning                                         | Services                                                                                            | What it requires                                             |
| ----------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `overlap`   | two replicas at once, as above                  | gateway, chat-delivery, core, social, call-service (2026-12-02), media-service (2026-12-07, [slice 5](services/media-service.md#slice-5-the-flip-built-2026-12-07)), frontend-ssr, frontend                                      | no host port, no writable volume, a healthcheck with `start_interval`, a `canari.deploy.rotation` naming every proxy in front (`frontend:3012,mesh:3012`) |
| `exclusive` | recreated in place - a short gap remains        | none (adminer was, 2026-11-13 to 2026-12-16, while it was built here) | -                                                            |
| `pinned`    | a third-party image, never changed by a release | postgres, redis, garage, `edge`, `mesh`                                                             | not an image this repository builds                          |

**A PINNED DIGEST THAT MOVES IS PULLED BEFORE ANY `up`, THROUGH THE REGISTRY RETRY.** The release's
pull names only what it built, so the day a pinned digest moves the host does not hold the image.
`deploy-environment.sh` asks the daemon which pinned images it lacks (`image inspect`, a fact, so an
ordinary release pulls nothing) and pulls those through `with_registry_retry` before the database is
touched: a registry that does not answer exits 75 with nothing changed, instead of failing inside the
`up` that replaces postgres. The gap a moved datastore pin costs is then a stop and a start
(`deploy-registry-retry.test.sh`).

**THE HOST PORT MOVED TO A CONTAINER THAT NEVER CHANGES.** Two replicas cannot both bind
`127.0.0.1:8081`, so the frontend lost its port and a new `edge` service holds it: a pinned nginx in
`stream` (L4) mode whose configuration is `infrastructure/edge/nginx.conf`, mounted as a DIRECTORY
(a file mount keeps the inode `git reset --hard` replaces) and reloaded in place after each deploy. It
sends a connection to `$target_frontend`, set by `edge/targets/edge.conf`, the list above, which lives
in that same directory so the edge needed no new mount; the frontend mounts `edge/targets` read-only
as `/etc/nginx/targets`. The lists are never tracked (`edge/targets/.gitignore`), so `git reset --hard`
leaves the ones the running proxies were reloaded on. `edge/rotation/` beside it holds the `upstream`
lists of 1.6.2, which this library never touches: a 1.6.2 frontend reads them on the first deploy
carrying the targets, and 1.6.2's library rewrites them on a rollback
([legacy-compatibility](legacy-compatibility.md)). A workstation or e2e stack, with no such deploy,
reads the list baked in the frontend image: every service by its DNS name, as before. Both nginx keep
`proxy_connect_timeout 2s` and `proxy_next_upstream` for a connect refused by a replica that DIED:
nothing was sent, so even a POST is safe to hand on. `deploy-replace.test.sh` asserts that the lists
are written where both proxies read them, and that each routed service is proxied to through its
target, on the port its label declares, and through nothing else.

**The proof is a test that sends throughout** (`.github/scripts/tests/deploy-rolling.test.sh`, a
fixture estate of the same shape): ~1500 POSTs at concurrency 12 across a release, ALL `200`, on
compose 5.5 and on 2.26.1 (the host's version); the same release done the old way, as its control,
shows hundreds of failures. A minute-boundary cron firing in both replicas was the one harmful shared-state
race found: the form reminder now claims its row with a conditional `UPDATE`
(`forms-reminder.scheduler.spec.ts` fails without it).

**The reload's own read of the workers was a race, and it was a deploy defect** (found as a CI flake
on PR #2939, 2026-11-02: `the reloads could not all be made (failed, 299 made)`, with ZERO failed
POSTs, so no request was lost). `rotation_reload` learns the workers' uid, and the list of workers it
will compare against, from the proxy BEFORE it signals the reload. It listed `/proc` and read the
uid afterwards from the FIRST worker listed - and under load the first one can be a worker the
previous reload retired, which exits on its own clock between the listing and that read. The read came
back empty and the deploy stopped with `had no worker to read before the reload`
(`awk: /proc/<pid>/status: No such file or directory` is its trace in the log). Production runs two
reloads per replaced service, so a deploy with traffic on it could stop the same way, before stopping
the old replica (safe: nothing was retired, a re-run passes). `workers` now reads a worker's stat,
command line and uid together and lists it only if all three read: a worker that is gone is not one.
Measured against a bare nginx under six looping clients, 30 runs of 300 back-to-back reloads: before,
283 of 9000 reloads failed (15 of 30 runs); after, 0 of 9000. The same race printed `can't open /proc/<pid>/cmdline` into the
log (the redirect failed before `2>/dev/null` applied); that noise is gone too.

**What is NOT zero, said rather than hidden:**

- **The first deploy carrying the target lists** still runs the OLD frontend image (1.6.2's, on its
  `upstream` lists), which reads no target list, while the five services behind it are replaced:
  each is drained the old way (the warning above names it), so that one deploy keeps the reset window
  the DNS drain had - and so does a rollback to a release older than the targets. The edge is on its
  targets from that deploy's seed on (its `nginx.conf` comes from the checkout). From the next deploy
  on, every overlap service leaves rotation before it stops. `deploy-rolling.test.sh` runs that switch
  from an estate deployed by 1.6.2's own library, and asserts it is drained and not refused. A
  removal date for that path is in [legacy-compatibility](legacy-compatibility.md). When the test sees
  a failed POST, it prints the client's failure times and the proxies' warnings, so a failure names
  its cause in the log itself.
- A WebSocket on the retired gateway or frontend is closed, and the client reconnects - a drop, not
  an error the member sees.
- media-service is `overlap` since 2026-12-07 (its state is in Postgres and two object stores,
  [the slices](services/media-service.md#moving-the-state-to-postgres-owner-2026-12-05)): no gap remains
  after the first release, which is a stop-then-start because the running replica is labelled `exclusive`
  (`HANDOVER_SERVICES` in `rolling.sh`, [why](services/media-service.md#slice-5-the-flip-built-2026-12-07)).
- **A call from one service to another goes through the mesh** since 2026-11-07, and is covered by
  the same take-out ([below](#service-to-service-calls-go-through-the-mesh)); what it still does not
  cover is said there.
- **The transition deploy** - the first one carrying this - moves the port from the frontend to the
  edge: about one second with nothing on `8081`. And compose 2.26 hashes a service with `depends_on`
  differently with and without `--no-deps`, so the deploy ALWAYS uses `--no-deps`; a manual `up -d`
  with dependencies on the host makes the NEXT deploy recreate `edge` and `adminer` once.
- **The first deploy carrying this costs more than that second.** The new `canari.deploy.replace`
  labels change the compose definition of `postgres`, `redis`, `garage` and `adminer`, so that deploy
  recreates them STOP-FIRST under live traffic (`redis` has no `start_interval`: `wait_healthy` can
  wait ~30 s). And the OLD frontend still runs `resolver valid=10s` while rolling.sh waits 3 s, so it
  can answer `502` for up to ~7 s per replaced service. Reasoned from how compose hashes a
  definition, not run. **The "no 502" reading is taken on the SECOND pre-release**; the first proves
  only that the edge took the port.
- The `*/5` Le Cercle webhook retry (`retryDueWebhookDeliveries`) does not claim its rows, so both
  replicas can retry in the overlap. Harmless: Le Cercle inserts with `ON CONFLICT(payment_intent_id)`,
  so no member is credited twice; only a counter update and a `[CERCLE]` line are doubled.

#### Service-to-service calls go through the mesh

**The cause (read in the code, 2026-11-07).** The replica lists governed the frontend and the edge,
but a service called its peer by Docker's DNS: `http://core-service:3012` from chat-delivery, media,
social and the SSR, `http://social-service:3014` from chat-delivery and media, and back. Docker's DNS
names a retiring replica until it STOPS, so a call can be accepted into its backlog after
`wait_unqueued` read it empty, and is reset when the listener closes - a POST cannot be replayed. The
first enumeration also missed four calls made by CODE DEFAULTS that no compose file set
(chat-delivery's `CORE_SERVICE_INTERNAL_URL` and `SOCIAL_SERVICE_URL`, core's `CHAT_DELIVERY_URL`,
media's `SOCIAL_SERVICE_URL` in `lives-mode.ts`). **And the callers held the address longer than
Docker did** (2026-11-07 review): the services run on Bun, whose `fetch` keeps a resolved address
30 s by default, so a caller went on dialling a replica's address after Docker had stopped naming
it. That is most of the control's failures below: with the 2 s cache the callers now keep, the same
calls by DNS saw no failure in one CI run (2026-11-13). The mesh stays, because the race it closes by
construction - a call queued on a replica that DNS still names as it stops - is not shown gone by one
clean run (the control is run with Bun's 30 s, as the services had it before).

**The fix: one more proxy in the rotation, `mesh`** (`infrastructure/edge/mesh.conf`):

- An nginx on the edge's image and digest, one `server` per routed service ON THAT SERVICE'S PORT
  (3010, 3012, 3014), each `proxy_pass http://$target_<svc>` from its own list `targets/mesh.conf`.
  A caller changes its host and nothing else: `http://mesh:3012`.
- **Pinned**: no release replaces it, a deploy only RELOADS it, and a reload keeps the listening
  sockets - so the proxy itself never leaves a gap.
- `keepalive_timeout 0`: no idle connection from a caller, so a reload's old worker holds nothing it
  must close. The variable `proxy_pass` keeps no upstream connection, so the pairing check (no old
  worker's socket on the retiring replica) means what it says.
- Headers and body pass untouched. The frontend nginx could not be the mesh: it strips `X-Internal-*`
  and runs `auth_request`, and it is replaced by every release.
- The rotation label is a list: `canari.deploy.rotation: frontend:3012,mesh:3012`. A take-out writes
  and reloads EVERY proxy named, and is refused at the first that fails; a restore tries them all
  and reports a failure only after.
- **Every Bun caller keeps a resolved address the resolver lifetime** (2 s,
  `BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS` in both compose files, held equal to
  `ROLLING_RESOLVER_TTL_SECONDS` by `deploy-replace.test.sh`), not Bun's 30 s: the mesh's address
  changes when it is recreated, and the review measured failures until t=30 s across a compose-style
  recreate with the default.
- An answer's headers get the frontend @ssr location's 32 KB buffer, not nginx's 4 KB: past it nginx
  answers a `502` the service never sent.
- **A mesh routing nowhere does not deploy green.** After its reload, `deploy-environment.sh` asks
  every route the plan gives it (`mesh_route_status`) for the routed service's `/api/health`, from
  inside that service, through the mesh, and fails the deploy on anything but `200` - every other
  post-deploy check goes through the edge and the frontend, and stayed `200` with the mesh dead.

**Two gates keep it whole.** `replace-modes.py` refuses, before anything stops, an `environment` value
naming a rotated service by its DNS name (`calls core-service by Docker's DNS, around its
rotation`). `.github/scripts/tests/internal-url-defaults.py`, run by `deploy-replace.test.sh` on both
estates, finds every `scheme://<service>:<port>` default in a service's production sources and
requires the deployed compose file to SET one of the variables in front of it - a code default
nobody set is how the four calls above were missed. Both fail on the compose files of `v1.6.6`.

**The reproduction.** `deploy-rolling.test.sh` case 2c deploys a release while a `caller` container
POSTs to the replaced `api`: through `http://mesh:3000`, pooled and not, every call answers `200`;
the control, the same caller on `http://api:3000`, sees the reset. Storm 2b reloads the mesh with the
frontend and the edge under a pooled caller, with no failure. Measured 2026-11-07 on a workstation:
through the mesh, 4,872 pooled and 5,160 unpooled calls, all `200`, both versions answering; by DNS,
4,008 `200` beside 2,609 refused and 12 hung to the client's 10 s bound; the storm, 41,281 calls
through the mesh, all `200`. Case 2d recreates the mesh itself under two callers: the one keeping an
address the resolver lifetime sends nothing that fails once the new mesh has settled (healthy, plus
that lifetime and a second), and is answered after it. A caller on Bun's 30 s default beside it is
printed, not asserted: on CI the stale address refused at once and Bun re-resolved (0.13 s of
failures for both), on the review's workstation it swallowed the connection and the gap lasted 30 s -
a property of the Docker host, which is why the setting is held by a test rather than measured.

**The count stays.** `rolling.sh` (`transport_resets`) reads each retiring replica's log before its
`docker rm`, and one sweep at the end of `replace_services` reads every running container of every
replaced service: `[TRANSPORT_RESETS] service=<name> container=<id> state=<retired|running>
count=<n>`, then `total=<n> unknown=<k>`; an unreadable log is `unknown` with a `::warning::`, never
`0`. The logs do not name the peer (bun 1.4 says `ECONNRESET` with no host), so the count includes
external callers and is read against an ordinary day; after the mesh, a rise at deploys is a defect.

**The retired replica's error lines are printed before it is removed (2026-11-25).** A release under
load once answered two `502`s right after the frontend's old replica was retired (run 39796209603),
and the retired nginx's `[error]` line, the one that names the failing hop, left with the container.
So `retire` now also prints, from the same window, every error line of the stopped replica
(`retired_errors_report`: nginx's `[error|crit|alert|emerg]`, a service's `ERROR` / `Error:`), each as
`[RETIRED_ERRORS] <service> <id>: <line>`, then `[RETIRED_ERRORS] service=<name> container=<id>
count=<n>` (`unknown` with a `::warning::` when the log cannot be read). `deploy-rolling.test.sh` case
1 asserts the exact counts (api 1, frontend 0) and, when a POST fails, prints these lines beside the
running proxies' logs, so the next failure names its hop. The cause itself was never reproduced and the entry is closed (owner, 2026-12-13):
[closure decision](decisions/2026-12-13/backlog-closures-of-2026-12-13.md).

**What it does not cover:**

- **The first deploy carrying it**: callers not yet replaced still call by DNS, and the mesh is
  created by `up` before its first reload. From the next deploy on, every call goes through it. A
  rollback to an older release returns to DNS, and `--remove-orphans` removes the mesh.
- **A bump of the nginx image recreates it** (it shares the edge's digest): calls fail until the new
  container is healthy and the callers' 2 s address cache has expired - a few seconds, not the
  edge's one.
- **A rollback to a release from before the mesh** runs that release's library, which never takes a
  replica out of the mesh, and its `git reset --hard` deletes `edge/mesh.conf` under the running mesh:
  callers not yet rolled back still call through it and can be reset as before this, and a mesh that
  restarted in that window could not load its configuration. `--remove-orphans` removes it once every
  caller is back on DNS, which bounds the window to that one deploy.
- media-service was `exclusive` until 2026-12-07: a call to it kept a stop-first gap, which a
  caller's address cache lengthened to up to 30 s before the 2 s setting above. It overlaps now.
- A public throttled route called from inside (the SSR to `/api/public/*`, no `X-Real-IP`) is keyed
  on the mesh's address instead of the SSR's - one internal caller either way.

#### A rollback across the replica lists

**A rollback to 1.6.2 runs 1.6.2's library, which knows the `upstream` lists and not the targets**
(2026-11-02). Its `git reset --hard` puts 1.6.2's `edge/nginx.conf` back first, which reads
`edge/rotation/edge.conf`, so the edge is handled by that library as it always was. The frontend it
finds is THIS release's, and that library classifies a proxy by its `nginx -T`: one that names a
`/rotation/` path must include its `rotation/frontend.conf` with its render id, or the deploy stops;
one that names none and names every service by `<service>:<port>` is a frontend from before its
lists, drained by DNS and a 3 s wait. So this release's frontend mounts its list at
`/etc/nginx/targets`, and its configuration names no `rotation` directory anywhere: at rest it names
every service by DNS, and 1.6.2's library drains it as one from before its lists - a `::warning`, no
refusal. `deploy-rolling.test.sh` runs that library (frozen as `rolling-fixture/rolling-upstream-lists.sh`,
with 1.6.2's edge configuration and fixture frontend beside it) against the real frontend image's
`nginx -T`, and then rolls a live fixture estate back with it and forward again.

**Two costs of that rollback, said.** It REFUSES while `targets/frontend.conf` still names a
replica - a take-out left behind by a deploy killed before its trap ran: that line is not
`<service>:<port>`, so 1.6.2's library cannot call the frontend one from before its lists, and stops
(`::error`, nothing replaced). The way out is not by hand: re-run the CURRENT release's deploy, whose
`rotation_seed` puts every list back at rest and reloads every proxy, then roll back; or, failing that,
write the file at rest (`rotation_seed`, sourcing this library) before re-running 1.6.2's. And it
costs ONE site-wide reset window of a few milliseconds: 1.6.2's `edge/nginx.conf` is an `upstream`
list, and the reload onto it starts the edge's worker with a `resolve` server it has never resolved -
the very window this section closes, crossed once, at that reload.

**A rollback to 1.8.3 or any release before call-service's side file (2026-12-02).** That library
rewrites `targets/frontend.conf` from a plan with no call-service route, and drops every line it does
not know. call-service's target is therefore NOT a line of that list: the image's configuration
declares `map "" $target_call_service { default call-service:3004; include .../frontend-call-service.entrie[s]; }` (an EXACT optional include: a leftover temporary file can never match it; the write goes through a dot-file),
and the library writes a side file `targets/frontend-call-service.entries` holding either nothing (the
default, the DNS name) or one `"" <container>:3004;` entry during a take-out. A glob matching nothing is
not an error, so the configuration loads whatever the older library leaves, and the older library never
touches that file. Two costs, said: a take-out left behind by a killed deploy stays in the side file
(the next deploy of this release rewrites it at rest, `rotation_seed`), and an older release's own
frontend image does not read it (it names call-service by DNS and is drained the old way).
`deploy-rolling.test.sh` freezes 1.8.3's library (`rolling-fixture/rolling-v1-8-3.sh`), seeds with it over a
directory this release wrote and an empty one, and runs `nginx -T` on the real frontend image.

**Re-running an older release's deploy runs THAT release's `rolling.sh`**, and a release from before
2026-11-01 never rewrites the lists. Had the lists rested naming containers, that rollback would
remove the containers they name - the frontend's list pointing at a gateway that no longer exists,
the edge's at a frontend that no longer exists - and answer `502` until something rewrote them. They
rest naming each service by DNS instead, with `valid=2s`, which is exactly what the older library
expects of the nginx in front: it starts the new replica, waits 3 s for every nginx to re-resolve, and
retires the old one, as it always did (its reset window included). The older compose file drops the
frontend's list mount and the older `edge/nginx.conf` reads no list, so after the rollback nothing
reads them; the untracked files stay, and the next deploy carrying the lists re-seeds them.

The rule is an invariant about what nginx RUNS, not about a file: **no deploy ends with a proxy
running a list that names a replica** - finished, failed (step 6), or interrupted. Three mechanisms
hold it, none of them a human procedure (2026-11-01 second review):

- **A failure between take-out and restore** restores the service in flight
  (`rotation_restore_in_flight`), whose reload is verified like any other. That restore ALWAYS
  reloads (`rotation_restore <service> force`, 2026-11-01 third review). A failed restore has already
  written the file at rest, so a retry that reloaded only on a changed file would reload nothing and
  report success while nginx still named the container.
- **A deploy that ends there anyway** - `set -e`, a final restore whose reload failed, a cancelled
  job, a dropped session - runs `deploy-environment.sh`'s EXIT trap, which does the same and says so
  at `::error`. `HUP`, `INT` and `TERM` are turned into exits so that trap runs for them too, and both
  serve workflows `exec` the script, so the runner's signal on a cancelled job reaches it rather than
  a parent shell. A `SIGKILL` runs nothing.
- **What none of that reached** - a retry that failed too, or a `SIGKILL` - is corrected first by the
  next deploy of this code: `rotation_seed` reloads EVERY running proxy, its list changed or not,
  because a file at rest proves nothing about what nginx loaded. The one window left is a rollback
  started straight after such a `SIGKILL` or double failure, before any newer deploy. Both are logged
  at `::error` when they happen, naming the consequence.

`deploy-rolling.test.sh` puts the frontend on a container's name with the file at rest and asserts
the next seed reloads it (with the old conditional reload, it did not), then rolls the fixture back with
the library main shipped before the lists (frozen as `rolling-fixture/rolling-pre-rotation.sh`) and
asserts the estate answers on the older version with no edge reload, and `deploy-replace.test.sh`
holds `ROLLING_RESOLVER_TTL_SECONDS` equal to that library's wait and to every `valid=`. It also
fails a restore's reload once and asserts the exit trap reloads again with the file already at rest,
skips a replica that is not running in a plain reload (and refuses it in a take-out), and checks that
both serve workflows `exec` the deploy. **The frozen `rolling-fixture/` libraries still carry the `printf | grep -q` defect that `pipefail-early-reader.test.mjs` forbids everywhere else, so a rollback to the releases they stand for would run it against a large `nginx -T` dump; the guard exempts them because editing them would falsify the rollback test.**

**The frozen `rolling-fixture/` libraries still carry the `printf | grep -q` defect that `pipefail-early-reader.test.mjs` forbids everywhere else, so a rollback to the releases they stand for would run it against a large `nginx -T` dump; the guard exempts them because editing them would falsify the rollback test.**

#### The edge is ready when it listens, not when it runs

**Found as a CI flake (2026-10-18), and it was a deploy defect.** `deploy-rolling.test.sh` failed its
first case, `v1 answers through the edge`, with `curl: (56) Recv failure: Connection reset by peer` in
**3 of 62** `Test CI Scripts` runs (jobs 117678020679, 117703956520, 117780454771; the other 59 passed
the same code). The edge had NO healthcheck, so `wait_healthy` returned at `running none` - the
moment Docker started the process, before nginx had opened port 80 - and `replace_services` handed
back an "up" estate. On Linux, Docker's port proxy accepts on `127.0.0.1:<port>` before the container
listens, fails to reach it, and closes with the request unread: a reset.

Evidence, on a Linux `dockerd` 28.5.2 (`docker:dind`, the runners' engine line): a request to a
started-but-not-listening nginx returns exactly `(56) Connection reset by peer`; `docker run -d`
followed at once by a request reset **30 times in 30**; with the healthcheck below awaited first,
**30 answered in 30**. Ruled out: the edge listening but unable to reach `frontend` gives the same
code, but `frontend` was already healthy and resolvable when the edge started (the plan replaces it
first), and the test now prints the edge's state and log on that failure, which separates the two.

**The fix is the readiness proof, in production too:** the edge's healthcheck is
`test -s /var/run/nginx.pid && grep -q ' 00000000:0050 00000000:0000 0A ' /proc/net/tcp` - the pid
file nginx's master writes after opening its listeners and installing its signal handlers (so the
deploy's `nginx -s reload` that follows has a master to reach), and the kernel's LISTEN row for `:80`,
which a stale pid file left by a killed container cannot fake. It proxies nothing: a probe THROUGH the
relay would open a `frontend` connection every 30 s. `deploy-replace.test.sh` requires prod, dev and
the fixture to carry the same test. No retry was added to the test: its single POST is the assertion.

**Cost, once:** adding a healthcheck changes the edge's compose definition, so the first deploy
carrying it RECREATES the edge on each estate - the ~1 s gap of an edge image bump, said above.

#### Every job checks out the SHA `release-kind` resolved, because `main` is a moving reference (2026-09-03)

All five jobs used to check out `ref: main`, and the comment above `CHECKOUT_REF` explained why it
is `main` and not the event's SHA - correctly, and only half the question. **`main` moves.** Five
jobs resolving it independently can resolve five different commits, and the window is not
theoretical: the bump's own push raises a `push` event (see the App-token side effect above), so
`ci.yml` is running on `main` while this workflow starts, and any pull request merged in those
minutes lands inside it.

**What made it a correctness bug rather than a race nobody would notice** is that
`release-kind.outputs.sha` is what tags the images and writes the `prod-released` / `dev-deployed`
markers. A second commit arriving mid-run would have been BUILT while the first one was RECORDED -
so the marker naming what production runs would have been wrong, with nothing anywhere disagreeing.
A recorded provenance that can be false is worse than none, because it stops the next person looking.

The commit is now resolved in the release's `bump` job and handed to every arm as `inputs.sha`.
One release, one commit, and the marker is a measurement instead of an assumption.

**AND THE CROSS-CHAIN HALF IS CLOSED TOO, since 2026-09-03.** `android.yml` and `ios.yml` used to
check out `main` by name, which was a smaller version of the same defect: a merge landing between
the two runs would ship a store bundle built from a different tree than production, and because
those workflows recorded no marker there was nothing anywhere to contradict. The fix was the one the
backlog said it needed - _deciding where the release's SHA is resolved ONCE for all three chains_ -
and the answer is `bump.outputs.sha`. `release-chain.test.sh` asserts that no arm checks out
`ref: main` and that all three receive that output, because this is a wiring property and wiring is
what a file can be read for.

#### AND IT SURVIVED ALL OF THAT ON THE OTHER SIDE OF THE RUNNER, FOR A WEEK (2026-09-10)

The 2026-09-03 fix stopped the arms resolving `main` **on the runner**. Neither estate uses
`actions/checkout` for the tree it deploys: each drives a long-lived checkout on its own box, and
both went on running `git reset --hard origin/main` there. **That tree is what production is served
from** - `infrastructure/docker-compose.prod.yml`, the nginx configuration and the migration SQL all
come from it, and only the service images come from the build.

So the marker was false in exactly the way the section above says a marker must never be. `serve-dev.yml`
referenced `inputs.sha` **twice, and both were inside the step tagging `dev-deployed`**: the only
thing the dev estate did with the commit it was handed was claim to have deployed it.

**The window is not small, and it is structural rather than accidental.** `serve-prod` needs
`[build, android, ios]`, so it waits behind the iOS build; measured on the last five releases, the
gap between the bump resolving the commit and the box resolving `main` again is:

| release                 | bump ends | box resets | gap             |
| ----------------------- | --------- | ---------- | --------------- |
| `v0.16.6` (production)  | 19:45:12  | 20:07:45   | **22 min 33 s** |
| `v0.16.6-alpha.7` (dev) | 19:29:05  | 19:35:13   | 6 min 08 s      |
| `v0.16.6-alpha.6` (dev) | 14:14:57  | 14:21:45   | 6 min 48 s      |
| `v0.16.6-alpha.5` (dev) | 01:19:09  | 01:24:34   | 5 min 25 s      |
| `v0.16.6-alpha.4` (dev) | 12:45:11  | 12:50:47   | 5 min 36 s      |

Auto-merge lands pull requests unattended throughout. Both boxes now reset to `inputs.sha`; the
released commit is the bump on `release/vX.Y.Z` (every release since 2026-10-30), fetched by sha,
and the reset fails loudly if it somehow is not there.

**THE TEST WRITTEN TO CATCH THIS PASSED ON THE MARKER.** The assertion was `grep -q 'inputs.sha'`
over the file, and the line satisfying it was the line making the false claim. It now derives the
population - every workflow declaring a `sha` input, which is what "was handed a commit" means, and
which correctly excludes `scheduled.yml`'s dev refresh - and asserts of each that every `git reset
--hard` names that commit. A presence is not a property.

#### The dev estate is the PRE-RELEASE target, and the promotion is gone

| The release | Jobs that run                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------ |
| pre-release | `release-kind`, `detect-changed-services`, `build-frontend`, `build-docker-images`, `deploy-dev` |
| stable      | the same four, then `deploy-to-server`                                                           |

**`build-frontend-dev`, `build-frontend-images-dev` and `promote-dev-to-main` were deleted on
2026-09-03.** The first two were a near-identical copy of the frontend build, kept only because one
push used to deploy both estates at once - a run deploys exactly one now, so the single job picks
the estate's `VITE_*` set and tags the right images. **The frontend cannot be re-tagged from one
estate to the other**: SvelteKit inlines `import.meta.env.*` at build time, so the API origins, the
Authentik client id and the "test environment" banner are baked into the bundle.

`promote-dev-to-main` fast-forwarded `main` onto `dev` once the dev estate had ANSWERED
`/api/version` as that commit. It existed because `dev` was a branch nothing else would advance, and
a branch nobody promotes is a parking lot. With one branch there is no promotion left to perform.

**WHAT WAS LOST WITH IT, stated because it was real:** an automatic proof, on production-shaped
data, that a commit serves before production is given it. A pre-release provides that only when
somebody publishes one. That is the trade the user chose, and it is written here so a later session
does not "restore" the promotion by accident.

All of the dev arm is gated on the repository variable `vars.DEV_ENVIRONMENT_ENABLED`, **`true` since
2026-09-02**. It is a `vars` and not a `secrets` entry so its value shows in the run log - a silent
gate is one nobody can debug. Setting it to anything but `true` makes a pre-release deploy nothing.

**A skip is not a success, and `deploy-dev` learned that the hard way.** Its `if:` accepted
`result == 'skipped'` for the jobs it listed - correct in itself, since a skip legitimately means
"this service did not change" - but the frontend BUILD was not in its `needs:` at all, so a FAILED
frontend build let the deploy run and point the stack at `frontend-ssr:dev`, an image never pushed.
GitHub reports a job whose dependency failed as **skipped**, not failed, so the two states are
indistinguishable from the status alone; what makes the disjunction honest is the `needs:` edge,
because without it there is no result to read and the condition is vacuously true. `build-frontend` is
in `needs:` and its result is checked, alongside the image job's.

**The deploy body is three scripts, not inlined YAML, and BOTH estates are on them since
2026-09-24.** `infrastructure/deploy/render-env.sh` resolves every `.env` key from
`infrastructure/deploy/env-manifest.tsv` and refuses to write a partial file;
`infrastructure/deploy/deploy-environment.sh` then takes the environment as an argument; and
`infrastructure/deploy/verify-secrets.sh` asserts afterwards that the CONTAINERS hold what was
rendered. Dev reads `DEV_<NAME>` for every secret and never the bare name, so a missing dev secret
is EMPTY rather than production's value.

**Production moved last, and it took `serve-prod.yml` from 943 lines to 306.** Dev had exercised the
scripts for three weeks while production kept 277 lines of hand-written
`if [ -n "$X" ]; then upsert; else warn; fi` and its own copies of the pull, the up, the migrations
and the health wait. Two things the swap bought immediately: the service list a deploy requires to
be running is DERIVED from the compose file rather than hand-listed, where the hand list had never
contained `frontend-ssr`; and the equivalence was measured rather than assumed - rendering
production's `.env` through the script reproduced all 61 keys with **no value different**. Two
things it cost, both caught before shipping: the old job named its variables after the key they
rendered (`AUTHENTIK_BASE_URL` held `secrets.AUTHENTIK_URL`), which `render-env.sh` does not read,
and `deploy-env.test.sh` now asserts the variable NAME rather than merely that the secret is
mentioned. Everything about the estate itself is on
[dev-environment](infrastructure/dev-environment.md), the only copy.

`scheduled.yml`'s `dev-reset` job empties dev and loads the fictional seed, on demand only (no cron,
not part of `all`), behind the same gate. Nothing copies production's data into dev since 2026-10-16
([dev-environment](infrastructure/dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production)).

### Housekeeping: only what Canari owns (2026-12-03)

**The deploy ends by reclaiming what CANARI left on the host, and nothing else.** Until 2026-12-03
it ended on `image prune -af --filter until=24h`, `container prune -f` and `builder prune -af`
against the whole daemon, and the daemon is SHARED with other tenants (Le Cercle, MiConnect,
Portail-etu): every unused image of theirs older than a day went with each Canari deploy - Le
Cercle's deploy-by-sha images included, which left it no image to roll back to - and any stopped
container of theirs would have gone too. A denylist ("not running") is not an owner; the
replacement, `infrastructure/lib/canari-housekeeping.sh`, is an ALLOWLIST:

| Removed | Scoped by | Kept |
| --- | --- | --- |
| stopped containers | `--filter label=com.docker.compose.project=<this estate>` (the compose file's `name:`, `canari-prod` or `canari-dev`) | every other project's |
| dangling images | no `-a`, `--filter label=org.opencontainers.image.source=https://github.com/<image prefix>` (stamped by `docker/metadata-action` in `build.yml`), `until=24h` | every unlabelled or foreign layer |
| release images | by NAME, `<registry>/<owner>/<repo>/<repository>:v<semver>` (a prefix of any other shape is refused), `docker image rm <ref>` without `-f` | per repository, **the newest 3 STABLES** (production's running one plus two rollbacks) **and, ranked apart, the newest 3 PRE-RELEASES** (dev's), each in semver order - dev and production share the daemon, so one ranking would let three alphas newer than the stable evict every stable rollback - and any image a container uses, running or stopped, whatever its project |

**Never touched:** volumes, networks, the build cache - a deploy only pulls, so the cache on the
host is not Canari's, and `builder prune` has no filter that names an owner - and **third-party
images**. A superseded `postgres`, `redis`, `nginx` or `garage` layer carries no Canari label, so it
is no longer reclaimed by anything Canari runs: after a pin bump the old one stays on the disk until
someone removes it by name. That is a slow, measurable growth (`docker system df`,
[storage-forecast](infrastructure/storage-forecast.md)), accepted over deleting what may be a
co-tenant's.

**Nothing in it can fail a deploy.** It runs under the deploy's `set -euo pipefail` after the estate
is serving, so every step that can fail (`mktemp`, `image ls`, a prune, a refused `image rm`) logs a
WARN and ends the pass. Each kind logs one INFO line with its count, and each removed release ref
its own. The daily [docker-prune](../../infrastructure/docker-prune/README.md) follows the same
allowlist and the same two counts (`--keep`, `--keep-prereleases`).

**The guards.** `canari-prune-scope.test.mjs` reads every tracked script and workflow and fails
`make test-ci-scripts` on a prune without a `label=<key>=<value>` filter (a bare key matches any
tenant setting it), on every `system`, `builder` or `buildx` prune, and on every removal by name
(`rmi`, `image|container|volume|network rm`, `xargs docker rm`, `compose down -v|--rmi`) that its
`ALLOWLIST` does not name with the reason its names are Canari's own - `docker -H x ...`, `sudo
docker` and a `$DC` wrapper included. `canari-housekeeping.test.sh` pins the ranking, the filters as
passed to a fake docker, the survival of a failing step under `set -e`, and that the two counts
equal `prune.py`'s.

### The smoke sign-in (WP-SMOKE-LOGIN, decided 2026-10-18)

`serve-dev.yml` runs `.github/scripts/smoke-login.mjs` right after the wasm check and BEFORE
`dev-deployed` moves, so a refused sign-in leaves the marker where it was and gate 4 refuses the stable
(a stable ships the pre-release that served dev). It walks what a browser walks: MiConnect's flow
executor (`/api/v3/flows/executor/<slug>/`), the authorization code, `POST /api/auth/oidc/callback`,
then `GET /api/auth/verify` with the minted token (the auth_request that guards every route). It
needs no browser and no PIN: it proves the identity and token path, not the MLS vault.

**Dev only, by construction (user, 2026-10-18).** The step lives in `serve-dev.yml` and reads
`DEV_SMOKE_*` secrets of the `development` environment. No production credential exists in GitHub, and
`serve-prod.yml` never signs in. Production's sign-in stays covered by the wasm check, the stable's
gates and the dev run having passed on the same code.

**Absent secrets are a named, loud skip, never a pass.** Neither set: exit 0 with a
`::warning title=Smoke sign-in SKIPPED` and a run-summary block saying NO sign-in was tried. Only one
of the pair set: exit 1 (a half-created pair must not read as "not configured"). A refusal exits 1 with
the stage it died at (`ak-stage-password`, `oidc-callback`, `verify`...) and the reason, never the
password; the summary says the marker was not moved.

**What it needs** - both secrets exist since 2026-10-18 (a dedicated external account with no
admin right; it creates its own row on dev at first sign-in):

| Name                 | Kind   | Where                     | What                                                                                                                                                                   |
| -------------------- | ------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEV_SMOKE_USERNAME` | secret | `development` environment | the login of a DEDICATED MiConnect account used by nothing else                                                                                                        |
| `DEV_SMOKE_PASSWORD` | secret | `development` environment | its password; it must be able to pass the flow with NO second factor (the campaign's service-account path has none, [cross-client-campaign](cross-client-campaign.md)) |

It reuses `DEV_AUTHENTIK_URL` and `DEV_AUTHENTIK_CLIENT_ID`, which dev already has. The flow is NOT a
variable: `serve-dev.yml` passes `SMOKE_FLOW_SLUG: password-login`, because MiConnect's default flow
(`miconnect-auth`) is CAS-only - it identifies a password account and then DENIES it
(`ak-stage-access-denied`).

**The real shape (authentik 2026.8, first live run 2026-10-18)** - the first version was written
against fakes and died on it with `flow executor answered HTTP 302`:

- the walk starts on `/if/flow/password-login/?next=<authorize URL, ENCODED>` and hands the executor
  that page's whole query string as `?query=`, as the flow interface does. **`next` raw loses
  everything after its first `&`**: the flow then ends on an authorize URL holding only `client_id`;
- an ACCEPTED stage answer is a **`302` back to the executor's own URL** (follow it with the jar), a
  REFUSED one a `200` challenge carrying `response_errors`;
- the stages are `ak-stage-identification > ak-stage-password > xak-flow-redirect`, the redirect
  pointing at the authorize URL, which then `302`s to `/auth/callback?code=...` on the session cookie.
  No consent stage and no CSRF header were needed.

**A failure names the hop that answered (2026-12-05).** The `v1.8.7-alpha.2` deploy failed once with a bare
`flow executor answered HTTP 50x` after 25 s, and nothing recorded whether the provider or a gateway in front
of it had answered. Every failed request of the walk now reports `HTTP <status> from <idp|app> <METHOD> <path>
after <n> ms [<headers>]`, the headers read from the allowlist `HOP_HEADERS` (server reduced to its product token, edge ray and request
ids, upstream status, retry hint, content type; never cookies, authorization, `via` or `x-powered-by`; values are printable ASCII with `%` neutralised so a header cannot inject a workflow command), and a request that gets no
answer is a `transport` failure with its elapsed time. Hosts and queries are left out of the line. **There is
deliberately no retry**: it would hide the event; a retry is a separate decision with its own measured rate.
`smoke-login.test.mjs` pins 502, 504 and 500 stubs with distinct headers.

The fake in `.github/scripts/tests/smoke-login.test.mjs` copies that shape, the CAS-only denial
included. A different component named in a failure is the flow asking for a stage the account cannot
answer; the message names it, and says "second factor" only for an `ak-stage-authenticator-*`.

**The smoke account accepts MiConnect's terms, as a person does (2026-11-18).** Since #3839 the dev
provider names the terms flow (`miconnect-authorization`,
[authentik](infrastructure/authentik-terms-of-use.md))
as its authorization flow, so an account whose `cgu_version` is not the current text gets one
`ak-stage-prompt` after the sign-in flow. The `v1.7.1-alpha.1` deploy died on it ("a stage this account
cannot answer: ak-stage-prompt"). The script now recognises THAT prompt and no other - an
`ak-stage-prompt` whose only field asking for an answer is the `cgu_accept` checkbox, beside the
hidden `attributes.cgu_version` - posts every field the browser posts (static text excluded) with the
box ticked, and logs one line naming
the version. That happens once per version of the text; the next deploy skips the page. Any other
prompt fails at `flow` naming its fields. The test reads the two field names out of `45-consent.yaml`,
so a renamed field fails the test rather than the next deploy.

### The store arms (`ios.yml`, `android.yml`)

Called by `release.yml` with the sha, the version and the release kind, so the Play track
and the App Store channel cannot disagree about what is being released:

| Workflow      | Output                                                                                                                   | Stable             | Pre-release      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ | ---------------- |
| `android.yml` | `.aab` for Google Play                                                                                                   | `production` track | `internal` track |
| `ios.yml`     | `.ipa` via `altool`, then the App Store version created, the build attached and the whole thing **submitted for review** | App Store review   | TestFlight       |

**iOS USED TO STOP AT TESTFLIGHT, AND THAT WAS THE LAST ASYMMETRY BETWEEN THE TWO STORES.**
`altool --upload-app` hands Apple the binary and returns - exactly right for a pre-release, and one
manual gesture short of shipped for a stable: somebody had to open App Store Connect, create the
version, attach the build and press Submit. Nothing asked for that gesture and nothing reported its
absence, while the same release put Android on the Play `production` track by itself. So a stable
release was **half-shipped by construction**. `tools/app-store/submit.mjs` closes it; everything
about how, including the release-notes file a human owes each stable and why its first line names
its own version, is in [its README](../../tools/app-store/README.md), the only copy.

**A deferred App Store submission is completed by the clock, not by a human (2026-11-25).** When a
stable's iOS arm finds Apple's single version slot held by a version in review, it defers (exit 75,
green). Until 2026-11-25 nothing ever retried: `1.8.1` deferred on `1.8.0`, the slot freed, and the
App Store had no `1.8.1` while Play did. The daily `stores` job of `scheduled.yml` now runs
`submit.mjs --catch-up` before its report - the latest stable only (a stale missing one is skipped),
never older than a version Apple holds, never over a version Apple is reviewing or one App Review
refused, and never while a stable's `release.yml` run is in flight - with the notes read from the
stable's own tag, the App Store credential in the one step that submits, and no wait anywhere, so a
10-minute timeout bounds its writes far below any stable's time to its own submit. A stable queued
behind a version in review now reads `queued` in the store report, a pass. The rules, the
interaction with the next stable and the tests are in
[the App Store README](../../tools/app-store/README.md#a-deferred-submission-completes-itself---catch-up-2026-11-25).

### The iOS upload asks Apple whether it already holds the build (2026-12-06)

A late failure of the iOS job (found on `v1.8.2-alpha.2`: the release-asset upload died in a GitHub
5xx after `altool` had succeeded) makes the re-run upload the same build number again. The
`ITMS-4238` arm after `altool` already turns Apple's refusal into success, so this step is a faster,
belt-and-braces path that does not depend on altool's wording, not the only recovery. The build
number is read off the archive, and the step `Ask App Store Connect whether this build is already
uploaded` asks `GET /v1/builds?filter[app]=..&filter[version]=..` through
`.github/scripts/testflight-build-present.mjs` BEFORE `altool` runs: a listed build skips the upload
(and still reports `uploaded=true`, so the submission step runs), an empty list uploads. The answer
is classified by status and field, never by message, and **an API that cannot be reached, an
auth refusal or a body without a `data` list FAILS the job** - skipping on "unknown" would ship a
release with no build behind a green job, uploading on it is the blind retry. The self-test
(`.github/scripts/tests/testflight-build-present.test.mjs`, in `make test-ci-scripts`) runs the
decision against recorded answers. The narrow `ITMS-4238` arm after `altool` stays for the one case
the question cannot see: a build uploaded minutes ago that Apple has not listed yet.

### The Android release build packages both ABIs because Gradle builds them (2026-11-21)

`v1.7.3-alpha.4` failed the new ABI check ("has no native library for armeabi-v7a") although `--target aarch64 armv7` was passed. The log shows ONE `cargo` run (`Finished release ... in 4m 37s`), one `symlinking lib ... jniLibs/arm64-v8a`, then Gradle's "There are no .so files available to package in the APK for armeabi-v7a". The tauri CLI compiles only the FIRST target itself; every other ABI is built by the Gradle task `rustBuild<Arch><Profile>`, which runs `tauri android android-studio-script --target <t>`. In this repo those tasks were empty `DefaultTask`s: `d4b181ef40` (2026-04-10, "routine Tauri gen update") deleted `buildSrc/.../BuildTask.kt` and its wiring in `RustPlugin.kt`. That is why the build was arm64-only before #3932 too, and why `--target` changed nothing.

The fix restores both files at the tauri-cli 2.12.5 template's own path (`buildSrc/src/main/kotlin/`, so a future `tauri android init` diffs empty), with the template's body: `ExecOperations` (Gradle 9 removed `Project.exec`), `projectDir` captured as an `@Input`, `tasks.register`. Two things differ, on purpose: the binary is `bun`, and `rustBuildUniversal` stays what the template makes it. PR CI cannot run those tasks, so `android-app-compile.sh` asks Gradle (`:app:help --task rustBuildArmRelease` and two siblings) and fails unless each is a `BuildTask`; its self-test covers the refusal. The ABI check in `android.yml` remains the proof on a release: the next pre-release must show a second cargo run and `lib/armeabi-v7a/libmines_app_lib.so` in the AAB and the APK. Do not "tidy" `buildSrc` back to empty tasks.

### The Android release build restores Gradle, it never saves it (2026-11-09)

`android.yml` cached nothing under `~/.gradle`, so every release fetched the Gradle wrapper
distribution (`services.gradle.org`) and the dependency jars (Maven Central, GitHub) cold. The run of
`v1.6.9-alpha.1` failed three times on a 504 and a 10 s read timeout from those hosts. The fix is a
cache, not a retry or a longer timeout: `actions/cache/restore` of `~/.gradle/caches` and
`~/.gradle/wrapper`, under the SAME key `compile-android-app` (`ci.yml`) already saves
(`gradle-app-<os>-<hash of every Gradle file of the app and its plugins>`, prefix fallback; see below).

- **Read-only in the release, and that is the safety argument.** GitHub scopes a cache to the ref
  that wrote it and lets a ref read its own and the default branch's. A release runs on a tag ref:
  it can read what `main` wrote, can never read a pull request's cache (`refs/pull/N/merge`), and a
  save from the tag would be unreadable by the next release anyway. So only `compile-android-app`
  running on `main` (reviewed code, green CI) writes it, and the release only avoids downloads;
  Gradle still resolves from the committed build files, so what is built is unchanged.
- **A cold cache is the old behaviour, not a failure.** `compile-android-app` runs on `main` only
  when the Android tree changed, and an unread entry is evicted after 7 days; a release after that
  downloads as before.
- `test-android` and `compile-android-app` already cached these paths with `actions/cache`.
- **The key names EVERY file that declares an Android dependency, and it is written once**, in `.github/actions/gradle-app-cache` (`ci.yml` saves through it, `android.yml` restores read-only through it): the app's `gen/android` Gradle files and wrapper properties, every `build.gradle*`/`*.kts` of `plugins/` and `patches/`, and `android-app-compile.sh`. A plugin's build file adds dependencies the app's files never mention; a key that left it out HIT a cache without them, and the build downloaded from Maven Central and failed on a 429 (`kotlinx-coroutines-core-jvm` through the gallery plugin's `activity-ktx`). `gradle-cache-key.test.mjs` asserts every tracked Gradle file under `frontend/src-tauri` (but `android-tests/`, which has its own cache) matches a key glob. Not covered: a Tauri plugin crate's own Gradle files, which live in the cargo registry and move with `Cargo.lock`.

### The Android release build resolves from a cache CI completes and proves offline (2026-11-25)

Twice on 2026-11-25 (the `1.8.1` stable, run 45606794415, and `1.8.2-alpha.1`, run 45628311408) the
Android build died on Maven Central `429 Too Many Requests` for `error_prone_annotations-2.26.0.jar`,
resolving `:app:universalReleaseRuntimeClasspath`. **The restore above had HIT its exact key**
(`Cache restored from key: gradle-app-Linux-...`, 1956 MB): the cache was restored and incomplete.
`compile-android-app` only runs DEBUG tasks (`compileArm64DebugKotlin` and three more), so no release
classpath was ever resolved there, and nothing in the cache named the jars only a release links.

The fix is in what CI saves, not in a retry:

- `android-app-compile.sh` also runs the REAL release chain minus rust: `checkUniversalReleaseAarMetadata`,
  `checkUniversalReleaseDuplicateClasses`, `processUniversalReleaseMainManifest`,
  `mergeUniversalReleaseNativeLibs` (the android-jni transform that failed), `minifyUniversalReleaseWithR8`,
  `assembleUniversalRelease` and `bundleUniversalRelease` (R8, the resource shrinker,
  packaging, bundletool, signing). The three `rustBuild*Release` tasks are excluded (native code this
  gate does not need). Two things are made in the job and never committed: a STUB `libstub.so` under
  `jniLibs` (without an input, `mergeUniversalReleaseNativeLibs` is NO-SOURCE and resolves nothing: the
  first version of this gate ran it that way and proved little), and a THROWAWAY keystore plus
  `keystore.properties` from `keytool` (the release signing config needs a store; no secret is used).
  Both are removed on exit, and a real `keystore.properties` or stub is never overwritten.
- **It runs twice**, and every one of those tasks must EXECUTE both times (NO-SOURCE, SKIPPED and
  UP-TO-DATE are refused): online (fills `~/.gradle`) and `--offline`, which reaches no network and
  fails on a `> Could not` line. **Between the two, `app/build` is deleted** (the Gradle caches stay):
  without that the offline pass is all UP-TO-DATE and proves only that inputs can be fingerprinted,
  not that the task actions run from the cache. It then asserts an `error_prone_annotations` jar (any
  version) is in `modules-2/files-2.1`. The self-test covers each refusal. (An earlier attempt resolved
  configurations from an init script; AGP's flavored configurations do not resolve outside AGP's own tasks.)
- **The cache key moves**: `android-app-compile.sh` is now part of the key's `hashFiles` (`ci.yml` and
  `android.yml` identically). Without that the old key would have kept winning: an exact hit is never
  re-saved, so the incomplete entry would have lived on. Any later change to the script, or to a build
  file, re-keys it the same way.
- **The fix is inert until `main` saves the new key.** A pull request saves under its own ref, which a
  release cannot read; only the post-merge CI run on `main` (about 20 minutes) writes the entry a
  release restores. A release cut in that window still restores the old, incomplete one. Each entry is
  about 2 GB against the repository's 10 GB cache limit, and every pull request that edits the script
  saves one under its own ref, so many of them evict each other (GitHub evicts the oldest).
- `android.yml` only takes the new key: still restore-only, still online. A release should now find the release
  classpath in the cache and Gradle does not ask the network for what it holds.

**What the offline pass does not prove**, said plainly: it runs in the job that just filled the cache,
so it shows that the resolution needs nothing outside `~/.gradle`, not that a later restore holds it
(the restore and the save are two jobs). That last link is the next `main` run saving under the new
key and the next release restoring it; the release log's `Cache restored from key` plus no `Download`
lines from `repo.maven.apache.org` is the reading. **A cold cache** (nothing saved yet on `main`, or
evicted after 7 days) still downloads as before and can still meet a `429`; the answer is a rerun of
the failed job, written into `CHANGELOG.md`, never a skipped gate. Dependency locking was not added:
the versions are already pinned by the build files and the Gradle wrapper, and a lockfile would not
have kept a missing jar out of the cache.

**iOS has no twin of this defect**: `compile-ios-app` builds the whole app (not a debug subset) before
saving SwiftPM's cache, so the release resolves the same packages.

### The iOS release build restores SwiftPM, it never saves it (2026-11-09)

The Android twin above, for the Swift packages: `compile-ios-app` (`ci.yml`) saves
`~/Library/Caches/org.swift.swiftpm` (SwiftPM's bare clones and binary artefacts) with `actions/cache`
under `swiftpm-<os>-<hash of the app's Package.resolved and every plugin Package.swift>`, and
`ios.yml` only `actions/cache/restore`s that key (prefix fallback), for the same read-only reason
(a tag ref reads what `main` wrote, never a pull request's cache). A miss fetches as before.
**CocoaPods is not cached because nothing downloads through it**: `gen/apple/Podfile` declares no pod
(Firebase is a Swift package, see its comment).

**The failure that prompted it was not a dependency fetch.** Main's run on the bump commit of
`v1.6.9-alpha.1` (`compile-ios-app`) died in `Build MLS WASM`, step `Install wasm-pack`:
`curl: (56) The requested URL returned error: 504` from the GitHub release download, after a
WASM-cache miss. A network blip, not a defect in the code, and not iOS-specific: the step is in the
shared `build-mls-wasm` action, so web, Android and iOS all pay it on a cache miss.
`scripts/install-wasm-pack.sh` now downloads to a file with `curl --retry 5 --retry-all-errors` and
unpacks it (a pipe into `tar` cannot be retried); the pinned URL returns the same bytes on a retry.

**BOTH ARMS ARE ALSO HAND-DISPATCHABLE, AND THAT IS A CAPABILITY RATHER THAN A SECOND DOOR.** It is
the only way to compile Swift, ObjC or Kotlin from the Windows workstation this project is developed
on. What makes it safe is `publish`, an INPUT: `release.yml` takes the callable default `true`, a
hand dispatch defaults to `false`, and every step that reaches a store or a release reads it. The
version that reasoned about `github.event_name` instead is the defect described two sections down -
in a called workflow that field is the CALLER's event, so the reasoning is not merely wrong, it is
unanswerable.

#### The Linux desktop build is SUSPENDED, not lost (2026-09-03)

**Superseded for 1.12.6: `desktop.yml` is back, for all three desktop platforms** (a `workflow_call` library called by the `desktop` job of `release.yml`, nothing waiting for it) - [desktop-app](desktop-app.md). The history below stays because its guards are live.

`appimage-release.yml` was deleted on the owner's decision - _"il n'y a actuellement aucune
perspective de ce cote la"_. It worked: it built and attached a `.AppImage` to every release, and it
carried the same baked-origin assertion the store bundles do. Nothing was broken about it; there is
simply no audience for a Linux desktop client right now, and a release workflow nobody wants costs
about ninety seconds and ninety megabytes on every tag.

**What actually went, and what deliberately stayed.** The workflow file went, the README stopped
advertising a Linux desktop client, and the tables here and in
[the French guide](../user-guide/workflow-developpement.md) lost their row. **The incident records
kept the word on purpose**, because each one explains a guard that is still live: the
`@tauri-apps/plugin-log` parity check exists because a version mismatch killed Android, AppImage and
iOS on one tag, and the `rustflags` warning in `.github/actions/build-mls-wasm/action.yml` exists
because the AppImage release of v0.14.1 died of a leaked `-D warnings`. Deleting those sentences
would delete the reasoning behind checks that still run.

**Bringing it back is one file and no decisions.** The last version is in this repository's history
(`git log -- .github/workflows/appimage-release.yml`), Tauri's `bundle.targets` is still `all`, and
nothing else was adjusted to make its absence work - so restoring the file restores the behaviour.
`v0.15.0-alpha.1` is the last release carrying an AppImage asset; the asset was left attached rather
than deleted, because a published release is a record.

**One runtime fact survives the removal and must not be tidied away with it.** On
`tauri://localhost` - iOS, macOS _and_ a Linux desktop build - WKWebView drops the refresh cookie,
which is why the client carries it in `X-Canari-Refresh` instead. That is a property of the engine,
not of a workflow, and it stays true for anyone who builds the desktop target locally
([sessions](sessions.md#the-credential-a-client-carries-itself)).

**THERE IS NO TESTFLIGHT GROUP TO SELECT, and that surprised the checklist.** `altool --upload-app`
hands the build to App Store Connect, and every INTERNAL tester sees every processed build
automatically - internal groups are not opt-in per build, unlike external ones. That is exactly why
decision 9 chose internal channels: no Beta App Review in the loop. On iOS the alpha/stable
difference is the backend the bundle is built against, and nothing else.

**PLAY ACCEPTS TWO TRACKS NOW BECAUSE EACH ALPHA CARRIES ITS OWN `versionCode`.** One upload per job
is still the rule - Google rejects re-uploading the same `versionCode` to a second track in one job,
confirmed on v0.9.21 (_"Version code 9021 has already been used"_) - and what changed is that
`bump-app-version.sh` bands the pre-release counter into the code, so an alpha and its stable are
different numbers. See the version-bump section for the band.

**AN ALPHA POINTS AT `dev.canari-emse.fr` AND A STABLE AT PRODUCTION, ASSERTED IN ALL THREE.** This
is the one place in the migration where a mistake ships to phones: a store build bakes its backend
origin in and cannot be re-pointed afterwards, so an alpha built against production would let the
tester programme write to real data, and a stable built against dev would point every user at a box
wiped every Monday. Neither is visible in a green pipeline, so each workflow resolves the URL and
FAILS on a mismatch. There is no fallback from the `DEV_*` secrets to the production ones - falling
back is precisely how an alpha ends up talking to production.

### Package 2: publishing a release (`release.yml`) - the one entry point

**THREE HUMAN GESTURES, AND NOTHING ELSE MOVES** (user, 2026-09-03): open a pull request, which
`arm-auto-merge.yml` squash-merges onto `main` once `CI passed` is green and which deploys NOTHING;
publish a pre-release `vX.Y.Z-alpha.N`, which deploys `dev.canari-emse.fr` and feeds the store
tester programmes; publish a stable `vX.Y.Z`, which deploys production and both store production
channels.

`release.yml` is the only workflow either publication triggers, and it has five jobs:
`preflight` -> `bump` -> `deploy` + `android` + `ios`.

**IT CARRIES BOTH PUBLICATION PATHS RATHER THAN BEING TWO FILES, and the reason is worth keeping.**
The two publications are one machine differing by one boolean. A second entry point would either
duplicate the chain - the exact "a decision taken more than once" defect this rebuild removed - or
add a THIRD level of reusable-workflow permission plumbing, which is what killed this chain's first
run. So the paths are told apart by the EVENT TYPE:

| event         | estate               | Play         | App Store                |
| ------------- | -------------------- | ------------ | ------------------------ |
| `prereleased` | `dev.canari-emse.fr` | `internal`   | TestFlight               |
| `released`    | `canari.emse.fr`     | `production` | submitted for **review** |

**AND THAT CLOSED A DEFECT NOTHING COULD SEE.** `published`, the old trigger, fires for BOTH kinds,
so the "Set as a pre-release" checkbox was invisible and the version string was the only statement
read - ticking the box on a `v0.17.0` silently deployed production, and forgetting it on a
`v0.17.0-alpha.1` silently pushed a tester build to both production channels. Neither shows in a
green run. `prereleased` and `released` fire for exactly one kind each, so both statements now
arrive and the preflight compares them: the event says one, `release_kind()` says the other, and a
mismatch is a refusal naming BOTH sides, because whichever is wrong the reader has to know which to
change. The dispatch path keeps the old behaviour, deliberately: a dispatch carries no checkbox, so
the version is the only statement made. The three arms are `uses:` calls, not
`workflow_run` listeners, so they are jobs of ONE run: one page to read, real `needs:` ordering,
and the same inputs to all three.

**AND INSIDE EACH ARM, THE STORE COMES BEFORE THE GITHUB RELEASE ASSET** - which is not cosmetic
ordering, it is what `v0.16.0` cost. Both arms attached their bundle to the GitHub release BEFORE
publishing to the store. On the stable that attachment was refused (`Resource not accessible by
integration`, pointing at _update-a-release_, with `Contents: write` granted and PRINTED by the
runner), and `Upload to TestFlight` plus the App Store submission were both `skipped` behind it:
production and Google Play received 0.16.0 and **Apple received nothing**, the run complaining only
about the convenience. The Android arm had the identical ordering and merely happened to succeed.
**A store is the deliverable; a release asset is a copy for humans** - so the store is served first
and a refusal on the asset still fails the job, having already shipped. The assertion is on the
ORDER and on the ABSENCE of `continue-on-error`, because swallowing the refusal would trade a
visible skip for an invisible one. **The refusal itself is unexplained** and open in
[backlog](backlog.md), with six causes ruled out by measurement.

**WHY IT IS ONE FILE NOW.** Until 2026-09-03 the two publications drove FOUR workflows chained by
`workflow_run`, and three things were measured wrong on the first day the chain ran for real:
nothing was gated on the TESTS (the chain required the BUMP to succeed, which is a different
statement, and `v0.15.0` shipped on a RED run); production went AHEAD of dev, the two gestures
landing on two unrelated commits with nothing comparing them; and each chain resolved `main` for
itself. All three are the same defect - a decision taken more than once, and a precondition
asserted nowhere.

#### The nine gates, and the one that makes a lag impossible

`.github/scripts/release-preflight.sh` runs before the bump, so a refusal refuses the deployment,
both store uploads and the version bump itself:

| #   | Question                                             | Why a refusal rather than a report                                                                    |
| --- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | Is the version a version?                            | a typo must not reach a store band computation                                                        |
| 2   | Is the released commit on `main`?                    | everything downstream reads the trunk                                                                 |
| 3   | Did `CI passed` conclude **success** on THAT commit? | "if the tests are green" was written nowhere at all, and an ABSENT check is not a passing one         |
| 4   | Is it EXACTLY the latest pre-release's commit, and has the dev estate already served it? (stable only) | **production cannot be ahead of dev**, and a stable is built from its last alpha, never from `main` ([2026-11-14](#the-stables-commit-is-asserted-not-only-derived-2026-11-14)) |
| 5   | Do the App Store release notes name THIS version?    | Apple refuses a submission without them, and refusing at the END of a release costs the whole release |
| 6   | Does it ship a held migration the owner has not approved? | the deploy would refuse it after the bump and the store builds ([held](#a-migration-the-owner-must-approve-is-held-2026-11-01)) |
| 7   | Does an advisory touch what it ships? (stable only)  | an advisory published after the commit's CI is exactly what production would receive ([2026-11-17](#the-audit-blocks-on-what-we-ship-2026-11-17)) |
| 8   | Did production MiConnect's last preflight pass, on THIS stable's authentik pin? (stable only) | `serve-prod.yml` would otherwise refuse AFTER both store uploads, a stable half-shipped ([MiConnect](#the-release-deploys-miconnects-version-and-the-host-is-asked-what-it-runs-2026-11-13)) |
| 9   | Does a `Reading owed - ` backlog entry still target this version? (stable only) | a stable ships its alpha as it stands, so an open reading would ship unread; the owner's rule is zero readings owed ([gate 9](#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11)) |

##### Gate 9: a stable is refused while a reading is owed (2026-12-11)

Owner, 2026-12-11: zero readings owed, and a stable that cannot ship while some are. The readings
are the backlog entries titled `Reading owed - ` ([readings campaign](readings-campaign-1-10-1.md)),
each targeting a version. A stable ships the latest alpha's tree as it stands, so gate 9 runs
`bun tools/backlog-plan/plan.mjs --owed X.Y.Z` in that tree (gate 4 asserted it is the alpha's
commit) and refuses naming every entry that still targets `X.Y.Z`. Stable only: a pre-release is where
the readings are taken. No bypass input. The fix is to take the reading and delete the entry, or to
re-target it, in a pull request, then cut a NEW pre-release: a fix on `main` reaches the stable only
through the alpha. An exit 1 that names no entry (bun could not load the script, which also exits 1)
is refused as undecidable, a fail-open the self-test caught while it was being written. The loop is
`owed_readings_gate` in `lib/release-preconditions.sh`, tested in `release-preflight.test.sh` against
the real `plan.mjs` on a scratch tree.

**Gate 4 is why this file exists** (user, 2026-09-03: _"Je ne veux pas un detecteur de retard, je ne
veux pas que ca soit possible"_). It compares the released commit against the `dev-deployed` marker
the dev deploy writes: `identical` or dev `ahead` both mean the code went through dev, and dev
`behind` is a refusal naming how many commits are missing and telling the reader to publish a
pre-release at that commit first. A detector was written first and deleted unshipped - the same
measurement, as a refusal instead of a report.

**"Served dev" MEANS "the dev estate was asked what wasm it serves" (2026-10-06).** `serve-dev.yml`
runs `tools/cross-client-harness/deployed-wasm-check.mjs https://dev.canari-emse.fr` BEFORE its
`Record the deployed commit` step, so a dev estate serving a wasm that can panic (the 2026-09-06
class: every login refused as a wrong PIN, every status code 200) never moves the marker, and gate 4
refuses the stable. It is not a login; the sign-in is the next step ([the smoke sign-in](#the-smoke-sign-in-wp-smoke-login-decided-2026-10-18)).
`release-chain.test.sh` pins the order; `archive/deployed-wasm-selftest.mjs` pins the three exit codes.

**A PULL REQUEST THAT MERGES BETWEEN THE PRE-RELEASE AND THE STABLE COSTS ONE MORE PRE-RELEASE, AND
WHICH GATE REFUSES DEPENDS ON WHICH COMMIT YOU TAG.** Measured 2026-09-17 during `v0.18.10`: the
pre-release was cut at `14d77ab3`, the bump pushed `2e42ddac`, the dev deploy marked `dev-deployed`
at **that bump commit** (`serve-dev` is handed `needs.bump.outputs.sha`, not the tag's) - and then an
unrelated pull request merged, moving `main` one commit further. Neither commit could carry the
stable:

| Tag the stable at                  | Refused by | Because                                                                   |
| ---------------------------------- | ---------- | ------------------------------------------------------------------------- |
| the commit dev served (`2e42ddac`) | **gate 2** | `main` no longer points at it                                             |
| `main`'s new head                  | **gate 4** | dev is `behind` by the merged commit, so production would be ahead of dev |

CLAUDE.md's one-line warning names gate 2, which is the first of those two; the second is the one you
actually meet if you follow the instinct to tag the newest commit. **The fix is neither a bypass nor
a revert: cut a second pre-release at the new head, let it move the marker, then cut the stable.**
That is gate 4 working exactly as specified - the extra pre-release is the documented price, paid in
minutes - and it is worth knowing before a release rather than during one, because both refusals
arrive AFTER the tag exists.

**THERE IS NO BYPASS INPUT, deliberately.** A skip flag is a fallback path, and reaching one means
the primary path failed - so the fix belongs there. The emergency path is unchanged and is not in
software: a human with admin rights acting by other means, written into `CHANGELOG.md` when taken.
Gate 4 costs one extra pre-release in a real emergency, which deploys dev in minutes.

**THE ADMIN BYPASS SHORTENS NOTHING, AND THAT IS THE DOCUMENTED PRICE (decided 2026-10-06, the
cheaper of the two options the 2026-09-06 outage left).** `gh pr merge --admin` skips the ruleset's
`CI passed` on the PULL REQUEST; gate 3 then refuses the release until `CI passed` has run on the
merged commit - main's own CI, 14-22 minutes after the merge (measured 2026-10-18), the same suite the bypass avoided. So the
sequence in an emergency is: admin-merge, `gh run list --branch main` until CI is green, publish the
pre-release (or `gh run rerun` a refused one - it needs no new tag, and rescues only this gate), then
the stable. Gate 3's refusal says so in its own words (`release-preflight.sh`, pinned by
`release-preflight.test.sh`). A short path that is actually short would need a gate that trusts
something other than a green suite on the commit, and the project's rule is that a refusal names the
test that would lift it, not a switch.

#### Two incident-time items decided NOT to be built (2026-10-06)

Both came out of the 2026-09-06 outage and both were re-read against `origin/main` before any code.

**An auto-merge hold on files an in-flight fix touches.** The proposal keyed on an open `hotfix/*`
pull request. No such population exists: the last 60 merged branches were `fix/` (25), `feat/`
(16), `docs/` (9), `dependabot/` (8) and `test/` (2), so the hold would never fire; keying on `fix/`
instead would make two overlapping fixes hold each other. And the harm it was written against - a
green merge silently reverting a fix - needs the other pull request to have changed the SAME lines,
which git refuses as a conflict (and a conflicting pull request does not merge); a change to other
lines of that file keeps the fix. What is left is a SEMANTIC interaction between two correct changes,
which is `CI passed`'s job. The real incident-class defect of that day - a session re-arming a
deliberately disarmed merge - has its own rule in [durable-rules](durable-rules.md): a disarmed
auto-merge is a decision until something proves it a fault.

**Splitting `release.yml`'s `group: release` so the stores do not hold the lock.** The premise
holds (an estate-only pre-release waited behind another's TestFlight upload) but the split cannot be
made sound from here: job-level groups do not compose into a lock over a graph of jobs (a second run's
`bump` would interleave with the first's `land` and `serve-*`), and a callee-level group on
`android.yml` / `ios.yml` alone leaves the workflow-level lock in place. Nothing short of
restructuring the whole run can be tested off GitHub, and the cost of getting it wrong is a refused
or double-bumped release. **The supported gesture is the one the item itself named: `gh run cancel
<run>` on the superseded pre-release once its estate jobs are green** - the estate work is already
recorded (`dev-deployed`), only the store arms die, and the waiting run starts.

#### The bump job

It stages `git add -u`, so whatever the bump script writes is what gets committed - see
[Version bump](#version-bump) below for why that replaced a path list.

#### The push this workflow makes is the ONE push to `main` that is not a pull request, and the ruleset refused it (measured 2026-09-03)

**The first real release found this, and nothing before it could have.** `main` carries ruleset
`22152902`: no direct push, `CI passed` required. The bump then ended in `git push origin HEAD:main`
(since 2026-10-30 it is the `land` job that pushes to `main`; the bump pushes a release branch), and
with `GITHUB_TOKEN` that push is made by `github-actions[bot]`, which is not a bypass actor. So the
push was refused, the run went red, and **nothing downstream started** - every arm needed the bump.
Fail-safe, and a chain that does not run. **That accident is now the design**: the preflight sits in
front of the bump precisely because everything already depended on the bump succeeding.

**The Actions app cannot be exempted.** Adding it to `bypass_actors` returns
`422 Actor GitHub Actions integration must be part of the ruleset source or owner organization`
for a repository-level ruleset. That was measured, and the ruleset read back unchanged afterwards.

**What works is the App that is already installed.** `canari-auto-merge` (app id `4791068`) is an
organisation installation, so GitHub accepts it as a bypass actor - and
`arm-auto-merge.yml` already mints installation tokens for it. The bump job now does the
same and checks out with that token, because a later `git push` uses whatever credential the
checkout persisted. **That same file mints the same identity for the same asymmetry read the
other way round** - see below. Until 2026-09-04 those were two files, `dependabot-auto-merge.yml`
and `auto-merge.yml`; `release-chain.test.sh` asserts neither has come back. The token is minted per run and expires in an hour, which is why an App beats a
long-lived PAT here: there is no secret to rotate before it silently expires.

**One side effect, and why it is harmless HERE.** A push made with an App token _does_ raise a
`push` event, where a `GITHUB_TOKEN` push does not - `arm-auto-merge.yml` documents that
asymmetry and depends on it. The consequence is that `ci.yml` runs once on the bump commit, which is
useful rather than costly. **It does not double a deploy, only because the three deploy libraries have no trigger at all** - it is
`workflow_call` only. Anyone giving a deploy workflow a `push` trigger has to read this paragraph
first.

**AND THE SAME ASYMMETRY IS LOAD-BEARING IN THE OTHER DIRECTION, WHICH IS WHY `arm-auto-merge.yml` USES
AN APP TOO.** Auto-merge merges as whoever armed it. Armed with `GITHUB_TOKEN`, the merge would
raise no `push` event, `ci.yml` would never run on `main`, the merge commit would carry no
`CI passed` check - and gate 3 above would then refuse EVERY release, on commits that had in fact
been tested. Someone "simplifying" `arm-auto-merge.yml` to the default token would break releasing from
a file that has nothing to do with releasing, so `release-chain.test.sh` asserts it does not.

**The first release, `v0.15.0-alpha.1`, sidestepped this rather than fixing it**: the bump was landed
through an ordinary pull request BEFORE the tag, so the workflow re-ran the same script, found no
diff, printed `No version changes` and exited 0 without ever reaching the push. That worked and
proved the rest of the chain, but it made publishing a release a two-step manual dance. The App
token is the fix; bump-before-tag stays available as the emergency path if the App is ever
uninstalled.

**It was taken again for `v1.12.0-alpha.1` (2026-12-19)**, when the owner renamed the next stable:
the what's-new id is tied to the manifest version, so the rename pull request carried the bump. Such
a first alpha pushes nothing, so `release/vX.Y.Z` is created by the version's SECOND alpha, not its
first; nothing in the preflight needs the branch before then.

#### The bump promotes the release notes, and that is the one modification nothing was making (2026-09-03)

Every version-bearing manifest is rewritten by the script; `CHANGELOG.md` was not touched at all.
So `## [Unreleased]` stayed `[Unreleased]` through every release, and the next cycle wrote its
entries into the same section. **That is not cosmetic drift: it is why 4098 lines sat under one
heading covering fifteen shipped versions, with no way left to say which release a user got a given
fix in.** Nothing failed, which is exactly why it survived fifteen releases.

`promote_changelog` in `scripts/bump-app-version.sh` now rewrites `## [Unreleased]` into a fresh
empty `## [Unreleased]` followed by `## [X.Y.Z] - <date>`. Three properties matter, and each is a
test in `.github/scripts/tests/bump-staging.test.sh`:

- **STABLE ONLY**, which is the whole reason `RANK` is passed in. An `-alpha.N` is a tester build,
  not the release of those notes: promoting on it would close the section and leave the stable that
  follows days later publishing an empty one - the same drift, inverted.
- **IDEMPOTENT**, because a re-run is ordinary - the workflow is hand-dispatchable and a release can
  be re-published. A heading for that version already present means the work is done.
- **IT REFUSES TO PROMOTE AN EMPTY SECTION, and emits a `::warning::` rather than a log line.** A
  version heading with nothing under it reads as a fact ("this release documented nothing") instead
  of as the gap it is. **This arm is reached in the ORDINARY course of things** - every release
  leaves `[Unreleased]` empty behind it, so the next one finds it empty unless somebody wrote an
  entry, and a line on stderr in a runner log is not a report. It must not FAIL the release either
  (a release is what ships a fix; blocking one over a documentation gap is the wrong trade), so
  under GitHub Actions it annotates the run summary where the person who published the release will
  see it. Its own test found this: `v0.15.0` left `[Unreleased]` empty, three assertions written
  against the repository's changelog started failing, and the mechanism was behaving exactly as
  designed - which is why the suite now writes its own fixture and asserts BOTH arms.

**It lives in the SCRIPT and not in the workflow**, so `git add -u` picks it up with everything else
and the notes land in the bump's own commit. A workflow step doing it after the commit would need a
second commit and a second push, and the push is the part the ruleset scrutinises.

`v0.15.0` is the first release promoted this way, and its section therefore spans everything since
`0.14.0` rather than only its own changes - the fourteen releases in between were published while
the drift was live. That is stated inside the section rather than corrected, because re-attributing
4098 lines to fifteen tags after the fact would be a guess.

**ONE ARGUMENT BECOMES THREE DIFFERENT STRINGS**, and conflating any two of them breaks a store
upload rather than a build. `scripts/bump-app-version.sh` is the only place that decides:

| Value            | Example          | Where it goes                                                              | Why                                                                                                                                                                  |
| ---------------- | ---------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the full version | `0.15.0-alpha.1` | every `package.json`, `Cargo.toml`, `Cargo.lock`                           | all accept a semver pre-release, and `frontend/package.json` is what the client identifies itself by (`VITE_APP_VERSION`, so `minClientVersion` compares against it) |
| the numeric core | `0.15.0`         | `tauri.conf.json`, `CFBundleShortVersionString`, `MARKETING_VERSION`       | Apple requires the short version to be numeric; a suffix there is an App Store validation failure                                                                    |
| the band         | `1500001`        | `bundle.android.versionCode`, `CFBundleVersion`, `CURRENT_PROJECT_VERSION` | one integer identifies a build on both stores, and every alpha needs its own                                                                                         |

**THE BAND IS `(major*1e6 + minor*1e3 + patch) * 100 + rank`, `rank` = N for `-alpha.N` and 99 for a
stable.** 99 and not 0: rank 0 would put `0.15.0` BELOW every alpha of `0.15.0`, and a store refuses
a code it has already accepted. The order reads `0.15.0-alpha.1` 1500001 < `-alpha.98` 1500098 <
`0.15.0` 1500099 < `0.15.1-alpha.1` 1500101. Today's `0.14.15` shipped as 14015 under Tauri's own
derivation (`major*1e6 + minor*1e3 + patch`, which cannot see a suffix), so the band steps up by a
factor of 100 exactly once and stays monotonic; the ceiling `0.999.999` → 99999999 is well inside
Play's 2100000000. `alpha.N` is capped at 98 for the same reason.

**AND THE ONE THING THAT WAS NOT SETTLED NOW IS (measured on `v0.15.0-alpha.1`, 2026-09-03).** The
open question was whether `tauri ios build` re-syncs both version keys from `tauri.conf.json` during
the build and so overwrites the committed `CFBundleVersion` - which would make the second alpha of a
version a duplicate build TestFlight refuses. **The shipped `.ipa` carries
`CFBundleShortVersionString 0.15.0` and `CFBundleVersion 1500001`, which is the band.** Whether
Tauri rewrote the plist or left it alone is therefore moot: the script writes the same numbers into
`tauri.conf.json` and into the plist, so a re-sync is idempotent, and Tauri 2.11.4 exposing no iOS
build-number override costs nothing. `ios.yml` still patches that plist with `PlistBuddy`
for the export-compliance key; nothing needs to re-assert the build number there.

`.github/scripts/tests/bump-version.test.sh` runs the script in a sandbox, reads every file back and
asserts the ordering directly (31 assertions).

### A stable ships the latest pre-release, and `main` may move on (2026-10-02)

**Since 2026-10-30 a pre-release is immune too** - see the next section.

A stable used to be built on the commit its tag named and pushed to `main`, so it was REFUSED the
moment anything merged after that commit - each merge during a release cost a new tag. Now (user:
_"une release n'opere que sur le tag de la derniere pre-release"_):

- **Resolve.** `release.yml`'s preflight picks the highest `vX.Y.Z-label` tag of the stable's own
  version (`latest_prerelease_tag`, version order) and resolves THAT commit once; no such tag is an
  error naming the command to cut one. The stable's own tag is not read.
- **Gates.** 2 asks only that `main` contains the commit (the fast-forward question has nobody
  asking it); 3 reads `CI passed` on it; 4 first asserts the commit IS the latest pre-release's
  (below), then that dev served it; 5 is unchanged.
- **Bump.** The bump runs on that commit, whose `changelog.d/` holds exactly the entries it
  contains, and pushes to **`release/vX.Y.Z`** (force: a re-run rewrites it), never to `main`. The
  stable tag is then **moved to that commit**, so `vX.Y.Z` names what production runs.
- **Hosts** fetch the released commit BY NAME (`git fetch origin <sha>`), not `main`, since the
  shipped commit is on the release branch.
- **Land.** The `land` job, parallel with the arms and blocking nothing, runs
  `.github/scripts/land-release.sh`: on `main`'s head it folds ONLY the fragments the
  shipped commit carried, touches NO manifest (main's version is its latest pre-release's), and
  retries the push when a merge wins the race. Idempotent; a red `land` is re-run, it never holds
  production back. Test: `land-release.test.sh`.

#### The stable's commit is asserted, not only derived (2026-11-14)

Owner, 2026-11-14: _"La stable devrait toujours etre build depuis la derniere alpha, independamment
de main."_ That was already how the resolve step CHOSE the commit, but nothing CHECKED the choice:
gate 2 asks only that `main` contains the commit and gate 4 only that dev is at or past it, so
`main`'s head would have passed both. Gate 4 now opens by re-deriving the latest
`vX.Y.Z-label` tag and its commit from the API and refusing anything but equality
(`classify_stable_source` in `lib/release-preconditions.sh`, asserted with the `v1.6.12` pair by
`release-preflight.test.sh`, which also checks the preflight calls it).

**What raised it, and why it was a misreading.** `v1.6.12` was typed against `main`
(`gh release create v1.6.12 --generate-notes`), nine pull requests past `v1.6.12-alpha.2`. The run's
`headSha` and the tag as first fetched both read `main`'s head (`640aa34b`), and `git log
v1.6.12-alpha.2..v1.6.12` listed nine commits dev never served. The run's own log says otherwise:
the resolve step printed `Stable 1.6.12 ships v1.6.12-alpha.2`, the preflight ran at `fa1bc265`, the
bump committed `0b6947d2` on it and moved the tag there, and every arm checked out `0b6947d2`
(`git log fa1bc265..0b6947d2` is the bump alone; no migration, no group-call code). Two traps to
read a stable by:

- **A run's `headSha` is the commit the tag named WHEN PUBLISHED**, never what the arms built. Read
  `Every arm of this release builds <sha>` in the bump job.
- **`git fetch --tags` never updates a tag that moved** - the stale local `vX.Y.Z` keeps naming the
  commit the human typed against. `git fetch --tags --force`, or `git ls-remote origin refs/tags/vX.Y.Z`.

**What does come from `main`'s head: the workflow files.** GitHub runs a release event's workflows
(and every `workflow_call` they make) from the commit the tag named at publication, so `release.yml`,
`serve-prod.yml` and the rest ran from `640aa34b`. The built tree, the deploy scripts and the
migrations are the alpha's; only the YAML is not. For `v1.6.12` that meant two extra secrets passed
by `serve-prod.yml` that the shipped compose file never reads. **Closed the same day (lead):** gate 4
also judges the commit the tag was published on (`PUBLISHED_SHA`, `github.sha`) with the same
classifier, and refuses a stable not typed ON the latest alpha's commit; the refusal names the
command, `gh release create vX.Y.Z --target <alpha sha> --generate-notes`, after
`gh release delete vX.Y.Z --cleanup-tag`. `release-preflight.test.sh` asserts the refusal and that
`release.yml` hands `PUBLISHED_SHA` in.

### A pre-release is pinned on its release branch (decided 2026-10-30)

**The decision.** A pre-release's bump is pushed to **`release/vX.Y.Z`** (the version without its
suffix, force: the next alpha of that version replaces it, and the stable replaces the latest
alpha's bump with its own, built from the same commit), exactly as a stable's has been since
2026-10-02. **Nothing in a release's critical path pushes to `main` any more.** The pre-release tag
stays on the commit it was cut at (on `main`, where `CI passed` ran), so a stable still resolves
its commit from the latest pre-release tag and gates 3 and 4 read the same facts as before.

**Why now - the trigger the earlier record named was met.** The section "A pre-release tag can
still race a merge" below closed this on 2026-10-09 at ONE refusal in 108 alphas, with "reopen if
it recurs". Measured 2026-10-30 over `gh run list --workflow release.yml`: of the last 8 release
runs 3 failed, and two of them were exactly this - `v1.5.1-alpha.3` refused by gate 2 (`main has
moved past 239873d0`), and `v1.5.1-alpha.5` passed the preflight and was then rejected at the push
(`! [rejected] HEAD -> main (fetch first)`), one minute later, which no gate can see. (The third,
2026-10-27, was an iOS build step.) The merge rate is what changed: auto-merge drains the queue
while a release runs, which is the working rhythm, not an accident. A `durable-rules` entry asked
humans to hold arming during the bump; a rule that asks the queue to stop is the cost being paid
by hand.

**What gate 2 keeps, and what it drops.** Gate 2 asked two things: the commit is on `main`, and
`main` still points at it (so the bump could fast-forward). The second existed ONLY because the
bump pushed there; with no push, `classify_main_position` (and its read of the released tree's
version, through `node`) is deleted and gate 2 is `classify_on_main`: containment. Its intent -
the commit reached the trunk through a pull request - is unchanged, and containment now equals
containment at the cut because `main` is never force-pushed. Gate 3 is untouched: `CI passed` on
that exact commit. **No bypass input and no skip flag were added.**

**But the dropped half refused a STALE pre-release by accident, so that is now asked on purpose.**
Found by the adversarial review of #2715: anything older than the newest release was behind
`main`, so "`main` still points at it" refused it. Without that, `v1.5.1-alpha.5` refused at gate 3,
then `alpha.6` cut and shipped, then a `gh run rerun` of alpha.5 (which this page recommends for
gate 3) would pass every gate, force `release/v1.5.1` back to alpha.5's bump, redeploy older code to
dev and move `dev-deployed` back, and upload store build `..05` after `..06` - App Store Connect
refuses a `CFBundleVersion` that does not rise, Play a rollout that blocks upgrades - and the next
stable would then be refused at gate 4 (`diverged`). So a pre-release also answers
`classify_prerelease_currency`: every `v*` tag (`matching-refs/tags/v`) is ordered by the store band
(`bump-app-version.sh --codes`, the one implementation; a tag the band cannot parse never reached a
store and orders nothing), and the release is refused when the latest pre-release of its version,
or any tag at all, carries a higher build number - including this version's own stable (the
refusal then names the next patch's `alpha.1`). **A partial list is refused, never classified**:
refs come back in name order, so `v1.10.*` precedes `v1.5.*` and a lost page can hold the higher
release - the listing's exit is read (the script has no `set -e`, a pipe would hide it) and a list
missing the release's own tag is `undecidable`. **A rerun
therefore rescues gate 3 only while nothing newer shipped**; after that the refusal says to cut a
new pre-release at the current head, numbered above the newest. A stable does not ask it: it
resolves the latest pre-release of its version itself.

**What `main` still owes, and why it is landed rather than dropped.** The earlier record named the
cost of this move: `main`'s manifests would stop naming the version. They are kept accurate by the
`land` job, which now runs for every release: a pre-release lands its version on `main`'s head
through the same `bump-app-version.sh` that wrote it on the branch, **forward only** (the store
band, `bump-app-version.sh --code`, orders every version; a landing re-run after a later release
landed changes nothing), and retries a lost race; a stable lands its changelog as before. A red
`land` is a job to re-run and holds back nothing - dev, the testers and both stores are already
served by then.

**What `dev-deployed` names.** The marker is written at the BUMP commit, which now lives on the
release branch. Gate 4 reads containment (`compare target...dev-deployed`), so the marker one bump
past the stable's commit still covers it (`ahead 1`). Dev serving an OLDER pre-release now reads
`diverged` rather than `behind`; both refuse, and the refusal text says which.

**Refuted alternatives.** (1) *Rebase the bump onto `main` and retry the push* - that builds and
ships a tree `CI passed` never ran on, the fallback the earlier record forbade. (2) *Let the
gesture name "the release" and the machine take `main` HEAD at preflight time* - the earlier
record's suggestion; it narrows the window from minutes to the one between the preflight and the
push (exactly where `alpha.5` died) and does nothing for a rerun. (3) *Keep pushing to `main` when
it fast-forwards, else to the branch* - two paths for one fact, a fallback by construction.
(4) *A pre-release tag moved to its bump commit, as the stable's is* - the bump commit carries no
`CI passed`, so a stable resolving from it would be refused by gate 3.

Tests: `release-preflight.test.sh` (gate 2's containment, `main` moving on refuses nothing; a stale
or superseded pre-release is refused, the latest passes),
`land-release.test.sh` (pre-release landing forward-only, idempotent and retried after a lost race;
the stable fold), `bump-version.test.sh` (`--code`, `--codes`), `release-chain.test.sh` (no release step pushes `HEAD:main`; the
`land` job runs for every release).

## GitHub Secrets

See [`infrastructure/MIGRATION.md`](../../infrastructure/MIGRATION.md) (section 3) for the full secrets inventory,
with the LEVEL of each secret in one table.

### Where a secret lives, and why

**THE CAP.** GitHub holds at most 100 secrets per repository and 100 per environment. Canari reached
the repository cap on 2026-11-13: a `PUT` on a 101st secret answers a bare `HTTP 400`, with no message
saying why (owner, the same day: *"Range TOUS les secrets github"*). Every secret of both estates had
been born at repository level, and the dev twins (`DEV_*`) doubled the count.

**THE MECHANISM.** A job that declares `environment: X` reads X's secrets, and an environment secret
OVERRIDES a repository secret of the same name for that job; a name X lacks is read from the
repository level. A job with no `environment:` sees the repository level only. `secrets: inherit`
from `release.yml` passes the repository level down, and a called job that declares an environment
still resolves that environment's secrets - `serve-dev`'s smoke sign-in has read `DEV_SMOKE_*`, which
exist only in `development`, since 2026-10-18. Neither environment has a protection rule or a branch
policy (read 2026-11-13), so declaring one never waits for an approval.

**THE THREE LEVELS**, decided by who reads the secret:

- **`repo`** - read by a job with no environment: the Android and Apple signing material and store
  keys (one keystore, one identity, for testers and stores alike, so there is nothing to split), the
  auto-merge App, the Dependabot token, and `LYDIA_ENV`, which the preflight reads to refuse a stable
  BEFORE the stores take it. The exception, never the default.
- **`production` / `development`** - read only by that estate's deploy job (`deploy-to-server`,
  `deploy-dev`). **A new secret read only by a deploy job is born in its environment.**
- **`production, development`** - one name in both environments, each estate its own value: the
  build-time names (`BASE_URL`, `AUTHENTIK_URL`, `AUTHENTIK_CLIENT_ID`, `ANDROID_APP_LINK_SHA256`)
  that `build-frontend`, `build-android` and `build-ios` read. Each of those jobs declares the
  environment of its estate (`environment: { name: <estate>, deployment: false }`, the estate from
  `inputs.estate` or `inputs.prerelease`; an iOS local-device build reads `production`, whose identity
  provider it signs in through). The `DEV_` set those jobs read before, and the shell branch that
  chose between the two sets, are deleted: a job sees ONE environment, so "no fallback between the two
  sets" is GitHub's boundary rather than a convention three files restated.

**`deployment: false`** (GitHub, March 2026) lets a job read an environment's secrets without
creating a deployment, so the three build jobs draw no row in the deployments list and do not become
the "latest deployment" of `production` on the repository page. It is compatible with the absence of
protection rules; GitHub documents it as incompatible with a CUSTOM (App) protection rule only.

**THE ONE HOLE, AND THE GATE THAT CLOSES IT.** For a name kept in both environments, an environment
that LACKS it falls back to a repository copy - the other estate's value. A pre-release would build
against production's identity client and hand it to the tester programmes, which is exactly what the
second estate exists to prevent. So those names must NEVER exist at repository level, and
`release.yml`'s preflight - a job with no environment, which therefore sees only the repository level -
refuses the release while any of them does (`No estate secret is kept at repository level`). The
URL half was already caught by `classify_backend_url`; the client id had no such witness.

**DEV'S DEPLOY KEEPS THE `DEV_` NAMES, INSIDE `development`.** `render-env.sh` reads `DEV_<name>`
for dev and never the bare name, and that indirection is KEPT: while production's bare names still
exist at repository level (they are deleted only after a green stable reads them from `production`),
a dev deploy reading a bare name would inherit production's value for every name `development` lacks
- `cd-dev.yml`'s defect, `JWT_SECRET` included. With the prefix, a name dev lacks is EMPTY whatever
the repository holds, and a `required` row stops the deploy. **The unification is a later, separate
step**, safe only once no deploy-read bare name remains at repository level: re-supply each `DEV_X`
of `development` as `X`, drop the prefix in `secret_value`, rename the `serve-dev.yml` block, extend
the preflight's guard to every manifest `secret:` row - the guard then proves the precondition on
every release - and delete the `DEV_X` copies after the alpha that reads `X`. Until then
`development` holds the four build-time values twice (`BASE_URL` for the build, `DEV_BASE_URL` for the
deploy, and so on) - the same value, set together.

**THE ORDER OF A MOVE**, so no release ever runs with a secret missing or borrowed: (1) SET the
environment copy - it shadows the repository one at once, so this leaves no gap; (2) a GREEN RUN that
reads it - a pre-release for `development`, a stable for `production` - and the estate answers; (3)
DELETE the repository copy. GitHub never returns a value, so each copy is read from where the value
is rendered (the estate's `.env`), never printed. A name the build jobs read in both environments is
the one exception to (2)-before-(3): the preflight refuses every release while its repository copy
exists, so it is deleted right after the merge that moves its readers, once the environment copies
are set (listing the names of each environment is the check). A rerun of a release cut BEFORE that
merge reads the old workflow files, whose build jobs declare no environment, and fails loudly on the
missing names - the answer is a new tag.

`secret-levels.test.mjs` holds the table and the workflows together: a secret a workflow reads that
the table does not list, an environment secret read by a job that declares no such environment
(which would read it EMPTY), or a both-environment name the preflight does not guard, fails
`make test-ci-scripts`.

**THE RENDERED FILE IS PRIVATE TO ITS OWNER.** `render-env.sh` writes each estate's `.env` with mode
`0600` (a `umask 077` around the write and a `chmod 600` before the `mv`), whatever umask the runner
uses; `deploy-env.test.sh` asserts it on Linux.

**A credential is real in THREE places, not two.** The CD regenerates `infrastructure/.env` from the
repo secrets, so a value set over SSH lasts until the next deploy. It must therefore be a GitHub
secret AND named in `serve-prod.yml` - and the third, just as mandatory and the easiest to forget, is the
service's own `environment:` block in `infrastructure/docker-compose.prod.yml` (and `.dev.yml` for
parity), spelt explicitly as `FOO: ${FOO:-}`. `.env` holding the value proves nothing about whether
Compose passes it INTO the container: `GOOGLE_SAFE_BROWSING_API_KEY` shipped correctly in `serve-prod.yml`
and `.env.example` and was still absent from the running container (WP-SAFELINK-1), where the
endpoint answered 200 with a silently fail-open verdict rather than an error.
`docker exec <container> env | grep FOO` is the only way to catch it.

## Rotating `JWT_SECRET`

A single secret signs the services' tokens. Rotating it is already a supported operation - nothing in the workflows needs
changing - but nothing schedules it either, which is why it is written down here.

**The procedure is two steps**, and the second is not optional:

1. Change the `JWT_SECRET` repository secret (`openssl rand -hex 32`).
2. Re-run the CD workflow.

`serve-prod.yml` makes this safe by refusing every failure mode it can see:

| Step      | What it does                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| l.498     | Fails the deploy outright when `JWT_SECRET` is absent - no accidental default                                           |
| l.538     | Upserts it into `infrastructure/.env` on the server                                                                     |
| l.863-869 | Re-reads the value **from inside the running core-service container** and compares its sha256 against the GitHub secret |

That last check is what makes a rotation believable: a deploy where the new secret did not actually
reach the running process **fails**, instead of reporting success over a service still signing with
the old key.

**Rotation is a hard cut, on purpose.** There is no `JWT_OLD_SECRET` grace window in Canari and
none should be added: the grace period is paid for with a second step that is invisible and
therefore never taken (Le Cercle's production is the standing proof - its old secret still signed
sessions months after the rotation "happened"), and it is exactly backwards for the case you
actually rotate in, a leak, where the old key must die _now_. Canari signs in through Authentik, so
the cost of the hard cut is one mostly transparent SSO redirect.

**A rotation is not the everyday revocation lever.** Signing one device out, or ending one stolen
session, is a row in `auth_sessions` - see [`services/core-service.md`](services/core-service.md).
Reach for the secret only when the secret itself is suspect.

## Container registry

All service images are published to GitHub Container Registry:

```
ghcr.io/emse-students/canari/<service>:<tag>
```

| Tag                           | Meaning                                                                        | Moved by         |
| ----------------------------- | ------------------------------------------------------------------------------ | ---------------- |
| `latest`                      | the newest stable's images (informational: production deploys by `v<version>`) | a STABLE release |
| `dev`                         | what the dev estate is deploying                                               | a PRE-RELEASE    |
| `<sha>`                       | the immutable one - this exact commit                                          | every release    |
| `v0.15.0` / `v0.15.0-alpha.1` | the release that produced it; **what production deploys**                      | every release    |

**The two moving tags never cross**, and that is what lets one registry feed two estates from two
different commits. Production is deployed by the release's `v<version>`; dev by its moving `dev`
(a rollback of dev is not a goal).

## A pull request has one CI run: a newer push replaces the old head's

`ci.yml` has a top-level `concurrency`: the group is the pull request's number and `cancel-in-progress` is on, for the `pull_request` event ONLY. Every other event (`push` on `main`, `workflow_dispatch`) gets a group of its own, the run id, so it is neither cancelled nor serialised: `release-preflight.sh` reads their `CI passed` as the verdict on a commit. A check belongs to a commit, so the cancelled run's failed `CI passed` stays on the replaced head and the new head has its own; `arm-auto-merge.yml` arms the pull request and reads the newest `CI passed` ON THE HEAD IT JUDGED. `ci.yml` lists `pull_request` types `opened, synchronize, reopened, ready_for_review` and reads the draft flag in ONE place, `changes` (see the next section): a draft run is skipped from there, so `ready_for_review` starts the one full run and cancels any draft run still in flight (same group). `ci-passed-gate.test.mjs` evaluates the two expressions for each event and asserts all of this.

## A draft pull request runs nothing heavy; `ready_for_review` starts the one full run (2026-12-24)

Owner, 2026-12-24: *"Fais des PR plus grosses, histoire d'avoir moins de CI. On change le workflow."* Measured the same day: `CI passed` of a `main` push waited more than three hours, because about fifteen pull requests, most of them drafts that agents pushed several times, each ran the full suite on the two self-hosted boxes and the hosted pool.

- **One predicate, one place.** `changes` has `if: github.event.pull_request.draft != true`. Every other job `needs` it (the two that do not carry the predicate or are push-only), so a draft takes no runner at all. `push` and `workflow_dispatch` have no pull request, so the predicate is true there and `release-preflight.sh` reads them as before.
- **No fast lane, on purpose.** A draft does not even format or lint: the commit hook already does that on the staged files in seconds (the light hook of 2026-12-16), and a lane on the boxes is exactly the cost being removed. A draft is a place to push work, the ready run is the verdict.
- **`CI passed` on a draft is RED, never skipped.** `ci-passed` is the only job that runs. A skipped required check reads as satisfied, so it fails with "this pull request is a draft" (and fails too if `changes` is not `success` on a non-draft, so a skipped `changes` cannot pass on nothing). `arm-auto-merge.yml` is unchanged and stays correct: it arms only `draft == false` and reads the newest `CI passed` on the head it judged, which after `ready_for_review` is the full run's.
- **`ready_for_review` is a trigger** and shares the pull request's concurrency group: exactly one full run starts on the head, and a push to a ready pull request behaves as before.
- **Traps.** (1) `gh pr ready` right after a push can carry the previous head in its payload (the same race `arm-auto-merge.yml` handles): let the push settle, then mark ready; if the head's `CI passed` is the draft red, `gh run rerun` the `ready_for_review` run. (2) A rerun reuses the old payload, so rerunning a run raised while the pull request was a draft stays a draft run.
- **Tests.** `ci-passed-gate.test.mjs` pins that `ready_for_review` is a trigger, that `changes` skips on a draft, that every other job is behind it or guarded, and that the aggregation fails on a draft (mutation-checked: removing either predicate fails it).
- **The other repos** share ONE CI shape (homogeneity mandate). `tools/ecosystem-shape` does not compare `ci.yml` bodies, so nothing fails there, but Sky, MiGallery and Portail-etu would need the same three edits (`types` with `ready_for_review`, the `changes` predicate, the draft failure in `ci-passed`) to keep one shape.

## A green on main covers everything since the last green (2026-12-18)

**The defect.** `ci-scopes.sh` skips every job whose paths the change-set does not touch, and `CI passed` accepts `skipped`. On a push the change-set was measured against the PARENT, so a commit whose parent was red inherited nothing. 2026-12-18: `6341384` did not compile the frontend (two merges each added the same import, and a form read a string another had added), the next commit `34b7ac3` changed store text only, every frontend job was `skipped`, and `CI passed` was **green** on a tree that did not compile. `release-preflight.sh` gate 3 reads exactly that check, so an alpha cut on `34b7ac3` would have passed.

**The rule.** On a push (and `workflow_dispatch`), `.github/scripts/ci-base.sh` measures the change-set against the NEAREST FIRST-PARENT ANCESTOR, starting at the push's `before`, whose own `CI` run concluded `success` (read from `actions/runs?head_sha=`, permission `actions: read`). Induction closes the gap: a green on `main` is only ever given by a run that covered every job owed since the last green. A pull request is unchanged (its base branch; the merge result is re-judged on the push).

**What it costs.** Nothing while main is healthy: the parent is green, so the base is the parent, the diff is the same, and a docs-only merge still skips the frontend. After a red, pending or never-run parent (a release-land commit gets no CI run of its own) the next run's change-set widens to cover it, once. An API error, or no green within 50 commits, widens to run everything and logs a `WARNING`: the answer only ever widens, never narrows.

**Why this option and not "`CI passed` also requires the parent's verdict".** That makes a child red for a defect it did not introduce, and the repair commit then reads red too because ITS parent is red, so a red parent is never cured by its own fix. Widening the scope keeps each commit's verdict about what it ships, and makes the repair prove itself: it runs the jobs the red one failed. No owner-only file changed: `release-preflight.sh` still reads `CI passed`, which is now truthful.

**Asserted by** `.github/scripts/tests/ci-base.test.sh` (in `make test-ci-scripts`): it replays red parent then docs-only child with the real scripts and a stubbed `gh` and checks the child owes the frontend; a mutation that stops at the parent fails it.

## Hosted runners are pinned to `ubuntu-24.04`, never `ubuntu-latest` (2026-10-18)

GitHub moves `ubuntu-latest` to Ubuntu 26 on 2026-10-19. Every hosted job now says `runs-on: ubuntu-24.04`,
the image the runs used the day before (a `main` run's "Set up job" log reads `Ubuntu 24.04.5 LTS`), so the
pin changes nothing today. Self-hosted labels are untouched. **Revisit on or after 2026-11-18**: move to
`ubuntu-26.04` deliberately, as ONE pull request whose CI is the trial run, never as a side effect of a
floating label. `tools/ecosystem-shape` does not assert the hosted label (only the self-hosted one), so
no assertion needed adapting.

## Self-hosted runner

**THE DEPLOY JOB RUNS ON THE MACHINE IT DEPLOYS, AND AFTER 2026-09-24 THAT IS NOT A PREFERENCE.**
It reads as one, because the job builds nothing: it checks out, logs in to GHCR, pulls `latest` and
runs `docker compose up`, all of which a GitHub-hosted runner could do over SSH. **It could not.**
The migration target does not accept SSH from GitHub-hosted runners (a per-port filter upstream of the
host, not a ban on one address), so a GitHub-hosted runner has no route in at all. The measurement
is on
[estate-migration](infrastructure/estate-migration.md#shape).

**So the model is the same in all five repositories, and it is one sentence: `release.yml` is the
only thing that deploys, and its deploy job runs on the machine it deploys to. Nothing deploys
across the network.**

| Repository      | Forge            | Runner           | Scope                                                 | Machine                                                                             |
| --------------- | ---------------- | ---------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Canari**      | GitHub           | `canari`         | ORG, group `canari`, selected to this repository      | the target (**registered 2026-09-24, stopped and disabled until the estates move**) |
| **Portail-etu** | GitHub           | `portail-etu`    | ORG, group `portail-etu`, selected to that repository | the target                                                                          |
| **Le Cercle**   | `gitlab.emse.fr` | `cercle-portail` | project, tag `cercle-portail`                         | the target, **registered PAUSED**                                                   |
| **MiConnect**   | none             | -                | -                                                     | the target, deployed by hand: no pipeline has ever touched it                       |
| **Sky**         | GitHub           | `sky`            | REPOSITORY                                            | the old VM                                                                          |
| **MiGallery**   | GitHub           | `MiGallery`      | REPOSITORY                                            | the old VM                                                                          |

**Two runners on one machine are kept apart by the GROUP, never by the label.** Every runner here
carries the same default `self-hosted,Linux,X64`, so a label decides nothing; `visibility=selected`
on a group naming exactly one repository is what keeps a Canari job off the Portail-etu runner and
the reverse. `allows_public_repositories` must be `true` for both, because both repositories are
public - what governs a fork's pull request executing on the box is GitHub's approval requirement
for outside contributors, and nothing in this repository.

**The last two rows are the inhomogeneity, and it is DECIDED rather than tolerated quietly.** Sky and
MiGallery share `mitv` exactly as the first two share the target, so the argument for a group is
identical and they are still repository-scoped. **They convert to org-level groups AFTER Canari's
move** (user, 2026-09-24), as their own chantier: the change is independent of the migration -
another machine, two repositories with no release in flight - and doing it now would mean two
estates being altered at once for a gain that waits perfectly well. Until then, the org runner
listing is a complete map of who may execute code on the target and an incomplete one of the
estate, which is the one thing to remember when reading it.

**ONE ACCOUNT, DELIBERATELY, AND THE HALF-MEASURE WAS REFUSED** (user, 2026-09-24: _"Soit on
separe tout, soit on rassemble tout."_). Both GitHub runners on the target run as one
service account, and its group is `docker`, which is root-equivalent. So the group decides WHERE a job
lands and not what it may touch once there. The account detail is kept privately.

**A second service account was considered and rejected as exactly the kind of fence that reads as a
boundary without being one.** It would separate the work trees and the runner
credential files, and it would separate nothing that matters, because both accounts would still hold
the same socket. **The only shape that would really separate them is a rootless daemon per runner**,
which is a chantier on a machine this project does not own. It is named here so that nobody later mistakes the shared account for an oversight.

On the old `canari` box, until it is switched off, the runner runs as a system user of its own and
reaches the Docker socket the same way.

### There is one runner, so a workflow that asks for it must say what it may not overlap with

All three deploy libraries declare `concurrency: { group: cd-deploy, cancel-in-progress: false }`. Until 2026-09-02 it
declared nothing, and three deploy runs were in flight against `/home/canari/canari` at once - each
able to `git reset --hard` and `docker compose up` while another was mid-flight. Production came out
of it answering normally, which is why the gap had gone unnamed: the race heals cleanly almost every
time.

Three details decide the shape, and only the first is obvious.

- **One group covers BOTH estates.** They are two checkouts on one machine and one run deploys both,
  so a per-environment group would let a dev deploy and a prod deploy overlap on the same Docker
  daemon.
- **`cancel-in-progress: false`.** A killed deploy leaves containers half-recreated and the checkout
  on a commit whose images were never pulled - a state nothing downstream is written to recognise.
  Queueing behind a running deploy is the only safe answer.
- **What makes the runs GitHub drops harmless is a property of the DETECTOR, not of this block.**
  At most one run waits per group; the rest are cancelled while pending. That would lose work if
  `detect-changed-services` measured against the previous RUN - it measures against the previous
  RELEASE of the same kind, which no cancelled run can move, so the survivor rebuilds everything the
  dropped ones would have. **The baseline was the `prod-deployed` tag until 2026-09-03**, and that
  tag was itself the second reason to serialise: two overlapping runs could have one write it while
  the other was still deploying, making the baseline claim a deploy that had not finished. A release
  is published by a human before any of this starts, so that particular race went with the tag. What
  is left to serialise is the Docker daemon and the checkout, which is reason enough.

`deploy-env.test.sh` asserts this, DERIVED from `runs-on: self-hosted` rather than from a list of
workflow names - there is exactly one such runner, and a typed list would pass on the day somebody
adds the third workflow. **"One" is a statement about what is RUNNING, not about what is
registered**: from 2026-09-24 this repository has two registered runners, and the second is stopped
and disabled precisely so the sentence stays true. The window in which both run is the flip itself,
and the old one stops in the same breath as the new one starts. `scheduled.yml`'s `dev-reset` job carries its own `dev-reset` group and satisfies the same
rule.

**Still open, and not covered by either group:** a dev reset and a dev deploy can overlap, the
reset stopping dev's containers to reseed while `deploy-dev` brings them up on new images. A
workflow may declare only one group, so joining them would put a dev database reset in
front of a production hotfix - a cost paid on the production path for a dev-only race. It is named
here rather than fixed silently.

## Release workflow

```
gh release create vX.Y.Z-alpha.N --prerelease --generate-notes   <- a pre-release: main's head
gh release create vX.Y.Z --target <latest alpha's commit> --generate-notes
                                                     <- a stable: ON its alpha, or gate 4 refuses
  |
  '- Release (release.yml), ONE run
       |
       |- preflight   nine gates; a refusal ends it here, having moved nothing
       |- bump        writes the version into 18 files, commits, pushes to release/vX.Y.Z, outputs the SHA
       |- land        (parallel, blocks nothing) carries the version / the changelog onto main
       |
       |- THE FORK, and there is only one: prerelease -> estate = dev | production
       |
       |- three arms, in parallel, each building THAT SHA
       |    |- build.yml    the frontend and every docker image, built FOR that estate
       |    |- android.yml  .aab -> Play `production` (stable) or `internal` (pre-release)
       |    '- ios.yml      .ipa -> App Store Connect, then for a stable: version created,
       |                    build attached, release notes written, SUBMITTED FOR REVIEW
       |
       |- serve-dev.yml   PRE-RELEASE ONLY, needs [build]
       |    '- dev.canari-emse.fr - never held behind a store queue an alpha does not use
       |
       '- serve-prod.yml  STABLE ONLY, needs [build, android, ios]
            '- canari.emse.fr - and only once BOTH stores accepted this version
```

A pre-release stops at TestFlight and the Play `internal` track, which is what a tester programme
is. A stable goes all the way on both stores. **Nothing here is reached by a push to `main`.**

### The web goes last, and only if both stores took the same version

Since 2026-09-04 (user: _"j'aimerais que toutes les versions soient toujours alignees [...] on
pourrait faire en sorte que le deploiement sur les stores et sur le web soit coordonne ?"_).

**What "aligned" can and cannot mean.** Store AVAILABILITY is never simultaneous - Apple reviews in
days, Play rolls out over hours - so no gate can make three destinations live at the same instant,
and one claiming to would be lying. What IS enforceable is the useful half: **the web never serves
a version a store refused.** A build that fails to sign, an `.aab` Play rejects, an App Store
submission answered with a 500 - each now leaves `production` _skipped_ and production serving the
previous release, instead of a web estate a version ahead of every phone.

**Why the two estates are separate calls.** A called workflow cannot depend on a job of its caller,
so `needs: [android, ios]` is only expressible out in `release.yml`. Until 2026-09-07 that was done
by calling ONE file, `deploy.yml`, TWICE with a `phase: build | production` input - and that is the
shape that had to go. GitHub materialises EVERY job of a called workflow as a row in the run graph,
including the jobs whose `if:` cannot possibly hold on that call, so each call drew the other call's
jobs as skipped rows that were not "not taken this time" but INCAPABLE of running. Measured on
`v0.16.4` (run 34057019347), the last stable to reach the end: **22 rows, 5 skipped, and 4 of those
5 structurally impossible.** A parameter that selects half a file produces the other half as dead
rows, on every call, for ever.

So the split is by what a file DOES: `build.yml` builds, `serve-dev.yml` and `serve-prod.yml` each
deploy one estate, and `release.yml` calls exactly the ones a release kind needs. Every row a run
draws is a row that can run; `release-chain.test.sh` fails if any workflow is ever called twice
again. The permissions became exact as a side effect - the single `deploy` job had to grant the
UNION of what both halves needed, so the build jobs ran with a token that could move release
markers and the estate jobs with one that could push images.

**And the release kind is asked ONCE** (user, 2026-09-07: _"faire la dichotomie plus tot dans
l'arborescence"_). `preflight` resolved it, and it was then carried DOWN as `prerelease` and
re-tested in eight places, each callee re-deriving the same fork for itself. It becomes an estate
NAME at the fork - `dev` or `production` - and below that point nothing asks again: neither estate
workflow mentions a pre-release at all, and `build.yml` is simply told which estate it is building
for. Two things genuinely differ by estate and both read that name directly: the secret set that
goes into the frontend `.env`, and the floating docker tag. The rename also collapsed the URL
cross-check from two branches into one comparison - `URL_ENVIRONMENT != ESTATE` - because both
sides finally speak the same vocabulary.

**`needs:` is a SUCCESS dependency and there is no `always()` there.** That is what makes the gate
real rather than a formality: a failed or cancelled mobile arm leaves `production` skipped, and the
recovery is "Re-run failed jobs" on the run that already exists. `release-chain.test.sh` fails if
`always()` ever appears in that job, because inside `build.yml` the `always() && <result test>`
shape is used legitimately and would read as idiomatic here.

**The measured cost is ~14 minutes, paid by production alone**, from `v0.16.1-alpha.1`: the two
mobile arms are the wall, and everything else already finished inside their shadow.

## A manual workflow run is the only native compiler available off macOS

`android.yml` and `ios.yml` both accept `workflow_dispatch`, and **every** publish step (GitHub
Release, Google Play, TestFlight, the App Store submission) is gated on the `publish` input, which a
hand dispatch defaults to **false**. A manual run is therefore a pure compile check that ships
nothing - and it is the only way to compile Swift, ObjC or Kotlin from a Windows machine. Dispatch
both before believing any native change.

**THE GATE USED TO BE `github.event_name == 'workflow_run'`, AND THAT BROKE THE DAY THE CHAIN
COLLAPSED INTO ONE RUN.** In a `workflow_call` workflow `github.event_name` is the CALLER's event -
`release` or `workflow_dispatch` - so the condition went permanently FALSE, and four steps died at
once: both "Upload to Release" steps, the TestFlight upload and the Play publish. The build would
have succeeded, the run would have been green, and **no store would have received anything**. It was
caught by reading the files rather than by any gate, and the assertions that would have caught it
are now in `release-chain.test.sh`. The rule it left: **a condition that cannot be true is the same
class of defect as a required check that is always skipped** - invisible, green, and load-bearing.
What replaced it carries the distinction as DATA, from the one place that knows it.

This is not a formality. A Swift `guard` body that falls through, a Kotlin nested type declared in
a companion object, a plugin command missing from its ACL: none of these are visible to
`cargo clippy`, `bun run check` or any gate that runs locally. On Android specifically, the release
build (`:app:compileUniversalReleaseKotlin`) is the first real Kotlin compile - a debug build does
not exercise it.

### The macOS jobs GitHub never started are rerun (2026-12-25)

Hosted macOS capacity runs out in bursts: a job on the `xcode-27` label sits queued, then GitHub
cancels it with NO runner name and ZERO steps ("not acquired by Runner of type hosted even after
multiple attempts"; community discussions 211885 and 215089, actions/runner#4833). It cancelled the
iOS release build of `v1.12.3-alpha.4` and `-alpha.5` and pull-request `Compile iOS app` jobs.

**The mechanism**: job `macos-rerun` of `scheduled.yml`, on the 15-minute slot it shares with
`upstream` (a late or dropped slot is a late rerun, never a wrong outcome), runs
`.github/scripts/macos-never-started-rerun.mjs`. **Why there**: a run cannot rerun itself once it
completed, a step at the end of `release.yml` would die with the run it rescues, and a fifth visible
workflow is refused. It needs `GITHUB_TOKEN` with `actions: write` (job permissions, plus
`contents: read`); no App token.

**What it reruns**: for the newest 30 failed runs of `release.yml` and `ci.yml` (a COUNT, never a
time span), a job named `App Store / Build iOS IPA` or `Compile iOS app` that is `cancelled`, has no
runner (`runner_name` empty, `runner_id` 0 or null) and no step, read from the jobs API and never
from log text. The run must be `failure`: a run `cancelled` (a human, a concurrency group) is left
alone, because a queued job of it looks identical. A job that started, or was cancelled with a
runner, or is not one of the two, is a real failure and is never touched. Only that job is rerun
(`POST /actions/jobs/<id>/rerun`), not the run's other failures.

**The cap is durable state**: the run's `run_attempt`. A run is rerun only while it is below 3, so
three attempts in all. **Every rerun is a `::warning::`** naming run, job and attempt, and the sweep
ends with a counted summary line; a refused API call is an `::error::` and a red run. By hand:
dispatch `scheduled.yml` with `job: macos-rerun` (`dry_run` lists without rerunning). **A job rerun
skips the preflight**: it re-runs only the job and its dependents, and `preflight` and `bump` are
not dependents of `ios`, so the currency gate never runs again. Left alone, a superseded alpha
would rebuild its old sha for TestFlight and a superseded stable would redeploy production at the
old version (`serve-prod` needs `ios`). So the sweep asks the question itself, through the
preflight's own `classify_prerelease_currency` (store-band order, valid for a stable too), and
reruns a release run only when its tag answers `current`. A `ci.yml` run is rerun only if its pull
request is open and its head is still the PR's (or branch's) head, and no OTHER job really failed
(`CI passed` would fail anyway). No run older than 48 h is touched, on top of the 30-run window.

**Does the PR iOS compile run only for iOS code?** Yes: `compile-ios-app` is gated on
`run-ios-app`, set by `ci-scopes.sh` only for `gen/apple`, Swift/ObjC sources, plugin/patch `ios`
trees, `src-tauri` Cargo.toml/build.rs/tauri conf, `ios.yml`, the ios scripts, the toolchain pin, or
a changed `src-tauri/src` file holding iOS-only Rust. Docs, frontend and other Rust never request
macOS (`Cargo.lock` is excluded on purpose); only the no-base fallback (`run_all`) runs it.
Self-test: `.github/scripts/tests/macos-never-started-rerun.test.mjs`.

### A pull request compiles the iOS app, unsigned (`compile-ios-app`, 2026-11-04)

Dispatching `ios.yml` by hand per branch was a human queue, and a Swift error in `gen/apple` or a
Swift plugin therefore first failed on the pre-release, after the merge. `ci.yml` now carries
`compile-ios-app`: a macOS job that builds the app, both extensions and the Swift packages with
`xcodebuild build` and `CODE_SIGNING_ALLOWED=NO`, then runs `ios-extensions.sh` on the built `.app`.
It is a **need of `CI passed`**, so a Swift error fails the merge gate.

- **No fifth workflow, and not a second call of `ios.yml`.** That job needs signing secrets and
  `contents: write`, which a pull request (Dependabot's above all) must not have. The two share
  `.github/scripts/ios-libapp.sh` (the Rust static library staging, extracted from `ios.yml`) and
  `ios-extensions.sh`; the whole pull-request account is `.github/scripts/ios-app-compile.sh`.
- **No secret.** A stub `GoogleService-Info.plist` (marker-checked, a real one is never
  overwritten) and placeholder `VITE_*` origins stand in; no archive, no export, no upload.
- **Path filter, so macOS minutes are paid only for Apple code.** `changes` emits `ios_app` when a
  changed file is under `gen/apple/`, under `plugins|patches/<name>/ios/`, any `.swift .m .mm .h`
  under `frontend/src-tauri`, `src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json` (and a
  `tauri.ios.conf.json` should one appear; owner, 2026-11-04), `ios.yml`, the three iOS scripts or
  `rust-toolchain.toml` - or when `ci.yml` itself changed (`run_all`). Otherwise the job is
  `skipped`, which `CI passed` accepts. **`Cargo.lock` and the crate's `src/*.rs` deliberately do
  not trigger it** (a lock-only Dependabot bump would cost a macOS run each; `test-rust` covers the
  host, the release the iOS target) - that is the known gap.
- **What it does not replace:** signing, the icon tint, the archive-only assertions and TestFlight
  stay in `ios.yml`. `swift-syntax.sh` (parse only) still runs in `test-ci-scripts`.
- Shape pinned by `.github/scripts/tests/ios-compile-job.test.mjs`.

### The iOS toolchain is pinned: Xcode 27 since 1.7.1

Both Apple jobs - `build-ios` in `ios.yml` (the release archive) and `compile-ios-app` in `ci.yml`
(the pull-request compile) - run on GitHub's **`xcode-27`** label and select Xcode with
`maxim-lobanov/setup-xcode` and `xcode-version: '^27.0'`, which takes the newest 27.x on the image
and **fails the run when there is none**. The pin is REQUIRED, never merely allowed, for two reasons:

- **The store.** App Store Connect accepted builds `100700011` and `100700012` (built on `macos-15`
  with the iOS 26.2 SDK) with warning ITMS-90725: from April 2027 it accepts only uploads built with
  the iOS 27 SDK, Xcode 27 or later.
- **Liquid Glass.** The native tab bar compiles its glass branch under `#if compiler(>=6.2)`; a
  toolchain older than Xcode 26 builds the classic bar with no error.

The image, read in `actions/runner-images` on 2026-11-18: the README lists "Xcode 27" (arm64,
labels `xcode-27` or `xcode-27-xlarge`, still badged *preview*, runner-images issue 14404); its
software list `images/macos/xcode-27-arm64-Readme.md` gives macOS 27.0.1, image `20261104.0337.1`,
Xcode 27.0, 27.1 (default) and 27.2, iOS SDKs 27.0-27.2, and no preinstalled Rust (both jobs install
it with `dtolnay/rust-toolchain`). The standard label, not `-xlarge`: the larger runner is billed.
`ios-compile-job.test.mjs` asserts the two jobs name the SAME runner and the SAME pin, so a pull
request never compiles on another toolchain than the one the release archives with. The move and
what closes it: the backlog entry.

**Xcode 27 makes a Swift `@_cdecl` export a LOCAL symbol.** The first compile on the new runner
failed at the link with `Undefined symbols: _init_plugin_customtabs`, `_init_plugin_gallery`,
`_init_plugin_keystore`, `_init_plugin_system_components` - the entry point of every Swift plugin.
`swift-rs` 1.0.9 promotes those symbols back to global with `llvm-objcopy` from rustup's
`llvm-tools` component (Apple ships none), and when the tool is missing it only prints a
`cargo:warning` and lets the link fail. `ios-libapp.sh`, the one script both jobs run, now
`rustup component add llvm-tools` into the pinned toolchain beside the iOS target. The
`compile-ios-app` Rust cache key names the Xcode (`ios-app-xcode-27`): a tree built under Xcode 26
carried its toolchain's link search paths into the first run.

**macOS 27's dyld refuses a stripped proc-macro dylib.** The first COLD build on the runner (new
cache key, nothing restored) failed in `sqlx`: `dlopen(.../libsqlx_macros-*.dylib): mis-aligned
LINKEDIT string pool`. Cargo's release profile strips debuginfo by default, the `build-override`
profile that builds proc macros and build scripts included, and the stripped host dylib no longer
loads; the cache from `macos-15` had hidden it in the first run. The fix is in the PROFILE, so no
host build escapes it: `[profile.release.build-override] strip = false` in
`frontend/src-tauri/Cargo.toml` and `frontend/mls-wasm/Cargo.toml` (the MLS WASM build runs on the
same runner). Nothing that ships changes: cargo never strips a `staticlib` or a wasm, and the Xcode
archive strips the app. `build-mls-wasm` names the Xcode major on macOS in BOTH of its caches:
the built-artefact key (`mls-wasm-macOS-xcode27-...`) and the `cache-key` of the Rust target cache
that `setup-rust-toolchain` restores on a miss - the first version keyed only the former, and run
44278923984 restored `frontend/mls-wasm/target` from another key on a "full match". A new Xcode major
therefore finds neither entry and rebuilds both from source; no host dylib crosses an image.

**What else the move added.** `ios-libapp.sh` asserts after `cargo build` that every
`_init_plugin_*` the Rust objects reference is an EXTERNAL `T` symbol of `libapp.a` (rustup's `llvm-nm -g`: Xcode's `nm` cannot read rustc's bitcode), so a
plugin swift-rs failed to re-export fails there, by name. Every `xcodebuild` build and archive names
`-destination 'generic/platform=iOS'` (Xcode 27 otherwise warns "Using the first of multiple matching
destinations"). `ios.yml` installs the provisioning profiles into both stores Xcode scans
(`~/Library/MobileDevice/Provisioning Profiles` and `~/Library/Developer/Xcode/UserData/Provisioning
Profiles`) and writes `xcodebuild -version`, the iOS SDK, the runner image and the `altool` it will
upload with (`xcrun --find altool`, version printed; the step FAILS naming it when absent, so the
first pre-release on a new Xcode proves the upload tool before the upload needs it) to the run summary.

**The `xcode-27` label is a preview, and its queue time is not bounded.** `build-ios` carries
`timeout-minutes: 90` (a clean signed run measured about 20 minutes), so a hung job cannot hold
`release.yml`'s `release` concurrency group - and with it the next cut - for GitHub's default 360
minutes. The timeout counts from the job's start, not from its wait for a runner. The proof that a
runner is available before a STABLE is the iOS leg of that version's pre-release going green: a
stable is cut only after it.

### A green run is not proof that *your* file compiled

The iOS `project.pbxproj` is hand-maintained (there is no xcodegen here), so a source file that is
in the repository but absent from the target's build phase is **skipped, not failed**. The run is
green and the change was never compiled. Grep the log for the file by name:

```
SwiftCompile ... <YourFile>.swift
CompileC     ... <YourFile>.o
```

**That grep is iOS-only, and looking for a Kotlin equivalent wastes an afternoon.** Tauri drives
Gradle quietly - no `> Task :` lines, no `BUILD SUCCESSFUL` - so hunting a task line finds nothing
and proves nothing either way. It is also unnecessary: Gradle compiles by **source set**, so a file
sitting in `src/main/kotlin` cannot be silently skipped, and the produced APK is itself the proof.

**A disappeared compiler warning can be the verdict.** When a deprecation warning was the only
thing that ever revealed a piece of dead code, its absence from the next run is what confirms the
removal - there is nothing else to assert against.

### A raw `cargo build` for the static lib must ask for `custom-protocol` itself

`ios.yml`'s "Prebuild Rust static lib (libapp.a)" step calls `cargo build --lib --release
--target aarch64-apple-ios` directly rather than `tauri ios build`, because that CLI's export step
cannot express the two-target (app + NSE) manual-signing profile map this project needs. But
`tauri ios build` is also the thing that normally enables the `tauri` crate's `custom-protocol`
Cargo feature - and `tauri-build`'s `build.rs` derives its `dev` cfg from exactly that feature
(`dev = !has_feature("custom-protocol")`, `tauri-2.11.1/build.rs`). Skip the feature and the release
profile compiles as a **dev build anyway**: the webview loads from the Vite dev server
(`WebviewUrl::App` resolving against `devUrl`, `127.0.0.1:1420`) instead of the bundled
`frontendDist` assets, which is unreachable from a real device. The symptom is a black screen on
launch with Tauri's own hardcoded string, `Failed to request https://127.0.0.1:1420/: ... did you
grant local network permissions?` (`tauri-2.11.1/src/protocol/tauri.rs`) - this shipped once, to
TestFlight, before the step was corrected to pass `--features tauri/custom-protocol` explicitly.
Android does not carry this risk: `android.yml` builds through `bun tauri android build`,
the real CLI, which sets the feature itself.

**Enabling the feature has a second consequence: `generate_context!()` now actually validates
`frontendDist`.** With `custom-protocol` on, the macro embeds `../build` into the binary at compile
time and panics if that directory is missing - it only skips the check in dev mode
(`dev && dev_url.is_some()`, `tauri-codegen`'s `context.rs`). "Prebuild Rust static lib" runs
**before** "Build iOS archive" - the step that actually runs `bun run build` to produce `../build` -
an order that only worked while the build was silently compiling as dev and never looked at the
directory. The Vite build now has its own step, "Build frontend", placed before the Rust compile.

## Signing

Two **named** provisioning profiles must exist and match `PROVISIONING_PROFILE_SPECIFIER` exactly:
one for the `Canari` app, one for the `CanariNotifications` notification-service extension. Team is
"Les Rootz" (`4CLNB8SR6L`); the profiles expire **2027-07-11**.

`ios.yml` also patches `ITSEncryptionExportComplianceCode` into `Info.plist` at build time
from the `APP_STORE_CONNECT_EXPORT_COMPLIANCE_CODE` secret (App Store Connect's own compliance
documentation code for this app - distinct from `ITSAppUsesNonExemptEncryption`, which is committed
since it's not account-specific). Kept as a secret rather than committed: this is a public repo, and
every other Apple-account value here is already handled that way. The step skips, not fails, when
the secret is unset - `Info.plist` stays as committed, and the TestFlight upload step fails with a
409 explaining exactly why.

## Version bump

`scripts/bump-app-version.sh` must patch the NSE's `MARKETING_VERSION` and
`CURRENT_PROJECT_VERSION` alongside the app's - an NSE left behind on an older version is rejected
at upload.

### The news is checked before the version moves (2026-12-22)

The first pre-release of a new `X.Y.Z` wrote it into `frontend/package.json`, and `guideNews.test.ts`
then failed on `main` and on every open pull request until a what's-new named it (#5044, #5066, 1.12.2;
about thirty Dependabot pull requests stopped at once on 2026-12-21). The test was right and the
moment was wrong. The gate is ONE step of the release run: `release.yml`, preflight job, "A what's-new
names this version", right after `release-preflight.sh` (owner-only, untouched) and before any build or
bump. It is deliberately NOT in `bump-app-version.sh`: the landing (`land-release.sh`) runs that script on
`main` for a version the release already judged, in a job with no bun, and a second copy there would
fail the landing (127) or hide behind a silent skip.

`.github/scripts/news-gate.mjs` judges only a NEW base: a version strictly above the base of the tree's
`frontend/package.json` (numeric compare). A later alpha, the stable of the tree's own base and a hotfix
on an older base are not new and pass untouched. A new base needs a `whats-new-X-Y-Z` guide id (or its
`-mail` twin) or `NO_NEWS_FOR = 'X.Y.Z'`, AND `store/whats-new.txt` starting `version: X.Y.Z`; the
refusal names each line to write.

The reading lives once, in `frontend/src/lib/guidance/newsDeclaration.ts`, imported by the gate and by
`guideNews.test.ts`. The gate cannot import the guides (they pull svelte and the message catalogue), so it
scans their source: every `id: 'whats-new-...'` in `guides/*.ts` (tests excluded) and the
`export const NO_NEWS_FOR` line of `guides/index.ts`. A vitest case in `guideNews.test.ts` asserts that
scan equals the runtime `GUIDES` news ids and `NO_NEWS_FOR`, so the two cannot drift.
`.github/scripts/tests/news-gate.test.mjs` (in `make test-ci-scripts`) covers the refusals, the
not-a-new-base cases, the wiring in `release.yml` and a mutation (the check removed lets an undeclared
version through).

**`bump-version.yml` used to stage an explicit `git add` list, and that was a standing hazard this
page carried as a warning: any new file the script learned to patch had to be added there too, or
the bump silently left it uncommitted.** A warning is not a mechanism. Since 2026-09-03 the step
stages **`git add -u`**, which asks git what changed instead of asking a human to remember - the
list was a second, silent statement of which files carry a version, and nothing compared the two
statements. `-u` and not `-A`, deliberately: it stages modifications to TRACKED files only, so an
untracked artefact cannot ride along. `frontend/mls-core/Cargo.lock` is the live example - the
script rewrites it, `.gitignore`'s `*.lock` means git does not track it, and it must stay out of the
commit. `.github/scripts/tests/bump-staging.test.sh` asserts the whole shape in a detached
worktree: 17 tracked files modified and all covered, no untracked file created, no manifest left on
the previous version, and both store numbers carrying the band.

A `Cargo.lock` pins the version of every LOCAL crate as well, and it does **not** live next to the
crate it pins: `mls-core` is pinned in `frontend/src-tauri/Cargo.lock` **and** in
`frontend/mls-wasm/Cargo.lock`. So the script
collects the `[package] name` of every manifest it bumps and rewrites every matching `[[package]]`
block in every lock - a per-crate patch, not a per-directory one.

Until 2026-08-06 it patched no lock at all, and the symptom was not a broken build (nothing runs
`cargo --locked`) but a **misattributed diff**: the entry stayed a release behind until some
unrelated commit happened to run cargo and the pre-commit sweep carried the regenerated lock in.
`0.12.0 → 0.13.0` shipped inside a docs commit (`0e86b34c`) that way.

Which locks are committed is a separate decision, kept in `.gitignore`: a lock is committed when the
package it locks is itself built into a **shipped artefact** (`frontend/src-tauri`, `frontend/mls-wasm`,
`apps/*`), and ignored when the crate is only ever consumed as a dependency (`mls-core`) -
those resolve inside their consumer's lock. The negations must sit **after** the
generic `*.lock` line: last matching pattern wins, and for two releases a `*.lock` added lower in the
file silently overrode the `!apps/*/Cargo.lock` written above it. `frontend/src-tauri/Cargo.lock`
survived only because a tracked file ignores `.gitignore` entirely.

**A generated file the repo COMMITS needs both halves or neither** - the bump must patch it, and
`.gitignore` must really keep it. Worse than either half is a generated file **the formatter also
owns**: the Tauri plugin ACL outputs (`plugins/*/permissions/{autogenerated,schemas}/`) were written
expanded by `build.rs` and folded back by the pre-commit formatter, so every Android build dirtied
the tree and every commit undid it. They are gitignored now, like `gen/schemas/` already was; the
SOURCE (`default.toml`, and the `COMMANDS` list in `build.rs`) stays tracked. **Before ignoring any
generated file, delete it and rebuild** - that is the only proof the generator really owns it.

**A generated file in git is a COPY of the truth, and a copy goes stale in silence.** The question is
never "is it up to date", it is **which pipelines rebuild it and which ship the committed one**.
`frontend/src/lib/wasm/` was committed and rebuilt by `deploy.yml` alone, so the web ran the current
`mls-core` while the Android, iOS and AppImage releases shipped the binary from the last commit that
thought to regenerate it - **two different cryptos in one fleet, with nothing comparing them**.
Rebuilding the untouched sources produced a different binary, which is how it was proven rather than
argued. The fix is not a habit: **every pipeline shipping a client builds the artefact itself**, from
one composite action with one pinned toolchain
([mls-wasm](frontend/mls-wasm.md#why-it-is-not-committed)). A build step duplicated per pipeline is
the same defect wearing a different hat - two toolchains put two cryptos back in the fleet.

## Dependency updates, and the auto-merge that ships them

**A third-party action is named by a commit, with its version beside it** (`uses: owner/action@<40 hex> # v2.2.0`).
A tag is a name its publisher may move, and a step runs with the job's token and secrets; a commit
id names one tree. Actions of GitHub's own organisations (`actions/`, `github/`) keep their tag, and
a local reference needs no pin. Dependabot's `github-actions` ecosystem moves the commit and the
comment together, so the pins are updated by the same pull requests as before - for every directory
its entry names: `/` is the workflows, and `/.github/actions/*` the composite actions, whose pins
would otherwise stay frozen.
`.github/scripts/tests/action-pins.test.mjs` fails `make test-ci-scripts` on a third-party
reference that is a tag, a branch, a short commit, or a commit with no version comment, and on a
file holding a pin that no directory of that Dependabot entry reads.

Dependabot opens the pull requests (`.github/dependabot.yml`); **from there they are the same as
anybody's**. `arm-auto-merge.yml` arms GitHub's own auto-merge on every pull request in the
repository, and GitHub squash-merges each one the moment `CI passed` goes green. The one thing a
dependency update is asked that a human's pull request is not is the `dependency-ceiling` job, and
that is a CHECK feeding `ci-passed`, so an update with no gate here cannot merge by any route.

**There is no sweep any more (deleted 2026-09-04).** `dependabot-auto-merge.yml` was 448 lines on an
hourly cron, plus a 179-line decision script and a 250-line staleness library, and it existed for one
reason: a `pull_request` run from Dependabot gets no secrets, so the arming job inside
`ci.yml` could not mint an App token on its pull requests. `pull_request_target` runs in
the base repository's context, with its secrets, for every pull request - so one file now covers the
whole population. What went with the sweep, and what did not:

| The sweep did                                                          | Now                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| Armed Dependabot's pull requests                                       | `arm-auto-merge.yml`, for everybody, on `pull_request_target` |
| Refused updates this repository has no gate for                        | `dependency-ceiling`, a job of `ci.yml` feeding `ci-passed`   |
| Asked Dependabot to rebase a branch whose gates had moved              | **Nothing, and nothing did before** - see below               |
| Failed hourly while any branch was stuck, mailing the owner every time | Gone with the cron                                            |

**The rebuild half never worked, which is why deleting it loses nothing that ran.**
`@dependabot recreate` and `@dependabot rebase` authorise by PUSH ACCESS, and an App _installation_
is not an account with push access: `Contents: write` is not the same permission. Measured refused
ten times out of ten, on eight pull requests, with two identities (`github-actions[bot]` and the
`canari-auto-merge` App). The underlying question - can a pull request that was green against an
older set of gates still merge - is answered where it matters instead: `ci.yml` also runs
on `push: main`, so a merge that breaks the trunk turns `CI passed` RED on `main`, and
`release-preflight.sh` gate 3 then refuses every release cut from that commit. The protection sits at
the release, which is the only place it changes anything.

**Nobody is assigned to any of it.** `.github/CODEOWNERS` requested a review from two humans on every
pull request, in a repository that asked for no human review on the owner's and Dependabot's pull requests (user, 2026-08-31:
_"Je prefere blinder de test et faire les choses automatiquement qu'avoir une review humaine qui
n'arrive jamais"_). It was deleted on 2026-09-04 with the sweep, for the same reason: a notification
about a decision nobody makes.

### A major bump of a data store is refused, and which images may cross a major is an allowlist (#2742, 2026-10-31)

Dependabot proposed `library/postgres 16-alpine -> 18-alpine` for the identity provider's stack
(#2742), and `arm-auto-merge.yml` armed it. **Arming is not a verdict, and that was not the defect**:
it arms every pull request and GitHub merges only once `CI passed` is green. The required check
held, but for the wrong reason, and the reason it would have given was wrong too:

- **The ceiling's self-test failed before the deciding step ran.** `ceiling.test.sh` asserts the
  `compile-android-app` job in `ci.yml` (2026-10-30), and the job's sparse checkout did not carry
  `ci.yml`. So every Dependabot pull request was red, and none of them showed its real decision.
- **The deciding step would have passed it.** A `pull_request` checkout is the MERGE ref, which
  already carries Dependabot's new pin. The datastore arm reads the major the stack runs from the
  compose file, so it read 18 out of the bumped file and saw no crossing. It only ever refused
  `postgres 15 -> 18` on #309 because that pull request changed a DIFFERENT file from the one the arm
  read. The job now checks out `github.event.pull_request.base.sha`. `dependency-ceiling.test.sh`
  runs #2742's exact trailer against both readings. **That checkout also means the job runs the
  BASE's scripts**, so a pull request cannot change the gate that judges it: its own changes to
  `lib/ceiling.sh` apply from the next pull request after it merges (`test-ci-scripts` still tests
  them on the pull request itself).

**Which images may cross a major unattended is an allowlist.** `ceiling_image_may_cross_major` in
`.github/scripts/lib/ceiling.sh` lets an image cross a major only when it is PROVEN stateless:

- it is not a named data store (`postgres`, `redis`, `garage`), with any registry prefix removed
  first (`mirror.gcr.io/library/postgres` is postgres);
- every watched compose file could be read AND parsed to at least one image (production, dev,
  local and the identity provider, in `CEILING_WATCHED_COMPOSES`);
- and none of those files mounts data for the image (`ceiling_compose_image_data`). Every mount is
  data except a bind mount marked read-only: a named volume, an anonymous one, a writable bind,
  quoted or not, short or long syntax, at any indentation. `volumes_from` is data too, and a file
  that uses `extends` or a top-level `include` is refused outright, because it takes services from
  a file nothing here reads.

The reduction to an image name (dropping the registry, the tag and `library/`) is applied only in
the docker ecosystems (`ceiling_dependency_subject`). A Gradle coordinate keeps its artifact:
`com.google.firebase:firebase-messaging-ktx` is not cut down to `com.google.firebase`.

The first draft counted only `- <word>:` lines at two-space indentation. A review of #2779 found
that it read a hyphenated volume, a quoted entry, an anonymous volume, a writable bind and a
four-space file as stateless. Each of those is now a fixture in `ceiling.test.sh`, driven through
the branch the way `dependency-ceiling.sh` is. **One cost is accepted:** a branch for the local
stack is compared with PRODUCTION's file (`ceiling_compose_from_ref`). So a data store that only
the local stack runs has no readable major, and even its minor is refused.

Before this, the arm matched the three names. A data store added to the dev or local stack, or one
under a name nobody typed (`mariadb`, `valkey`), crossed a major like any stateless image. A
Dockerfile base (`node`, `rust`) and `nginx`, `adminer` or `coturn` stay allowed across a major,
because the suite builds them and they hold no data directory. A patch or minor of a data store
stays allowed (`garage v2.4.1 -> v2.5.0`, `postgres 16.4 -> 16.5`), because an on-disk format is
stable within a major.

**The refusal is check output, and it names what lifts it.** It begins *"a migration plan, because a
MAJOR bump of an image that holds data cannot be judged by any gate here"*. It ends with the remedy:
rehearse the upgrade in place and record it in `infrastructure/dev/version-gap.yml` with
`evidence: in_place_upgrade`. That lifts production's arm only. The identity provider's database
has no rehearsal mechanism, so its major moves by a person's pull request, which carries the data
migration. #2742 itself went that way on 2026-10-31: closed, and its 16 -> 18 shipped by hand with its
operation ([authentik](infrastructure/authentik.md#database-and-backup)).

### A Dependabot cargo bump that is incomplete by construction is completed and merged (WP-RUST-LOCK-AUTOMERGE, 2026-10-18)

`frontend/mls-wasm` and `frontend/src-tauri` commit a `Cargo.lock` and consume `frontend/mls-core` (no lock, on purpose) by path. Dependabot's one pull request for an `mls-core/Cargo.toml` bump therefore leaves both locks stale and fails CI's `cargo metadata --locked` step. It was the last dependency update that could not merge unattended; the user decided on 2026-10-18 that a machine completes it and `CI passed` stays the only verdict. The one-workspace remedy (one `Cargo.lock` for `frontend/`) stays the structural fix and is not done.

**Two halves, no new visible workflow** (the four-workflow rule holds; `shape.mjs` is green):

| Half | Where | What it does |
| --- | --- | --- |
| Completing | job `cargo-lock-refresh` of `scheduled.yml` (the daily 09:00 UTC slot it shares with `stores`; by hand: dispatch job `cargo-lock-refresh`, not part of `all`) running `.github/scripts/cargo-lock-refresh.sh` | for each open Dependabot cargo pull request `#n` whose commits are all signed Dependabot commits, whose files are all manifests and lockfiles, and which leaves a committed lock stale: builds `deps/lock-refresh/cargo/dependabot-<n>` from `main`, cherry-picks Dependabot's commits (author and trailers kept, committer the App), adds ONE App commit running `cargo update -p <crate> --precise <version>` in each stale lock, pushes and opens a pull request AS THE APP, closes `#n` with a pointer |
| Arming | a `# canari-only:` region in `arm-auto-merge.yml`'s authorisation step | arms an App-authored pull request only if every check of the allowlist below holds, and DISARMS one that stops holding |

**The arming allowlist, every item read over the API (the job still checks nothing out):**

1. the branch matches `^deps/lock-refresh/cargo/dependabot-<n>$`, and `#n` is a `dependabot[bot]` pull request from a `dependabot/cargo/` branch;
2. every commit of `#n` has the shape of a Dependabot commit: author login `dependabot[bot]` AND address `49699333+dependabot[bot]@users.noreply.github.com` AND committer `web-flow` AND `verification.verified: true` - the shape of every real one (read off #296 on 2026-10-19). **What that proves, exactly: GitHub created the commit, naming Dependabot - NOT that Dependabot made it.** `web-flow` signs whatever GitHub creates on someone's behalf, and a person with WRITE access can create a commit with any author through the API. The one unforgeable fact is the pull request's author, `dependabot[bot]`, from check 1. **The precondition is that write access is trusted already**: a writer can open and arm a pull request of their own, so the shape check protects the allowlist's meaning against a careless or lookalike commit, not a boundary against a writer. A NAME alone is nothing: `user.name = dependabot[bot]` costs nothing, and a `github-actions[bot]` merge commit is signed by `web-flow` too (#296 carries one);
3. this pull request is `#n`'s commits CARRIED BY CONTENT - same count, same order, same messages, AND the same patch: every `+`/`-` line of every file of each commit, read per commit (`commits/<sha>`, at most 20 per side), equals the original commit's - plus ONE commit on top, authored and committed by the App's login. **Who committed them is not what is relied on**: an address is not an identity and the App's commits are unsigned, so a commit's identity is never accepted in place of its content (a different App address still arms; a carried commit with the right message and another patch does not). A patch the API will not show is refused;
4. every file is a `Cargo.toml` or a `Cargo.lock`; the MANIFEST change, compared line for line (the `+`/`-` lines, so another base's context and line numbers do not matter), is the one in Dependabot's pull request; **every `source` key a lockfile GAINS has the crates.io value** (`"registry+https://github.com/rust-lang/crates.io-index"` or `"sparse+https://index.crates.io/"`, compared exactly), so no git or other-registry source arrives through a lock; and **no lockfile moves or adds a crate of the Tauri runtime** (`tauri`, `tauri-*`, `wry`, `tao`: a `name` key added, or a `version` key changed under one). **Every key is matched with ANY spacing, bare or quoted** (`source="..."`, ` source = "..."`, `"source" = ...`, `'name' = '...'`): Cargo writes `key = "value"`, but a check keyed on that spelling is one a hand-written lock walks past (`B31`, `B31b`; the refresh: `A36`, `A36b`, `A37`). `--locked` and the registry checksums hold the rest of a lock to its manifests;
5. `CI passed`, which GitHub reads, as for everybody - including `dependency-ceiling`, whose `if:` now covers every `deps/lock-refresh/` branch (the author there is the App, so a ceiling that read only `dependabot[bot]` would let exactly this one past). **On those branches the ceiling also re-applies the refresh's own refusals** - a Tauri-runtime crate and a breaking update (`ceiling_is_tauri_runtime_crate`, `ceiling_update_is_breaking`, the same functions the refresh calls) - so the pull request that gets ARMED is bound by them, not only the job that wrote it. On Dependabot's own branch nothing changes: the suite decides.

**An unreadable answer DISARMS.** The App path runs under an `ERR` trap: any API call that fails (including the "is it armed" read inside a refusal) disables auto-merge, logged loudly, and the run goes red. Without it, a `synchronize` run that could not evaluate the new head failed red and left the arming made for the OLD head standing on the new one. A refusal disarms unless the read says plainly "not armed". A list longer than one page is refused rather than paginated, and more than 20 commits on either side is refused before any per-commit read (`B29`).

**The arming is tied to ONE commit.** The evaluation must be of the event's head: the file list is read BEFORE the commit list, and the commit list must end on `github.event.pull_request.head.sha` - otherwise refused, and the run the new head raised decides (`B28`). The App path then hands the ONE shared arming step `armable=true` (#3244, `B34`): that step arms with `gh pr merge --auto --squash --match-head-commit <that sha>` (GraphQL `expectedHeadOid`), so GitHub refuses the arming if the head moved after the reads, and merges an already-mergeable pull request on that same sha under the conditions below.

**A ready event with a stale head judges the current head (#4798, 2026-12-12).** A push to a DRAFT raises a `synchronize` that skips; `gh pr ready` then raises `ready_for_review` with the previous head in its payload, and the handoff "the run for the new head decides" is false because that run already happened. For `ready_for_review` only, the guard reads the head before and after the file list (they must agree), adopts it, publishes it as the `authz` output `head_sha`, and the arming step binds `expectedHeadOid` to it. Every other event keeps the handoff (`B32`). A pull request that edits this workflow is on the owner list and is merged by the lead by hand, [decisions](decisions/2026-12-12/the-owner-decisions-of-2026-12-12-evening.md).

**What the refresh refuses, and how a refusal is seen.** A commit that is not a signed Dependabot commit; a file that is not a manifest or a lockfile; a crate of the Tauri runtime (`tauri`, `tauri-*`, `wry`, `tao`), named by the trailer OR moved by the refresh in any lock (a runtime bump is a native work package owed a device reading); a BREAKING update (`ceiling_update_is_breaking` in `lib/ceiling.sh`: a major, a `0.x` minor, a `0.0.x` patch, or no `update-type` at all, which is how Dependabot writes a requirement update); a dependency `lib/ceiling.sh` has no gate for; a trailer whose name or version is not a crate name and a full semver; a `cargo update` that fails; a lock still failing `cargo metadata --locked` after it; a lock that gains a `source =` other than crates.io; commits that do not cherry-pick onto `main`; a refresh pull request a person closed; a branch of the reserved name that already exists with no pull request of the App's and a tip the App did not write. **The breaking refusal is this path's alone**: the ceiling itself still decides nothing on semver, because a break stops the suite on its own; the unattended second actor is the one that must not write lockfiles for a bump nobody asked for. Each refusal is written ONCE on the pull request (a marker) and listed in ONE issue, _Dependabot cargo updates the lockfile refresh refused_ - found by its exact title, updated each run, closed once nothing is refused. That is the split `cargo-unreachable` already uses: **the issue says there is work; a red run says the mechanism is broken** (an unreadable API, a cargo that cannot answer, a refused push or pull request).

**Idempotence is durable state, not a clock.** The branch name derives from `#n`, so a refresh pull request that exists decides everything (open or merged: close `#n`; closed by a person: refused, nothing reopened). **But the NAME is not ours alone**: anybody can open a pull request from a fork on a branch of that name, and `gh pr list --head` matches by name. So only pull requests from THIS repository (`isCrossRepository == false`) AUTHORED BY THE App (`app/<slug>`) count, the newest by `createdAt` when there are several; any other is ignored and named once in the issue (and the issue then stays open, so it is seen). A run that died after its push and before its pull request leaves a branch the next run overwrites, with `--force-with-lease` on the SHA it just read - **and only when that branch's tip was authored by the App**: a branch of the reserved name with no App pull request and a tip somebody else wrote is refused, never overwritten. A run that died before closing `#n` is finished by the next one. The job has its own concurrency group, so two runs never both read "no pull request yet".

**Never a push onto Dependabot's branch** (refused ten times out of ten, see above): the original is closed with a pointer, and Dependabot then stops proposing that version.

#### The threat model - this mechanism ARMS MERGES

| Who | What they could try | What stops it |
| --- | --- | --- |
| A fork contributor | open a pull request on a `deps/lock-refresh/...` branch, to get it ARMED | `arm-auto-merge.yml` only considers branches of THIS repository, and only the App's login (unforgeable: it is the pull request's author as GitHub records it) |
| A fork contributor | open a pull request NAMED `deps/lock-refresh/cargo/dependabot-<n>`, so the refresh reads it as its own and closes Dependabot's `#n` "superseded by" the attacker's pull request, or (closed) suppresses `#n` for good | the refresh counts only same-repository pull requests authored by the App; the fork's is ignored and named in the issue (`A30`, `A31`) |
| Anybody with push access | create the reserved branch first, so the refresh force-pushes over it or adopts it | the refresh overwrites a branch with no App pull request only when its tip was authored by the App; otherwise refused and reported (`A33`) |
| Anybody with push access | push a commit onto an armed refresh pull request | the `synchronize` run re-evaluates the allowlist and DISARMS it - and an API failure during that run disarms too (`B21`, `B22`); a push landing between the reads and the arming is refused by the head binding (`B28`). Such a person can already open and arm a pull request of their own, so this protects the allowlist's meaning, not a boundary |
| A lookalike commit | author name `dependabot[bot]`, or a signed commit of another bot | the login, the address, the committer and GitHub's signature verdict are all required, by the refresh AND by the arming; and the arming compares the carried commits by PATCH, not by message (`B23`). The shape proves GitHub made the commit, not Dependabot (item 2 above) |
| A lockfile as a carrier | a git or other-registry `source`, or a moved Tauri-runtime crate, in the App's lock commit | the refresh refuses a non-crates.io source before committing (`A34`, any spelling `A36`, `A36b`); the arming refuses one (`B24`, `B24b`, any spelling `B31`) and refuses a moved or added runtime crate (`B25`, `B25b`, any spelling `B31b`); the ceiling refuses runtime and breaking updates on the refresh branch |
| A hostile title, branch, body or trailer | shell or option injection | no `${{ }}` of an untrusted string in any `run:`; the branch is matched against an anchored regex before use and the head is fetched as `refs/pull/<n>/head`; pull-request numbers must be digits; crate names must start with a letter and versions be full semver before they reach cargo or a regex; the title is stripped to printable characters and passed as ONE argument; the arming compares strings inside `jq`, never in the shell; nothing is `eval`ed |
| An upstream crate | a malicious release Dependabot proposes | out of scope here, as for every Dependabot update: `CI passed`, the ceiling, and the fact that a merge does not deploy |
| The job's credentials | the App token sits in the job while cargo reads Dependabot's manifests | `cargo metadata` and `cargo update` resolve and fetch, they run no build script; the token is minted with `contents: write` and `pull-requests: write` ONLY (`permission-contents` / `permission-pull-requests`, inputs read in the action's own `v3` `action.yml`; the arming token is the one still unnarrowed, its file being owner-only: see "The App token is minted per step"), and the issue is written with `GITHUB_TOKEN` (`issues: write`), so the App needs no Issues permission |

**Tests**, all offline: `tests/cargo-lock-refresh.test.sh` (a real git with a bare remote serving `refs/pull/<n>/head`, a fake `cargo`, and a STATEFUL fake `gh` whose pull requests and issues live in JSON, every `--jq` run by the real jq, commit identities derived from the commits the way GitHub derives them), `tests/arm-auto-merge-app.test.sh` (extracts the YAML's own `run:` text and runs it against API-shaped fixtures), `tests/ceiling.test.sh` (the shared trailer parser and the breaking predicate), and `tests/dependency-ceiling.test.sh` (the runtime and breaking refusals on a refresh branch, and their absence on Dependabot's own). `shape.mjs` cuts the `# canari-only:` region before comparing the four copies of `arm-auto-merge.yml`, so every edit outside it still forks.

**Unmeasured until the first live run:** that the API resolves the App's commits (committer of the cherry-picks, author and committer of the lock commit, address `<app user id>+canari-auto-merge[bot]@users.noreply.github.com`) to the login `canari-auto-merge[bot]`, and that `gh pr list` reports the App's pull requests as `app/canari-auto-merge`. Read, not measured: `gh pr merge --auto --match-head-commit` sends the SHA as `expectedHeadOid` of `enablePullRequestAutoMerge` (gh `v2.88.0`, `pkg/cmd/pr/merge/http.go`, and the GraphQL input exists, both read 2026-10-19); the offline test asserts the flag is passed, not what GitHub does with it. If it does not, the refresh pull request is NOT armed - the safe direction - and the arming log says which check refused it.

### Every update merges onto `main`, and what protects production is that a merge does not deploy

For one day (2026-09-02) all six blocks of `dependabot.yml` carried `target-branch: "dev"`, asked by
the user (_"Est-ce qu'on pourrait dire a Dependabot de push sur la branche dev au lieu de la prod
?"_). The user cancelled the two-branch model the following day; the lines are gone and updates
merge onto `main` again.

**The danger they answered has MOVED, not gone.** Every gate in this repository answers a question
about the SOURCE - does it compile, do the tests pass, is the lockfile coherent. None runs anything
against real data, and that is the class the outage of 2026-09-01 came from: `postgres
15-alpine -> 18-alpine` passed every gate, merged, and PG 18 then refused production's data
directory. 33 minutes down.

**What stands between that update and production now is that nothing deploys at a merge.** An update
sits on `main` until somebody publishes a release, and a `X.X.X-alpha.N` pre-release deploys the dev
estate - which holds a fictional seed, not production's data - before any stable does. The honest difference is
WHO DECIDES: the old mechanism ran with nobody at the keyboard, this one runs when a human publishes
an alpha. The ceiling in `ci.yml`'s `Dependency ceiling` check is what still refuses the update classes
this repository cannot see the failure mode of; it is not a substitute for a rehearsal, and
[backlog](backlog.md) says so.

**Two cables into CD were cut on 2026-09-03, and one was replaced rather than removed:**

- The **convergent trigger** was `CD - Deploy to Production`'s completion, because CD ran on every
  push to `main` and was therefore the closest thing to "somebody did something". CD runs once per
  release now, so hanging the sweep off it would drain the queue once a release. **`CI` took that
  job**, being what runs on every push to `main`.
- The **deploy dispatched after a merge** is gone. It existed because a `GITHUB_TOKEN` squash merge
  raises no `push` event - github's anti-recursion rule - so CD never saw a single merge and `main`
  drifted from production silently. There is no deploy to dispatch any more. **The dispatch itself
  survives, pointed at `ci.yml`**: the same anti-recursion rule means CI would not run on `main`
  either, and CI is what says whether the merged COMBINATION is green and what wakes the next sweep.

The **staleness comparison** still reads the pull request's own `baseRefName` rather than a `main`
literal. It is `main` for everything now, but that line is what would have to change the next time a
second branch exists, and hardcoding it is what made the previous switch a hazard rather than a
setting.

### Security updates are a SECOND switch, and neither `dependabot.yml` nor this page showed it

Dependabot has two independent halves, and only one of them lives in a file anybody reads.
`repos/{owner}/{repo}/vulnerability-alerts` decides whether an advisory is REPORTED; a separate
`repos/{owner}/{repo}/automated-security-fixes` decides whether one is ever FIXED by a pull request.
Until 2026-09-02 the first was on and the second was `{"enabled":false}`, so a push printing
`GitHub found 1 vulnerability on the default branch` was announcing an advisory with no actor at all.
Both are read with one call each:

```sh
gh api repos/emse-students/canari/vulnerability-alerts    # 204 = on, 404 = off
gh api repos/emse-students/canari/automated-security-fixes
```

**And the two halves interact in the direction nobody expects.** A security pull request ignores the
`update-types` restrictions in `dependabot.yml` - but only while the feature that opens it is
enabled. With it disabled, a conservative version-update rule silently BECOMES the security policy:
`cargo`'s `production-dependencies` group is capped at `update-types: ["patch"]`, so the minor bump
that carried GHSA-7gcf-g7xr-8hxj (`serde_with` 3.19.0 -> 3.21.0, in `frontend/src-tauri/Cargo.lock`)
was unreachable by every route at once. Check both switches, per ecosystem, and do not hand-patch the
lock instead - `cargo update -p serde_with --precise 3.21.0` also added `bs58` and dropped three
`windows-*` crates, a resolver-wide change on the one target this repository can only verify by
compiling. The rule is in [durable-rules](durable-rules.md).

**A group is a VERSION-update group unless it says `applies-to: security-updates`** (measured
2026-10-30, #2750-#2762). The `nestjs` group never reached the multer advisory: Dependabot opened one
pull request per `@nestjs/*` package per service, twelve in all, each editing adjacent lines of the
same `package.json` and `bun.lock`. Each merge turned its siblings `DIRTY`, and Dependabot's own
rebase had not caught up a day later. The backend block now has a `nestjs-security` group, so the
advisory arrives as one pull request per service. A `DIRTY` Dependabot pull request is rebased by
asking Dependabot for ONE (`@dependabot rebase` on that pull request), never by a sweep.

### The release deploys MiConnect's version, and the host is asked what it runs (2026-11-13)

**The owner's question was the specification**: *"Pourquoi on a du authentik dans notre repo si ce
n'est pour ça ?"*. Nothing deployed the identity provider's image: production's tag lived in the
stack's own `.env` on the host, the image scan read this repository's `compose.yml`, and they drifted
(production on authentik `2026.8.0`, the repository on `2026.8.5`).

| Release | What it does to MiConnect | Where |
| --- | --- | --- |
| pre-release | puts the TEST stack (`miconnect-test`) on the pinned version FIRST, before the dev estate, then dry-runs the blueprints against production | `serve-dev.yml` |
| stable | puts PRODUCTION (`miconnect`) on the pinned version FIRST, before the estate (a failed upgrade stops the release whole, never half-shipped), then after the estate applies the blueprints and checks both | `serve-prod.yml`, before `prod-released` moves |

**Both refuse early, by name**: each job's first step after its checkout is `deploy-stack.sh preflight`
(and, on a pre-release, `rehearsal`: the test stack must start from production's version), read-only,
so what would stop the MiConnect step stops the job before anything is rendered, with the exact hand
command. **A stable is refused earlier still, before the bump and both store uploads (gate 8,
2026-11-19)**: `serve-prod.yml` runs after `android` and `ios`, so a refusal there would leave the
version in the stores and production behind them. The verdict is already known by then - the
`miconnect-preflight` job of `scheduled.yml` runs the same read-only preflight against production
every morning, as a check run of its own named `MiConnect production preflight` - so
`release-preflight.sh` reads that check run on the stable's commit AND `main`'s last 50 commits
together, and refuses unless the newest one that reached a verdict SUCCEEDED and judged the very
authentik pin the stable ships (a pin, not a date and not an ancestry, decides whether it still
applies). Every other run of `scheduled.yml` posts the job `skipped`, newer than the morning's, so
skipped runs, runs cancelled before a runner took them, and check runs of any app but GitHub Actions
are passed over; the winner is resolved through the Actions API as a job of `scheduled.yml` itself,
every page of the listing is read (`--paginate`, refused as incomplete when the pages hold fewer
runs than its `total_count`), and a failed API call is refused as undecidable, naming the call,
never read as "no run". Each refusal names the run, and
the remedy is `gh workflow run scheduled.yml --ref <alpha tag> -f job=miconnect-preflight`, then
`gh run rerun` of the release. The job is its own so its conclusion is the preflight's alone, never
mixed with the image report that `drift` may be red on. The serve-prod step stays: it is the same
question asked at the moment of the change, and the only one that sees a host altered since the
morning. **A MiConnect that is degraded BLOCKS CANARI'S STABLES**: the step runs first and the job
fails on any failed check, rolled back or not, so no Canari stable ships while production MiConnect
cannot take the pin and pass its checks - and a pre-release whose test stack fails keeps `dev-deployed`
where it was, which gate 4 then reads as "no stable". The test stack had to be recreated by hand on
the version it runs before the first pre-release after the merge, and was, on 2026-11-20
([the order](infrastructure/authentik-release-deploy.md#rules-in-force)).

ONE script, `infrastructure/authentik/deploy-stack.sh`, restarts only when the image a container
RUNS differs from the pin (durable state, never a clock), dumps the database first, checks Docker's
health verdict, `/-/health/ready/` and the OIDC discovery after, and on a failure puts the old tag
back - restoring the dump only when the database provably moved (Django's migrations or authentik's
own system migrations) - and FAILS the job (exit 2, with the
hand procedure, when the rollback itself fails or cannot decide). No new secret and no new route: the
runner already lives on the host, as for `Apply MiConnect's blueprints`; what it needs is read and
write access to each stack's `.env` (granted 2026-11-13), and it refuses by name without it. The mechanism,
each decision and its test: [authentik](infrastructure/authentik-release-deploy.md).

**And a daily job asks the host what it runs**: `scheduled.yml`, job `drift`, four read-only reports.
The third-party images every RELEASED compose file pins (production and MiConnect from
`prod-released`, dev and the test MiConnect from `dev-deployed` - never `main`) against what each
container runs, by `docker inspect`; and the released blueprints' dry run against production, red on
any change - a hand edit in the admin UI that the next stable would overwrite, which is what `1.6.11`
did to a provider on 2026-11-13 with nothing to say so beforehand; and whether the runner can still
write each MiConnect `.env`; and what the next pre-release would refuse on the test stack (`deploy-stack.sh rehearsal`, then `preflight`, against `main`'s pin, the exact hand command named) - production's preflight is the separate `miconnect-preflight` job that gate 8 reads. Neither preflight checks the root disk ceiling (85%), which only the deploy itself measures, just before its dump. And one write, of the runner's own files: the release's MiConnect
rollback copies are expired to the owner's bound, 3 copies and 30 days at most (2026-11-19). The job
runs in the `production` environment, as the deploy it mirrors, with `deployment: false` (it deploys nothing and reads no secret). A drift with a known cause is a WARNING until the date written beside it
in `infrastructure/deploy/image-drift-known.txt`, and red after. No fifth visible workflow: it is
one more job on the 07:30 slot, and it cannot overlap a deploy because the one runner runs one job at
a time (it does NOT join `cd-deploy`, where a queued report could cancel a waiting deploy)
([authentik](infrastructure/authentik-release-deploy.md#the-daily-drift-report)).

### Native and identity-provider manifests (2026-10-23)

A dependency audit found three committed manifest trees nothing watched. What is declared now, and
what is deliberately not:

| Tree | Dependabot | What gates an update |
| --- | --- | --- |
| `frontend/src-tauri/gen/android` (Gradle: AGP in `buildSrc`, Firebase, AndroidX, the wrapper) | `gradle`, its own block | `compile-android-app` (a job of `ci.yml`, since 2026-10-30), which runs `:app:checkArm64DebugAarMetadata`, `:app:processArm64DebugMainManifest`, `:app:compileArm64DebugKotlin`, (since 2026-11-03) `:app:mergeArm64DebugResources` and (since 2026-12-27) `:app:lintUniversalDebug` (Android lint, an error fails it; its `checkOnly` set skips the Gradle-script checks whose analyzer crashes on `.gradle.kts`, [mobile](frontend/mobile.md#android-lint-runs-in-ci-2026-12-27)). It had no gate until then, so `ceiling_gate_for_ref` refused every update there and four bumps sat blocked; see below. |
| `frontend/src-tauri/android-tests` (the JVM test project) | `gradle`, its own block | `test-android`, which builds and runs it whenever it changes. With `gen/android` above, one of the two Gradle directories the ceiling lets through - an allowlist, so a new Gradle directory starts refused. |
| `frontend/src-tauri/gen/apple` | **not declared** | The Podfile declares no pod, CocoaPods is not a Dependabot ecosystem, and the `swift` ecosystem reads `Package.swift` while Firebase is pinned in `project.pbxproj` + `Package.resolved` of an Xcode project. `firebase-ios-sdk` moves by hand. |
| `infrastructure/authentik/compose.yml` | `docker-compose`, its own block | The ceiling's datastore arm, against **this file's** PostgreSQL major. |

**`compile-android-app`: how `:app` is configured on a pull request with no secret (2026-10-30).**
`:app` could not be configured in CI for two reasons, and each has a replacement that reads nothing
secret, so the job runs on a Dependabot pull request:

- `tauri.settings.gradle` and `app/tauri.build.gradle.kts` are written by the app crate's
  `build.rs` (`tauri_build::mobile::generate_gradle_files`) when `TAURI_ANDROID_PROJECT_PATH` is
  set, from the `DEP_*_ANDROID_LIBRARY_PATH` each plugin's build script exports. A
  `cargo check --target aarch64-linux-android` of the app crate is therefore the same generator
  `tauri android build` runs, not a copy of it. `android.yml` has no separate generation step to
  factor out - the files are a side effect of that command - so the whole sequence lives in
  `.github/scripts/android-app-compile.sh` instead.
- `google-services.json` is the `GOOGLE_SERVICES_JSON` secret, used by `android.yml` only. The job
  copies `gen/android/ci/google-services.compile-stub.json` (fake values, same package name) to
  the git-ignored path. It reaches no Firebase project.

The script fails unless each of the three tasks actually executed (a Gradle run matching no task
exits 0): metadata and manifest merge are where an AndroidX bump breaks, the Kotlin compile where a
removed API does. It refuses to run if `app/google-services.json` exists and is not the stub, so a
developer's real file is never overwritten, and it takes the NDK from the runner's
`ANDROID_NDK_HOME` with no fallback (`android.yml` pins none either). The job reads
`rust-toolchain.toml`, validates the Gradle wrapper jar, and holds `contents: read` only. It keeps
its own Rust cache: `test-rust` caches the repository-root `target`, which `frontend/src-tauri`
does not build into, with host-triple artefacts an `aarch64-linux-android` check cannot use.

**The 32-bit target is checked in the same job (2026-11-21).** Releases ship `armeabi-v7a` as well as
`arm64-v8a` (#3932), so the script runs a second `cargo check --locked --lib --target
armv7-linux-androideabi` right after the aarch64 one, with the NDK's `armv7a-linux-androideabi24-clang`
as CC and linker. It is a check, not a build: no link, no APK, and the Gradle tasks stay arm64. The
Setup Rust step installs both targets.

It is path-filtered (`android_app` in `changes`: `gen/android`, the app crate's sources, manifest,
lock, `build.rs`, `tauri.conf.json`, `mls-core`, the native plugins, the toolchain and the script;
the crate's `src/` is there because this is the only pull-request Rust compile for an Android
target) and is in `ci-passed`'s `needs`. **`ceiling.test.sh` evaluates that guard**: the job exists
and runs the script, its `if:` reads `run-android-app`, the filter fires for `gen/android` (run
against real paths, not grepped), and `ci-passed` needs it. A pull request that removes, disables
or narrows the gate therefore fails `test-ci-scripts`; the guard makes the removal visible, it does
not restore the gate. The ceiling allows only Dependabot's direct `gen/android/<branch>` shape, and
a Gradle directory added to `dependabot.yml` later is still refused. This is evidence about the
Kotlin and the dependency metadata, not a signed release build: a wrapper bump still wants a
release-shaped build before it ships.

*Measured 2026-10-30 on a workstation, Gradle 9.1.0 baseline then the four open bumps together
(`webkit` 1.18.0, `firebase-messaging-ktx` 24.1.2, `work-runtime-ktx` 2.12.0, wrapper 9.7.1):
`:app:compileArm64DebugKotlin` succeeds on both. A compile is still not a run: neither bump has
been read on a phone.*

**Why the identity provider's file needed a ceiling change before it could be watched.** Its
PostgreSQL ran 16 while production ran 18 (2026-10-23). Dependabot proposes the highest tag with the
same suffix, so its first pull request there is `16-alpine -> 18-alpine`; compared with
production's compose file - the only one the ceiling read - that is "the major production runs" and
it would have passed: the 2026-09-01 outage, moved onto the database every sign-in depends on. So
`ceiling_compose_from_ref` reads the directory off Dependabot's branch
(`dependabot/docker_compose/infrastructure/authentik/...`) and the datastore arm compares with that
file; `version-gap.yml`, which records rehearsals of PRODUCTION's data directory, lifts nothing
there. Image names are compared without `docker.io/library/`, which that file spells and production's
does not (`ceiling_image_name`). The `dependency-ceiling` job's sparse checkout carries the file, and
`ceiling.test.sh` derives the stateful images from it exactly as it does from production's.

**Each new directory has its OWN block** rather than joining a `directories:` list, because the
ceiling reads the directory off the branch name, and one block per directory is what guarantees the
branch carries it.

**The authentik server and worker images are watched since 2026-11-13**, and the decision this page
used to leave to the operator was taken by the owner: the RELEASE deploys that image now
([the release deploys MiConnect's version](#the-release-deploys-miconnects-version-and-the-host-is-asked-what-it-runs-2026-11-13)),
so the repository is the truth and the `.env` override is the release's to write. The reference is
literal (`image: ghcr.io/goauthentik/server:<version>`, Dependabot does not resolve an interpolated
one), the docker-compose block of `infrastructure/authentik` carries a group `authentik` that keeps
the server and worker lines in one pull request, and `test-miconnect-blueprints` gates it by booting
the file.

### The blueprint jobs never reach the school's CAS (2026-12-19)

**What failed.** `MiConnect blueprints (upgraded)` went red on main (run 50446468397, attempt 1)
because applying `30-sources.yaml` makes authentik validate the CAS source by fetching its
`oidc_well_known_url` live; the school's server timed out from the runner (`ConnectTimeoutError`) and
a rerun passed. A gate that waits on a third party is neither deterministic nor reproducible, and a
retry or a longer timeout would only hide the dependency.

**The mechanism.** `infrastructure/authentik/test-blueprints.sh` (both legs, and the previous-ref
build of the upgraded one) adds a `cas-stub` service to the throwaway project: the nginx image the
`gate` already pins, serving fixed copies of the discovery document and the JWKS
(`infrastructure/authentik/cas-stub/`) under a certificate generated for the run, with the network
alias `cas.emse.fr`. The worker, where blueprints are applied, trusts that certificate only
(`REQUESTS_CA_BUNDLE`). The blueprint file is byte-identical to production's, the production apply
(`apply-blueprints.sh` on the host) is untouched, and the fixture carries exactly the URLs the
blueprint names, so the second apply still changes nothing. After the first apply the script reads the
stub's access log and FAILS unless it served the discovery: a lost alias would otherwise fall back to
the real CAS and stay green until that server is down.

**Other remote fetches at validation time:** none. The only other external URL a blueprint validates
is the Alumni SAML source, whose certificate is pasted into the file (no metadata URL is fetched);
every other `https://` value is stored text. When a blueprint gains a source with a discovery or
metadata URL, add its documents to the stub in the same change.

**One thing this does not cover, owed a decision rather than code:**

- **`gen/android` may not resolve at all.** Its `settings.gradle` applies the git-ignored
  `tauri.settings.gradle`; if Dependabot's update job fails on it, the symptom is an absence of pull
  requests, exactly as for the two cargo directories below. Read the first Monday's update job.

### And a manifest can make a whole directory invisible to Dependabot

Enabling the switch above did not ship the fix, because a THIRD refusal was waiting under it, and
this is the one worth carrying. Dependabot tried within the minute and its update job failed on
`cargo`'s own parse:

```
error: failed to get `tauri-plugin-customtabs` as a dependency of package `canari v0.14.15`
Caused by: package specifies that it links to `tauri-plugin-customtabs`
           but does not have a custom build script
```

`build.rs` is committed and present in the working tree. **Dependabot materialises a temp checkout
of manifests and lockfiles only**, so a `links` key with no build script beside it is a manifest
cargo refuses to read - and the key arrived with the plugin on 2026-08-08 (`7cf394f3`). Every cargo
update in `frontend/src-tauri` has been impossible since, security ones included, and nothing said
so: the graph simply stopped producing pull requests. **The population is the proof, not the log** -
that directory has produced exactly ONE Dependabot pull request ever, #195 on 2026-07-24, while
`/frontend/mls-core`, in the same ecosystem entry of `dependabot.yml`, produced three on 2026-08-31.
**THE WAY OUT TAKEN, AND THE TWO THAT ARE REFUTED (user, 2026-09-10 - both mechanisms shipped, so
this is closed and the two refutations are here to stop it being re-opened).**

**Removing `links` from the plugin manifest is WRONG, not merely risky, and the proof is a generated
file rather than an argument about cargo.** `links` is what makes cargo export a build script's
`cargo:KEY=VALUE` metadata to dependents as `DEP_<LINKS>_KEY`, and this build script emits exactly
the two keys `tauri-build` needs - `android_path` and `ios_path`. Without `links` cargo does not
propagate them at all, so `tauri-build` never learns where the plugin's Kotlin lives.
`frontend/src-tauri/gen/android/tauri.settings.gradle` is that propagation's OUTPUT and says so in
its first line (_"THIS IS AN AUTOGENERATED FILE"_):

```
include ':tauri-plugin-customtabs'
project(':tauri-plugin-customtabs').projectDir = new File(".../plugins/tauri-plugin-customtabs/android")
```

Every one of the nine plugins listed there declares `links`, the two LOCAL ones included - and the
`tauri-plugin-keystore` patch is the second. Drop the key and that `include` disappears, the Kotlin
never compiles into the app, and `open_custom_tab` fails at runtime on a phone **while everything
still builds green** - the exact class three iOS defects already came from. So the option is closed
for the whole local-plugin family, not for one crate. **Undeclaring the two directories** is the
other refusal: honest bookkeeping, no risk, and it makes the artefact that ships to phones
permanently unmanaged, which is what _"un projet qui peut vivre tout seul"_ is against.

**So both stay declared and are updated deliberately, behind two named mechanisms**, because
"somebody remembers" is not one. `dependabot-cargo-reach.test.sh` (in `make test-ci-scripts`) derives
the blocked directories from `dependabot.yml` by following every `path = ` dependency and collecting
the manifests declaring `links`, then compares that set against a pinned one - so a NEW blocked
directory fails on the day it is committed. `cargo-blocked-update-report.sh` runs `cargo update
--dry-run` in them on the Monday cron and OPENS AN ISSUE when the tree is behind; its header carries
why the report is an issue and not a red run, and the four ways an empty answer can lie.

### A vendored fork is watched for upstream releases (2026-10-21)

Neither mechanism above reaches a crate replaced through `[patch.crates-io]` by a copy under
`frontend/src-tauri/patches/`: its `=X.Y.Z` pin is one `cargo update` cannot move, and whether
`cargo audit` matches advisories against a PATH package was never verified. Job `vendored-upstream`
of `scheduled.yml` (the Monday `0 4 * * 1` slot it shares with `cargo-unreachable`; by hand: dispatch
job `vendored-upstream`) runs `.github/scripts/vendored-upstream-report.sh`, which compares, for each
crate on its ALLOWLIST (`tauri-plugin-websocket`, `wry`, and since 2026-11-11
`tauri-plugin-system-components` and `tauri-plugin-keystore`, and since 2026-11-18 `tauri-plugin-dialog` - every `[patch.crates-io]` entry), the
fork's `[package]` version with crates.io:

- **a fork of a STABLE release is compared with `max_stable_version` only.** Upstream's pre-releases
  are ignored: `tauri-plugin-websocket` has a `3.0.0-alpha` line, and a fork of a stable owes it
  nothing;
- **a fork of a PRE-release is compared with `max_version`, upstream's newest release of ANY kind**,
  in semver precedence (`alpha.2` is past `alpha.1`, `rc.10` past `rc.2`, `2.1.0` past every
  `2.1.0-*`). `tauri-plugin-keystore` is forked from `2.1.0-alpha.2` (rebased 2026-12-07: upstream's alpha.2 rewrote only the single-secret `store`/`retrieve`/`remove` API Canari deleted, so the rebase took its manifest, Gradle and docs.rs changes and kept Canari's `*_key_bytes` sources; its async `run_mobile_plugin_async` hand-off and `cfg(mobile)`-only crate were NOT taken, the fork keeping a desktop keyring path) and the crate has never had a
  stable release, so a stable-only rule would read null and watch nothing. **Lead decision,
  2026-11-11, reversible**: the next alpha is exactly what such a fork owes a look at. Pinned by the
  "a fork of a PRE-release" cases of `vendored-upstream-report.test.sh`.

| Exit | Means | Title |
| --- | --- | --- |
| 0 | every watched fork is upstream's latest release of the kind it is compared with | - |
| 1 | upstream released past the fork (the message names the rebase: the release, the `CANARI PATCH` hunk count, the pin to move), or the forked release was yanked | `Upstream <crate> released past the vendored fork`, `Upstream withdrew the release <crate> was forked from` |
| 1 | the reporter is broken: an allowlist entry the manifest no longer patches, a pin that does not name the fork's version (the patch would silently not apply), a 404, any unexpected status, a response with no usable version | `Stale vendored-fork allowlist entry`, `Vendored fork and its pin disagree`, `Vendored-fork watch is broken` |
| 75 | crates.io did not answer after curl's own bounded retries (transport, 408, 429, 5xx); a finding in the same run wins | `crates.io unreachable - not a finding` |

**Exits 1 and 75 look the same in `gh run list`** (both are an ordinary failed run): the
annotation TITLE in the run summary is what tells a finding from an unreachable registry, without
opening the log. The response body is written with `-o` to a file, never captured from stdout: with
`--retry`, curl prints a failed attempt's body to stdout ahead of the successful one, so a 503 then
a 200 read from stdout would be a false "broken reporter".

**A red run is the report, like `alerts` and unlike `cargo-unreachable`**: a fork behind upstream is
a rebase owed, not the normal state of a tree. `tests/vendored-upstream-report.test.sh` (in `make
test-ci-scripts`) runs it against a fake `curl` and fixture trees - the control case is a newer
release that must fail - and once against the REAL tree, so a pin that drifts from its fork fails on
the pull request that drifts it.

### What it refuses, and why it is not a semver rule

**A ceiling on an automatic merge is a statement about your tests, never about the version number.**
The first ceiling written here refused every major and every `0.x` minor, and the measurement that
condemned it is that 33 pull requests were open and it refused 28 - a queue nobody drains is worse
than the merge it prevented (user, 2026-08-31: _"Je prefere blinder de test et faire les choses
automatiquement qu'avoir une review humaine qui n'arrive jamais"_).

`base64` 0.22 -> 0.23 and `axum` 0.7 -> 0.8 break by **not compiling**, which is exactly what the
suite sees. What a suite cannot see has no relation to semver: a dependency that **writes a format
something else must still read** changes behaviour while compiling perfectly. So the ceiling is a
list of dependencies whose failure mode is unobservable here, and **every entry names the test that
retires it**:

| Family                                                    | Why the suite is blind to it                                                                                                                            | The test that retires it                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `aes-gcm`                                                 | it opens a channel push sealed by ANOTHER member's device, so both directions are cross-version, and `src-tauri` freezes neither                        | a channel-push fixture                                                                                                     |
| `postgres`, `redis`, `garage` - **a major crossing only** | a datastore major is refused by the data ALREADY ON DISK, and every gate here creates its cluster from an EMPTY volume - the one case that always works | starting the new major against a data directory written by the old one, and proving the documented upgrade path carries it |

**Six families have already LEFT this table, which is what a refusal is for** - it names a missing
gate, and it goes the day the gate arrives. `@nestjs/*` left because `boot-nest-apps` constructs the
real `AppModule` on all four services, which alone moved the ceiling from 5 merge / 28 refuse to 26
merge / 6 refuse. `chacha20poly1305`, `argon2` and `ciborium` left because `cross_version_state.rs`
opens artefacts they sealed in v0.14.14, and for an AT-REST envelope - read only by the device that
wrote it - that backward direction is the whole question. Bare `typeorm` left because
`app-module.boot-spec.ts` now issues a real query through every entity the app registered.

**`webrtc*`, `str0m`, `sdp`, `ice`, `turn` and `stun` left on 2026-10-09**, retired by the test the row
named, taken in-process rather than by hand: `apps/call-service/tests/relay_path.rs` starts the
library's own TURN server on loopback, builds two peers the way the SFU builds them (default codecs and
interceptors, mDNS off, `RTCIceTransportPolicy::Relay`), and asserts that every candidate is `typ relay`,
ICE reaches `Connected`, a data-channel message crosses (DTLS and SCTP) and an opus RTP packet arrives
(SRTP). It runs in the `Call Service (SFU)` job of the Rust matrix whenever `apps/call-service/` changes,
which is every Dependabot cargo bump of it, in about 2 s once compiled. **What it does not cover:** the
SFU's forwarding logic (`main.rs` is a binary, so the test links the library directly), a browser peer,
renegotiation, and any TURN provider but the library's own. **Those three are covered since
2026-11-01 by `test-call-service-e2e`** (D3): the real binary, two Chromes, coturn, encrypted audio
both ways ([call-service](services/call-service.md#the-end-to-end-call-in-ci)); video through the SFU
stays owed ([calls](frontend/modules/calls-reference.md#the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27)). The `webrtc` 0.20 major is not refused by name any more: it does
not compile against this SFU, which the suite sees on its own, and the port meets this test.

**`openmls*`, `tls_codec*`, `hpke-rs*` and `libcrux*` left on 2026-09-15, and that one could not be
closed by a fixture at all.** For an at-rest envelope the reader is the writer, so bytes frozen once
answer the whole question; for a WIRE format the reader is another device on another version, and the
direction that had no evidence was the forward one - a frame minted TODAY arriving at a client still
running the old release. `aes-gcm` closed its equivalent on determinism, re-sealing a frozen plaintext
under a frozen key and nonce so that equal bytes settle both directions at once; an MLS frame carries a
random reuse guard, so there is nothing to reproduce and nothing to compare. The gate therefore RUNS THE
OLD CODE: [`mls-forward-compat.sh`](../../.github/scripts/mls-forward-compat.sh) checks `FIXTURE_VERSION`
out into a throwaway worktree, builds `frontend/mls-cross-version` - one driver depending on nothing but
`mls-core` through a relative path - against BOTH libraries, and has the two binaries hold one
conversation through files: the old side opens the group and admits today by Welcome, today mints a
frame the old side must read, and the old side mints one today must read.

**A fourth leg carries a STATE across (2026-11-25).** For a state blob the reader is normally the writer,
but not on a rollback: the rule for a broken production is a rollback to the last good release, which
then opens states this commit wrote, holding fields it may predate. They are all `#[serde(default)]`
(`app_ledgers` of KILL-2, `admission`, `member_sightings`, `graine_runs`), and "an older build ignores
them on read and drops them on its next write" was a reading of serde, not a measurement. So the gate
builds a THIRD binary, at the newest stable tag (`newest_stable`, read from the checkout's tags), and
holds a second conversation with it: today's state is seeded with the app's three ledgers and an
`open` admission policy (driver commands built only with `--features today`, so the one source still
compiles against older tags), the rollback build opens it, reads a frame and writes it back, and today
reopens it. What must come back is decided from a fact, the rollback tag's own `PersistedState`: a
field it declares comes back exactly as seeded, a field it predates comes back empty (dropped, not
corrupted - for the ledgers, the case `stateLedgerMigration.ts` reads as "migrate",
[mls-desync-prevention](protocols/mls-desync-prevention.md#the-ledgers-that-describe-the-state-travel-inside-it-kill-2-2026-10-26));
the epoch is unchanged and the ratchet still speaks both ways. A failure names its half: the old load
or the old save (the driver's own message), or the new reload.

**Measured the day it was built:** against `v1.8.1` (the newest stable) the ledgers and the policy were
carried unchanged; against `v1.6.12`, the newest stable predating `app_ledgers`, the ledgers came back
`{}` and the group, its epoch and its ratchet whole - the drop the KILL-2 design assumed, now observed.
`FIXTURE_VERSION` (`v0.14.14`) is not the state leg's old side, and cannot be: it refuses today's state
outright (`load_or_create` -> `OpenMls(SerializationError)`, the openmls storage moved since), a
rollback cut crossed long ago, like the one-way byte-string step of WP-ANR-1 (`byte_compat.rs`).

Its own job in `ci.yml` runs it, and `ci-passed` needs that job, so a break blocks the merge. **The
filter that starts it is the load-bearing part**: a Dependabot bump of this family touches no source
file at all, only `frontend/mls-wasm/Cargo.lock` and `frontend/src-tauri/Cargo.lock`, so a path filter
naming `mls-core/**` would have skipped every pull request it was written to judge and every run would
have been green for the reason that nothing was asked. `.github/scripts/tests/mls-forward-compat.test.sh`
feeds that filter the file list a real bump produces and requires it to fire. What the gate does NOT
cover: one group, one epoch, one application frame each way - a change breaking only a removal, an
external join or a PSK would pass it.

The live list is `Dependency ceiling` in `ci.yml`, which reads `.github/scripts/lib/ceiling.sh`: the table above is the whole of it.

A refusal is **never** routed to a human queue. It is posted as a comment on the pull request naming
the missing test, once, behind the marker `<!-- canari-auto-merge-ceiling -->`.

#### The table is DERIVED, because its failure mode is an absence (2026-09-01)

**The last two rows of that table cost a production outage, and the entry that would have prevented
it was not wrong - it was missing.** `postgres 15-alpine -> 18-alpine` merged at 10:33 on a fully
green suite, the dispatched deploy recreated the container, PostgreSQL 18 exited on startup against
the existing `postgres_data`, and eight services lost `auth_db` - the only database - for 33 minutes.
The CD run went red one step later, on `Run database migrations`, after thirty `pg_isready` attempts.
**The frontend kept answering 200 throughout**, which is why nothing looked wrong from outside.

Three things had to be true at once, and each is worth keeping:

- **A datastore major is the one failure mode this repository structurally cannot see.** `make
  run-ci`, `boot-nest-apps` and every compose stack initialise an EMPTY volume. Green means "18 can
  create a fresh cluster" and carries no information about the cluster production has.
- **Two comments asserted the ceiling "refuses any major".** It never has. `update-type` is parsed
  and used for nothing but a log line, deliberately - see the top of this section - and a comment
  claiming a rule is not the rule.
- **The obvious correction would not have worked either.** Replaying the real trailer parses to
  `postgres||18-alpine`: `update-type` is **empty**, because `15-alpine -> 18-alpine` is not a semver
  comparison Dependabot can make. A "refuse every major" rule would have called it unclassified and
  merged it exactly as the name table did. For a Docker tag the NAME is the only discriminator there
  is.

So the repair is not the missing row. The table moved to `.github/scripts/lib/ceiling.sh`, and
`.github/scripts/tests/ceiling.test.sh` **reads `docker-compose.prod.yml`** and demands an arm for
every third-party image that mounts a named volume - the same reasoning
`app-module.boot-spec.ts` uses to walk every registered entity rather than a named few. The next
stateful service is covered by whoever declares it. The test asserts the other direction too, so the
table cannot quietly widen into the blanket refusal this section exists to argue against, and the
sweep runs it **before** it may merge anything (`infrastructure/docker-compose.prod.yml` is in the
job's `sparse-checkout` for exactly that reason - the two move together).

**And the arm is no wider than the hazard, which took a second draft to get right.** Refusing the
whole NAME was the obvious reaction to the outage, and it is the opposite mistake: an on-disk format
is stable _within_ a major, so `redis 8.8-alpine -> 8.10-alpine` cannot meet the failure mode, and
two open pull requests (#306, #308) would have been frozen by it - turning "silently moving" into
"silently ageing", which is precisely what these digest pins were given a Dependabot ecosystem to
prevent. So the discriminator is the major **production runs**, read out of the compose file rather
than assumed, and three properties follow:

- **It fails closed.** An absent or unparseable `dependency-version`, or an image the compose file
  does not name, is refused. A false refusal costs one comment; the false pass cost 33 minutes.
- **A stateless image is allowed even across a major.** `adminer` mounts no volume, so there is no
  old data for a new version to refuse - and that line is what keeps the arm about STATE rather than
  about being a container.
- **Replayed against the live queue** the day it was written: #309 (`postgres 18-alpine`) refused,
  #306 and #308 (`redis 8.10-alpine`) allowed, #307 (`adminer`, digest only) allowed.

One operational consequence, learned twice on the day: **a fix applied to the box is erased by the
next deploy.** `serve-prod.yml` hard-resets the box to the released commit, so pinning the image back over SSH
restores service in seconds and survives exactly until the next dispatch - which is what happened at
13:29, when a deploy from an origin still carrying 18 took production down a second time. The manual
repair buys time to write the real one; it is never the repair.

Postgres CROSSED to 18 on 2026-09-18, in a window the user fixed, by the procedure in
[databases](infrastructure/databases.md#crossing-a-major-version---the-rehearsed-procedure) - a
logical migration onto a NEW volume, the 15 one kept intact. **The refusal was not retired by it and
must not be read as retired**: nothing in that crossing opened a data directory written by 15, so it
demonstrates nothing about `pg_upgrade`, and `lib/ceiling.sh` still declines the next postgres major
by name. What carried the crossing was a procedure and a window, never a green suite.

#### A refusal is retired by a DECLARED gap in dev, and exactly one kind of evidence counts

The datastore arm names the test that would lift it, and the dev environment is where that test can
be run: dev is deliberately allowed to run a stateful image one major ahead of production, on a copy
of production's data. `infrastructure/dev/version-gap.yml` is where the result is declared, one row
per stateful image, and `lib/ceiling.sh` consults it - a row whose gap is declared **and proven**
releases exactly the major it was proven for, and nothing else.

**The reason it is a declaration and not a comparison** is that the obvious gate - assert dev and
prod pin the same major - would fire on the very difference the environment exists to carry, and
would be deleted the first time it did. So the difference is stated, and what is asserted is that the
statement matches both compose files. `tests/dev-gap.test.sh` derives the row set from the images
production mounts a named volume for, so a stateful service added later is covered by whoever
declares it rather than by whoever remembers this file.

**AND THE PART THAT MATTERS MOST WAS FOUND WHILE BUILDING IT: A GREEN DEV DEPLOY IS NOT THE EVIDENCE
THE CEILING ASKS FOR.** The plan for the dev environment said that PostgreSQL 18 starting in dev on a
copy of production's data and serving `/api/version` would be the test that retires the `postgres`
refusal. It would not have been, and believing it would have re-armed the 2026-09-01 outage behind a
gate that reads as proof. Dev's data was a **logical** copy - `pg_dump` replayed into a cluster the
new major initialised itself, from empty - and since 2026-10-16 it is a schema plus a fictional seed
loaded the same way. Neither ever touches a data
directory written by the old major, and cannot fail the way production failed. It would have gone
green on 18 while saying nothing about `pg_upgrade` or the 18+ move of the mount point from
`/var/lib/postgresql/data` to `/var/lib/postgresql`. The next `postgres` major would then have
auto-merged on that green.

So each row states WHICH question its gap answers, and only one of the four answers lifts anything:

| `evidence`         | What it demonstrates                                                                                                                                                                                                                                                                                                                                | Lifts                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `none`             | There is no gap; dev runs production's major.                                                                                                                                                                                                                                                                                                       | nothing                      |
| `fresh_cluster`    | The new major serves a cluster it created from empty. This is what every gate here already proves, and it is the one case that always works.                                                                                                                                                                                                        | nothing                      |
| `logical_restore`  | The new major serves this application's schema and data loaded into it - a dump and restore, or since 2026-10-16 dev's schema-only restore plus the fictional seed. Worth having - it catches a schema or query the new major rejects - but the cluster is still one the new major built. **This is what the dev environment produces on its own.** | nothing                      |
| `in_place_upgrade` | The new major serves production's OWN data directory, carried across by the documented upgrade path, with the mount layout the new image expects.                                                                                                                                                                                                   | the refusal named in `lifts` |

It fails closed on every other input, proved against fixtures: the wrong evidence value, an
`in_place_upgrade` with an empty `proof`, a missing gap file, a different major, and a sibling image
in the same arm are all still refused.

### What the sweep taught, kept because the lessons outlive it

Three findings from the year the sweep ran, none of which depend on it existing:

- **A convergent trigger names an EVENT; a workflow is only ever its current proxy, and nothing
  announces the day one stops being the other.** The sweep hung off "CD completed" because CD ran on
  every push to `main`. When deployment moved to the version bump, that same trigger silently became
  "once per release" - weeks apart - and nothing said so.
- **Scheduled delivery on a public repository is best-effort, and GitHub DROPS the slots an hourly
  cron misses rather than queueing them.** `code-analysis.yml` asks for `0 2 * * *` and ran at 03:01,
  03:09, 08:05, 08:24, 08:47, 12:37 and 14:10 UTC on seven consecutive days. A clock is a floor under
  the worst case, never the thing a verdict waits on.
- **Counting deliveries is the wrong question; read one log.** Two of the four repositories had a
  sweep that was delivered, ran, went GREEN and had never executed anything - the script landed
  without its executable bit, `Permission denied` on every pull request, `merged 0`, six consecutive
  green passes in Sky. The step swallowed a non-zero status by design so one unmergeable branch could
  not stop the sweep, and it swallowed "the script could not run" with it. No count would ever have
  found that.

**And one about check runs, which is why `push: main` matters.** A check-run's conclusion is evidence
about the workflow that PRODUCED it, not the ones `main` carries today. PR #272 was `CLEAN` with
every check green and no `Boot the real AppModule` run at all, because that job was written after its
CI last ran: **an absent check and an inapplicable one look identical**, so "nothing failed" is not a
merge condition. The sweep tried to answer this per pull request and got the predicate wrong twice -
too wide, then measured unsound when narrowed. It is answered on `main` now, after the fact and
before any release.

### One changelog, three destinations, and the one that had never received it

`store/whats-new.txt` is the one text a stable release owes a human (user, 2026-09-03: the changelog
can be the same on every platform, and in the GitHub console at the version bump). Until that day it
reached exactly ONE of the three:

| Destination    | Before                                                                             | Now                                                            |
| -------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| App Store      | `whatsNew` on every version localization, then the version is submitted for review | unchanged                                                      |
| Google Play    | **nothing at all**                                                                 | `whatsnew-fr-FR` and `whatsnew-en-US`, via `whatsNewDirectory` |
| GitHub release | whatever a human typed, or nothing                                                 | the same notes, in a marker-delimited block                    |

**PLAY'S SILENCE IS THE FINDING, AND IT IS THE ASYMMETRY THAT HID IT.** A _wrong_ what's-new is
refused by the API; a _missing_ one is not - the field simply keeps whatever it held. So every
release told iOS users what had changed and left Android users with the previous text, and no gate,
log line or review would ever have said so. It was found by asking what read `store/whats-new.txt`:
`submit.mjs`, and nothing else.

**ONE IMPLEMENTATION OF THE NOTES RULE, THREE CALLERS.** `submit.mjs --check-notes` is the fifth
preflight gate; `--print-notes` is what the Play arm and the notes job read the text through. The
alternative was `tail -n +2` in two workflows, which is three opinions about the version marker, the
trim and the length ceiling - drifting the day the format changes. `release-chain.test.sh` asserts
that nothing else reads the file in code, and the predicate drops COMMENT lines, because the first
draft accused three files that merely name it while explaining where the notes come from.

**THE GITHUB RELEASE JOB RUNS BESIDE THE THREE ARMS AND NOTHING DEPENDS ON IT**, which is not
tidiness: on `v0.16.0` a refused release update `skipped` TestFlight and the App Store submission
behind it, so production and Play shipped and Apple got nothing. A release body is a convenience;
the stores are the deliverable. A refusal here fails the run loudly and can skip none of them - and
it would be a second instance of that unexplained 403 on a different endpoint, which is evidence
the open P1 does not have yet.

Its composition is `.github/scripts/release-notes-body.sh`, a pure function of two files, kept out
of the YAML for the usual reason: its interesting inputs are ones a live release never produces - a
body carrying a STALE block, a body with the markers and nothing between them, a body of pure
whitespace. **Idempotence is the property that is silent when wrong**: a composer that appends
rather than replaces grows the body by one copy of the notes per re-run, and a release is re-run
exactly when something else already went wrong, so the damage reads as the other failure's
consequence. Eleven assertions, and the mutation that makes the block-strip a no-op fails three.

**TWO THINGS WERE MEASURED RATHER THAN ASSUMED, and both were about to become constants:**

- **The Play listing's locales are `fr-FR` and `en-US`** - read through the Publishing API on
  2026-09-03, in an edit that was deleted and never committed. A `whatsnew-<LOCALE>` file for a
  locale the listing lacks is refused, and a missing one is silent, so guessing here fails in the
  invisible direction.
- **Play's release notes are capped at 500 characters, and the FIRST measurement of this said the
  opposite.** The API reference states no limit, and `PATCH` on a track accepted 400, 500, 501, 1000
  and 5000 characters - so "no Play ceiling is encoded" was written here, with a caveat that the
  edit had never been COMMITTED and commit-time validation was therefore unexercised. **That caveat
  is what turned out to matter.** `POST edits:validate` runs a commit's validation and changes
  nothing:

  ```
  532 (the first 0.16.1 notes)  ->  403  "notes in language fr-FR with length 532,
                                          which is too long (max: 500)"
  499                           ->  200  valid
  501                           ->  403  same message
  ```

  `PATCH` only stores the draft. So the Console's 500 IS the API's, enforced at validate/commit
  time, and **the gate now carries the TIGHTEST of the three destinations** -
  `min(Apple 4000, Play 500)` in `submit.mjs`, with a message naming which one binds. Without it the
  fifth gate passes in seconds and the Android arm dies at the store step after a twenty-minute
  build, which is learning by failing what a fact could have told us. `0.16.1`'s notes were 532
  characters when this was found.

### Never write to somebody else's pull request, and the day that cost seven of them

Kept because the mechanism is gone and the lesson is not. The sweep rebuilt stale branches with
`PUT /repos/{owner}/{repo}/pulls/{n}/update-branch` - the obvious API - which pushes a merge commit
authored by `github-actions[bot]`. On 2026-08-31 that cost three things at once, across seven pull
requests:

1. **The re-triggered `pull_request` run is created as `action_required`**, parked until a human
   clicks Approve. A push authored by Dependabot is not. Twenty runs were sitting there.
2. **Dependabot then refuses the branch permanently**: _"Looks like this PR has been edited by
   someone other than Dependabot. That means Dependabot can't rebase it - sorry!"_
3. The branch was no longer _stale_ either - `update-branch` had made its base current `main` - so it
   passed straight through to a merge decision reading checks that would never complete.

**The step written to drain the queue was the one filling it.** Nothing in this repository writes to
a pull request's branch any more.

### Two traps in reading Dependabot's own commit trailers

- **Dependabot YAML-quotes a dependency name starting with `@`**, so the commit trailer reads
  `"@nestjs/common"` with the quotes. A `case` on `@nestjs/*` matches nothing - which is how a first
  draft merged the exact major it was written to refuse. `dependency-ceiling.sh` strips the quotes.
- **A "update the requirement to permit the latest version" pull request carries no `update-type`
  trailer at all** (PR #297, openmls 0.9.0), so any logic keyed on the update type reads an empty
  string. Treat unknown as major.

The `updated-dependencies` trailers are parsed **as blocks**, never as three independent `sed`
lists: a grouped pull request carries several, and an update Dependabot could not classify has no
`update-type`, so three lists pasted side by side would pair the wrong name with the wrong version.

### The two duplicate gates, and why they are two

`.github/scripts/lib/declared-duplicates.mjs` holds ONE list, read by two self-tests asking
opposite questions.

| Gate                             | Question                                   | Fails when                                                                |
| -------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------- |
| `declared-duplicates.test.mjs`   | do the copies we DECIDED on still agree?   | a group drifts - three of four agreeing is the failure it names           |
| `undeclared-duplicates.test.mjs` | is this duplicate one somebody decided on? | a function body is identical across two files and appears in neither list |

The second was written on 2026-09-16 because the first is blind to the dangerous half: a copy
nobody declared is a copy nobody will remember to update. It walks `frontend/src` and `apps` in ONE
pass - so a body shared between the client and a service is seen as one group - extracts function
bodies by brace balance, normalises away comments, blank lines and indentation, and hashes them.

Two disposals silence a group, both requiring a `why`: **`DECLARED_GROUPS`** (the copies must
agree, and the other gate then enforces that) or **`ACKNOWLEDGED_IDIOMS`** (their agreeing means
nothing, so the entry must argue a divergence would be harmless). There is deliberately no third.

**What it cannot see**, so a green run is not mistaken for a proof: two copies that have ALREADY
drifted by one character are invisible to it - which is the state the calendar defect was in. It
reads `.ts` and `.svelte` only, skips tests and generated trees, and ignores bodies under four
normalised lines. The threshold is four rather than five on purpose: the only idiom below five is
acknowledged by name, and a threshold chosen to clear the awkward case silences it without anybody
reading it, plus every future case that happens to be the same length.

### Every served route has a caller, or a declared reason (owner, 2026-12-23)

`route-callers.test.mjs` (run by `make test-ci-scripts`) enumerates every route the four NestJS and the
two Axum services serve, statically, and every caller in the app, the native shells, the services, the
tools and the edge; it fails on a route with neither a caller nor an entry in
`lib/route-callers-exceptions.mjs`, and on a stale or redundant entry. How both sides are read, what the
scan cannot see and the dated list of orphans to decide: [route-callers](route-callers.md).

### A value reaches a workflow script through `env:`, never written into its text (2026-11-12)

Every value a `run:` script uses - an input, an event field, a secret, a job output, a matrix
entry, a step output - is bound in that step's `env:` (or the job's, or the workflow's) and read as
a shell variable; no `${{ ... }}` expression stands inside a script, in a workflow or in a composite
action under `.github/actions/`. A comparison stays a GitHub expression and moves to `env:` whole
(`IS_DEPENDABOT: ${{ ... == 'dependabot[bot]' }}`), so the script only compares its result to
`'true'`. `.github/scripts/tests/workflow-expressions.test.sh`, run by `make test-ci-scripts`,
holds it: it first plants an expression in each `run:` shape it reads (a block, one line, a
continued plain scalar, an indentation indicator, a spaced dash) and fails unless it finds them
all, then scans every workflow and action and fails with `file:line: text` on each expression it
finds in a script. The file is kept byte-identical with the sibling repositories' copies.

### Verifying a change to the CI scripts

The decisions live in `.github/scripts/lib/` precisely so they can be exercised on inputs GitHub
will not produce on demand, and `make test-ci-scripts` runs every suite in seconds. Change a
decision, change its assertion, and prove the assertion by breaking the thing it guards - a test
that passes on a mutation is a test that asserts nothing.

**`shellcheck` runs at commit now, and the hooks refuse to run without it.** A change to these
scripts went red on 2026-09-01 for two findings a local run would have named in one second
(`SC1091` - `# shellcheck source-path=SCRIPTDIR` is **per-command, not per-file**, so a second
`source` needs its own copy - and `SC2016` on a `'${'` case pattern that meant the brace literally).
Since 2026-11-15 a staged `.sh` runs `make lint-ci-scripts`, the invocation CI uses, and a machine
without `shellcheck`, or with another version than `.shellcheck-version` (0.11 names an indirect call SC2329 where the pinned 0.10 says SC2317, which turned #3623 red in CI after a green push), is refused and told which release to install
([the tiers](#checks-at-commit-at-push-and-in-ci-only)).

### The npm advisory endpoint's silence is not a verdict, and telling them apart is one script

`bun audit` exits **1** for `POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk - 503`
exactly as it exits 1 for a real advisory. On 2026-09-03 that turned a five-minute npm outage into a
red `Check Dependencies Vulnerabilities`, a red `CI passed`, and a repository in which nothing could
merge - over a tree in which nothing was wrong. It bit on that day and not before because the
security pass had just become part of `CI passed`; the same 503 a week earlier produced a red tick
nobody was waiting on.

`.github/scripts/audit-dependencies.sh` is the only place that runs `bun audit`, and it answers with
three exit codes rather than two:

| Exit | What it means                                     | Who decides what it costs |
| ---- | ------------------------------------------------- | ------------------------- |
| `0`  | the registry answered and the tree is clean       | -                         |
| `1`  | the registry answered and named an advisory       | always a failure          |
| `2`  | the registry never answered, after three attempts | **the caller**            |

**A `2` is not a verdict about the tree**, so what it costs is passed in as
`registry_outage_is_failure`, an input on `code-analysis.yml`:

- **a pull request tolerates it.** A refusal whose only remedy is unavailable is a stop, not a gate,
  and nobody in this repository can restore npm.
- **the nightly `scheduled.yml` pass FAILS on it.** Nothing is queued behind that run, so the
  failure costs no merge and IS the report: this tree has now gone a day unaudited. Without that
  half, a tolerated outage quietly becomes a tree nobody has audited in a week, with only warnings
  in closed logs to show for it.

### And the audit is not the whole question, because GitHub knows things it does not

`bun audit` and `cargo audit` each read ONE advisory database and each need a manifest they can
parse. GitHub reads its own, needs neither, and raises alerts against the default branch that
nothing here used to look at. On 2026-09-04 that gap was measured rather than supposed:
GHSA-7gcf-g7xr-8hxj (serde_with, in `frontend/src-tauri/Cargo.lock`) was invisible to all three of
the mechanisms meant to catch it - Dependabot could not open the pull request, `cargo audit` exited
0 because the advisory is GHSA-only, and no gate read the alert list.

`.github/scripts/github-alerts-report.sh dependabot` is that third reader, in the nightly pass on
the same 02:00 cron. **The same script reads the CODE SCANNING list too** (`... code-scanning`,
2026-10-04), because the pull-request `CodeQL` check refuses only a NEW alert: a standing one failed
nothing, and alert 2521 stood four weeks until somebody listed the alerts by hand. Every open code
scanning alert now makes the nightly red; a false positive is closed by dismissing it on GitHub, the
one place that records why. **It is not on the pull-request path and must not go there**: the alert list is a
property of the DEFAULT BRANCH, so a pull request can neither be blamed for an open alert nor
sensibly blocked by one, and putting it there would wall every merge on a fact about `main`.

**It answers the four causes of an empty list separately**, which is the whole of its design: a 200
with no alerts is health; a 403 means the token may not read alerts and NOTHING looked; a 404 means
the feature is disabled or the slug is wrong; no response is a transport failure. The last three
fail by name. The same rule as the `2` above, in a different place: _a refusal is not a clean
report._

**The unknown case fails CLOSED, and that stopped being hypothetical within the hour.** Only a
narrow list of recognised transport failures is classified as silence; anything else is a finding.
**The wording differs by bun version** - the same npm 503, the same evening, in two repositories:

| bun   | the line                                                                         |
| ----- | -------------------------------------------------------------------------------- |
| 1.4.0 (Canari until 2026-12-03) | `error: POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk - 503` |
| 1.3.8 | `error: audit request failed (status 503)`                                       |

The portal met the second with a classifier that knew only the first, and it did exactly what it
should: reported a finding, went red, and was fixed. Both shapes are now asserted, so a repository's
bun version stops being able to decide the verdict. _A classifier that fails open on its own blind
spot stops auditing and reports success for ever._ `audit-dependencies.test.sh` asserts that direction explicitly, alongside
both sides of the distinction, the policy flip, and the fact that the `--ignore=` flags the one
suppressed advisory rests on still reach the tool.

**AND THE RATE IS MEASURED, because the rule says a fallback's name is not believed until it is -
AND THE FIRST MEASUREMENT WAS WRONG, in the way this repository's rules name explicitly.** It
counted `grep -c` over a log fetched per run and reported _six 503s in fifty requests, no exhausted
budget_. Two of those runs had returned **no log at all**, and a count over an empty string is
zero: an absence of data read as a verdict. The re-measurement checks every log's size and its step
marker first, and reports `UNREADABLE` rather than clean - the guard is the finding, not the
numbers.

Twelve readable `ci.yml` runs on 2026-09-04, five trees each, sixty tree-audits:

| run         | 503s | exhausted | which tree                                    |
| ----------- | ---- | --------- | --------------------------------------------- |
| 33857687014 | 2    | 0         | `chat-delivery-service`, `media-service`      |
| 33854391020 | 6    | 0         | `core-service`, `media-service`, `frontend`   |
| 33851910609 | 3    | 0         | `media-service`, `social-service`, `frontend` |
| 33850722894 | 4    | **2**     | `chat-delivery-service`, `media-service`      |
| 33849668875 | 4    | **2**     | `core-service`, `social-service`              |
| 33847721971 | 5    | **1**     | `media-service`, `social-service`             |
| 33836519287 | 0    | 0         | -                                             |
| 33835252690 | 1    | 0         | `core-service`                                |
| 33833975381 | 1    | 0         | `core-service`                                |
| 33832780239 | 0    | 0         | -                                             |
| 33831909478 | 0    | 0         | -                                             |
| 33831223145 | 0    | 0         | -                                             |

**Twenty-six 503s in sixty requests - 43% - and FIVE exhausted attempt budgets, which is five trees
that went unaudited and were tolerated.** Two further runs were unreadable and are excluded rather
than scored.

**THE RATE IS NOT STATIONARY, and that is the part a single number hides.** Read the table
bottom-up: the older six runs score 0, 0, 0, 0, 1, 1 and the newer six score 2, 6, 3, 4, 4, 5. The
endpoint degraded across one day. _A predicate that named the last incident is not the predicate
that names the next one_ applies to rates as much as to queries: any threshold set on the bottom
half of this table is already false at the top.

**WHAT THE DISTRIBUTION RULES OUT.** Not this pipeline's own request rate - the 503 lands on the
first, third and fourth tree indifferently, and a retry twenty seconds later often succeeds; a rate
limit would spare the first and punish the last. Not the size of the POST body - `frontend`, by a
wide margin the largest tree, is not over-represented. It is npm's advisory endpoint, and 43% is not
flakiness to tolerate: it is a dependency that fails two times in five.

**WHAT IT COST, IN BOTH CURRENCIES.** Each 503 is a full five-minute timeout, so twenty-six of them
is over two hours of runner time in one day - and `bun audit` takes about five minutes per tree even
when it SUCCEEDS, which is why one sequential job ran 14 to 39 minutes against two minutes for
CodeQL. **That is what made this the critical path of every pull request, and the audit became a
five-way matrix taken out of `CI passed`** (#369).

**IT GATES `CI passed` AGAIN SINCE 2026-09-29, ON AN ANSWER ONLY** (user). Out of the gate, it let
#1229 merge with a real advisory red on the job - GHSA-253c-mchw-3w2r in `markdown-it`, published an
hour before the run - fixed by #1230 after the fact. The classifier below already separates the two
things a gate must not confuse, so the job is back in `ci-passed`'s `needs` with
`registry_outage_is_failure: false`: exit 1 (an advisory, or anything unrecognised) blocks the
merge, exit 2 (npm never answered) passes as a warning. The cost accepted with it: a new advisory on
untouched code turns every pull request red until its fix merges, and an outage makes the job slow
without making it red. The block above `dependency-audit` in `ci.yml` is the only other copy.

### The audit blocks on what we ship (2026-11-17)

**Owner, 2026-11-17 ("Ce qu'on livre"):** a pull request and a stable are refused only by an advisory
in what we SHIP. An advisory in build or test tooling is reported by the nightly `scheduled.yml`
audit, where it is still a failure, and freezes no merge. #1229's hole stays closed for shipped code.

**What forced it.** `GHSA-fc5q-39xc-vjpf` (high, picomatch ReDoS through single-branch repeated
extglobs, every version `<= 4.0.7`, which covers the 2.x copies too) was reviewed on 2026-11-17 and
turned the audit red in all five trees. **No fixed release exists**: 4.0.7 is the latest, so no
upgrade or override can clear it, and `bun audit fix` does nothing. It arrives through vite, vitest,
knip, svelte-check and paraglide (frontend) and through `@nestjs/cli`, `@angular-devkit` and jest
(services). The ReDoS needs an attacker to choose the glob PATTERN.

**One table, three readers.** `.github/scripts/lib/audit-trees.sh` holds every tree's install flags,
level, closure and ignores. The pull-request audit reads it with `closure: production`
(`ci.yml` passes it to `code-analysis.yml`). The nightly reads it with `full`. Gate 7 of
`release-preflight.sh` reads it with `production`, stables only. `audit-trees.test.sh`
pins the flags and asserts that the table's trees are exactly the directories of
`git ls-files '*bun.lock'` (minus commented exclusions, none today) and the matrix's. That is how
`libs/handoff` (its `jose`, audited by nothing until then) joined, as a sixth tree audited like a
service.

**What "what we ship" means, per tree. It is measured, not assumed:**

| Tree | Production closure | Why |
| ---- | ------------------ | --- |
| the four services, `libs/handoff` | `bun audit --prod` | the image runs `bun dist/main.js`, which loads only what `dependencies` reaches. `--prod` (and `--production`, `-p`) is missing from `bun audit --help` in bun 1.4.0 but works: it reads the lockfile alone, and on 2026-11-17 it dropped picomatch from media-service while keeping its five minio advisories |
| frontend | **the full audit, never `--prod`** | `svelte`, `@sveltejs/kit`, `protobufjs`, `parse5` and `emoji-picker-element-data` are devDependencies and are BUNDLED. The SSR image copies only `build/`, with no `node_modules`. `--prod` would stop auditing the code users run. Treating kit as shipped does not help either: `bun audit --prod` follows kit's PEER `vite` and brings picomatch back |

**The frontend is the one exception to "a tool's advisory does not block a pull request"**: its
pull-request audit still blocks on a devDependency advisory, because its devDependencies are bundled
into what ships.

**picomatch, measured on 2026-11-17:**

- **frontend**: outside what ships. Its shipped closure (dependencies plus every devDependency not
  declared build-only, 137 packages) reaches no picomatch. The `1.7.0-alpha.9` `frontend-build`
  artefact holds none of its code: no `picomatch`, `POSIX_REGEX_SOURCE` or `REGEX_NON_SPECIAL_CHARS`,
  object keys that minification keeps.
- **media-service**: `--prod` reports no picomatch at all.
- **core, social, chat-delivery**: **picomatch is shipped and loaded** as
  `typeorm@1.1.3 > tinyglobby > picomatch`. `ConnectionMetadataBuilder` requires the loader when the
  service boots. But TypeORM calls `globSync` only for the STRING entries of `entities`, `migrations`
  and `subscribers`. All three pass classes only (social uses `autoLoadEntities`), so no pattern is
  ever compiled, and a pattern would be ours anyway.

So `--ignore=GHSA-fc5q-39xc-vjpf` was granted in the production closure of the frontend and the
three TypeORM trees, each on a premise asserted per installed tree (`picomatch-premise.mjs`, and a
boot-spec assertion that no STRING reached TypeORM's glob), and in the full closure of all five trees
on the premise that no fixed release existed.

**Retired 2026-11-18: GitHub WITHDREW the advisory** (`withdrawn_at` 2026-11-18T15:38Z on
`GET /advisories/GHSA-fc5q-39xc-vjpf`). The lockfiles had not moved (`picomatch@4.0.7` in every tree,
`4.0.4` in core-service by override, `2.3.2` beside it in social, media and chat-delivery), but
`bun audit` stopped reporting it, `Every ignored advisory is still reported` failed as designed and
turned every pull request and `main` red, and the ignore was deleted the same day with its premise
script, its self-test, its workflow step and the three boot-spec assertions that existed only for it.
Every tree then audits clean with no ignore but media-service's minio ones. The production-closure
design above stands; it no longer carries any picomatch exception.

**Gate 7 on an outage, and its evidence.** Every refusal prints the audit's whole output, indented:
the package and path of an advisory, or what an unrecognised failure said. Once one tree's registry
has not answered, the remaining trees are asked with `AUDIT_ATTEMPTS=1`. An outage then costs one
tree's three attempts plus one per other tree, not three each (up to 80 minutes). Its remedy is
`gh run rerun <run>`, which re-reads the same tag. `release-preflight.test.sh` runs the loop
(`shipped_closure_gate`) against a fake audit.

**What else the production audit reads (2026-11-17):** a LOW `fast-xml-parser` advisory
(GHSA-474x-hrwr-fgx4, via minio and firebase-admin) is below the services' `moderate` level.

**What the service images contain (fixed 2026-11-20):** each NestJS Dockerfile has a `prod-deps`
stage running `bun install --production --frozen-lockfile`, and the runtime stage copies
`node_modules` from it, never from `builder`; `image-prod-deps.test.mjs` keeps it so. The image now
holds the closure that RUNS, not jest and the Nest CLI beside it.

**THE BACKOFF IS WHAT MAKES AN EXHAUSTED BUDGET MEAN SOMETHING.** `BACKOFF_BASE_S=20` sleeps 20s
then 40s, so three attempts span a minute plus `bun audit`'s own timeout. Three consecutive 503s are
therefore not three independent draws; they are one npm blip lasting minutes. That is what the
`0.16.2-alpha.1` bump commit met - three attempts, three 503s, exit 2, correct. The pass went red
anyway, because the CALLER could not read the answer, and that defect is above. _The classifier's
rate says the design is right; only its reader was wrong._

### Container images are scanned (2026-10-23)

**The workflows' own images are asserted too (2026-12-15).** Dependabot does not read `.github/workflows/`, so the `image:` of a CI service container and the image of a `docker run` step are pinned by hand and could drift from production. `image-digest-pins.test.mjs` fails on one without a digest, and on one whose repository, tag and digest differ from what `docker-compose.{dev,prod}.yml` pin for the same name and tag; an image only CI starts (coturn) needs just its digest. Moving a pin means moving the compose file and `ci.yml` together.

`bun audit` and `cargo audit` read lockfiles; what an estate RUNS is images, and until 2026-10-23
nothing read them. `Dependency audit / Container image scan` (`code-analysis.yml`, job
`image-scan`) runs `.github/scripts/image-scan.sh`: Trivy, pinned by version and SHA-256 in the job's
`env`, over every image `image-scan-targets.sh` derives - the SHIPPED stage (last `FROM`) of each
`infrastructure/local/Dockerfile.*`, and every third-party `image:` of the production, dev and
identity-provider compose files, an interpolation read as its default. This repository's own images
are left out (they are their Dockerfile's base plus our code, which the lockfile audits read), and so
are builder stages and the local compose file, which reach no estate. **A Dockerfile whose shipped
stage UPGRADES its base's packages** (`apk upgrade`, `apt-get upgrade`) is the exception: its base is
exactly what it does not run, so it is listed as `dockerfile:<path>` and `image-scan.sh` BUILDS it
(`docker build`, the same file `build.yml` builds) and scans the local result
(`--image-src docker`). Both that build and the release's are uncached (`--no-cache`, `no-cache:` for
the built images in `build.yml`), so a cached upgrade layer cannot hold an older package than the scan read. A
build that fails is a FINDING (exit 1), not an outage: the file is ours; exit 2 stays for the registry
and the database. Such files: `Dockerfile.frontend` since 2026-11-20 (`libxml2`, below), the two Rust runtimes and
`Dockerfile.frontend-ssr`. (`Dockerfile.adminer` was one until 2026-12-16, see the end of this section.) Every one is built `no-cache` by `build.yml`
too, which `image-scan-targets.test.sh` asserts per file. **The build context is STAGED** (2026-11-20):
`image-scan.sh` copies exactly the `COPY`/`ADD` sources into a fresh directory. A source the checkout
does not hold - `frontend/build`, which the release downloads from `build-frontend` - is staged EMPTY,
but only when git IGNORES that path: the packages come from the base and the `RUN` lines, and that
bundle is what the lockfile audits read. A missing source git does not ignore is a typo the release
would meet too, and fails the run like a build that fails. **Only the plain `COPY [--flag] <src>... <dest>` is read**: the JSON form, a heredoc, a glob
and a remote `ADD <url>` are refused by name ("could not be staged", exit 1) rather than built from a
context missing a source; `image-scan-targets.test.sh` holds each refusal.

**An upgrade the base may no longer need is reported** (reviews of #3915 and #3916). The built image
is clean whether or not the base still needs its `apk upgrade`, so nothing else would say that
upstream shipped the fix. For each `dockerfile:` target the scan also reads its BARE base without the
allowlist: the last `FROM`, followed through an earlier stage it names and the `ARG` defaults declared
before the first `FROM` (`--shipped-base`). A base that names an `ARG` with no default, or `scratch`, is
not compared, and the log says why; it is never read as an outage. The packages are the words after
`upgrade` in the shipped stage (`--upgraded-packages`), Docker's line continuations joined first and a
trailing `\`, `;` or `&&` cut from a word. For each one on which the base reports no fixable
HIGH/CRITICAL advisory under that exact package name any more, a
`::warning title=Image scan, an upgrade is likely a no-op::` annotation says so: it compares the
package NAME, not the advisory the line was written for, so it asks for a check before the delete
(adminer's and the frontend's `libxml2`). It fails nothing - the image is right. A base
that cannot be read is an outage like any other image (exit 2).
The build is tied to the release by `build.yml`'s own `[<name>]="./infrastructure/local/Dockerfile.<x>"`
line, and its `no-cache:` must be one plain OR of `matrix.name == '<name>'` terms naming it: both are
asserted per target, never assumed from the file name.

| Choice | Why |
| --- | --- |
| HIGH and CRITICAL, **with a fix published** (`--ignore-unfixed`) | a finding nobody can act on is a wall, not a gate |
| in the `dependencies` half, so it gates `CI passed` and runs nightly | same footing as the audits: a database that moves without a commit; exit `2` (database or registry unreachable) is priced by `registry_outage_is_failure` |
| the allowlist is `.github/image-scan-allowlist.yaml`, Trivy's own format | one entry per advisory, each with a `statement`; `image-scan-allowlist.test.mjs` refuses a missing statement, an unknown key and any `expired_at` - an entry retires on evidence, never on a date |
| **every entry retires itself** | each image is rescanned WITHOUT the allowlist and `image-allowlist-retirement.sh` fails on an entry whose covered package version is in no image ([why not on the feed](#a-suppression-is-dead-when-the-image-moved-not-when-the-feed-forgot-2026-11-21)). A pull request that moves a pin deletes the entries it made unnecessary in the same commit |
| Trivy from its release tarball, not `aquasecurity/trivy-action` | a tag can move, a checksum cannot. **Nothing watches the pin**: move it by changing `TRIVY_VERSION` and `TRIVY_SHA256` together, the checksum read from that release's `trivy_<v>_checksums.txt`. **The verified archive is cached** (`actions/cache`, keyed on version AND digest; ShellCheck the same, keyed on `.shellcheck-version` and its digest): GitHub's release downloads answered 504 for hours on 2026-11-08 under an "operational" status page and failed every pull request; the digest is still checked on every run, so a cache hit can only be the pinned archive |

**What the first measurement found (Trivy 0.75.0, 2026-10-23), and what each became:**

- `postgres:18-alpine` (production, dev, local, the CI service containers) carried fixable OpenSSL and
  `libuuid` advisories: **the digest moved** to the current `18-alpine` build, same major.
- `nginx:1.31.7-alpine` (the edge, production and dev) carried `libexpat` and `libx11`: **moved to
  `1.31.8-alpine`**, which carries neither.
- `gosu` in both postgres images (27 Go standard-library advisories; CVE-2026-97054 added 2026-11-21: net/http server code, gosu serves no HTTP, and gosu 1.20 is still built on Go 1.24.6): **allowlisted** - it runs once
  in the entrypoint to drop privileges and `exec`s postgres, so that code never runs; the newest
  upstream image still ships the same build.
- npm bundled in `node:24-alpine` (3): **allowlisted** - `frontend-ssr` runs `node index.js` and never
  invokes npm.
- `ghcr.io/goauthentik/server:2026.8.0` (41 ids): **allowlisted**, each saying whether 2026.8.5 fixes
  it (30) or not (11). The upgrade (#2315) must delete the 30 it retires, which this check will
  insist on.

**2026-10-24, the first day it went red on its own:**

- The 30 authentik entries 2026.8.5 fixes were **deleted** (#2362); the retirement check had named them.
- `frontend-ssr` was back on `node:25-alpine` (Dependabot's #2338 undid #2308): Node 25 left support on
  2026-06-01 and its image has not been rebuilt since, so its OpenSSL (`CVE-2026-45447`) and bundled npm
  (`tar`, `brace-expansion`, ...) were reported. **Back to `node:24-alpine`**, and `dependabot.yml` now
  ignores node MAJORS for that directory (a `versions` range is refused for a docker ignore): an odd
  major never becomes LTS, so a node major moves by hand, onto the next LTS line.
- `CVE-2026-111497` (`brotli-libs` 1.2.0, fixed in Alpine's 1.2.1-r0 of 2026-10-22) is in `adminer`,
  `nginx:1.31.8-alpine`, `nginx:stable-alpine` and `postgres:18-alpine`, and **every one of those pins
  was already the newest upstream build**: no digest carrying the fix existed that day, so there was
  nothing to move to. **Allowlisted** (decided the same day), scoped by purl to
  `brotli-libs@1.2.0-r1` so a later build is not covered: the inventory shows only libcurl (all four)
  and freetype (nginx) depend on it, which decode brotli in fetched HTTP responses and WOFF2 fonts, not
  in request bodies - runtime use was not verified. The rescan retires the entry when the pins move
  (retired on 2026-12-17, when the last old pin moved).
- Later the same day, two more on every pull request. **`CVE-2026-109869`**, `undici` 6.28.0 in
  `node:24-alpine`, is npm's own copy (`usr/local/lib/node_modules/npm/node_modules/undici`) and the
  tag was already the newest Node 24 (24.22.1, npm 11.19.1): **allowlisted** by path with the other
  npm entries - `frontend-ssr` never runs npm, and Node's built-in `fetch` is compiled into the binary,
  not that file. **`CVE-2026-111497` again**, as Debian's `libbrotli1` 1.1.0-2+b7 in
  `goauthentik/server:2026.8.5` (fixed in 1.1.0-2+deb13u1): 2026.8.5 is the newest authentik release,
  so **allowlisted** by purl
  (the allowlist entry retires itself with the bump: [scan](#container-images-are-scanned-2026-10-23)).
  One id on two packages exposed a hole in the retirement: the id check stays satisfied while EITHER
  half is reported, so the half that moved would never retire. **The retirement now also reads each
  purl-scoped entry as `id package version`** (`image-scan.sh --allowlist-purls`, compared with a YAML
  parse by `image-scan-allowlist.test.mjs`) and fails on a triple the raw scan no longer reports.
- **2026-11-06, the image scan red on `CVE-2026-115506`**, a fourth libexpat 2.9.0-r0 advisory, on every pull request. Upstream had rebuilt every nginx Alpine tag the evening before (`1.31.8-alpine` is now `b2f80f8f8814`), and that build carries libexpat 2.10.0-r0, curl 8.23.0-r0 and brotli-libs 1.2.1-r0 (read with `apk list -I` in the image; `stable-alpine` too). **The pin moved** in the production, dev and rolling-fixture compose files, and the three libexpat entries were deleted with it; the curl and brotli entries stay for adminer and postgres.
- **2026-11-13, the image scan red on 34 HIGH PostgreSQL advisories in Debian `libpq5 17.11-0+deb13u1`**, in `goauthentik/server:2026.8.5`, fixed by Debian `17.12-0+deb13u1` the same day; 2026.8.5 is still the newest authentik release, so there was no pin to move. In authentik, libpq is only the client of its own database; most of the advisories are in server code. **Allowlisted by purl** with the owner's approval (2026-11-13), retiring with the image.
- **2026-11-05, the image scan red on `CVE-2026-109518`**, Debian's apt and libapt-pkg7.0 3.0.3 (HIGH, fixed in 3.0.4), in `goauthentik/server:2026.8.5`, still the newest authentik release, so there was no pin to move. apt runs while upstream builds the image; at runtime only the entrypoint's `prepare_debug` branch calls it (the debugger setting or `test-all`), which this deployment does not enable, and the image runs as user 1000. **Allowlisted by purl** with the owner's approval (the tool's classifier refused the lead's own edit as a weakening), retiring with the image.
- **2026-11-10, the image scan red on krb5-libs 1.22.2-r1 (16 CVEs) and libxslt 1.1.43-r3 (2)**, HIGH, fixed in Alpine (1.22.3-r0, 1.1.43-r4) but in no official `postgres:18-alpine` or `nginx` image yet (each newest digest pulled and read that day), and no Dockerfile of ours between compose and them. The krb5 advisories are in the KDC and kadmind, which the image does not ship, and postgres answers `scram-sha-256` only; libxslt is reached only through nginx's xslt module, which no configuration loads (`nginx -T` on the production frontend and edge). **Allowlisted by purl** with the owner's approval, retiring with the pins.
- **2026-11-03, the image scan red on `CVE-2026-117610` and `CVE-2026-118370`**, libexpat 2.9.0-r0 (HIGH, fixed in Alpine's 2.10.0-r0), in `nginx:1.31.8-alpine` and `nginx:stable-alpine`. The pinned digest (built 2026-10-28) is still the newest plain `1.31-alpine`; the `-perl` rebuild of 2026-10-31 and the floating heads carry 2.9.0-r0 too, so there was no digest to move to: **allowlisted by purl** (`pkg:apk/alpine/libexpat@2.9.0-r0`), reached only through fontconfig (the optional `image_filter` module), retiring with the pins.
- **2026-10-28, main's CI red again: `CVE-2026-109383` and `CVE-2026-87018`**, two more advisories on npm's bundled `undici` 6.28.0 (fixed in 6.29.1). `node:24-alpine` was re-pulled that day (24.22.1, npm 11.19.1) and still carries 6.28.0, so there was no digest to move to: **allowlisted by purl** (`pkg:npm/undici@6.28.0`), retiring with the image.
- **2026-11-20, the image scan red on every pull request from 20:10Z: `CVE-2026-86144`**, libxml2 2.13.9-r2 (HIGH, fixed in Alpine 3.24's 2.13.9-r3), in adminer, `nginx:stable-alpine` (the frontend base), the `nginx:1.31.8-alpine` edge and both `postgres:18-alpine` pins. Read from Docker Hub's layers that evening, no upstream build carried r3: the newest `postgres:18-alpine` (`ff64c9e3`, 2026-11-18), `nginx:1.31.8-alpine` (still `fed7e14b`), `nginx:1.31-alpine` and `stable-alpine` (2026-11-18) all ship r2. **The two images we build ship the fix**: `Dockerfile.adminer` upgrades `libxml2` beside `libpq`, and `Dockerfile.frontend` gained `apk upgrade --no-cache libxml2`, each asserting `libxml2>=2.13.9-r3`, so the scan now builds both (the frontend through the staged context above) and the release builds both uncached. **The upstream pins are allowlisted by purl** (`pkg:apk/alpine/libxml2@2.13.9-r2`): nginx reaches libxml2 only through the unloaded xslt module, and postgres parses XML only for the `xml` type, which no schema or service query uses. The rescan retires the entry when the pins move (retired on 2026-12-17, when the last old pin moved).
- **2026-11-27, the image scan red on every pull request: `libxml2` 2.13.9-r2 (`CVE-2026-11979`, `CVE-2026-86138..86143`, fixed in Alpine 3.24's 2.13.9-r4/r5) and Debian `libpam-modules 1.5.2-6+deb12u2` (`CVE-2025-6020`, fixed in deb12u3)**. The two Alpine images we build take r5 from the repository (`Dockerfile.frontend`, `Dockerfile.adminer`); the two Rust runtimes (`FROM debian:bookworm-slim`) now run `apt-get upgrade` plus a `dpkg --compare-versions` assertion, and so are built `no-cache` by `build.yml` like the others. Adminer's `libpq` upgrade was deleted: the scan warned it was a no-op, and the base carries 18.7-r0. No upstream `postgres:18-alpine` or `nginx` digest carried r4 or r5 that day (`nginx:1.31-alpine` and `stable-alpine`: r3), so those upstream images are the open half.
- **2026-11-20, authentik 2026.8.6 (#3877) retired 65 allowlist entries at once**: the Python libraries (aiohttp, dnspython, msgpack, oauthlib, pyasn1), Debian apt, libbrotli1 and libpq5, and 13 entries scoped by id alone. The image-scan retirement check named them from the failed run; they were deleted in the bump's own commit. One entry (`CVE-2025-47273`) still reports and remains.
- **2026-11-23, the image scan red on every pull request from ~02:00Z: 14 HIGH krb5 advisories on Debian `1.21.3-5+deb13u1`**, each reported on the six binary packages of source krb5 in `goauthentik/server:2026.8.6` (84 findings), fixed by Debian `1.21.3-5+deb13u2`. Read from ghcr.io that day, no authentik tag is newer than 2026.8.6 and its digest is still the 2026-11-20 build, so there was no pin to move to. The libraries are there for authentik's optional Kerberos source (`gssapi`, `python-kadmin-rs`), and no Kerberos source, LDAP source or LDAP provider is configured (counted read-only in both estates' authentik databases that day: 0 each); nine advisories are in kadmind and two in the KDC, neither shipped in the image, one in ticket authdata a Kerberos service verifies, and two in the ASN.1 decoder a client shares, reachable only if authentik speaks Kerberos. **Allowlisted by purl** (14 entries, the six Debian purls each, separate from the Alpine `krb5-libs` entries with the same ids), retiring with the next authentik release that ships deb13u2, or an in-place rebuild of the 2026.8.6 tag (the pin is a tag, not a digest). The pin did not move, so gate 8 and the dev pass are not newly owed.
- **2026-11-25, the image scan red on main and every pull request from ~08:15Z: `CVE-2026-124851`**, Debian `libzstd1 1.5.7+dfsg-1` (HIGH, fixed by `1.5.7+dfsg-1+deb13u1`, DSA-6657-1) in `goauthentik/server:2026.8.6`; no authentik release is newer (2026.11.0 is an rc) and the tag is still the 2026-11-20 digest. The flaw leaks the decoder's internal buffer into the DECOMPRESSED output, so it needs an attacker who supplies zstd data and reads the result. Measured in the image (ELF `DT_NEEDED`, `ldd`): only `libcrypto.so.3` links libzstd, for TLS certificate decompression (RFC 8879), which authentik's TLS client offers (`compress_certificate: zlib, zstd` in a handshake run in the image) - but a decompressed certificate is parsed locally and never returned to the peer. Python 3.14 is built without `_zstd`, urllib3 and aiohttp advertise `gzip,deflate` only, no `zstandard` package is installed, and the Go binary links no libzstd. **Allowlisted by purl** (`pkg:deb/debian/libzstd1@1.5.7+dfsg-1`), retiring with the next authentik release or an in-place rebuild of the tag that ships deb13u1 (the allowlist entry retires itself with the bump: [scan](#container-images-are-scanned-2026-10-23)). A patched authentik image (the adminer route) was not taken: the advisory does not reach us, and it would put a third-party identity provider's rebuild, push and gate-8 preflight on every release. **Owed later, not today:** postgres, nginx and redis (Alpine `zstd-libs 1.5.7-r2`) and `debian:bookworm-slim` (`1.5.4+dfsg2-5`) carry affected versions too; no fix is published for their distribution yet, so `--ignore-unfixed` hides them, and they will go red on their own the day one is.
- **2026-12-04, the dependency audit red on every pull request: DOMPurify `GHSA-hrxw-jjj6-2g2j` and `GHSA-qm7q-q8h9-jg8q` (frontend, via jsPDF) and OpenSSL `CVE-2026-107494`, `CVE-2026-124709` on Debian `3.5.7-1~deb13u3` (HIGH, fixed in `3.5.10-1~deb13u1`) in `goauthentik/server:2026.8.6`.** DOMPurify moved to `^3.5.1`. The OpenSSL half has no digest to move to: authentik `2026.8.7` and `2026.11.0` carry the same OpenSSL (read with `dpkg -l` in each image), so both ids are **allowlisted by purl** on the four packages (`openssl`, `openssl-provider-legacy`, `libssl3t64`, `libssl-dev`), both being OpenSSL QUIC code paths the image never uses; they retire with the first authentik release carrying 3.5.10-1~deb13u1.
- **2026-12-05, authentik 2026.11.0 (#4228) retired the 15 Debian krb5 and zstd entries** (deb13u2 and deb13u1 in the image), named dead by the scan of the bump's own pull request and deleted in it; setuptools 70.3.0 and the OpenSSL pair stay. The gate's `nginx:1.31.10-alpine` (#4229, same pull request) carries `libxml2 2.13.9-r3`, so the six libxml2 entries cover r3 too ([authentik](infrastructure/authentik-release-deploy.md#rules-in-force)). Four purls were ADDED in the same pull request, each a QUIC-only OpenSSL advisory on a package version the scan found: `pkg:apk/alpine/libcrypto3@3.5.9-r1` and `pkg:apk/alpine/libssl3@3.5.9-r1` (the gate's `nginx:1.31.10-alpine`) under CVE-2026-124709 (fixed in Alpine's 3.5.9-r2) and CVE-2026-107494 (fixed in 3.5.10-r0) - nginx is not built for and not asked to `listen ... quic`; and `pkg:deb/debian/openssl-provider-legacy@3.5.9-1~deb13u1` (authentik 2026.11.0, which moved that one package from 3.5.7-1~deb13u3) under the same two CVEs, fixed in Debian 3.5.10-1~deb13u1 - authentik opens no QUIC listener and dials no QUIC peer (Python ssl, Go crypto/tls and libpq over TCP). The rescan retires each when a rebuilt image drops the version.

**2026-12-16, the image scan red on every pull request: Go stdlib CVE-2026-97044, -97047, -97048, -97049, -97053** (HIGH, fixed in Go 1.26.12 and 1.27.5) in `gosu`, in both postgres pins (`postgres:18-alpine`), and shadow `CVE-2026-150246` (`login.defs`, `passwd`, fixed in Debian 1:4.17.5-0+deb13u1) in `ghcr.io/goauthentik/server:2026.11.0`. No digest to bump to: the newest `18-alpine` still ships gosu 1.20 (the latest gosu release) on Go 1.24.6, and 2026.11.0 is the latest authentik (2026.5.10 and 2026.8.7 are older branches). **Allowlisted by purl, with their reasons** (gosu runs once and `exec`s postgres; the shadow tools need AccountsService or a shell nobody has in the container); each retires with its pin. **The patched adminer image is gone** (the same day): the scan's no-op warning named every upgrade of `Dockerfile.adminer` (libxml2, OpenSSL, busybox, ssl_client, sqlite-libs), so the file was deleted and production's `adminer` service is `adminer:6.3.2@sha256:e015fdd6...` again, `pinned`, moved by Dependabot's docker-compose ecosystem. The next release replaces the `canari/adminer` container with upstream's (a short gap on a console only a global admin opens, once).

**2026-12-16, later the same day, red again on every pull request: krb5 `CVE-2026-137717`** (a KDC denial of service, fixed in Alpine's 1.22.4-r0) in both postgres pins, and **`CVE-2026-119586`** (the `sqlite3` shell's `.recover`, fixed in 3.54.1-r1) in adminer. Both images had been rebuilt that morning, each read with `apk list -I`. **Canari's postgres pin moved** (production, dev, local and the CI services) to `sha256:5a7b763f...`: krb5 1.22.4-r0, the same PostgreSQL 18.7, on Alpine 3.25 instead of 3.24. That base change was checked against the stored indexes before it was taken: the cluster sorts through musl's libc (provider `c`, no recorded collation version, no column on an ICU collation), so no index needs a rebuild. **Adminer's pin moved too**, but its new build still carries sqlite-libs 3.54.1-r0: allowlisted by purl, since the image has the library and no `sqlite3` shell. The identity provider's postgres stays on its digest, allowlisted by purl, because it moves by hand in the owner's window ([how](infrastructure/authentik.md#moving-the-postgresql-build-same-major)); it moved on 2026-12-17.

**2026-12-17, red on every pull request: busybox `CVE-2026-38754`** (a crash of the ash shell on a crafted input, fixed in 1.37.0-r33). No newer digest of the nginx and bun pins exists: allowlisted by purl, since these images run ash only on scripts we or the image wrote.

**2026-12-18, red again: busybox `CVE-2026-124747`** (HIGH, heap overflow in `wget` FTP resume, fixed in 1.37.0-r34/r35 and 1.38.0-r12). Every upstream pin (adminer, postgres, nginx, bun, redis) still carried the unfixed build on its newest digest: allowlisted by purl (our only wget calls are HTTP healthchecks on loopback); `Dockerfile.frontend` upgrades to r35 and asserts it.

**2026-11-13, the image scan red on every pull request: 38 HIGH PostgreSQL advisories in `libpq
18.6-r0`**, fixed in Alpine 3.24's `18.7-r0`, in `adminer@sha256:3a07decd...` - which was `adminer:6.3.0`,
the newest upstream build (2026-11-06): no digest to move to. **The owner chose a patched image**, not
an allowlist and not removing the console: `infrastructure/local/Dockerfile.adminer` is that same
digest plus `apk upgrade --no-cache libpq`, built and pushed by every release like the services
(`build.yml`), run by production as `canari/adminer:v<version>` and replaced `exclusive`ly; the scan
builds it and reads the result. It went on 2026-12-16 (above).

**2026-10-26, the nightly `Scheduled` run red again: `CVE-2026-92392`**, curl 8.22.0-r0 (fixed in Alpine's 8.23.0-r0), in `adminer`, both nginx pins and `postgres:18-alpine`. The four floating heads were rescanned that day: `postgres:18-alpine` had a newer digest than the pin and `nginx:stable-alpine` had moved, but both still carried 8.22.0-r0, so there was no patched digest. **Allowlisted by purl** (`curl` and `libcurl`, 8.22.0-r0); it retires with the pins, and the backlog item for the brotli pins now owes both fixes (retired on 2026-12-17, when the last old pin moved).

**Trivy's Dockerfile misconfiguration scan is not run; its two findings are asserted instead.**
Measured the same day, it found `DS-0002` (no non-root `USER`) in all eight Dockerfiles and `DS-0029`
(`--no-install-recommends`) in the two Rust ones. **Measured per image on 2026-11-11:** six images
mount no volume in either deployed compose file, write nothing to disk and listen above 1024, so
root bought them nothing - the four Bun services run as the image's `bun` user, the SSR server as
`node`, the two Rust binaries as `nobody` (65534), and the Rust stages install with
`--no-install-recommends` (plus `make`, which cmake only recommends). `image-user.test.mjs`
(`make test-ci-scripts`) fails a final stage left as root, a compose `user: root`, and an `apt-get
install` with recommends. One image stays root BY NAME in its allowlist, with its reason, and
the entry fails once it gains a `USER`: the nginx frontend (port 80). media-service moved to `USER bun` on 2026-12-20:
it mounts no volume (the read-only `media_meta` of the legacy index was removed 2026-12-26) - [backlog](backlog.d/infrastructure-images-pins-and-dated-drift.md#p3---nginx-root-and-the-two-dev-checks-the-media-service-the-trixie-base-shipped-miconnect-impersonation-merged-and-applied-by-the-1122-stable).

### The images production RUNS are scanned weekly, and each finding is one issue (2026-12-07)

The nightly scan reads `main`'s files, so a digest bump merged and not yet released makes `main` clean
while the estate still runs the vulnerable image. `scheduled.yml`'s `deployed-images` job (Mondays,
`0 4 * * 1`, no fifth workflow) checks out the tag `prod-released` into its own directory and runs
`image-scan.sh` with `IMAGE_SCAN_ROOT` pointing at it: the targets come from THAT tree, the allowlist
stays `main`'s, and **the allowlist's retirement is not judged** (it is judged on the images `main`
ships; the released ones may still carry a package an entry covers).

`image-scan.sh` also writes two files when asked (`IMAGE_SCAN_SCANNED_FILE`, every target Trivy
ANSWERED about; `IMAGE_SCAN_FINDINGS_FILE`, one TSV line per finding outside the allowlist), and
`deployed-image-issues.sh` turns them into issues, per image and advisory: open once, refresh the body
(never a second issue), close when the scan no longer reports it. **An image that was not read neither
opens nor closes anything** - an outage proves no recovery - and a refused issue list is an error, never
"none". The run goes red only when the reporter itself is broken. `deployed-image-issues.test.sh` holds
each transition against a `gh` stub, and the deployed mode of `image-scan.sh` against a fake `trivy`.
The scan exception re-check DATE of the backlog entry is not built: the allowlist retires an entry on
evidence, never on a clock, and `image-scan-allowlist.test.mjs` refuses `expired_at` on purpose; the
entry says so. The server-only release kind and the trigger from a finding to it are built
([next section](#server-only-releases-vxyz-servern-2026-12-26-redesigned-2026-12-27)).

### Server-only releases, `vX.Y.Z-server.N` (2026-12-26, redesigned 2026-12-27)

**What it is.** A third release kind for ONE change: a digest bump of a third-party image (owner decision 16,
[2026-11-19](decisions/owner-decisions-of-2026-11-19.md): the scan releases a digest bump by itself and
"anything larger opens an issue"). **It does NOT build, does NOT render the environment, does NOT reset the
deployment tree and does NOT run `deploy-environment.sh`.** It pulls and recreates exactly the compose services
whose pin changed; the rendered `infrastructure/.env`, the application images (production's own `vX.Y.Z`
tags) and every other service stay untouched. No store build, no version bump, no `store/whats-new.txt`, no
release branch, no landing on `main`. The owner allowed the change to `release_kind()` and
`release-preflight.sh` for this chantier. **A larger change is a stable**: the preflight refuses it, the scan
opens an issue.

**Why not rebuild and redeploy the estate (the two earlier designs).** Rebuilding from production's old tree
with main's workflows fails three ways: the stamp of the web build embeds a clock and a sha, so the bundle can
never equal the published hashes (and old stables carry no hashes asset); main's `serve-prod.yml` resets the
host tree to the target and then runs the target's OLD `render-env.sh`, `env-manifest.tsv` and
`deploy-environment.sh`, whose manifest asks for secrets main no longer passes, so the deploy fails with the
tree moved and the containers not; and dev does not run production's compose file. Deploying only the changed
third-party services removes all three at the root.

**Scope: production's compose file, `image:` pins only.** The only file the auto path may touch is
`infrastructure/docker-compose.prod.yml`. A Dockerfile `FROM` bump rebuilds code on a base dev never ran, another
compose file (authentik, garage, edge, ...) has its own deploy, a workflow pin never reaches production: those
are a stable (the scan opens the "a stable" issue).

**It is NOT cut from an alpha.** Every alpha descends from the alpha-landing and changelog-landing commits of
`main`, which are not pins, so a diff against production never passes. A server release is built on its OWN
branch `server/vX.Y.Z-server.N`: it starts at `prod-released` and receives ONLY the pin commits of `main`,
each `git cherry-pick -x`'d. **X.Y.Z is the LATEST STABLE.** The base is `prod-released` itself, not its
parent (its parent would put the manifests back to the previous version).

**How the hyphen rule holds.** The hyphen still means "not a stable": no store receives it. The exact shape
`-server.<digits>` is carved out BEFORE the generic label, so `-alpha.N` reads as before and
`bump-app-version.sh` never sees a server tag. `latest_prerelease_tag` skips server tags.

**It is DISPATCHED, never published as a release, and runs main's scripts.** A `release` event runs the workflow
files of the tagged commit (production's old ones). A `workflow_dispatch` runs `main`'s:
`gh workflow run release.yml --ref main -f version=X.Y.Z-server.N -f target=<tip sha>`. `release.yml` refuses a
server tag from a release event, from any ref but `refs/heads/main`, and without a 40-hex `target`. **The gates
never execute the target's scripts**: the preflight job stays on main, checks the target out BESIDE it
(`TREE_DIR`), and gates 6 (held migrations), 7 (advisories) and 8 (MiConnect's pin) read it by an explicit path
and ref (`in_tree`, `TREE_REF`).

**The gates.** 1, 6, 7, 8 as a stable's. **2, 3 and 4 are asked per cherry-picked source** (the branch has no CI
run): the source is on `main`, `CI passed` is green on it, and dev serves it (`dev-deployed` contains it). 5
(notes) and 9 (readings) are stable-only. `server_release_gate` also checks the number
(`classify_server_release`), that the target is the TIP of `server/v<version>` and `ahead` of `prod-released`,
that `prod-released` descends from the `vX.Y.Z` tag, that every commit is a `-x` pick, and that the diff is
pin-only. **The `-x` line is free text, so the CONTENT is checked: production's file is not dev's file.** Each
added `image:` line must be, byte for byte, in `infrastructure/docker-compose.dev.yml` at `dev-deployed`
(`server_dev_file_for`, `server_pin_dev_verdict`), and main must still name the image. An image dev does not
run at all (`prod-only`, like adminer) goes to the "a stable" issue, never the auto path; an image dev runs at
another digest (`mismatch`) waits for dev.

**What "pin-only" means.** The one compose file; no added, deleted, renamed or mode-changed file; every changed
line is `image: ...@sha256:<64 hex>`; in a hunk each removed line equals its added line once the digest is a
placeholder. A tag change, a digest in a comment, or another image name is "larger".

**What runs.** The `bump` job is skipped for this kind, and with it every job that needs it (builds, stores,
notes, web hashes, landing, dev): no App token is minted anywhere. `serve-prod-server` needs the preflight only
and is a CALL of the estate library `serve-prod.yml` with `server_only: true` and the gate's `base_sha`: **only the
estate workflows may name the deploy runner** (`no-self-hosted-ci.test.mjs`, #5339), so `release.yml` stays on
hosted runners and the library's `deploy-server-pins` job runs (the stable's `deploy-to-server` is skipped by the
same switch), in the library's own `cd-deploy` group. **Its checkout is sparse (`.github/scripts`
only) with `persist-credentials: false`**: the job needs main's scripts and nothing else, and leaves no token in
the clone.

**The deploy acts on the base the gate judged, and re-proves it** (`server-release-deploy.sh`, main's copy).
The gate writes the `prod-released` it read as the preflight output `prod_sha`; the deploy takes it as `--base`
and refuses unless the host's own `prod-released` tag is that commit, unless the base is an ancestor of the
target, and unless the base..target diff is still pin-only (the same classifier, run again). Compose texts are
read from git (the host tree is never reset or written) and fed with `-f -`, always under the same project
name, `--project-directory` and `--env-file`. **The resolved configs are compared**: `docker compose config
--format json` of the old and new text, with every `image` deleted, must be identical; the services that
changed and their images are read from that JSON, never from a text scan. Any other difference (a port, a
volume, an environment key), a `build:`, an image without a digest, or an empty diff is a refusal BEFORE docker
changes anything, and the refusal prints the differing PATHS only, never a value (the resolved config holds the
environment's secrets and this log is public). The deploy needs `jq` on the host (authentik's `release-lib.sh`
already does) and refuses cleanly, changing nothing, without it. **A host marker that is not the gate's base**
refuses and prints the command that aligns it: a run that deployed and then failed to push its marker leaves the
host tag ahead of GitHub's, cleared by `git fetch origin '+refs/tags/prod-released:refs/tags/prod-released'`.

**Per service**: log, pull, **major-version guard** (the old and new image's `PG_MAJOR`, `REDIS_VERSION` or
`*_MAJOR` env must be equal, else refuse: a major bump is a migration, hence a stable; **a datastore image that
names no such variable (garage) is refused too**, the guard cannot prove it stays on its major, so its bump is a
stable's), then `up -d --wait
--no-deps` and a check with `docker inspect` that the container runs the expected reference AND image id.
**PostgreSQL gets a dump first**, through the existing backup entry point (`pre_migration_backup`); a failed
dump refuses the release; only the latest 3 `server-release-*` dumps are kept (the deploy prunes them; the backup
lib's no-retention rule is about migration dumps and is untouched). After a recreate, postgres must answer a bounded `pg_isready` loop (attempts, not a
sleep). Once a datastore (postgres, redis, garage) is recreated and healthy, the services that depend on it are
restarted so no stale connection survives. **All replicas of a dependent restart at once, so a datastore bump is a
short outage** (seconds), accepted for a pin bump; the post-checks wait it out.

**Rollback is deterministic and ends in the same checks.** If a recreate or a check fails (or the job is
cancelled: an INT/TERM trap runs the same path), every touched service is recreated from the BASE text (the old
digests), in reverse order, and verified; **if a datastore was touched, its dependents are restarted AGAIN**, and
the SAME post-check function then runs. The job fails loudly, and says "the estate is as it was" only when all of
that passed; otherwise it prints `ROLLBACK DEGRADED` (services back, post-checks failing) or `THE ROLLBACK ALSO
FAILED`. The marker has not moved. **The post-checks are one function** (`lib/estate-postchecks.sh`, used by the
deploy and by its rollback): every critical service running (`Restarting` is fatal) and `/api/version` answering
200 on the frontend port. `deploy-environment.sh` (the owner's file) keeps its own copy, and a test asserts the two
keep the same exempt list, fatal states and probe.

**The marker stays coherent.** Only after every check passes does `serve-prod-server` move `prod-released` to
the target (as the stable's deploy does), **with the token in a one-shot `http.extraheader` carried by `GIT_CONFIG_*` in the
push's environment (masked in the log), never in the URL or argv** (`serve-prod.yml`'s stable step the same). The target descends from the old marker, so: the next
stable's gate 6 compares migrations from it (no migration in a pin-only diff) and its deploy resets the
host tree to the alpha as always; the next server release builds its branch at the new marker, finds the
earlier picks "already applied" (empty) and carries only new ones; `ahead` (gate 2) holds. `shipped` checks out
`github.sha` for this kind and reads that marker.

**The issue follows the release.** `server-issue` runs `server-release-issue.sh`: open issues are CLOSED when
the release reaches production, and the issue of the tag is REOPENED (or opened) when it fails. The lookup is a
search on the title, not a client-side scan of a long list.

**The weekly trigger.** `scheduled.yml` `server-release` (needs `deployed-images`) runs
`server-release-trigger.sh`. Due when the vulnerable digest is gone from `main`. Candidates are commits since
`prod-released` that touch a pin file and are each pin-only (so the one compose file), contained in
`dev-deployed` AND run by dev's file at that digest; bundled ones and prod-only images are reported (a stable),
unserved ones skipped (a digest only they remove WAITS, no issue). It builds the branch in a temporary worktree
(a conflicting pick is aborted and counted); a due digest still pinned in the result is a stable (ONE issue).
Else it reuses last week's branch (same base and tree) or takes the next number, pushes the branch, and with
`SERVER_RELEASE_AUTO_TRIGGER=true` dispatches. **The busy check sits right before the dispatch**: any queued
or running `release.yml` run (an unreadable list counts) means no dispatch, a queued stable is never jumped,
and the issue names the command. Tests: `server-release-trigger.test.sh`, `server-release-issue.test.sh`,
`server-release-deploy.test.sh` (a docker stub that asserts the project flags: allowlist, refusals, base proof, config drift, dump, major guard, rollback),
`release-preflight.test.sh` and `release-chain.test.sh`.

### A suppression is dead when the image moved, not when the feed forgot (2026-11-21)

**The defect.** The retirement check called an entry dead when the scan WITHOUT the allowlist no longer
reported its id. That is a fact about Trivy's advisory data, which comes and goes: `CVE-2026-97054`
(gosu's Go stdlib) was added (#3855), deleted as dead (#3895), restored when it was reported again
(#3930) and then failed every pull request and main when the data dropped it once more. Whichever way
the entry was last edited, the next feed state contradicted it.

**The rule.** Every entry carries `purls:` naming the package version it was reviewed on (the test
refuses an entry without one); `paths:` may restrict it further. Trivy enforces that scope itself, and
`purls:` and `paths:` combine as an AND (measured with Trivy 0.75.0: a right path with a wrong purl, or
the reverse, does not suppress). The second scan adds `--list-all-pkgs`, and `image-allowlist-retirement.sh` judges
each `id package version`:

| State | Verdict |
| --- | --- |
| the advisory is reported on that package version | needed, silent |
| not reported, but an image still carries that package version | **kept, one plain log line** (never an annotation) naming the Trivy DB version: the advisory was dropped, rescored below HIGH or lost its fixed version (the scan filters on `--severity` and `--ignore-unfixed`, so the causes are not told apart), the image did not move |
| not reported, and NO image carries that package version | **dead, the run fails**: the reviewed code is gone |

**Why this keeps the protection.** A stale `--ignore` is dangerous because it hides a FUTURE finding.
An entry is one advisory id on one package version - enforced by Trivy through the purl, not only
judged by this check - so a new version of the package, or a different advisory, is outside it. When
the image moves (a pin, an authentik release) the covered version leaves the inventory and the entry
fails. The scan inventory records where each package sits (its file path and its scan target): an
entry with `paths:` is alive only on a package at those paths, so the same package name in ANOTHER
image cannot keep it alive. An entry with a purl and no `paths:` (the Alpine and postgres ones) is
pooled across all scanned images. A deb epoch is listed with and without the epoch, since a purl
carries none.

**What lifts a refusal.** Delete the entry, or show that `trivy image --list-all-pkgs --format json
<image>` lists the package at that version (then the inventory, not the entry, is wrong). Self-tests:
`image-allowlist-retirement.test.sh` (reported, feed-dropped with the package present, package gone,
silent scan, no inventory, a package present only at another path or image, deb epochs) and `image-scan-allowlist.test.mjs` (every entry covers a package; the bash
reader agrees with a YAML parse). Cost: an advisory withdrawn upstream leaves a harmless entry behind
that shows up as a log line, not a failure.

### A `code_scanning` rule on the ruleset: analysed 2026-10-23, APPLIED (2026-10-23)

**The question.** Ruleset `22152902` requires one check, `CI passed`. The `CodeQL` check-run (the
code scanning results of the `Security / CodeQL Security Analysis` upload) is advisory: it fails on a
NEW high alert and nothing enforces it. A `code_scanning` rule (tool `CodeQL`, `alerts_threshold:
errors`, `security_alerts_threshold: high_or_higher`) would make it binding. GitHub documents three
conditions under which that rule blocks a merge: a required tool found an alert at the threshold,
its analysis is **still in progress**, or the tool is **not configured** for the repository. The risk
to measure is the second: a pull request on which CodeQL never runs waits for ever.

**What decides it here, read rather than assumed:**

| Case | Does CodeQL upload an analysis for the pull request? |
| --- | --- |
| a documentation-only pull request | **yes** - `security` in `ci.yml` is NOT behind `changes` (deliberately: a secret can be committed in a doc), and the `CI` workflow has no `paths` filter |
| a paths-filtered job skipped by `Detect changes` | irrelevant - no CodeQL step is paths-filtered |
| a Dependabot pull request | **yes** - #2152, #2154, #2156 each carry an analysis on `refs/pull/N/merge` |
| a pull request from a fork | none in the last 300; a fork run gets a read-only token, so this is the case to watch if one arrives |
| a pull request with NO `CI` run at all (a conflicting merge ref, or a run that never started) | no - but `CI passed` is then missing too, so it is already blocked; the rule adds nothing |
| `push` to `main` (the release bump) | not a pull request, and made by `canari-auto-merge`, a bypass actor |

Measured over the 40 most recent pull requests: **every one that had a `CI` run carried a CodeQL
analysis**, the 16 with no JavaScript or TypeScript file among them; the three without one were
drafts carrying no `CI passed` check at all (one of them conflicting). The upload's category is fixed (`/language:javascript-typescript`,
`codeql-category.test.mjs`), so no "configuration not found" can appear. On `main` today: one open
alert (`warning`, security `high`, a test file) - a STANDING alert, which the rule like the check
judges only when a pull request introduces it.

**Two facts that shape what the rule would actually do.** `canari-auto-merge` (`4791068`) is a
bypass actor with `bypass_mode: always`, and auto-merge merges as whoever armed it - so the new rule
binds exactly as far as `CI passed` already does for those merges, no further. And the analysis
takes 2-4 minutes, well inside the CI run, so "in progress" costs no extra wall-clock time.

**Decision: applied on 2026-10-23.** Ruleset `22152902` carries the `code_scanning` rule (tool `CodeQL`,
`alerts_threshold: errors`, `security_alerts_threshold: high_or_higher`), read back from the ruleset
itself. No pull request this repository produces was found to be blocked for a missing analysis, and
it turned the one security verdict that was advisory into a binding one. **Its precondition must stay
true**: CodeQL must never move behind `changes` or a `paths` filter - that would make every
documentation pull request wait on an analysis that never starts. Watch the first fork pull request,
if one ever comes. Undoing it is a `PUT` of the ruleset without that rule (`PUT` replaces the whole
ruleset, so read it first with `gh api repos/emse-students/canari/rulesets/22152902`).

### A Tauri plugin bump is two halves, and the crate half can be a runtime bump (2026-10-08)

`Security / Guard the committed lockfiles` runs `frontend/scripts/check-tauri-plugin-versions.mjs`:
the JS package (`package.json`) and the crate (`src-tauri/Cargo.lock`) must agree on major.minor.
Dependabot's `bun` block moves the JS half and cannot move the crate (its `cargo` entry for
`frontend/src-tauri` is unreachable, see the block in `.github/dependabot.yml`), so every plugin
minor arrives red by construction: #1491 (`plugin-store` 2.5.0), #1596 (`plugin-opener` 2.7.0),
#1597 (`plugin-http` 2.8.0). **Grouping the pair is not possible** - a group only spans what the
ecosystem can open a PR for, and the cargo side opens none here; `dependabot.yml` is unchanged.

Measured 2026-10-08, one at a time from a clean `origin/main` with `cargo update -p <crate>
--precise <version>`: each of the three crates (`tauri-plugin-store` 2.5.0, `-opener` 2.7.0, `-http`
2.7.0+/2.8.1) requires `tauri ^2.12`, so the lock moves `tauri 2.11.1 -> 2.12.1`, `wry 0.55.1 ->
0.57.0`, `tao 0.35 -> 0.37`, and cargo reports the vendored `patches/tao` as `patch.unused`. That
is the rebase in [backlog](backlog.md) ("the wry bump that removes the abort"), a native work
package owed an A1 deep-link run, so **all three stay held and their PRs open**. The JS and the
crate move together, in the PR that rebases `tao`. The latest versions the CURRENT tauri accepts
are `tauri-plugin-store` 2.4.5, `-opener` 2.5.5, `-http` 2.7.0 (JS 2.4.x/2.5.x/2.7.x to match).

**Closed the same day, by hand, and the recipe is the mechanism.** The rebase #1609 landed (tauri 2.12.1), so
store/opener/http moved with it. The next three arrivals - `plugin-biometric` 2.4.1 (#1622),
`plugin-websocket` 2.5.0 (#1623), `plugin-log` 2.10.0 (#1624) - stayed red for the reason above while
being fully movable: measured 2026-10-09, `cargo update -p <crate> --precise <version>` moves ONLY the
crate (websocket also moves `tokio-tungstenite`/`tungstenite` 0.28 -> 0.29, which only that plugin uses),
and `cargo check --lib` in `frontend/src-tauri` compiles. **The recipe for a plugin PR that is red on
`Guard the committed lockfiles` with `tauri-plugin-X (vA) : @tauri-apps/plugin-X (vB)`:** in ONE
commit, `bun add @tauri-apps/plugin-X@B` in `frontend/`, `cargo update -p tauri-plugin-X --precise B` in
`frontend/src-tauri`, `node frontend/scripts/check-tauri-plugin-versions.mjs`. First ask the dry run
(`cargo update --dry-run -p ... --precise ...`) whether `tauri` itself would move: if it does, that is a
runtime bump and stops being this recipe.

### Five audit advisories are suppressed on one edge of media-service, and why each is unreachable

The advisories retire themselves (the premises step of code-analysis.yml fails the day an ignored id is no longer reported); the reasoning is here. The reachability argument for the `decode-uri-component` ignore and the assertion that keeps it honest are in `.github/workflows/code-analysis.yml`, the only copy of that half.

- `GHSA-vcc3-ghjq-m6fr` (moderate, denial of service) covers every `decode-uri-component` at or below 0.4.2 and reaches media-service as `minio > query-string > decode-uri-component`. It is ignored for that one service only: nothing in the chain can move (minio 8.0.7 is the latest release and pins `query-string: ^7.1.3`, which pins `decode-uri-component: ^0.2.2`), and the fixed 0.5.0 is ESM-only where `query-string@7` is CommonJS, so an override would fail at boot instead of at audit.
- `GHSA-qr28-fpjm-wq7f` (high, denial of service; added 2026-10-29 when it turned every pull request red) is quadratic replacement of percent-encoded runs in the same `decode-uri-component`, every version at or below 0.5.0, on the same edge. Its fix, 0.5.1, is `type: module` as well, so the override stays refused for the same reason, and it rides the same premise: minio's dist calls query-string only as `stringify`, which never reaches `decodeComponent`.
- `GHSA-528h-pc64-c93x` (moderate, denial of service; added 2026-09-03 when it turned every pull request red) covers every `stream-json` at or below 3.4.0, whose `pick`/`ignore`/`filter`/`replace` filters are O(depth^2) on nested input, and arrives as `minio > stream-json`. minio requires `stream-json: ^1.8.0` and the fix is 3.5.0, two majors outside it. It is unreachable twice over: minio imports exactly one thing from the package (`stream-json/jsonl/Parser.js`, in its bucket-notification module) and none of the four filters, and media-service never calls that API (its whole use of the client is `bucketExists`, `fPutObject`, `getObject`, `makeBucket`, `putObject`, `removeObject`).
- Third and fourth, 2026-10-06: `GHSA-hqr4-qq8f-hg3x` (JSONC parser/verifier re-scan, <= 3.5.0) and `GHSA-mjw6-4jj6-33hc` (Assembler prototype pollution, < 3.6.0) on the same `minio > stream-json` edge. The override to 3.x was refused: the fixed stream-json is `type: module` with `src/` entry points where minio's CJS build `require`s it, and nothing proves that boot. Both ride leg one, now an ALLOWLIST (minio may import only `stream-json/jsonl/Parser.js`) in `.github/scripts/stream-json-premise.sh`, self-tested by `tests/stream-json-premise.test.sh`.

**What retires them:** minio publishing a release that moves either pin (dropping `query-string@7`, or requiring a `stream-json` at or above 3.5.0, 3.6.0 being the floor for the fourth). The ignore and the premise assertion beside it are then deleted the same day. Until then the assertions are what stop the suppressions outliving their reason: CI fails if minio ever parses a query string, if the `stringify` call site the measurement was taken on disappears, if minio starts importing a stream-json FILTER, or if the service starts calling the notification API.

**The third retirement condition originally listed is dead, not pending**: `query-string` DOES now depend on a fixed `decode-uri-component` (latest 9.5.1, on `^0.5.0`), but minio's pin is `^7.1.3` and cannot reach a 9.x, so only minio moving retires either suppression.

**Retirement is ASSERTED, not polled (2026-10-10).** The premises step audits media-service without its ignores and fails when any ignored id is no longer reported (`ignored-advisories-still-reported.sh`, `tests/ignored-advisories-still-reported.test.sh`; a registry that did not answer concludes nothing). The five hand re-checks logged here until 2026-10-09 each found `minio` still 8.0.7, `query-string: ^7.1.3`, `stream-json: ^1.8.0`.

### The frontend audit carries no ignore (2026-11-18)

`GHSA-gcqx-w48m-w2h4` (LOW, `deepmerge` <= 4.3.1) was ignored from 2026-10-28. The audit stopped reporting it (the dependency moved), `Every ignored advisory is still reported` failed as designed, and the `--ignore` was deleted on 2026-11-16. From 2026-11-17 the frontend carried `GHSA-fc5q-39xc-vjpf` (picomatch) on an asserted premise; GitHub withdrew that advisory on 2026-11-18, the same step failed, and the ignore was deleted that day ([what we ship](#the-audit-blocks-on-what-we-ship-2026-11-17)). It carries none now, and is audited at bun's default level.

### The Rust ignores live in `.cargo/audit.toml` and retire themselves too (2026-10-24)

Each of the four Rust trees carries its ignores in its own `.cargo/audit.toml`, and **each entry's
reachability statement is written there, the only copy**. Until 2026-10-24 nothing retired them:
`RUSTSEC-2026-0381` (webpki-roots) kept its entry in `frontend/src-tauri` after the advisory was
amended to call 0.26.11 unaffected, and nothing said so. The `cargo-audit` job now has the step the
bun trees have, `Every ignored Rust advisory is still reported`: every lockfile is re-audited from a
directory holding no `audit.toml`, against the database the audit step just fetched, and
`ignored-advisories-still-reported.sh` fails on an id nothing reports any more.

`RUSTSEC-2026-0387` (crypto-bigint 0.5.5, constant-time operations that may branch on secrets; fix
only in 0.7.6) turned `main` red on 2026-10-24 in all four trees. It cannot be taken by a lockfile
change: crypto-bigint 0.7 means elliptic-curve 0.14, and every p256/p384 0.13 user here is at its
newest release (jsonwebtoken 11.1.0, openmls_rust_crypto 0.6.0, webrtc 0.17.2's dtls). It is
unreachable in mls-wasm and src-tauri (one X25519/Ed25519 suite), and
**reachable in code in call-service**, whose DTLS runs P-256/P-384 ECDHE on a per-handshake
ephemeral secret - bounded by that secret living for one operation and by the SFU never having
placed a production call. The webrtc 0.21 port ([calls](frontend/modules/calls-reference.md#the-webrtc-020-port-is-a-rewrite-measured-2026-09-15)) removes that edge.

jsonwebtoken 12.0.0 (2026-11-18) moved onto elliptic-curve 0.14 and rsa 0.10, so chat-gateway's tree
reports neither `RUSTSEC-2026-0387` nor the `rsa` Marvin advisory (`RUSTSEC-2023-0071`) and carries
no ignore at all; call-service keeps `-0387` on its webrtc dtls edge alone.

`RUSTSEC-2026-0620` (curve25519-dalek, AVX-512 backend bug, 2026-11-29) turned all four trees red. The 5.0.0 copies (jsonwebtoken, webrtc) take the lockfile bump to 5.1.0. The 4.1.3 copy (ed25519-dalek 2 / x25519-dalek 2, in call-service, mls-wasm and src-tauri) has no fix and is ignored there: in 4.0.0-4.1.3 the backend is selected only on a nightly compiler, and every build uses stable (`rust-toolchain.toml` pins it for mls-wasm and src-tauri; the call-service Docker build copies only `apps/call-service`, so it uses the image's stable compiler, `rust:slim-bookworm`). call-service reached 4.1.3 only through x25519-dalek (dtls); webrtc 0.17.5 dropped that copy (2026-12-31), so its ignore was deleted and the retirement step now holds no audit.toml there. For the other two trees, lifted by ed25519-dalek / x25519-dalek on curve25519-dalek 5.

`RUSTSEC-2026-0724` (zbus 5.19.0, a D-Bus message with an unknown header field cuts the program off the bus, 2026-12-26) turned src-tauri red. No 5.x fix exists; the copy comes in through tauri-plugin-opener 2.7.3 and, via notify-rust 4.18.2, tauri-plugin-notification 2.8.0. It is ignored in `frontend/src-tauri/.cargo/audit.toml`: Linux desktop only, and the bus is the user's own session bus, so the worst case is losing notifications and "reveal in file manager" until restart. Lifted by those two plugins on zbus 6.

`RUSTSEC-2026-0486` (rustix 1.1.5, xattr functions mark unwritten bytes as initialised for a zero-length buffer) and `RUSTSEC-2026-0752` (zbus, a deadlock can stop a D-Bus service answering, both 2027-01-01) turned src-tauri red on every pull request. rustix takes the lockfile bump to 1.1.6 and the zbus 5 copy to 5.19.3; the zbus 4.4.0 copy (keyring 3.6.3 only, the Linux keystore) has no 4.x fix and is ignored beside `RUSTSEC-2026-0740`, on the same local trust boundary.

`RUSTSEC-2026-0441` (pin-utils, an "unmaintained" status warning only, 2026-11-09) is ignored in call-service on the same webrtc 0.17 edge (webrtc-util -> nix 0.26.4 -> pin-utils): no lockfile bump drops it, the webrtc 0.21 port does; re-examine by then or 2027-01-31.

**Both lifted 2026-12-22 by a lockfile bump** (webrtc 0.17.2 -> 0.17.4, Dependabot): webrtc-util left `nix 0.26` (so `pin-utils`, `RUSTSEC-2026-0441`, is gone) and dtls left p256/p384 0.13 (so `crypto-bigint 0.5.5`, `RUSTSEC-2026-0387`, is gone from call-service). The retirement step of the `cargo audit` job failed on the two dead ignores, as designed, and their entries were deleted from `apps/call-service/.cargo/audit.toml`. The mls-wasm and src-tauri trees keep `RUSTSEC-2026-0387` (still reported there).

`RUSTSEC-2026-0459` (bundled SQLite before 3.54 returns uninitialised page-cache memory for a crafted
database and `-wal` pair; fix only in libsqlite3-sys 0.39) turned the `cargo audit` job red in
`frontend/src-tauri` on 2026-11-09. No lockfile change could take it then - no released sqlx accepted
0.39 - so it was ignored there, time-boxed to 2027-01-31. **Lifted 2026-12-06** (#4503): sqlx 0.9.1
accepts libsqlite3-sys `<0.41` and tauri-plugin-sql 2.7.0 is on it, so the app's own sqlx moved to 0.9
with it (one sqlx in the lock, never two drivers on one file) and the lock took libsqlite3-sys 0.40.0
(bundled SQLite 3.54.1). The compile flags are 0.30's minus `SQLITE_ENABLE_MEMORY_MANAGEMENT`, which
0.40 removed and which is a no-op in current SQLite. The one semantic change measured: since 3.53 a
float converted to text keeps 17 significant digits (`SQLITE_DBCONFIG_FP_DIGITS`). It touches
nothing here: the schema has only INTEGER, TEXT and BLOB columns, and nothing in `src/lib/db` casts a
number to text. The same move retired `RUSTSEC-2023-0071` here: sqlx-mysql 0.9 reaches `rsa` only behind `mysql-rsa`,
which nothing enables, so `rsa` left the lock and its ignore with it.

### A merged branch that is still there was pushed back, not left behind (measured 2026-09-22)

Two specimens of a squash-merged branch still on the remote: #341 (2026-09-03, present twelve minutes after an auto-merge while #339 and #340 were already 404; a `DELETE /git/refs/heads/...` removed it with no error) and #825. Of 596 merges since 2026-09-17, exactly one branch was still there on 2026-09-22: `perf/le-blob-ne-traverse-plus-le-pont`, whose merge consumed head `9ff6d0755` (2026-09-17 19:09:28 Z) while the branch carried `4b4b5862b`, committed 22:08 Z, three hours AFTER the merge.

**GitHub re-creates a branch when something pushes to it**, so nothing failed to delete anything: the branch was deleted on merge and a workstation pushed it back (which also explains #341). The cost is not untidiness: the commit pushed there was a CHANGELOG shortening the user had asked for that evening, and it never travelled to `main` (a merged pull request does not carry another commit). **Work pushed to a merged branch is committed, pushed and unshipped, and nothing says so** - `git status` is clean and the push succeeds. The prevention is the `git branch -D` at the end of THE DEVELOPMENT CYCLE in `CLAUDE.md`: a local branch kept past its merge is the only thing that can be pushed back.

### A pre-release tag can still race a merge, between the head read and the tag

**SUPERSEDED 2026-10-30: the trigger below recurred (`v1.5.1-alpha.3`, `v1.5.1-alpha.5`) and the
bump moved off `main` - [A pre-release is pinned on its release branch](#a-pre-release-is-pinned-on-its-release-branch-decided-2026-10-30).** Kept as the record of why it waited.

Gate 2 of `.github/scripts/release-preflight.sh` refuses an alpha whose sha `main` has moved past, and a rerun re-reads the SAME tag, so it cannot rescue one. The stable half closed with #1367 (a stable ships the latest pre-release of its version on `release/vX.Y.Z` and the tag moves, see above). **Measured 2026-10-09 over every alpha `release.yml` ever ran (108, since 2026-09-03): ONE was refused for it** (`v0.18.22-alpha.3`, 2026-09-24, `main has moved past 774e1455`, which the refusal reported before anything moved, so the cost was one more alpha), and none in the fifteen days since - the other two failed alphas died of a docker build and of the iOS WASM check. The window is only preflight to the bump push (about a minute), and the refusal is clean and names its remedy, so nothing here is broken enough to re-architect: moving an alpha off `main` would change what `main` carries (the manifests' version) for a 1 in 100 refusal. **Reopen if it recurs, with `gh run list --workflow release.yml` showing a second one**, and then: let the gesture name "the release" and the machine take `main` HEAD, never a sha a human read seconds earlier - and never a rebase or a lenient gate 4, which are fallbacks.

### The last node runtime: four jest suites that will not run under bun (decided 2026-08-27, after the campaign)

npm is gone (`node --run test` replaced the one `npm test` in `ci.yml` and the one `bun run test` in the Makefile's `test-history`). What survives is the node RUNTIME: `actions/setup-node` twice in `ci.yml` (backend suites, harness self-tests) and once in `code-analysis.yml`.

**The measured blocker is one file**: `apps/chat-delivery-service/src/controllers/admin-storage.controller.mls.spec.ts` passes 8/8 under node and fails under the bun runtime, which is why CI installs, lints and builds with bun but TESTS with node. Do not collapse the two runtimes without re-running that spec.

**The work**: port four NestJS services from jest to `bun test` - `jest.fn()`/`jest.spyOn` to bun's `mock`/`spyOn`, `ts-jest` (which TypeScript 7 already could not load, see [ecosystem-convergence](ecosystem-convergence.md) section 9), the `moduleNameMapper`, the `@nestjs/testing` fixtures. Days, not hours, and it touches suites guarding MLS storage - the wrong place to discover a mock that silently stopped asserting. It waits for the campaign ladder to reach the bottom, because a test-framework migration changes what "green" means for every rung still to be taken. Until then: bun is the package manager and runtime everywhere except one test invocation, which runs on node on purpose.

### The plan page is generated where it is read (2026-11-21)

**THE DEFECT.** [plan](plan.md) is derived from the `target:` line of every
[backlog.d](backlog.d/README.md) entry by `tools/backlog-plan/plan.mjs`. From 2026-11-13 it was
COMMITTED, and `backlog-plan.test.mjs` failed a pull request whose copy was stale. Nearly every pull
request touches an entry, so every merge to `main` left the other open pull requests CONFLICTING on
`plan.md` - on 2026-11-16 alone #3676, #3678, #3683, #3684, and #3682 three times - and the
automatic merge stalled until somebody merged `main` by hand and regenerated. A queue nobody drains.
It is the conflict `backlog.d/` was created to remove from `backlog.md`, brought back by its own
index.

**WHY IT WAS CERTAIN, MEASURED.** The page lists each version's entries oldest first, and a new
entry is the youngest of its group, so two pull requests each filing one insert at the SAME line -
and git conflicts on two insertions between the same neighbours, always. Rendering the plan before
and after pairs of independent changes and merging them with `git merge-file` (292 entries, the
tree of 2026-11-16):

| Change pair | Committed page, oldest first | Re-sorted by file name, a blank line between entries | Page not committed |
| --- | --- | --- | --- |
| two pull requests each filing one P2 entry the same day (15 pairs) | **15 conflict** | 2 conflict | 0 - nothing to merge |
| random pairs, half filing an entry and half deleting one (300 pairs) | 18 conflict | 26 conflict | 0 |

**THE OPTIONS, AND WHY THIS ONE.**

- **A page conflict-free by construction** (option b: entry-local lines, file-name order, no counts)
  is not possible in a text file: two insertions between the same two neighbours conflict whatever
  the order, so a re-sort only MOVES the collisions (the second column) - and the file-name order
  would drop the owner's order (P1 first, then the oldest, 2026-11-11), which is what makes the page
  a queue. Rejected: it lowers a rate and keeps the mechanism.
- **A regeneration after the merge** (option c) is a commit onto `main`, and `main` takes no direct
  push (ruleset `22152902`). Pushing the regenerated page into every open branch instead is a bot
  healing a race after the fact - a ledger, never a fix (CLAUDE.md, "a race that heals cleanly is
  still a defect") - and a fifth visible workflow. A `merge=union` attribute is not honoured by
  GitHub's merge, and would produce a page nobody generated. Rejected.
- **The page is not committed** (option a, CHOSEN). A file no commit carries cannot conflict and
  cannot be stale in git: the conflict is not made rarer, its cause is deleted. It is the rule this
  repository already applies to the WASM and the protobuf bindings (`.gitignore`, "Generated sources
  - built, never committed": a generated file in git is a copy of the truth).

**HOW THE READER KEEPS THE PAGE.** The reader of [plan](plan.md) is an agent or a developer in a
checkout - CLAUDE.md calls it the queue - and the page is written there:

- `.husky/post-checkout` (a `git worktree add`, a `git switch`), `.husky/post-merge` (a `git pull`,
  any merge) and `.husky/post-rewrite` (a rebase, `git pull --rebase` included: a rebase runs
  `post-checkout` once, on the upstream commit, BEFORE replaying the branch - measured) run
  `bun tools/backlog-plan/plan.mjs`, silently, in about 0.4 s;
  the commit tier (`local-ci.sh plan`) rewrites it when the commit touches an entry and stages
  nothing. `husky-hookspath.test.mjs` asserts all three hooks are tracked and executable.
- **A hook never fails the git operation** (2026-11-21): with no `bun` on the PATH, or a generator
  error, each hook prints ONE stderr line (`plan.md not refreshed: bun missing`) and exits 0 - a
  failing `post-checkout` would break `git switch` and `git worktree add` for every script, and the
  page is only a copy.
- **A hook-less operation leaves a stale page, and the page says so**: `rebase --abort`,
  `reset --hard`, `stash pop`, `cherry-pick` and `restore` fire no hook. The page header carries the
  commit it was generated from and whether `backlog.d` was dirty; `plan.mjs --check` warns
  `page generated from X, HEAD is Y`; CLAUDE.md tells the reader to run the command before reading.
- **A fresh clone runs no hook** - none is armed until the install sets `core.hooksPath` - so
  `make install` (`install-frontend`, `install-hooks`) writes the page once. By hand, in any
  checkout, the one command: `bun tools/backlog-plan/plan.mjs`.
- **A pull request open when this merged and still editing `plan.md` conflicts once**
  (modify/delete) when it merges `main`: resolve with `git rm --cached docs/wiki/plan.md` - the
  file stays on disk, ignored - and commit.
- `wiki-links.test.mjs` resolves a link into `plan.md` - the `plan.md#readings-owed` links - against
  what `render()` WOULD write from the tree, so a runner, which has no copy, checks the anchors, and
  a copy that is stale on a workstation cannot make a dead link look alive.
- `backlog-plan.test.mjs` keeps every check that mattered (a target on every entry, the readings in
  the earliest version) and adds three: the rendered page lists every entry exactly once, under the
  version it targets; the `Readings owed` heading is there while readings exist; and `plan.md` is
  neither tracked nor un-ignored - recommitting it is what would bring the conflicts back.

**WHAT IT COSTS, SAID PLAINLY.** On github.com the link to `plan.md` is a 404: a human there reads
the [backlog.d](backlog.d/README.md) directory, and the owner the private tracking page the lead
republishes at every milestone (CLAUDE.md, WORKFLOW CYCLE), which is generated from a checkout like
any other reader's. No workflow file changed.

## Checks at commit, at push, and in CI only

**One light behaviour for everyone** (owner, 2026-12-16: *"Le minimum, la CI fait le reste"*, then *"Nos machines ne sont meme pas obligees de garder les controles complets si c'est inutile"*; [decisions](decisions/2026-12-16/contributors-arm-their-own-pull-request-and-the-hooks-are-light.md)). It replaces the owner's 2026-11-15 decision (everything the pull request checks is checked at commit), its 2026-11-16 corrections, and the draft/ready weights of 2026-12-16 morning: a commit that touched one line swept every package on every core (measured on 16 cores, commit tier about 11 s, the full push tier 60-90 s of which `frontend-lint` 60-88 s), and a newcomer's first push was refused for a variable only the maintainer holds.

| When | What runs | Costs |
| --- | --- | --- |
| **commit** (`local-ci.sh commit`) | oxlint and oxfmt on the STAGED frontend and service files (two threads), `cargo fmt` only for a crate that stages Rust; re-stages only what it rewrote | seconds |
| **push** (`local-ci.sh push`) | the path rules over the pushed range (doc links, plan, private-data guard, ci-definition guards, shellcheck when installed), the whole-tree scans, the lockfile and Tauri-parity guards, each touched service's `typecheck`, `frontend-lint-changed` | seconds |
| **CI** | everything, on every pull request; `CI passed` is what merges | minutes |

Every check dropped from the hooks is covered by the CI job named for it in the inventory below: the module tests of a commit (`vitest` of the touched modules, jest of the touched services) by `test-frontend-shards` and `test-typescript-backend`; the whole-tree lint, `svelte-check` and the related vitest run of a ready push by `test-frontend` and `test-frontend-shards`; the path rules a commit used to run by the same rules at push and by `test-ci-scripts`. Nothing is unchecked: a check that no CI job covered would have moved to CI first, and none was found.

**The push merges nothing any more.** It used to merge `origin/main` into the branch so the run tested what CI tests, which rewrote the contributor's history and made every push after a main move fail once ("push again"). CI tests the pull request MERGED onto the current main anyway (GitHub's merge ref) and shows a conflict on the page, so the merge earned nothing the hook needed: the range is the branch's own commits since it left main (`git merge-base HEAD origin/main`), or, for a release branch or a tag, since what the remote holds under that name. A push to `main` is refused by name.

**The denylist half of the private-data scan is local and optional.** `DOCS_PRIVATE_DENYLIST_FILE` names the out-of-repo list of infrastructure names; `none`, `docs-private-guard.test.mjs` runs its pattern half only and says on stderr that the named half DID NOT RUN (a missing FILE is still refused). **Unset is refused only on a machine that holds the private notes** - a fact read locally, the folder `../../canari-private-docs` (relative to the MAIN checkout, found through `git rev-parse --git-common-dir`, so a worktree at any depth counts) exists, and only a maintainer has it: the refusal gives the exact line, `export DOCS_PRIVATE_DENYLIST_FILE=none`, or the path of the list. Any other machine (a contributor's first push) is told the named half did not run and goes on. The push prints the same notice beforehand. A maintainer who holds the list sets the variable once; CI declares `none`. Before 2026-12-16 an unset variable refused every push, which stopped every first push of a contributor.

**The complete local plan is a command, not a hook:** `bash .github/scripts/local-ci.sh all` (`make run-ci`) runs everything a workstation can (the WASM through the machine cache, `frontend-lint`, the related vitest run, the services, the crates), for whoever wants it before a risky change. No hook calls it, and the `ready` / `ready-check` commands and the draft/ready weights are gone: a pull request is made ready with `gh pr ready`, and `CI passed` is the verdict.

### One copy of every command

Four scripts, and nothing else names a check's command:

| Script | Answers | Called by |
| --- | --- | --- |
| `.github/scripts/ci-base.sh` | WHICH commit the range is measured against (a push: the nearest green ancestor, [why](#a-green-on-main-covers-everything-since-the-last-green-2026-12-18)) | the `changes` job of `ci.yml` |
| `.github/scripts/ci-scopes.sh` | WHICH areas a range touches (`frontend=true`, the rust matrix...) | the `changes` job of `ci.yml`, and the pre-push |
| `.github/scripts/checks.sh` | HOW a check runs (`rust <crate> [step]`, `ts <svc> [step]`, `frontend-lint`, `frontend-lint-changed`, `dead-code`, `av-sync`, `frontend-test`, `frontend-build`, `mls-wasm-build`/`verify`, `lockfile-version`, `tauri-parity`) | `ci.yml`, the hooks, `local-ci.sh` |
| `.github/scripts/local-ci.sh` | WHEN a check runs locally: `commit`, `push`, `all` (`make run-ci`), and `JOB_TIERS`, the tier of every `ci.yml` job | `.husky/pre-commit`, `.husky/pre-push`, the Makefile |

`local-ci.test.sh` (in `make test-ci-scripts`) fails when a job of `ci.yml` has no tier in `JOB_TIERS`, when `JOB_TIERS` names a job that is gone, and when this section does not name every job.

### The inventory - every job of `ci.yml`

"Push" means `local-ci.sh push` runs it when `ci-scopes.sh` says the pushed range touches its area; every other row is `ci-only` or `split`, and the push names it on stderr (`CI only: ...`) so nobody reads a green push as a green pull request. Durations were measured on the Windows workstation (2026-11-15, under load; a Linux runner is faster).

| Job | Tier | Runs locally as | Measured | Why |
| --- | --- | --- | --- | --- |
| `changes` | push | `ci-scopes.sh <merge-base> HEAD` | < 1 s | the same filters, read from the same script |
| `test-rust` | CI only since 2026-11-16 evening (was push) | `checks.sh rust <crate>` per crate in scope: lockfile, fmt, clippy, task | cold, from an empty target: mls-core 165 s, call-service 117 s, chat-gateway 119 s, mls-wasm 39 s; src-tauri not measured | the gateway's Redis-backed half needs a Redis service: CI only |
| `test-typescript-backend` | split since 2026-11-23: `typecheck` at push, the rest CI only (was CI only since 2026-11-16 evening) | `checks.sh ts <svc> install typecheck` per service in scope, specs included; CI runs install, lint, format, typecheck, build, unit specs | typecheck alone, cold then warm: core 4.3 s / 4.4 s, social 11.4 s / 5.4 s, chat-delivery 11.5 s / 7.8 s, media 3.4 s / 6.3 s; whole job: core 29 s, media 28 s, chat-delivery 80 s, social 208 s | Jest runs ts-jest with `isolatedModules` (`tsconfig.json` of the services), which transpiles without types: a spec never sees a type error, and #3989 shipped TS2345/TS2493 in a scheduler and its spec. `tsc --noEmit` is the only local gate that types them, and is cheap because `incremental` is already on (a gitignored `tsbuildinfo`). The jest suites, lint and build stay CI's, named on stderr |
| `test-frontend` | split since 2026-12-16: `frontend-lint-changed` at push, the rest CI only | `checks.sh frontend-lint-changed <base>`: oxlint, oxvelte and oxfmt on the files of the range, two threads | seconds | the whole-tree lint, `svelte-check`, `dead-code` and `frontend-build` run in CI on every pull request |
| `test-frontend-shards` | CI only since 2026-12-16 (was the related tests at push) | - | - | the whole vitest suite in shards; `local-ci.sh all` still runs the related tests by hand |
| `test-android` | CI only since 2026-11-16 evening (was push) | `android-unit-tests.sh` (a JDK) | 75 s (272 tests) | - |
| `test-harness` | CI only since 2026-11-16 evening (was push) | `make test-harness` | 41 s | - |
| `test-ci-scripts` | split since 2026-11-16 evening: the whole-tree scans and path rules at push, `make test-ci-scripts` CI only (was push, by range) | until 2026-11-16 evening, `make test-ci-scripts` when the range touched a CI script; now on every push only its whole-tree scans (`control-characters`, `no-nul-in-source`, `line-endings`) and the path rules over the range; then `ratchet-not-raised.mjs` against the merge base | `make test-ci-scripts`: 43 min here without `deploy-rolling.test.sh` (the push of 2026-11-15), 46 min with it (6 min on a CI runner) | CI runs this suite on every pull request, and the push leaves it to CI, said by name on stderr (one of several places the push proves less since the evening correction). Needs `shellcheck`. **`deploy-rolling.test.sh` does not run under Docker Desktop** (the recipe reads `docker info`, prints a named line, and runs it on any other engine): it measures a Linux engine's reload timing, and here it failed twice in two runs on two different cases - its own control saw no failure from DNS-name calls, then one `ConnectionRefused` in 44502 POSTs across 450 reloads. CI, on a Linux engine, is green on it. Not diagnosed further; open in [backlog.d](backlog.d/cross-client-rig-and-test-tooling.md#p3---the-checks-at-commit-shape-is-carried-to-the-four-other-repos-and-the-ci-only-list-shrinks-2026-11-15) |
| `mls-forward-compat` | CI only since 2026-11-16 evening (was push) | `mls-forward-compat.sh` | 107 s | - |
| `security` | split | the lockfile and Tauri-parity guards at push (`checks.sh lockfile-version`, `tauri-parity`, < 1 s each) | - | CodeQL and the secret scan are GitHub services: CI only |
| `boot-nest-apps` | CI only | - | - | boots each service on PostgreSQL, Redis and an S3 endpoint |
| `test-social-integration` | CI only | - | - | integration specs on PostgreSQL and Redis |
| `test-chat-delivery-integration` | CI only | - | - | integration specs on PostgreSQL |
| `compile-android-app` | CI only | - | - | needs the Android SDK and NDK |
| `compile-ios-app` | CI only | - | - | needs macOS and Xcode |
| `test-call-service-e2e` | CI only | - | - | coturn and five headless browsers on a Linux runner |
| `dependency-ceiling` | CI only | - | - | decides on a Dependabot pull request only |
| `dependency-audit` | CI only | - | - | a verdict on the advisory databases, not on the commit; ~5 min per tree |
| `visual-shoot` | CI only, advisory | - | - | builds the demo of the base and of the head and shoots 40 screens each (headless Chrome); not part of `CI passed` |
| `visual-comment` | CI only, advisory | - | - | posts the before/after pictures on the pull request, from base code only |
| `test-miconnect-blueprints` | CI only | - | - | a full Authentik pair in Docker, in two parallel legs (fresh, upgraded) |
| `upstream-monitor-freshness` | CI only | - | - | a push to `main` only; reads GitHub |
| `ci-passed` | CI only | - | - | the aggregation of the jobs above |

### Generated artefacts, and the WASM built once per machine

Only `local-ci.sh all` builds them now. `frontend_generated` keys the WASM output on a SHA-256 of its inputs (the git trees of `frontend/mls-wasm`, `mls-core`, `mail-tls`, `rust-toolchain.toml`, the installed `rustc`, `wasm-pack`, `wasm-bindgen` and `wasm-opt`, the text of `check_mls_wasm_build`, the platform); a hit copies from the machine cache (`.github/scripts/lib/artifact-cache.mjs`: no clock, atomic stores, a per-file SHA-256 manifest verified on restore, a dirty input never cached, a cache that cannot be read is a warning), a miss builds, verifies and stores. `machine-slot.mjs` bounds the checks that use every core to the capacity `lib/slot-capacity.mjs` computes from the hardware, so several sessions running `all` do not saturate one machine.

### Hooks that cannot be skipped without anyone knowing

`core.hooksPath` is `.husky`, the tracked directory itself: `pre-commit` and `pre-push` are committed with mode 100755 and git calls them directly, so every worktree has them. `frontend/scripts/install-husky.js` (run by the frontend `bun install`) sets and asserts it; `husky-hookspath.test.mjs` asserts the value and the modes, and `assert_hooks_path` in `local-ci.sh` refuses any value but `.husky` or `.husky/_` (an older install's, said, not refused). The shared config is never written by a check: the push's own `bun install` sets `CANARI_KEEP_HOOKS_PATH=1`.

**A hook's environment is not CI's.** Git hands a hook `GIT_DIR` (and, at commit, `GIT_INDEX_FILE`), and every check inherits it: a self-test's `git -C "$scratch"` once wrote into the REAL repository (2026-11-15). `local-ci.sh` unsets `git rev-parse --local-env-vars` first, keeping only the commit's index, and `local-ci.test.sh` asserts it with a decoy and compares the real repository's config before and after.

A hook that runs but lacks its toolchain says what to install: `bun` not on PATH, a package's `node_modules` missing (with its `bun install` line). `cargo` is needed only by a commit that stages Rust, and is said, not refused, when absent (`test-rust` checks `cargo fmt`); `shellcheck` is skipped with a line when absent (`test-ci-scripts` runs it).

### The other repositories

Sky, MiGallery, Portail-etu and Le Cercle keep their hooks for now. The convergence will want the same shape - one scope script, one command script, tracked hooks - once it has run here for a release ([ecosystem-convergence](ecosystem-convergence.md#6-the-gates-and-whether-anything-runs-them)).

### Who arms a pull request: the maintainer and Dependabot by themselves, everyone else by label AND a maintainer's approval (2026-12-16)

**The owner's decision** ([decisions](decisions/2026-12-16/contributors-arm-their-own-pull-request-and-the-hooks-are-light.md)); **since 2026-12-19
a maintainer is a ROLE, not an account** ([decisions](decisions/2026-12-19/admins-arm-their-own-pull-requests.md)): a pull
request whose author has neither the `admin` nor the `maintain` role on the repository (read live) and is not Dependabot is NOT armed on opening.
It needs TWO things, both on its current head commit: **the `ready-to-merge` label**, put on by somebody
with write access (its author, when happy with the result), AND **an approval by a maintainer** (a
repository role in `MAINTAINER_ROLES`) who is neither its author nor somebody who pushed to its branch.
An `admin` is the one exception to the last rule: an admin may repair a contributor's branch and then
approve its last commit, because an admin's own commits need no approval anywhere (2026-12-17, #4969; by
role since 2026-12-19, a `maintain` approver who pushed still does not count).
A colleague with write access whose AI-written visual change was merged before anyone looked is what asked
for it. A pull request by an admin or maintain-role author, and Dependabot's, are automatic: no label, no
approval (the author's own role is the approval, and `Maintainer approval` is posted green). **The
exemption follows who PUSHED, never what the commits claim** (commit logins come from forgeable e-mails):
the `approval` step records, per head, a `Branch lineage` CHECK RUN made with the App's token (`v1;m=<1|0>;p=<pushers>`; only the App's own check runs are read) from the
`synchronize` event's sender; `m` stays 1 only while every push was a maintainer's, and a maintainer's
`opened` / `reopened` / `ready_for_review` vouches for the head. A maintainer author is exempt only on a head
whose marker, made by the App, says `m=1`; otherwise the PR is disarmed and takes the contributor path.
The same markers feed the "an approver who pushed does not count" rule. More than 250 commits, or a role or a
status that cannot be read, fail closed (`::error::`). The step judges this once and hands `exempt`,
`lineage_lost` and its head to the arming step. The App key lives only in the `automerge-app` environment (main, `release/v*`, tags `v*`, which only admins and the App may create: two rulesets); every job that mints the token declares it, asserted by `app-token-environment.test.mjs`, and the two rulesets by the morning `arming-bypass` job (`release-ref-rulesets.sh`). Reasoning and limits:
[decisions](decisions/2026-12-19/admins-arm-their-own-pull-requests.md).

**Updating a branch from main disarms it (2026-12-31).** `gh pr update-branch` makes GitHub push a web-flow merge commit, which carries no `Branch lineage` check run, so the head reads `lineage_lost` and auto-merge stays off even with `CI passed` green. The re-vouch is `gh pr ready N --undo` then `gh pr ready N`; the draft run that toggle starts fails `CI passed` by design, so read the next full run, not that one.
**No account name is written in the workflow** (owner, 2026-12-19, "Je n'aime pas le fait de hardcoder des trucs").

The label name and the roles live ONCE, in the workflow's top-level `env` (`READY_LABEL`, `MAINTAINER_ROLES`), inside a
`canari-only` region; the concurrency group cannot read `env`, so it spells the label too, and
`arm-auto-merge-app.test.sh` B37a-c asserts that no login variable exists and the two label spellings agree.

| Author | Event | Armed? |
| --- | --- | --- |
| an author with the `admin` or `maintain` role (read live), Dependabot, the App's lockfile refresh | opened, ready, push | as before: yes, no label and no approval needed. A label on their pull request does nothing, and taking the label off never undoes it |
| anyone else with write access | opened or push, **no label** | no; the run summary says "waits for the `ready-to-merge` label" |
| same | label, **no approval of the current head** | no; the summary says a maintainer has not approved the current commit yet |
| same | label put by a login with write access, then a maintainer approves | **no, until the label is put on again** (take it off and back on): an approval raises no run, see below |
| same | approval first, then the label | yes, armed by the label |
| same | label put by a login with only triage or read access | no, said in the summary: the LATEST label event decides, so a triage relabel after the author's label is not believed |
| same | label removed (`unlabeled`) | disarmed, if armed; the run also re-reads the reviews, so a dismissed approval turns `Maintainer approval` to pending |
| same | push AFTER label and approval | **disarmed**: the approval belongs to a commit, the new head has none, and a maintainer must look again (the label stays a standing yes) |
| same | approval dismissed, or a change requested after it | **nothing runs** (no review trigger since 2026-12-17): it does not disarm by itself. The maintainer takes the `ready-to-merge` label off (disarms and posts pending), or a push asks again |
| same | the approval verdict cannot be read (API error) | fails closed: not armed, disarmed, the run goes red |
| same | draft, label or not | never (the job's own `if`); taking the draft out of draft arms it when the label and the approval are there |
| same | someone with write access enables auto-merge by hand | allowed: their own explicit gesture (the `auto_merge_enabled` event leaves it alone) |
| anyone but the three automatic authors | any, merge button included | needs the `Maintainer approval` status (below), once the ruleset requires it |
| a fork | any event, label or not, approval or not | **never armed by the workflow** (2026-12-17, [below](#a-forks-pull-request-is-never-armed-the-approval-status-is-what-works-2026-12-17)); the `Maintainer approval` status follows the approval of its LAST commit and a maintainer merges it with GitHub's button. A review event from a fork skips the job (read-only token): no red run |
| anyone | the pull request touches the owner's files | never, label and approval or not |
| an author with triage or read access | any | never: the author check refuses them first |
| any other label | `labeled` / `unlabeled` | the approval, mint and guard steps are skipped (and nothing is cancelled anyway) |

**Who may put the label on.** The author, or anybody else with write access to the repository (the same
people who could enable auto-merge by hand): the label is believed only when its latest `labeled` event
was made by a login with write, maintain or admin access (`issues/<n>/events` and
`collaborators/<login>/permission`). **Write access is a trust granted by the maintainers**, one by one
(see [CONTRIBUTING](../../CONTRIBUTING.md)); the label and the status below guard against an accident, and
they are not a defence against somebody the maintainers trusted with write access.

**What a triage user can cause: nothing more than before.** Triage access can label any pull request, and
the rule above makes that label worthless: a triage user can neither arm someone's pull request nor their
own. Taking the label off is allowed to them, and only disarms. An unreadable label history fails the
run, arms nothing and disarms.

**The approval, judged once and used twice ("Toujours", same day).** The step `Judge the approval of the
current head` is the FIRST step of the arming job (not a fifth visible workflow, no checkout). It reads
the REVIEWS THEMSELVES, never the status it posts, and does two things with the one verdict: it posts the
commit status **`Maintainer approval`** on the head (`success` for the three automatic authors - "not
needed" - and for a valid approval; `pending`, never red, otherwise), and it hands the verdict and the
head it judged to the arming step through its outputs. That step arms only on `true` for the SAME head it
arms, and the direct merge of an already mergeable pull request is inside that step, so **the arming and
the direct merge wait for the one function**. **A review raises no run** (2026-12-17): the `pull_request_review` trigger was removed because every run it raised ended in `startup_failure`
(no job, no message) whatever the file said - on #5005 a minimal file at `arm-auto-merge.yml` failed on that event while its byte-identical copy at another
path ran, so the cause is that workflow's identity on GitHub's side, not its content, and the file cannot fix it. So the label, not the approval, re-judges the arming:
approve the last commit, THEN label (or relabel).
**The decision is a function of the STATE, never of the event**: last label event `unlabeled`, or a verdict that is not `true`
(or a label put by a triage account) = disarm if armed; never labelled = a writer's own arming is left alone. And **nothing is
cancelled** (`cancel-in-progress: false`; GitHub keeps the newest pending run, which reads the state after every older one):
a cancelled run could be the one about to disarm, and its successor, seeing the label already gone, would do nothing. That
queued run is also the re-check after an arming: any label, review or push that lands after the verdict raises its own run,
which runs after the current one and disarms if the state changed. It also removes the case of an old head's review run
cancelling the owner's push run. The
rules: the latest review of each login that says something counts (a comment changes nothing); it must be
`APPROVED`, on the head commit as read NOW; by a login other than the author and other than anybody who
authored or committed a commit of the branch (a maintainer who pushed reviews their own work); whose
repository `role_name` is in `MAINTAINER_ROLES` (`admin maintain`, the roles, not a list of logins: the
yearly handover is a settings change). A dismissed approval, the same maintainer's later change request, a reader's or a plain
write account's approval do not count. **A change request by ANOTHER maintainer does not cancel an approval**: only the
approval of the head is read, so the second maintainer must dismiss or review again (a known limit, stated rather than hidden). An approver whose role cannot be read is skipped and said, and does
not hide another valid one; if no valid one exists the verdict is `unknown`, which fails closed. The step
is not named like the context it posts, so a green job can never satisfy the required check.
`maintainer-approval.test.sh` and `arm-auto-merge-app.test.sh` (B39) pin each case and a mutation of each
gate. The review runs of Dependabot's pull requests and of forks are skipped (no secrets, read-only token).

**The exact ruleset change (the owner makes it, after this merges and after one pull request showed the
status on its head).** Ruleset `22152902`, rule "Require status checks to pass": ADD the context
`Maintainer approval` beside `CI passed`, with no integration restriction (a commit status carries
none):

```
gh api repos/emse-students/canari/rulesets/22152902 --jq '.rules[] | select(.type=="required_status_checks")'   # read first
# then PUT the same ruleset with required_status_checks += {"context": "Maintainer approval"}
```

Do NOT turn on "Require approvals" there: it would block the owner's own pull requests. **Until that
change is made**, the arming is the only gate: a contributor's pull request is armed only with the label
AND the approval, but nothing stops a person with write access from pressing the merge button, and the
App's direct merge reads the same verdict as the arming, not the ruleset. **Pull requests already open at
that moment** carry no such status on their head, so the ruleset would hold them at "Expected": close and
reopen each (the `reopened` event posts it), or post it by hand for an exempt author
(`gh api repos/emse-students/canari/statuses/<head sha> -f state=success -f context="Maintainer approval"
-f description="Not needed: an automatic author"`). A fork's pull request gets the status from its `opened`, `synchronize`, `reopened` and `labeled` runs like any other (see below). Pull
requests opened by a workflow with `GITHUB_TOKEN` raise no event and would never get the status: none
exists (the lockfile refresh opens its own with the App token, which raises it).

The file has no checkout, as before. For the sibling repositories (the workflow is shared through the
`canari-only` markers that `tools/ecosystem-shape` cuts before comparing) the gate stays Canari's until
they adopt it: [ecosystem-convergence](ecosystem-convergence.md).

### The App token is minted per step, with the permissions that step needs (2026-12-20)

`actions/create-github-app-token@v3` mints a token with EVERY permission the `canari-auto-merge`
installation holds unless a `permission-<name>:` input narrows it (inputs read in the action's own
`action.yml`). Every mint therefore names what it needs, and `app-token-permissions.test.mjs` (in
`make test-ci-scripts` and `local-ci.sh`) fails on a mint that names none, so a new one cannot
quietly inherit the whole installation. The installation itself should hold: contents, pull requests
and checks write, metadata read, environments read (for the dev-environment check, #5041), and
`workflows` write only if the arm step proves it needs it (see below).

| Mint (file, job) | Why it mints | Inputs |
| --- | --- | --- |
| `release.yml` `bump` | pushes `release/vX.Y.Z` and the stable's tag | `permission-contents: write` |
| `release.yml` `land` | one commit on `main` through the ruleset bypass | `permission-contents: write` |
| `release.yml` `notes` | PATCHes the release body | `permission-contents: write` |
| `scheduled.yml` arming-bypass | reads the four repositories' rulesets | `permission-contents: read` (+ `permission-environments: read` once #5041 merges, an owner-only PR) |
| `scheduled.yml` cargo-lock-refresh | pushes the lock branch and opens its pull request | `permission-contents: write`, `permission-pull-requests: write` |
| `arm-auto-merge.yml` arm step | arms and disarms merges, reads checks | OWNER-ONLY FILE, not narrowed yet: it should get `permission-pull-requests: write`, `permission-contents: write`, `permission-checks: read` (add `permission-workflows: write` only if merging a pull request that edits `.github/workflows/*` is refused without it; unmeasured). `PENDING_OWNER` in the test names it |

**Why `bump`, `land` and `notes` carry no `workflows` scope.** GitHub refuses a push from an App
without `workflows` only when a commit it NEWLY creates changes a path under `.github/workflows/`.
(1) `bump` pushes the commit the release was cut at (already reachable from `main`, so not new) plus
ONE bump commit built by `git add -u` after `bump-app-version.sh`, which writes manifests, version
files and the changelog and names no workflow path (asserted by the test). The tag push creates no
commit. (2) `land` commits what `land-release.sh` writes: the same script, or the folded changelog.
(3) `notes` calls the releases API, which needs `contents: write` and no more. Evidence from history:
no commit authored by the App touches `.github/` over its last 300. If a future bump ever edits a
workflow file the push is refused loudly (a red `bump`), never silently; the fix is then to add the
scope to THAT mint and a row above, not to widen the others.

### A fork's pull request is never armed; the approval status is what works (2026-12-17)

**Decision**: [decisions](decisions/2026-12-17/a-forks-pull-request-is-never-armed-the-approval-status-follows-the-last-commit.md).

**Before approving a fork's workflow run, read what it changes under `.github/`.** An approved fork pull request runs the FORK'S OWN `ci.yml`, which may name any label in a `runs-on`; since the test runners were removed (2026-12-24) no label of ours reaches a box, but a maintainer still reads a fork's workflow changes before approving (a diff touching `.github/` is never approved).
Since `Maintainer approval` became a required status, a fork's pull request (a student without write
access) needed an admin bypass, because the job skipped forks and never posted it. **The rule, in one
sentence: a fork's pull request is never armed by the workflow, whatever its files or labels; the status
follows the approval of its LAST commit, and a maintainer merges it with GitHub's button.**

- **What runs.** The job runs on a fork's `pull_request_target` events (base context: secrets, a
  write-capable token) with NO checkout and nothing from the pull request interpolated (`IS_FORK` is a
  boolean comparison of two repository names). The `approval` step reads the reviews through the API and
  posts `Maintainer approval` on the head it read: `success` only for an approval of that very head by a
  maintainer who is neither the author nor a pusher, `pending` otherwise. A fork is never exempt (the
  owner's login included). No review event runs this job (see above): the status is refreshed by the next `synchronize`, `labeled`,
  `unlabeled` or `reopened` run, which is why the maintainer labels after approving (steps below).
- **A push after the approval drops it.** The `synchronize` run posts `pending` on the new head and the
  old head's `success` stays on the old commit: the new head has no approving status, so GitHub's merge
  button, or an auto-merge enabled by hand, WAITS for a new approval. (`maintainer-approval.test.sh`
  pins that a review of another commit counts for nothing and that the status is bound to the head read.)
- **The guard.** For a fork the guard step reads the owner's files first, for every author (refuses and
  disarms), then stops: `armable=false`, nothing is armed or disarmed. A maintainer's own
  `Enable auto-merge` on a fork is therefore left alone unless the owner's-files guard refuses.
- **The label refreshes the status on a fork; it merges nothing.** A review event from a fork cannot run
  the job (read-only token, no secrets), but the `labeled` event can, and it runs the `approval` step.
  Hence ONE gesture, the same as for a contributor's branch, as numbered steps for the maintainer:
  1. read the pull request, tests and scripts included, and **approve its LAST commit**;
  2. **add the `ready-to-merge` label** (remove it and add it back if it is already there);
  3. wait for `Maintainer approval` to turn green: the run summary says "approval found, you can merge
     now", or "no approval of this commit yet, approve and put the label again";
  4. merge with **Squash**, or "Enable auto-merge" (it waits for `CI passed`).
  The owner's own pull request from a fork needs another maintainer's approval too (nobody approves
  their own, and a fork is never exempt).
- **Why not an allowlist of paths** (tried on #4986, dropped the same day). Three reviews each found a
  path that weakens a gate through an allowed prefix (guard helpers such as `lib/styles/markupTree.ts`, an
  added test rewriting a shared snapshot); a list of "safe" paths can never be complete, and a human who
  reads the diff is the only complete check.
- **For the maintainer: approving means having read the tests and the scripts too**, because they run in
  CI and later on our machines (`main` is tested after the merge, and `scripts/`,
  `tools/` and workflows run with the owner's reach). A fork's workflow changes need the owner's hand, as
  the owner's files always did.
- **Withdrawing an approval on a fork**: dismiss the review (or request changes), THEN remove and add
  the label back: the `labeled` run re-reads the live reviews and posts `pending`. Until then the status
  still says `success` on that commit, so do not merge. (Re-running the latest run does not work: after a
  review there is no run to re-run: only a label event refreshes it.)
- **First-time contributors** need a maintainer's click on "Approve and run workflows" before `ci.yml`
  starts on their first pull request; that click is the CI's, and no part of the arming.
- **Who can enable auto-merge or merge** (read from the ruleset on 2026-12-17, nothing changed): the
  repository allows auto-merge (`allow_auto_merge: true`); ruleset `22152902` has no restriction on who
  enables it, so any account with write access or more may click "Enable auto-merge" on a fork's pull
  request, and it merges (squash is not forced: the three methods are allowed, so say "Squash") when `CI passed`
  and `Maintainer approval` are both green on the head. The "Squash and merge" button itself is available at
  once only to the bypass actors (the admin role, and the arming App): a maintainer who is not an admin
  gets "Enable auto-merge" and waits for the checks, which is the intended gesture.
- **Not provable without a real fork**: that the base token can post a status on a fork's head SHA (it
  is documented to work: statuses attach to the commit); the first fork pull request is the test.

### The repository policy that lets `pull_request_target` run (2026-12-02)

**What broke.** GitHub began blocking `pull_request_target` by default in public repositories. From
2026-12-02 23:01Z every `arm-auto-merge.yml` run ended in `startup_failure`, so no pull request was
armed and nothing merged by itself. The workflow file was untouched; the event was refused before any
job started.

**The fix is a repository setting, not a file.** One Actions policy per repository, created with
`POST repos/<owner>/<repo>/actions/policies` and the header `X-GitHub-Api-Version: 2026-03-10`:

- name: "Allow pull_request_target for arm-auto-merge only";
- applies to the workflow path `.github/workflows/arm-auto-merge.yml` and to no other workflow;
- one rule, `restrict_action_events`, with `allowed_events` set to `[pull_request_target]`.

It exists in canari, Sky, MiGallery and refonte-portail-etu (the four repositories that carry
`arm-auto-merge.yml`; Le Cercle is on GitLab). The allowlist is the point: the event stays refused
for every other workflow, which is what the new default protects against.

**Verify it** (read-only): `gh api repos/<owner>/<repo>/actions/policies -H "X-GitHub-Api-Version: 2026-03-10"`
must list that policy. A repository that loses it (recreated, settings reset) goes back to
`startup_failure` on every pull request, and the checks list looks merely idle: look at the
`arm-auto-merge` run, not at the absence of one. The policy lives outside the tree, so a repository's
own CI cannot see it; [ecosystem-shape](../../tools/ecosystem-shape/README.md#what-it-does-not-assert-yet)
is the tool that reads all four and records that it does not yet assert it.

## Notable CI gotchas

- **A CONFLICTING PR PRODUCES NO `pull_request` RUN, AND THE CHECKS LIST STILL LOOKS BUSY.** The `pull_request` event is computed against the MERGE ref; with a conflict GitHub cannot build one, so `CI` is never queued - not red, not skipped, simply never created. `arm-auto-merge` is `pull_request_target`, evaluates against the base, and runs anyway, so one green row sits there while nothing tests the code. PR #525 waited twice and survived a close/reopen before the state was actually asked for. `gh run list` returning nothing is an ANSWER: read `gh pr view <n> --json mergeable,mergeStateStatus` (`CONFLICTING` / `DIRTY`), then rebase on a freshly fetched `main` and `git push --force-with-lease`.
- **`CHANGELOG.md`'s `## [Unreleased]` heading WAS an anchor every fix wrote to, so two PRs opened the same day conflicted by construction** - #837 and #838 did exactly that (2026-09-18). The first answer, `CHANGELOG.md merge=union` in `.gitattributes`, was verified with `git merge-file --union` and **never worked where it mattered: GitHub ignores `.gitattributes` merge drivers when it computes mergeability and squash-merges a PR.** Measured 2026-09-24 on #1067: `git merge-tree origin/main HEAD` merged clean locally while GitHub reported `CONFLICTING`. The anchor is gone instead: each PR adds its entry as a file in `changelog.d/`, the stable bump folds them under `## [X.Y.Z]` and deletes them ([changelog.d/README.md](../../changelog.d/README.md)), and `.github/scripts/tests/docs-merge-artefacts.test.mjs` fails a PR that writes under `[Unreleased]`. **A merge behaviour verified with local git is verified for local git** - the platform that performs the merge is the one to measure.
- **A Tauri plugin's JS package and its Rust crate must agree on major.minor, and only a RELEASE used to discover when they did not.** The CLI refuses to build (`tauri-plugin-log (v2.8.0) : @tauri-apps/plugin-log (v2.9.0)`), but nothing else in this pipeline compiles the Tauri app, so an ordinary `bun install` that re-resolves the JS half lands green and kills the next tag - it took out Android Release and AppImage Release on v0.14.6, while iOS Release passed because its path never runs the check. `frontend/scripts/check-tauri-plugin-versions.mjs` (step `Guard the Tauri JS/Rust version parity` in `code-analysis.yml`) now compares the two committed files on every run. Fix the Rust side with `cd frontend/src-tauri && cargo update -p <crate>`.
- **Recorded flake, not reproduced:** `chat-delivery-service` failed one test in one of five local runs on 2026-08-31; if it recurs, capture the suite name first and do not widen the dependency ceiling to feel safe.
- iOS `altool` can exit 0 while output says `UPLOAD FAILED` - the workflow greps for failure markers in the transcript.
- Android Play API rejects `changesNotSentForReview` post-launch - never include this flag.
- `workflow_run` triggered off a release-triggered workflow must NOT have a `branches` filter (GitHub silently drops them).
- The pre-commit hook formats the STAGED files only and re-stages what it rewrote; the pre-push refuses a dirty tree outright ([the tiers](#checks-at-commit-at-push-and-in-ci-only)).
- Never assert a wall clock in a test. An unseeded generator with rejection sampling once drew 31s against a 15s budget on a runner and took CD down: seed the input, and let the `it` timeout guard non-termination.
- **`gh run rerun` replays the workflow FILE as it existed at that run's ORIGINAL trigger, never the current one on `main`.** Fixing a workflow bug and re-running the failed run will silently re-run the old, broken definition - confirmed on the v0.14.5 iOS recovery, where the rerun's step list was missing a step added by the fix. Only a fresh trigger (`workflow_dispatch`, or a new event) resolves the current file.
- **`softprops/action-gh-release` is no longer used in this repository, and this is why.** It can 403 with `Resource not accessible by integration` pointing at `update-a-release`, on its OWN second, `github.ref`-shaped lookup - after it has already found the release by `tag_name`. First seen for `refs/heads/main` under `workflow_dispatch` (where `github.ref` is the branch, not the tag). **The tag variant then cost Apple a whole release**: on the stable `v0.16.0` the iOS arm was refused with `Contents: write` granted and printed by the runner, on `refs/tags/v0.16.0` under a `release` event, and the re-run reproduced it - while the Android arm's identical step succeeded on the same release 24 minutes earlier, and on every stable since. The cause of that refusal is unexplained and now unanswerable, which does not matter: **attaching a file to a release needs no release UPDATE**, so both arms use `gh release upload "$TAG" ... --clobber`, one call, creating nothing when the release is absent. `release-chain.test.sh` refuses an `uses:` in either step.
- **`github.event.pull_request.author_association` skips a real collaborator whose ORGANISATION MEMBERSHIP IS PRIVATE, silently and every time.** `arm-auto-merge.yml` used to gate on `contains(["OWNER","MEMBER","COLLABORATOR"], author_association)`. Measured on #709: `gh api repos/.../pulls/709` answered `author_association: "MEMBER"` and `gh api repos/.../collaborators/<login>/permission` answered `admin`, queried seconds apart with a token that can see private membership - while the WEBHOOK payload the `if:` reads is computed without that visibility, so it fell back to a value outside the three names and the job's `if:` was false. A private membership setting is a choice about the author's own profile, unrelated to their access to the repository, so it cannot be what decides arming. The fix asks the real question directly, in a step (not the job-level `if:`, since that cannot make an API call): `gh api repos/$REPO/collaborators/$AUTHOR/permission`, gating the merge step on `admin`/`maintain`/`write` (Dependabot still by name). `release-chain.test.sh` now refuses `author_association` to come back.
- **A DRAFT RUN COULD CANCEL THE ARMING, BECAUSE BOTH SHARED ONE CONCURRENCY GROUP.** Measured on #1259 (2026-09-30): a push and `gh pr ready` in the same second queued a `synchronize` whose payload still read `draft: true` and a `ready_for_review`; `cancel-in-progress: true` kept one of them, and the one it kept skipped on the draft guard. The pull request sat with `CI passed` green and nothing armed, and `gh run rerun` of the cancelled run armed it. The group now ends in `-${{ github.event.pull_request.draft }}`, in all four repositories, so a draft run can only cancel another draft run; `release-chain.test.sh` asserts it.

## Self-hosted runners removed (2026-12-24)

**Decision (owner, 2026-12-24):** *"Je te dis que nos machines servent à gagner du temps. Si elles ne gagnent pas de temps, on désactive. définitivement."*

**Measured.** With the repository variable `CANARI_SELF_HOSTED` on, the two `canari-pve` test runners queued CI for over 3 hours on 2026-12-24 (each takes ONE job at a time, 17 runs were waiting). On GitHub-hosted runners, free for this public repository, the same queue drained within the hour. The switch was set to off at 20:52 UTC, then the path was deleted.

**What is gone.** `ci-runner.sh` (the router), `ci-box-load.sh` (the queue reader), `box-cleanup.sh` and their self-tests; the `runner` output of `changes`, the `runner` input of `code-analysis.yml`, the cleanup step of every routed job. Every job of `ci.yml` and `code-analysis.yml` now says `runs-on: ubuntu-24.04` literally.

**What guards it.** `.github/scripts/tests/no-self-hosted-ci.test.mjs`: no job of `ci.yml`, `code-analysis.yml` or any other `workflow_call` library may name `canari-pve`, read `vars.CANARI_SELF_HOSTED` or run on a self-hosted label. The ONLY self-hosted runs-on left are the estate's deploy and monitor jobs (`serve-dev.yml`, `serve-prod.yml`, `scheduled.yml`), on the bare `self-hosted` label, a different machine and a different purpose ([Self-hosted runner](#self-hosted-runner)).

**Leftovers removed (2026-12-29).** `apt-install.sh` lost its self-hosted branch (and its self-test cases), `build-mls-wasm` its apt fallback for a runner without clang, and three comments naming a self-hosted CI box were reworded. Every remaining `self-hosted` is the deploy and monitor runner.

**Not reopened without a measurement.** A test box is worth having only if it SAVES wall-clock time against hosted on the same day's queue; the earlier numbers (2026-12-17, routed jobs starting in 2-135 s) held only while the boxes were idle.

The audit trees install with `--ignore-scripts` (a pull request's postinstall does not run there; `bun audit` reads `bun.lock`, so it is unaffected: a project with lodash 4.17.15 installed that way still reports its five advisories).

## `bun install` stalls, then fails with "Fail extracting tarball" (2026-12-03)

**Symptom.** `error: Fail extracting tarball for "<pkg>"` or `error: Integrity check failed for tarball: <pkg>`, in a different job each time (the audit trees, `Test Frontend` shards), always after `bun install` sat silent for **exactly 5, 8 or 9 minutes**, and always green on a rerun. Nine runs between 2026-12-02 07:37Z and 2026-12-03 09:39Z (46833358589, 46851539169, 46913808036, 46926221895, 47031752339, 47031778977, 47031785950, 47033909934, 47076495796); none in the 250 failed runs from 2026-11-26 to 2026-12-01. The packages differ (oxlint and its `-gnu` AND `-musl` bindings, `@rolldown/binding-linux-x64-musl`, `@lucide/svelte`, `mediabunny`, `@angular-devkit/schematics-cli`, `@inlang/paraglide-js`): never one package, never one tree.

**Cause.** A registry download cut short or stalled, which bun 1.4.0 (pinned since 2026-08-27) neither retries nor classifies: the dropped connection surfaces as an extraction or integrity error after the idle timeout. Fixed upstream after 1.4.0: oven-sh/bun#40063 (merged 2026-08-22, a body cut short by the connection is a failed download, in 1.4.1) and #45460 (2026-10-16, retries starting at 50 ms), tracked by #26879 and #39972. Bun fetches only the binding matching the host, and a `-gnu` binding failed the same way as the `-musl` ones, so the libc is a red herring.

**Refuted: a shared or half-written cache.** Every failed job logged `Cache hit for: bun-tw6RmwqZSA0Bnj0yIUzvSupv0Nk=` with `~34 MB (35658635 B)`: the SAME key and size in all nine, and in the green jobs. That cache is `setup-bun`'s copy of the bun binary (`Using a cached version of Bun`), not a package cache. Nothing in the repo restores a package cache for `bun install`, so every install downloads from registry.npmjs.org and no entry can be shared mid-write. The runner image (`ubuntu-24.04` 20261122.23.1) and `.bun-version` did not change, so what changed on those two days is the network path, and the defect is bun's handling of it.

**Fix.** `.bun-version` 1.4.0 -> 1.4.5, the pin CI reads. The service Dockerfiles already pin `oven/bun:1.4.5-alpine` (the rolling fixture pins 1.4.3) and had run 1.4.5 with `--frozen-lockfile`, which is evidence for this bump. No retry loop: the retry belongs to the installer, which now has it. **What would refute this:** a stall on 1.4.5 with a retry line before the failure would put the blame on the network, and the next step would be a registry mirror.

## apt on a hosted runner reads Ubuntu's archive only

`.github/scripts/apt-install.sh` installs every system package the Linux jobs need, and all of them come from Ubuntu's own archive. **apt is pointed at the Ubuntu sources only, an allowlist:** before the first `update`, every file in `sources.list.d` that names neither an `ubuntu.com` host nor the runner's mirror list (`mirror+file:/etc/apt/apt-mirrors.txt`) is set aside (`.disabled`) and logged by name.

**The first allowlist (#4842) set Ubuntu itself aside, on 2026-12-14.** The runner image's own `ubuntu.sources` names no host, only `URIs: mirror+file:/etc/apt/apt-mirrors.txt`, so it was moved with Microsoft's, and every job that ran the script failed with `Unable to locate package cmake`. The script was then tested only with `bash -n` and shellcheck, which cannot see that. `apt-install.test.sh` (in `make test-ci-scripts`) now runs the allowlist over the source formats the runner ships: the mirror-list `.sources`, a host-named `.sources`, a `.list`, Microsoft's, and a host in a comment. A mutation back to the first predicate fails it.

The allowlist has two causes:
- **2026-11-11:** `azure.archive.ubuntu.com` did not resolve three times. Retries cover a blip, and a mirror that stays dark is rewritten to `archive.ubuntu.com`.
- **2026-12-13:** `packages.microsoft.com`, a repository the runner image ships and nothing here uses, answered 403. The `update` exited 100 on both attempts and failed "Test Rust (Frontend Mail TLS)" on #4833, because the mirror rewrite touched only the Ubuntu hosts.

A source nothing installs from can only fail a job, never help one. **What would refute this:** a package that needs a third-party source. It would fail with the set-aside file named in the log, and the fix would be to keep that one source by name.

## See also

- [`development.md`](development.md) - Local dev workflow, Makefile targets
- [`infrastructure/docker.md`](infrastructure/docker.md) - Docker Compose setup
- [`infrastructure/MIGRATION.md`](../../infrastructure/MIGRATION.md) - Server bootstrap and migration guide
