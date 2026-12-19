# The dev environment (`dev.canari-emse.fr`)

A second, complete Canari estate, running on the SAME machine as production, reachable at
`dev.canari-emse.fr`. Its purpose is to be the place where a change can be observed before members
see it - and, specifically, to be the only honest rehearsal ground for the class of failure that took
production down on 2026-09-01, when an auto-merged `postgres 15-alpine -> 18-alpine` refused
production's data directory.

This page is the only copy of how the environment is put together. The decisions behind it - taken
with the user on 2026-09-01 and marked not to be re-litigated - are in
[backlog](../backlog.md); the merge-ceiling half is on [cicd](../cicd.md); the cookie half is on
[sessions](../sessions.md).

**THE ESTATE IS LIVE.** Since 2026-09-02, `https://dev.canari-emse.fr` serves the dev estate and
nothing else. Four statements were taken together, and each answers a different question:

| Measurement | What it settles |
| --- | --- |
| `https://dev.canari-emse.fr/api/version` -> `build: "dev.6c94f20"` | the name reaches DEV, and the request went through the database |
| `https://canari-emse.fr/api/version` -> `build: null` | production is untouched and still reports no build, by decision |
| 11 of 11 containers up in project `canari-dev` | nothing is crash-looping behind the name |
| the "Environnement de test" banner renders on dev and NOT on production | a human cannot mistake one for the other, which matters because dev runs unreleased code |

`vars.DEV_ENVIRONMENT_ENABLED` is `true`, so every dev job runs and **a failed dev deploy blocks
production's** - that is the ordering's whole point, and `gh variable set DEV_ENVIRONMENT_ENABLED
--body false` is the escape. Every default in this file is still chosen so that ABSENCE reads as
production.

---

## 1. What keeps it apart from production

Two independent mechanisms, and the distinction matters because only one of them is enforced by
Docker.

**By compose project - structural.** The estate is deployed as the compose project `canari-dev`
against [`infrastructure/docker-compose.dev.yml`](../../../infrastructure/docker-compose.dev.yml);
production is the project `infrastructure`. A compose project gets its own network and its own named
volumes, so a dev container cannot resolve a production service by name and cannot mount a
production volume. This is not configuration a value can get wrong.

**AND UNTIL 2026-09-01 THE SENTENCE ABOVE WAS FALSE, WHICH IS THE WORST DEFECT THIS FILE HAS HELD.**
A compose project with no top-level `name:` is named after the DIRECTORY its file sits in - and both
deployed compose files sit in `infrastructure/`. Neither declared one. So the dev file, run the
obvious way with `-f` and no `-p`, would have joined production's project: dev's `postgres_data`
resolves to `infrastructure_postgres_data`, which was THEN production's live database (measured on the
server: `infrastructure_postgres_data`, `infrastructure_redis_data`, `infrastructure_garage_data`),
and dev's network to production's network. The isolation was one forgotten flag away from being
nothing at all, and "pass the right flag" is not a property of a system - it is a thing somebody
remembers. Both files now carry their own `name:`, production's pinned to the value it already has
so that moving the checkout can never rename the project and orphan every volume.
`compose-wiring.test.sh` asserts that each deployed file declares one and that no two agree.

**By value - conventional.** Every `${...}` in the dev compose file is filled from the dev
environment's own secrets: its own `JWT_SECRET` (so a token minted by one environment is refused by
the other), its own Garage keys and bucket, its own Authentik client. Beyond those, the file is
deliberately identical to production, so that a difference in observed behaviour is never explained
away by a difference in configuration.

### The isolation is per PROJECT, not per HOST - one daemon carries both estates

Neither mechanism above separates the two estates from anything the *host* does to Docker. **They
share one daemon, and 23 containers across two projects go down together when it restarts.**
Measured 2026-09-02: an `apt-get upgrade` on the box pulled 12 `docker`/`containerd` packages, which
restarted the daemon, which restarted every container in both projects at once - all 23 came back
`Up 27 seconds`, and the public site returned `502` for about thirty seconds in between.

This is not an argument against the upgrade, and nothing here needs changing. It is a limit on what
the two mechanisms above claim: **dev cannot corrupt production's data, and dev cannot take
production down - but the host can take both down in one gesture, and no compose-level property
prevents that.** Anything that reasons "the dev estate is isolated, so operating on it is safe"
must exclude host-level operations from that sentence. The consequence for scheduling unattended
host upgrades is in [backlog](../infrastructure/host-updates.md#the-owners-three-old-vms-are-ignored-on-purpose-2026-10-24).

### The two host ports that differ, and why only two

Production publishes **no** host port for any internal service - it uses `expose:`, which is
container-side only. So there is nothing for a second project to collide with, and the offsets the
first version of this file carried were unnecessary. Exactly two bindings differ:

| | production | dev | why it is published at all |
|---|---|---|---|
| `edge` (the frontend's until 2026-10-17, [cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)) | `FRONTEND_HOST_PORT`, loopback only | `3080`, loopback only | the host nginx reaches Nginx through the host |
| `garage` API / admin | `19010` / `19011`, loopback only | `19100` / `19101`, loopback only | tooling (`garage` CLI) attaches from the host |

Two details the compose files do not say plainly. Production's frontend port is `8080` on the BOX but
`${FRONTEND_HOST_PORT:-80}` in `docker-compose.prod.yml` - the value comes from the generated `.env`,
so reading the file alone gives `80`. And production binds it on every interface while dev binds it
to `127.0.0.1`; dev is the stricter of the two, deliberately, since nothing but the host's nginx has any
business reaching it.

**ALL THREE ARE `computed` MANIFEST ROWS, AND THAT IS THE ONLY DISPOSITION THAT WORKS HERE.** The
first bootstrap could not bind any of them, because `deploy.yml` had set them in dev's `.env` with an
"add if missing" default - `grep -q '^FRONTEND_HOST_PORT=' .env || echo FRONTEND_HOST_PORT=3080` -
which can never fire: `render-env.sh` COPIES `infrastructure/.env.example` and then upserts the
manifest rows over it, and the template declares all three keys with production's values. Dev
therefore asked for `8080`, `19010` and `19011`, the ports production's own containers hold on the
machine both estates share. A `computed` row runs inside the render, before the template can decide,
so it is the only place a per-estate port can be set. The test that covers it renders BOTH
environments and asserts the RENDERED value - the previous one compared the four DECLARATIONS to
each other and they agreed, unanimously and wrongly, the deciding value living in a fifth file none
of them was compared against.

**A CONTAINER-SIDE ADDRESS IS NEVER OFFSET.** The version of the dev compose file replaced on
2026-09-01 had never worked, for exactly this reason: it applied the host offsets to the container
addresses too - `redis://redis:6380`, `postgres://...@postgres:5433/auth_db`,
`http://core-service:3112`, `DB_PORT: "5433"`. Inside a compose network a service answers on the
port it LISTENS on; the number left of the colon in `ports:` exists only on the host and is
invisible to peers. Every one of those URLs pointed at a closed port.
[`compose-wiring.test.sh`](../../../.github/scripts/tests/compose-wiring.test.sh) now derives the
service list from the compose file itself and fails if any internal URL names a port the target does
not listen on.

### Resource ceilings, not reservations

`x-dev-limits` caps every dev container at 1 CPU and 768 MB. Dev shares a host with production, and
the point of the cap is that a dev container which misbehaves cannot starve the estate real members
use. It is a ceiling deliberately, not a reservation: dev must never hold capacity production is
short of.

---

## 2. Dev runs in production mode, and that is the whole point

Six services in the dev compose file set `NODE_ENV: production` - the four NestJS ones plus
`frontend` and `frontend-ssr` - and each is PINNED there rather than inherited from `.env` the way
production allows. Dev is a live HTTPS environment behind the same Cloudflare edge (a proxied record straight to the school host since 2026-11-28, no longer a tunnel) and the same Nginx as
production; running it in development mode would make it a different program, which defeats the
reason it exists.

That has one consequence worth stating, because it was a defect before it was a rule. The refresh
cookie's `Secure` and `SameSite` attributes used to be chosen per request, by sniffing the `Origin`
header - so an environment that forgot to declare itself would have issued the refresh cookie
without `Secure` over HTTPS. The attributes are now a deployment fact, read once at construction
from `ALLOW_INSECURE_COOKIES`, which has **no default**: with `NODE_ENV=production` the value `true`
is a startup ERROR, and with any other `NODE_ENV` an unset value is also a startup error. The only
place `true` belongs is [`infrastructure/local/docker-compose.yml`](../../../infrastructure/local/docker-compose.yml),
the plain-HTTP local stack. The reasoning is on
[sessions](../sessions.md#the-cookies-own-attributes-are-a-deployment-fact-not-a-per-request-one).

---

## 3. The data: a fictional seed, and nothing from production (owner, 2026-10-16)

**Dev holds no production data, and nothing copies production into it.** Until 2026-10-16 the
weekly `dev-refresh` job restored a `pg_dump` of production's `auth_db` here - every member's name,
profile, posts, memberships and calendar - onto a second estate that exists to run unreleased code.
The owner's GDPR review ended it. The copy script was deleted, with no flag to bring it back, and
[`dev-reset-guards.test.sh`](../../../.github/scripts/tests/dev-reset-guards.test.sh) fails the
build if it, or any workflow or script invoking it, reappears.

**What dev holds instead** is [`infrastructure/dev/seed.sql`](../../../infrastructure/dev/seed.sql),
GENERATED by [`tools/dev-seed/seed.ts`](../../../tools/dev-seed/seed.ts) and committed so the box
needs no toolchain to load it (`bun tools/dev-seed/seed.ts --write` after an edit):

| Seeded | Not seeded, and why |
| --- | --- |
| 18 people, last name `Fictif` (Alice, Bruno and Chloe carry a family name before it, `Zola`, `Moreau`, `Aubert`, in the reverse order of their given names, so a sort by family name is read as discriminating), across formations, promotions and both campuses | communities, salons, DMs - anything under MLS. A community inserted as rows has no key-distribution group and no device holding its state, so nobody could ever read it. Testers create them through the product |
| the ten spaces, four categories (including `solidarite`), ten associations (`BDE Fictif` as the ICM x Saint-Etienne BDE, seven clubs, a list, `École Fictive` addressing everyone), their audiences and memberships (each president holds every flag) | media: a row naming an object the dev bucket does not hold renders as a 404 |
| follows, 12 posts, 10 calendar events (3 `pending` and 1 `rejected` with a reason, for the validation flow; the rest `validated`), `platform_config` with payments `disabled` and the client floor at `MIN_CLIENT_VERSION` (`1.2.7` today; production's floor is `1.2.9` since 2026-10-29, so the seed must follow, owed in [backlog](../backlog.md): a reset drops the live row back to it) | push tokens, sessions, key packages, devices: a device signing in creates them |

**Fake, checkably.** Last names are or end with the marker (the reset script's check is `NOT LIKE '%Fictif'`), association names say `Fictif`/`Fictive`, every
address is on `example.invalid` - the TLD RFC 2606 reserves so it can never resolve. User ids are 64
hex characters because mentions match that shape, each `sha256("canari-dev-seed:user:<key>")`, so
anyone can re-derive them. Every time is relative to `now()`: the seed has no clock and no random
source, and a reset always looks recent. [`seed.test.ts`](../../../tools/dev-seed/seed.test.ts)
asserts determinism, that the committed SQL is the generator's output, the fake markers, every
reference inside the set, and - by PARSING the entity files
([`entities.ts`](../../../tools/dev-seed/entities.ts)) - that every table and column the SQL names is
declared and insertable, that every column an INSERT cannot omit is given, and that a closed type's
value is one it allows. A renamed column fails the pull request, not the reset. It also reads every
named CHECK on a seeded table - from an entity's `@Check` and from the migrations, where several
exist only - and demands a predicate for each that every row satisfies: migration 114's
`CHK_user_follows_accepted_at` met seeded `accepted` follows with no `acceptedAt` (2026-10-27), and
without this the first reset after the deploy would have rolled back on the box. Each predicate
also names the expression it restates, so a constraint dropped and added back under the SAME name
with another meaning fails too, instead of passing on the old predicate.

**How a tester gets in.** Authentik is one shared instance and the dev OIDC client signs real
accounts in; the app creates the tester's own row at the first sign-in (`findOrCreateFromOidc`) -
the tester's own act, on an estate holding nobody else's data. That row is NOT a global admin: a
reset leaves no admin at all, so after one the owner grants their own row once, by subject:

```sh
DEV_PG=$(docker ps --filter label=com.docker.compose.project=canari-dev \
  --filter label=com.docker.compose.service=postgres --format '{{.Names}}')
docker exec "$DEV_PG" sh -c 'psql -U "$POSTGRES_USER" -d auth_db -c "UPDATE users SET admin = true WHERE id = '\''<your sub>'\'';"'
```

**The campaign rig targets dev since 2026-10-24 (the 1.4.1 campaign), and production never.**
`SITE` in the rig's machine-local `names.mjs` names the local estate or `https://dev.canari-emse.fr`
and nothing else: `tools/cross-client-harness/site.mjs` refuses any other value when the first rig
module loads, and `estate-target.mjs` reaches dev's database, Redis and logs by the SAME label lookup
as the snippet above - `com.docker.compose.project=canari-dev`, one running container per service,
the label re-read before use - over the ssh alias the private operations notes name.

**DEV IS REACHABLE WITH NO ACCESS GATE, BY THE OWNER'S DECISION (2026-10-24).** `GET /chat` answers
`200` with no Access redirect, and that is the intended state, not a gate that went missing. Dev is a
fictional-seed sandbox, and the owner allows the campaign to write to its database and Redis.
**The rig therefore needs no service token for dev**, and no `CF-Access-*` header path is built or
owed. `deployed-wasm-check.mjs` in `serve-dev.yml` still needs no account.

### The reset, and what it keeps

[`infrastructure/dev/reset-dev-to-seed.sh`](../../../infrastructure/dev/reset-dev-to-seed.sh), run by
`scheduled.yml`'s `dev-reset` job **on demand only**: no cron, because a seed never goes stale and a
reset on a clock would destroy the testers' own work; and not part of `all`, because a destructive
job is chosen by its own name. In order:

1. Find `postgres` and `redis` by compose LABEL, and refuse unless each reports project
   `canari-dev`, a readonly constant. The script names no production project at all, so there is
   nothing to invert.
2. Refuse a database holding tables but no schema (`require_orm_schema`); an EMPTY one is built from the baselines by step 4.
3. Stop the application services (not the datastores, not Garage); terminate leftover backends.
4. Apply the migrations of the checkout - `dev-deployed`, the commit dev's images were built from -
   through the deploy's own loop. Normally none; after a schema-only restore, the ones production
   has not seen.
5. In ONE `--single-transaction` stream: `TRUNCATE ... RESTART IDENTITY CASCADE` of every table in
   `public` except the migration ledger (`MIGRATION_LEDGER_TABLE`, declared once in
   `migrations.sh`), the list read from `pg_tables` inside the transaction, then the seed. A seed
   that does not fit rolls the TRUNCATE back with it. Then a `CHECKPOINT`.
6. `FLUSHALL` the dev Redis, then `BGREWRITEAOF`: it runs `--appendonly yes`, so the deleted keys
   (history streams, presence, pending frames - all naming rows that no longer exist) would stay in
   the log until it is rewritten.
7. Verify, before restarting: users = the seed's count, all carrying the marker, 0 push tokens, 0
   media references (`COPY_STRIPS_MEDIA_RESIDUE_SQL`), no table outside the seed holding a row, 0
   Redis keys. A failure exits non-zero naming the estate untrustworthy; the services restart
   either way (an `EXIT` trap). The job then proves `/api/version` answers.

`--dry-run` changes nothing - no stop, no write, no flush, no stream - and the job skips its
`/api/version` gate after one, because a step that measures an outcome belongs behind the run that
produced it. **Kept: the schema and the ledger** - no migration file creates `users` or `posts`, so
a dropped database could not be rebuilt from this repository. **Left alone: Garage.** The old copy
never put an object into it, so it holds only what testers uploaded on dev; a reset leaves those
blobs unreferenced, not wrong.

Measured 2026-10-16 against a throwaway Postgres + Redis labelled `canari-dev`, carrying the local
estate's schema, a 122-file ledger and one stand-in user and Redis key: `migrations: 0 applied, 122
already recorded`, then `users=10 (seed 10) unmarked=0 push_token=0 media=0 non-seed tables with
rows=[] redis keys=0`, `reset verified`, the application container restarted. The guard test drives
the real script against a stub `docker` for the order, the dry run, a foreign label and a failed
verification.

### A virgin dev database: the SCHEMA-ONLY restore, owner-run

**SUPERSEDED for a virgin dev database (2026-12-10): an EMPTY dev database builds its own schema from the
baselines** ([migration-baseline](migration-baseline.md)), so a lost dev volume needs no production read:
deploy, then run the `dev-reset` job. What remains below is kept for a dev database that holds tables but no
schema (empty it first, or use this). The migration FILES alone still cannot build a schema
([the order below](#a-virgin-dev-estate-is-seeded-not-migrated---and-this-is-the-order)). The restore reads
production - **its schema and its ledger, never a row** - and is run by the owner on the box, through Bash
(a binary pipe does not survive PowerShell):

```sh
PROD_PG=$(docker ps --filter label=com.docker.compose.project=canari-prod \
  --filter label=com.docker.compose.service=postgres --format '{{.Names}}')
DEV_PG=$(docker ps --filter label=com.docker.compose.project=canari-dev \
  --filter label=com.docker.compose.service=postgres --format '{{.Names}}')
{ docker exec "$PROD_PG" sh -c 'pg_dump -U "$POSTGRES_USER" -d auth_db --schema-only --no-owner --no-privileges'
  docker exec "$PROD_PG" sh -c 'pg_dump -U "$POSTGRES_USER" -d auth_db --data-only --table=schema_migrations'
} | docker exec -i "$DEV_PG" sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d auth_db'
```

It streams, so no dump lands on disk. Then run the `dev-reset` job: it applies whatever migrations
production has not yet seen, and loads the seed. **This procedure is an assumption, not a
measurement**: it has never been run, and the first person to need it reads its output.

### What the copy was, kept so nobody rebuilds it

Decided 2026-09-01, for usability; it stripped push tokens, eight payment columns and every media
reference, and verified the strips. Two facts were known from the start and are why the seed costs
nothing: the server holds only ciphertext, so copied conversations were unreadable on a fresh dev
client, and login comes from Authentik, not from this database. What the copy really bought -
realistic posts, associations and a calendar - the seed provides with invented people. The strip
list survives in [`copy-strips.sh`](../../../infrastructure/lib/copy-strips.sh), with no caller: the
local copy into a developer's own stack, the last one, was REMOVED on 2026-10-24 (owner decision).
**Production data is never copied to a workstation; local work uses the fictional seed**
(`tools/dev-seed/seed.ts`, committed as `infrastructure/dev/seed.sql`). Its last finding stays true of any
copy: strip (d) empties every post's `images`, reels included, so a copied reel arrives with no
video ([reels](../frontend/modules/reels.md#reels-2-and-3-never-play-was-two-reels-with-no-video-iphone-12-v129-alpha4-2026-10-16));
the seed carries no reel, so dev no longer shows one.

### The copy ENDS ON DEV'S SCHEMA, not production's - it runs the deploy's own migration loop (2026-09-28)

**The copy is also why the reset migrates.** It restored production's schema AND ledger, and dev
runs a pre-release, newer by definition, so until 2026-09-28 every refresh rolled dev's schema back
under its images (`DeviceGroupMembership.admittedAtEpoch does not exist` from 10:46 that day). The
loop became a library, [`infrastructure/lib/migrations.sh`](../../../infrastructure/lib/migrations.sh),
called bare (never under `||`, which suspends errexit inside it), and the job checks out
`dev-deployed`, not `origin/main`. `deploy-migrations.test.sh` asserts both callers source it, call
it bare, and that the reset migrates before it seeds.

### THE CONSEQUENCE NOBODY HAD WRITTEN DOWN: A MEDIA PATH CANNOT BE REHEARSED HERE (2026-09-22)

Re-read 2026-10-16: still true, and now only with what a tester uploads.

The seed carries no media, and dev's Garage bucket is separate from production's. On 2026-09-22 dev
held 134 copied posts, **0 with an image**, and a bucket of **0 objects**, so the post-preview fix
could not be confirmed there. That is unchanged in kind: a media path is verified on dev only with
media a tester uploads there, or on production after the stable deploys. State it before planning a
verification, because "rehearse it on dev first" otherwise silently returns nothing.

**AND THERE WAS A SECOND REASON, FOUND WHILE ESTABLISHING THE FIRST - a defect, not a property.**
Probing the preview route from inside dev's `social-service` returned `403`, not the empty render
the missing media would explain. That service had never been given `INTERNAL_SECRET`: production
and the local estate both pass it, `infrastructure/docker-compose.dev.yml` did not, and the value
had been sitting in the dev box's own `.env` at full length the whole time. `assertInternalSecret`
fails closed, so nothing was exposed - every inbound internal call to that service answered `403`
instead, which took out the preview-image path, the six other internal controllers, and FCM from
that service. The estate said so, once: `[PUSH] INTERNAL_SECRET not set - FCM notifications from
this service are disabled`, three times in seventy-two hours, read by nobody.

The same file omitted `FRONTEND_URL` from all four NestJS services, so none of them named dev's own
frontend in its CORS allowlist and the aggregated ICS calendar feed emitted `http://localhost/...`
links. Both are fixed, and both are now asserted: `compose-wiring.test.sh` judges `dev` against
production key for key, exactly as it has judged the local estate since 2026-09-02. **That check
existed, was correct, and was pointed at one of the two deployed estates** - which is the whole of
why a defect its own comment describes word for word could ship to the other one.

---

### Payments on dev are switched ON by hand (2026-10-21)

`platform_config.payment_provider` is `lydia` on dev since 2026-10-21, set in the dev database so the Lydia sandbox end-to-end could run, and `echecs-fictif` is linked to a validated sandbox Business (the fictional seed ships no link). A reset of the dev data puts the provider back to `disabled` and drops the link: payments then answer "not ready" and boutique products are created withheld, which is the designed behaviour, not a regression. See [lydia-api](../lydia-api.md) and [payments](../frontend/modules/payments.md).

## 3b. The reading fixtures on dev (2026-12-11)

The 1.10.1 readings need accounts in given roles. Everything below is a fictional-seed account or a
reversible `association_members` row on dev; no id lives in this repository (the ids are on the
private allowlist next to the harness state). A dev reset to the seed drops the four written rows,
which are re-created by the INSERTs below.

| Fixture | Status | Account or seat | Readings it serves |
| --- | --- | --- | --- |
| Non-admin institution manager | WRITTEN | Canari Test Delta, role "ZZ bench institution manager", POST_AS_ASSO only, in "Institution Banc Evenements"; the admin step grants MANAGE_MEMBERS | institution chooses each post's spaces (iPhone), institution manages its own members |
| Second institution member | WRITTEN | Canari Test Zeta, plain "Membre", same institution | institution manages its own members |
| BDE moderator, non-admin | EXISTS | Canari Test Delta, "ZZ bench moderator" (MODERATE) in BDE Fictif, seat W5 | bio-erase readings, report notice reaches a moderator, community nickname readings |
| Association manager | EXISTS | Canari Test Beta, President of Club photo (W2); Canari Test Delta, Secretaire of Club d'Echecs Fictif and President of Club randonnee (W5) | forms, payments and product-grid readings |
| MANAGE_FORMS-only holder | WRITTEN | Canari Test Beta, perm 17 in Club d'Echecs Fictif | form left open, forms test send |
| Creator without the forms flag | WRITTEN | Canari Test Zeta, perm 3 in Club d'Echecs Fictif | form left open |
| Cash-option form with a seat cap | MADE BY THE PROCEDURE | an organiser creates it in the app on Club d'Echecs Fictif (Delta) | payment-queue notices, cash half of "Payer en direct" |
| Lydia sandbox Business | CANNOT | the Club d'Echecs Fictif link is stale (no key, no enrolled Business); a validated sandbox Business needs the owner's Lydia console | the Lydia halves only: owner-hand, considered passed (owner, 2026-12-07) |
| Salon 502 backoff | NO FIXTURE | `fault.mjs status-unsent 502` on a web seat, or stop and start the dev social-service (private notes) | salon texts held by a 502 |
| Fake-media seat for calls | NO FIXTURE | `launch.mjs start w2 --fake-media --launch` (W3 and W5 also work) | call ring candidates, answer on the ring |
| A replay of a few minutes | MADE BY THE PROCEDURE | a broadcast from a fake-media seat with the replay kept; none exists today | replay seek |

Undo for each WRITTEN row: delete that `association_members` row (the role and account are above).

**Seats (2026-12-12).** Five distinct fictional accounts (Alpha the platform admin, Beta, Gamma, Delta, Zeta) are claimed by the seats W1 to W9 through the `clients` entries of the harness accounts file ([how a seat is claimed](../../../tools/cross-client-harness/README.md#claiming-a-seat-reading-the-dev-database-writing-a-reversible-dev-fixture)); W6 and W9 had no claim until then, which is why ADM-11 and ADM-12 could not run. **Gamma is BDE staff** ("Secretaire BDE": a moderator of its members' comments), so a reading that needs a publisher who is NOT a moderator uses Zeta. A reading that needs five distinct reporters inserts four `content_reports` rows with fictional reporter ids and files the fifth through a seat; undo: delete the rows by `contentId`.

## 4. The version gap, and the one kind of evidence that lifts a ceiling

Dev is the environment where a major version is allowed to run ahead of production, and
[`infrastructure/dev/version-gap.yml`](../../../infrastructure/dev/version-gap.yml) is where that
gap is DECLARED. The auto-merge ceiling reads it: a stateful image whose major bump is refused for
production has that refusal retired only by a row here recording the rehearsal.

**A green dev deploy is NOT that evidence**, and this is the correction that matters most on this
page. Dev's data is a seed loaded into a cluster that a new major initialises from empty, so it
and structurally CANNOT fail the way production failed on 2026-09-01. Accepting a green dev deploy as
proof would have re-armed that 33-minute outage behind a gate that reads as a proof. Hence four
`evidence` values, of which only `in_place_upgrade` - the new major started on a BINARY copy of
production's `PGDATA` - lifts anything. The table is on
[cicd](../cicd.md#a-refusal-is-retired-by-a-declared-gap-in-dev-and-exactly-one-kind-of-evidence-counts),
the only copy.

All three rows read `evidence: none` today. [`dev-gap.test.sh`](../../../.github/scripts/tests/dev-gap.test.sh)
derives the row set from production's compose file, holds each declared major against both compose
files, and asserts the ceiling's verdict agrees with the row.

---

## 5. How a dev deployment identifies itself

Two variables, and the split between them is deliberate.

**`VITE_DEPLOY_ENVIRONMENT`** - build-time, frontend. `development` or `dev` shows a small blue flask badge on the Canari logo of the header, always visible (owner, 2026-11-11; it replaced a banner that cost a row of every screen)
([`CanariBrand.svelte`](../../../frontend/src/lib/components/navigation/CanariBrand.svelte)).
It is build-time so the badge is up before the first request and stays up when the API is
unreachable; it is not derived from the hostname because a hostname rule needs editing for every name
added and cannot answer at all for the mobile app, whose origin is `tauri://localhost` in every
environment. **Unset means production, and so does any value nobody planned for** - the failure mode
of a missing or misspelt variable is then a MISSING badge on a test box, which whoever is looking at
it can see, rather than a banner shown to every member of production. An unrecognised label is never
rendered raw, because the text is localised.

The banner closes with an X **for the session only** (user, 2026-09-30, after walking the iPhone build: it
cost ~180 px on every phone screen). It was permanent on purpose - dev carried a full copy of production until 2026-10-16, so
it was indistinguishable from production on screen, and a banner closed for good would never be seen again.
The dismissal lives in `sessionStorage`, so it returns at every launch of the app or tab; a blocked
storage keeps it up.

**`DEPLOY_BUILD`** - runtime, backend. Reported by `/api/version` as its own field, `build`, beside
`version`. **It must never be folded into `version`.** Clients DECIDE on that field: `compareSemver`
parses it, `releaseTag` turns it into `vX.Y.Z`, and `getReleaseApkDownloadUrl` builds a GitHub
download URL from it - so a `version` of `0.14.15+dev.abc1234`, which is how the plan first described
this, would have offered every dev client an update from a tag that does not exist, i.e. a 404 behind
the update button. A build identity is REPORTING; a version is DECIDED on.
[`version.service.spec.ts`](../../../apps/core-service/src/version/version.service.spec.ts) asserts
`version` stays a bare semver while `build` carries the suffix.

Both variables are now written by the pipeline: `serve-dev.yml` passes `--build dev.<sha7>` to
`render-env.sh`, which writes `DEPLOY_BUILD` for dev and, by decision, nothing for production. **So a
non-null `build` IS dev**, and that is the cheapest statement anyone can make about which estate a
name is serving.

**IT WAS NOT, UNTIL 2026-09-02, AND FOUR TESTS COULD NOT SEE WHY.** The renderer computed it, the
manifest declared it, [`deploy-build.ts`](../../../apps/core-service/src/platform/deploy-build.ts)
parsed it, `version.service.spec.ts` covered it - and **neither compose file passed it into any
container**, so `/api/version` answered `build: null` on dev exactly as it does on production. The
whole chain was tested end to end except its last link, and the value was about to be used as the
proof that the tunnel had been moved onto dev - a proof it could never have given. `core-service` is
what serves `/api/version`, so it is the service that must receive the variable; `deploy-env.test.sh`
now reads the `core-service` block out of BOTH compose files and demands it. The general form is in
[durable-rules](../durable-rules.md): a rendered value nothing consumes does not exist, and agreement
among the producers says nothing about the consumer.

---

## 6. What is deliberately absent

| | state | why |
|---|---|---|
| Stripe | no credentials, identifiers stripped | user, 2026-09-01: dev will not reach Stripe for now |
| Lydia | the HOMOLOGATION pair, from `DEV_LYDIA_PROVIDER_TOKEN` / `DEV_LYDIA_PROVIDER_PRIVATE_TOKEN`; `LYDIA_ENV=homologation` is a literal in `docker-compose.dev.yml` and the manifest's `LYDIA_ENV` row is `skip` in dev (production renders it from its own `required` secret since 2026-10-23); the seed carries no Lydia identifier | user, 2026-10-04 - Lydia's sandbox moves no money, so a Lydia onboarding can be tried on dev. A missing `DEV_` secret is a `warn`, not a failure |
| Push notifications | WIRED and SENDING (measured 2026-11-14) | `DEV_FIREBASE_SERVICE_ACCOUNT_JSON` set 2026-10-21, `DEV_APNS_VOIP_KEY_ID` / `_KEY_P8` / `_TEAM_ID` set 2026-10-23; dev chat-delivery logs `[PUSH_SEND] ... FCM sent batch pushed=1`, and a TestFlight pre-release receives notifications. See below |
| Mobile builds | a pre-release (`X.Y.Z-alpha.N`) feeds the Play internal track and TestFlight, and those builds point at dev | such a build REPLACES the production app on a device (the second package id of section 9 was dropped 2026-12-07) |
| A `dev` branch | none - it existed for one day and was deleted 2026-09-03 | there is one branch. What reaches this estate is a `X.X.X-alpha.N` PRE-RELEASE published from it, and a run deploys exactly one estate - see the section on the pre-release target below |

**Push on dev: what is wired, and how a reading uses it (2026-11-14).** Dev SENDS push notifications.
Measured 2026-11-14: dev chat-delivery logs `[PUSH_SEND] ... FCM sent batch pushed=1`; the repository
secrets `DEV_FIREBASE_SERVICE_ACCOUNT_JSON` (2026-10-21) and `DEV_APNS_VOIP_KEY_ID`, `_KEY_P8`,
`_TEAM_ID` (2026-10-23) exist and `serve-dev.yml` hands them to the estate; the owner confirms
TestFlight pre-release builds receive notifications. A pre-release store build (Play internal
track, TestFlight) points at dev, so a reading that needs a push to a killed or locked phone installs
the pre-release, signs into dev, and sends from a second dev account - nothing to wait for and no
console to visit. **A reading needing a push to a killed phone runs on dev.** (Reasons older pages gave
for dev having no sender, "nothing has to be created at Firebase for dev", "mobile is phase 2", were
true of 2026-09 and are superseded; the page history is in git.)

**What still bounds it.** Dev holds no production row - the copy's `push_token` was truncated and
since 2026-10-16 the reset verifies 0 push tokens - so a dev notification can only reach a phone that
has itself signed into dev; that, not an absent credential, is the guard, and `deploy-env.test.sh`
locks the Android and iOS halves to ONE disposition (`warn`) so one platform cannot be testable
while the other is not. `skip` means narrower than "absent from dev": a credential whose USE reaches a
third party that believes it is talking to production (Stripe, Lydia, `CERCLE_API_KEY`). One thing
is NOT proven by the above: a DEVELOPMENT-signed iOS build (the bench build, `aps-environment:
development`, sandbox token) was refused by Firebase with `Invalid APNs credential` on 2026-10-01
against the local estate; whether the `.p8` was uploaded in Firebase's development slot is not
recorded, so that row stays in [backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks).
TestFlight builds use the production APNs environment and are not affected.

---

### Explicit dev avatars: the only face dev has (2026-11-09)

Dev has no MiGallery on purpose (`MIGALLERY_API_URL` is cut above), so every account there showed an
initials circle, which is useless for a store screenshot or a design reading. `DEV_AVATAR_OVERRIDE_DIR`
makes core-service's `GET users/:id/avatar` (and the presence list) serve an EXPLICIT file for a listed
account instead of asking the gallery.

- **Not a fallback.** An account is listed by id or it is not; a listed one always gets its file, an
  unlisted one is answered exactly as before. Nothing is tried and then replaced.
- **Impossible to enable elsewhere.** `loadDevAvatars` throws from the `AvatarService` constructor, so
  core-service REFUSES TO BOOT, when the directory is set and the first `FRONTEND_URL` origin is not
  `dev.canari-emse.fr` (look-alike hosts included). Production's compose file never sets the variable
  and the shared image only carries the files. `dev-avatar-override.spec.ts` proves both: the refusal,
  and a production service answering `disabled` with an empty presence set.
- **The member's "Aucune photo" wins (2026-12-19).** A listed account's face is served unless the account
  chose no photo in the app; choosing the gallery's own photo back restores it. So an account of
  `DEV_AVATAR_OVERRIDE_EXTRA` is the bench fixture for a caller WITH and WITHOUT a photo, set and cleared
  from the app, with no MiGallery (`PUT`/`DELETE users/me/avatar-choice`). Presence already behaved so.
- **Logged.** One `[AVATAR_DEV_OVERRIDE]` WARN at boot with the account count, so a dev log always says
  it is on.
- **The faces** are eight invented geometric portraits in Canari's palette, generated by
  `tools/dev-avatars/generate.mjs` into `apps/core-service/dev-avatars/` (committed, ~6 KB each; no
  photograph, no real person). `index.json` lists the four invented demo people, whose ids are derived
  from their names by the same rule the store-screenshot seed uses (a script that lives in a separate
  pull request until it merges, so this page names the rule, not the file); the bench accounts' ids are
  not public, so they are named in `DEV_AVATAR_OVERRIDE_EXTRA`.
- **Where `DEV_AVATAR_OVERRIDE_EXTRA` lives.** It is a GitHub secret named `DEV_AVATAR_OVERRIDE_EXTRA`
  (a secret of the `development` environment like every other `DEV_*` one since 2026-11-13,
  [cicd](../cicd.md#where-a-secret-lives-and-why), read by `serve-dev.yml`'s
  `Render the dev environment` step), format `<user-id>=<file>.png,<user-id>=<file>.png` with each
  file one of the eight in the directory. It reaches the container through the env manifest row
  `AVATAR_OVERRIDE_EXTRA` (production `skip`, dev `warn`: optional, a warning when absent) and the
  compose line `DEV_AVATAR_OVERRIDE_EXTRA: ${AVATAR_OVERRIDE_EXTRA:-}`. NEVER a hand edit of the box's
  `.env`: `render-env.sh` rebuilds that file on every deploy and would wipe it, and
  `deploy-env.test.sh` now fails when the dev compose reads a variable no manifest row carries.
  Each pair must be exactly `id=file`; `id=a.png=junk` refuses to boot rather than being truncated.
- **Fail closed on a host change.** The estate check reads `FRONTEND_URL`, which is rendered from dev's
  base URL secret. If that secret ever names another host, dev's core-service REFUSES TO BOOT while
  `DEV_AVATAR_OVERRIDE_DIR` is set: remove the variable from `docker-compose.dev.yml` in the same
  change, or the estate stays down.

## 7. The tests that hold this together

Run by `make test-ci-scripts`, which is a CI job:

| suite | what it derives, so omission cannot pass |
|---|---|
| [`compose-wiring.test.sh`](../../../.github/scripts/tests/compose-wiring.test.sh) | the service list and its listening ports from the compose files; the NestJS app list from `apps/*/package.json` declaring `@nestjs/core`, each of which must set `NODE_ENV` |
| [`dev-reset-guards.test.sh`](../../../.github/scripts/tests/dev-reset-guards.test.sh) | the truncate's table list from `pg_tables` and the ledger's name from `migrations.sh`; drives the real reset against a stub `docker`, and fails if the production copy returns |
| [`seed.test.ts`](../../../tools/dev-seed/seed.test.ts) | every table and column the seed names, every one it must give, and every CHECK on its tables, from the entity declarations and the migrations |
| [`dev-gap.test.sh`](../../../.github/scripts/tests/dev-gap.test.sh) | the row set from production's compose file's named stateful images |
| [`ceiling.test.sh`](../../../.github/scripts/tests/ceiling.test.sh) | the stateful image names from `docker-compose.prod.yml` |
| [`deploy-env.test.sh`](../../../.github/scripts/tests/deploy-env.test.sh) | the expected `.env` key set from `deploy.yml`'s own `upsert_env_var` calls, and the dev secret list from the manifest - it also asserts that `deploy-dev` references no production secret by its bare name |

Every one of them reads its subject from a source of truth rather than a hand-written list, for the
same reason: the failure mode of a guard list is an ABSENCE, and an absence in a hand-written list
passes silently.

---

## 8. How it is deployed

One workflow, `serve-dev.yml` - its own file since 2026-09-07 - and a second that resets the data to the seed.
Both are gated on `vars.DEV_ENVIRONMENT_ENABLED == 'true'`, a repository VARIABLE rather than a
secret so its value is visible in the run log - whether a second estate is being deployed is not a
secret, and a silent gate is one nobody can debug.

| job | where | what it does |
|---|---|---|
| `build-frontend` | GitHub runner | builds the frontend from the secrets of the `development` environment (`BASE_URL`, `AUTHENTIK_*`, `ANDROID_APP_LINK_SHA256`, dev's values under the bare names since 2026-11-13) when the release is a PRE-RELEASE, with `VITE_DEPLOY_ENVIRONMENT=development` |
| `build-docker-images` | GitHub runner | pushes every changed image, moving `:dev` rather than `:latest` |
| `deploy-dev` | the server | renders `.env`, then runs [`deploy-environment.sh`](../../../infrastructure/deploy/deploy-environment.sh) |
| `dev-reset` in [`scheduled.yml`](../../../.github/workflows/scheduled.yml) | the server | on demand, empties dev and loads the fictional seed |

**`build-frontend-dev` and `build-frontend-images-dev` were DELETED.** They were a near-identical
copy of the production frontend build, and they existed only because one push used to deploy both
estates at once. A CD run deploys exactly one estate now - a pre-release goes to dev, a stable to
production - so the single build picks the estate's secrets and the single image job moves the
estate's tag. The duplication was never harmless: the two had drifted, and the
`VITE_DEPLOY_ENVIRONMENT` banner lived in the dev copy with nothing saying so.

### Two images are dev's own, and every other one is shared

A backend image reads its whole configuration from `.env` at runtime, so dev runs production's
`latest` backend binaries. That is a feature and not a shortcut: it means a difference in behaviour
between the two estates can never be explained by a different build, which is the only thing that
makes a test environment worth having.

The frontend is the exception, because SvelteKit inlines `import.meta.env.*` at BUILD time - the API
origins, the Authentik client id and the `VITE_DEPLOY_ENVIRONMENT` that raises the banner are all
baked into the bundle. A shared frontend image would point dev's browser at production and show no
banner. So the dev compose file reads `${FRONTEND_TAG:-dev}` for its two frontends and `${TAG}` for
everything else.

**BOTH ARE `dev` SINCE 2026-09-03, AND THE BACKEND IMAGES STOPPED BEING SHARED BY TAG.** Sharing
production's `:latest` was right while one push deployed both estates from ONE commit; a pre-release
and a stable are different commits now, so `latest` belongs to whichever stable shipped last and dev
would have been reading a build it never asked for. The images are still built from the same
Dockerfiles and still configured entirely from `.env` - what changed is only which tag each estate
follows.

`dev` is a mutable tag, like production's `latest`, which is why the deploy PULLS before it brings
the estate up: `up -d` alone sees no reason to recreate a container whose tag has not changed. It is
also why a service a release does not rebuild keeps the image it has - that is what a selective
rebuild means, and it is why the change detector's baseline must be the previous PRE-RELEASE and not
the previous release of any kind ([cicd](../cicd.md#build-and-deploy-an-estate-buildyml-serve-devyml-serve-prodyml)).

### The deploy is two scripts, and the order is load-bearing

[`render-env.sh`](../../../infrastructure/deploy/render-env.sh) runs FIRST and resolves every key
before writing anything. A missing required secret fails there, with the previous dev deployment
still up, rather than starting a half-configured estate. Only then does
[`deploy-environment.sh`](../../../infrastructure/deploy/deploy-environment.sh) touch a container.

**The isolation is an indirection, not a document.** A manifest row says `secret:JWT_SECRET`;
production reads `JWT_SECRET`, dev reads `DEV_JWT_SECRET` and never the bare name. So a dev secret
nobody created is EMPTY rather than production's value, and a `required` row then refuses the deploy.
GitHub environment-scoped secrets would have failed OPEN here - a forgotten dev secret resolving
silently to the repo-level production value - which is exactly what the deleted `cd-dev.yml` did.

**The required-service gate is inverted relative to production's.** `deploy-environment.sh` derives
the list from the compose file and exempts only what is named in `NON_CRITICAL` (`adminer`). The
workflow it replaces named ten services by hand, and that shape is the defect: on 2026-09-01 it named
seven application services and none of the three datastores, and `frontend-ssr` was in NEITHER
version - so an estate whose server-side renderer never came up would still have deployed green.

**And it health-checks `/api/version`, which production's deploy does not.** Every other check passes
with the database on the floor: nginx answers `/`, and the two liveness routes are deliberately
anonymous. `/api/version` reads the database, so it is the cheapest end-to-end statement that the
estate is really serving - the exact statement missing during the 33-minute outage of 2026-09-01,
throughout which the frontend answered 200.

**A REGISTRY THAT DOES NOT ANSWER IS NOT A BROKEN CHANGE, AND THE RUN SAYS WHICH (2026-10-04).** Run
`33633156004` failed in 16 s on `TLS handshake timeout` to ghcr.io after every image was built and
pushed, and read exactly like a broken release - on dev, a pre-release that silently never reached
the estate. The login and the pull go through `with_registry_retry`: three re-attempts (5, 15, 45 s,
so it terminates by construction), then an annotation titled `Registry unreachable - not a broken
change` and exit code **75**, where everything the deploy OWNS (a migration, a container, a health
check) still exits 1. `deploy-registry-retry.test.sh` drives the real function against stubs. It
serves both estates: the same script deploys production.

**THE FIRST BOOTSTRAP CREATED AN EMPTY DATABASE, AND THE MIGRATION STEP REPORTED SUCCESS.** Measured
2026-09-02. `apply_migrations` walks `apps/*/src/migrations/*.sql` from a here-string and asks the
`schema_migrations` ledger about each file before applying it - and `psql` in this script is
`docker compose exec -T postgres psql`, which ATTACHES AND DRAINS STDIN whatever arguments follow.
The first iteration read one filename, the ledger query swallowed the other seventy-nine, and `read`
met EOF: `migrations: 1 applied, 0 already recorded` against 80 files on disk. What surfaced was not
a failed migration but a SCHEMA-LESS DATABASE - `core-service` and `chat-delivery-service`
crash-looping on `relation "platform_config" does not exist` and `relation "key_package" does not
exist`, with postgres, redis, garage and both frontends healthy beside them. The loop reads on fd 3
now, and `deploy-migrations.test.sh` asserts the OUTCOME against a stdin-draining `psql` stub rather
than the shape of the loop.

**This is the second half of why production is still on its inlined shell.** The split was written as
"one implementation, proven before it is imposed", and the estate that met the defect was the one
that could afford it. It also says something about the order of the steps: `up -d` starts the
services BEFORE the migrations run, so a virgin database always produces a burst of crash-looping
application containers, and the readiness gate that follows is what distinguishes "still catching
up" from "will never come up".

**AND FIXING IT EXPOSED THE LAYER UNDERNEATH: THE MIGRATION SET IS NOT A SCHEMA.** With all 80 files
attempted, the same deploy died on the second one - `002_drop_group_member_left_at.sql` ->
`relation "dm_group_members" does not exist`. **No file in this repository creates that table.**
TypeORM does, through `synchronize: process.env.NODE_ENV !== 'production'`, which every service
therefore disables on BOTH estates. Only 14 of the 80 files contain a `CREATE TABLE`, and a
derivation over the set names 21 tables it `ALTER`s and never creates (`users`, `platform_config`,
`posts` among them). So the schema arrives from somewhere else on each estate: production's from an
ORM boot long ago, **dev's from the copy it held until 2026-10-16** (a schema-only restore if it is
ever lost). It is not an ordering problem - no permutation of deltas
builds a table no delta creates.

### A virgin dev estate is SEEDED, not migrated - and this is the order

1. **Deploy.** `render-env.sh`, then `up -d`. Postgres, redis and garage come up healthy; the
   application services crash-loop on the empty database, which is expected.
2. **`apply_migrations` BUILDS the schema from the baselines (since 2026-12-10), or REFUSES and names the
   remedy.** On an EMPTY database each baseline runs in one transaction with its ledger row. For tables
   without the schema, `require_orm_schema` asks `to_regclass('public.dm_group_members')` once, before
   touching any file, and on dev names the empty-and-redeploy remedy and the `dev-reset` job. On production the
   same absence prints that the schema is GONE and not to deploy. This is the
   "never learn by failing what a fact could have told you" rule applied to a deploy: the
   discriminator is known before the loop, so it belongs before the loop.
3. **Only for a damaged database: the [schema-only restore](#a-virgin-dev-database-the-schema-only-restore-owner-run),
   owner-run.** Production's schema and `schema_migrations` arrive together, no row - every delta is already
   recorded.
4. **Run `scheduled.yml`'s `dev-reset` job.** It applies what production has not seen, loads the
   seed, brings the containers back and proves `/api/version`. It reads its tree at `dev-deployed`,
   which a deploy refused at step 2 never moved: tag the commit that deploy used first (`git tag
   dev-deployed <sha> && git push origin dev-deployed`) - the job says so if you do not.

Measured on the first real bootstrap, 2026-09-02, when step 3 was still the full production copy:
`/api/version` on `127.0.0.1:3080` with **11 of 11 containers up** where two had been crash-looping.

**The sentinel is pinned by DERIVATION, not by hand.** `deploy-migrations.test.sh` computes the set
of tables the migration files reference and never create, and fails if `dm_group_members` ever leaves
it - so a future migration that creates the table forces a new sentinel instead of quietly leaving a
guard that passes on an empty database.

**One correction to the data job came out of the same session**, and the reset keeps it. Its closing
gate proves the estate answers `/api/version`, which is right for a write and meaningless for
`--dry-run`: the
first dry run passed every guard, printed `[dry-run] nothing was changed`, then failed on twenty
502s from the schemaless database it had deliberately not touched. A step that measures an outcome
belongs behind the condition that produced it.

### Dev is the PRE-RELEASE target, and the `dev` branch it used to deploy from is gone

For one day (2026-09-02) there was a `dev` branch: it deployed this estate, and `promote-dev-to-main`
fast-forwarded `main` onto it once the estate had ANSWERED `/api/version` as that commit. The user
cancelled that model the following day - `main` is the only branch, work goes through pull requests,
and **nothing deploys until a release is published**.

**The shape now.** One branch, two kinds of release:

| The release | What it deploys | What else it feeds |
| --- | --- | --- |
| `v0.15.0-alpha.1` (pre-release) | `dev.canari-emse.fr` only | Play *internal* track, TestFlight |
| `v0.15.0` (stable) | production only | Play `production` track |

An alpha meets the fictional seed and what its testers create, never production's rows (owner,
2026-10-16; until then a weekly job copied production in). What dev is FOR changed with the model: it was a rehearsal stage every
change passed through, and it is now where a tester build points.

**WHAT WAS LOST, stated because it was real and because a later session must not "restore" it by
accident.** The promotion was an automatic proof, on a copy of production's data, that a commit
serves before production is given it - it probed `/api/version` on the loopback and required `build`
to be `dev.<sha7>` of the commit in question, so PG 18 refusing a data directory, a migration that
would not apply or a container that restart-looped all failed it and production was never told the
commit existed. A pre-release provides that only when somebody publishes one. **The trade the user
chose is a human deciding when the rehearsal happens**, in exchange for one branch and no queue.

The two defects that model was answering are worth keeping, because they say what NOT to rebuild:

- **Dev was given nothing to protect.** A dependency update was merged onto `main` and `main` was
  already what production deployed; dev running first only narrowed the window. The measurement is
  the outage of 2026-09-01 - `postgres 15-alpine -> 18-alpine` auto-merged green, PG 18 refused
  production's data directory, 33 minutes down. **That specific hazard is now held off by the fact
  that a merge deploys nothing at all**, not by an ordering.
- **Dev could hold production hostage for reasons of its own.** A registry that timed out pulling
  `frontend:dev` failed `deploy-dev`, and `deploy-to-server` needed it (run `33633156004`). The two
  arms deploy different commits now and neither waits on the other, so this cannot recur.

### Its own checkout, and its own deployed tag

The dev estate is deployed from its own checkout, a separate clone, because two estates
sharing one working tree would race: a `git reset --hard` for one rewrites the compose file the other
is being deployed from. `deploy-dev` creates that clone if it is absent, so the starting point is
reproducible rather than a directory somebody once made differently.

It records `dev-deployed`, and that tag answers a question the estate itself cannot: which commit
is running here. It is no longer the change detector's input - the detector reads the previous
release now - and its production counterpart was renamed `prod-released` for the same reason, so
that nobody reads a stale meaning into either.

---

## The three blocking steps the user took, and the two capabilities dev still does without

The tracked items live in [backlog](../backlog.md); this is the map. **Nothing here blocks the
estate any more** - the three steps that did are numbered below, each recording HOW, because the
how is what a rebuild would need. What remains is what the list below names.

**The CD wiring is DONE** (2026-09-01), and it is section 8. `cd-dev.yml` is gone, deleted ahead of
the unification rather than with it: its `push: branches: [dev]` trigger could never fire, but its
`workflow_dispatch` could, and it read PRODUCTION's secrets - the same `JWT_SECRET`, the same Garage
keys, the same `canari-media` bucket - which is precisely the isolation this environment exists to
have. It was never a useful reference for the dev arm either, having never worked; recover it from git
if ever needed (`git show a8ac1828:.github/workflows/cd-dev.yml`).

**ALL THREE ARE DONE. The list is kept because each one records HOW, and the how is what a rebuild
would need.**

1. **The tunnel INGRESS rule: DONE 2026-09-02** (superseded 2026-11-28: the name now resolves straight to the school host, [cloudflare-edge](cloudflare-edge.md#topology); the step is kept for its method), `dev.canari-emse.fr` -> the dev estate's loopback port
   (it had pointed at production's `8080`, which is why the name served production until that
   moment). Performed through the API, and the shape is the reusable part: GET
   `/accounts/{acct}/cfd_tunnel/{tunnel}/configurations`, **save the whole config to a file first**,
   mutate the ONE rule whose `hostname` matches, refuse if it matches zero or several, PUT the whole
   config back, then GET again and read every rule to prove the other six are byte-identical.
   **It was moved LAST, and that order is not a preference**: the same name is a proxied CNAME onto
   production's tunnel, so moving it before a dev deploy had been proved on `127.0.0.1:3080` would
   have turned a name serving production into a 502. The proof that unlocked it was a green
   **deploy** (the data job alone proves only the port), read as `build: dev.<sha7>`.
2. **The `DEV_*` secrets (repository-level when created; the `development` environment's since
   2026-11-13, [cicd](../cicd.md#where-a-secret-lives-and-why)). 12 of the 14 required ones were created on 2026-09-02** - the
   three derived ones (`DEV_AUTHENTIK_URL`, `DEV_BASE_URL`, `DEV_POSTGRES_USER`) and nine generated
   with `openssl rand`, none copied from production, plus `DEV_INTERNAL_SECRET` and
   `DEV_EXTERNAL_API_KEY`. The generated values exist in GitHub Secrets and, once dev has deployed
   once, in the dev estate's `.env` on the box; they are written nowhere else on purpose.
   **`DEV_AUTHENTIK_CLIENT_ID` and `DEV_AUTHENTIK_CLIENT_SECRET` were the last two and are DONE**
   (2026-09-02), against the `canari-dev` client created on the same Authentik instance. Of the
   optional rows, 9 are
   named in a deploy warning and 3 are silent because a default answers for them. The list, with
   what each absence costs, is
   [`infrastructure/deploy/env-manifest.tsv`](../../../infrastructure/deploy/env-manifest.tsv) -
   every row whose DEV column is not `skip`, prefixed `DEV_`.
3. **`DEV_ENVIRONMENT_ENABLED`: DONE, `true` since 2026-09-02.** It is
   `gh variable set DEV_ENVIRONMENT_ENABLED --body true`, and the same command with `false` is the
   escape: turning it on makes a FAILED dev deploy block the production deploy, which is the point
   of the ordering. It was flipped BEFORE the ingress rule and that is the right order - a dev
   estate has to be deploying before it is worth pointing a public name at, and the block it
   introduces is visible immediately (it did in fact hold production's deploys for the four hours
   the migration defects took to find, which is the mechanism working rather than failing).

**Nothing is left here, and the question that used to be is ANSWERED.** Whether a dev-only
`workflow_dispatch` should exist "so that one push need not occupy both estates" was overtaken by the
workflow migration: **a run deploys exactly one estate, decided by the RELEASE** - a `X.Y.Z-alpha.N`
pre-release deploys dev and nothing else, a stable deploys production and nothing else, and a push
deploys neither. The three deploy files - `build.yml`, `serve-dev.yml` and `serve-prod.yml` - are
`workflow_call` libraries carrying no `workflow_dispatch` at all, deliberately: a dispatch is a
second door onto one machine. Do not re-open it as a design question.

**The dev OIDC client, and why it is not created here.** Authentik has one Canari application
(provider `pk=1`, `default-provider-authorization-implicit-consent`, `sub_mode=hashed_user_id`, six
redirect URIs); dev needs a sibling with `https://dev.canari-emse.fr/auth/callback` and its own
`client_id`/`client_secret`. It is creatable from a workstation with
`docker exec -i miconnect-server-1 ak shell` on the identity host fed a script that copies provider 1's
flow, signing key and property mappings - **but writing to the identity provider's database is
exactly the class of action an agent should not perform unattended**, and the attempt on 2026-09-02
was refused for that reason. Do it in the admin UI, or approve the command explicitly.

**Owed by production, LATER and deliberately not yet.** `deploy-to-server` still carries its own
~780 lines of inlined shell. It moves onto `deploy-environment.sh` once the dev estate has actually
exercised that script - rewriting production's deploy path with no way to test it, on the day of two
outages, is how a third one happens. One implementation, proven before it is imposed.

**The campaign harness reaches dev freely (user, 2026-09-01), and with no Access gate at all
(owner, 2026-10-24).** This paragraph used to plan a `Network.setExtraHTTPHeaders` path carrying a
`CF-Access-Client-Id` / `CF-Access-Client-Secret` pair, to be built once an Access application
existed. **That path is not owed any more.** Dev is open by decision (see "The campaign rig targets
dev" above), so there is no service token to carry and nothing to arm.

## 9. A pre-release cannot measure production state - the second package id (DROPPED 2026-12-07, owner: not useful)

**Dropped 2026-12-07 (owner: "not useful"): nothing below is planned.** It stays as the record of the problem and of the options weighed on 2026-09-15; a pre-release still replaces the production app on a device, and what is measured against production state is measured on a stable.

An APK embeds its frontend and its backend URL, so `-alpha.N` means two things at once: the Play
`internal` track AND `dev.canari-emse.fr`. On 2026-09-15 this cost a measurement. `v0.18.3-alpha.1`
was installed over the production app on the Pixel 6a to measure a cold-start fix, and
`coldstart.mjs` read `START=true PROMPT=false`: the biometric prompt it brackets exists only for an
established session, and on dev that account has none. The coupling has three costs:

- a pre-release cannot be measured against production data;
- installing an alpha replaces the tester's production app, because both use one package id;
- the stable is rebuilt with another backend URL frozen in, so gate 4 ("dev has served it")
  vouches for the same COMMIT, never the same BINARY.

**Decided by the user, 2026-09-15: a second package id**, `fr.emse.canari.dev`, installable beside
`fr.emse.canari`. A runtime switch was rejected: in a production build it is a foot-gun unless gated
to a debug artefact, which brings back the two artefacts it was meant to avoid.

**The package id is also the custom URL scheme** (`<id>://callback` for OIDC, `<id>://chat/<id>` for
deep links). Since 2026-10-04 the frontend spells it once, as `MOBILE_APP_PACKAGE` in
`$lib/mobile/appSiteAssociation.ts`. `MOBILE_APP_PROTOCOL`, `appDeepLink()` and
`OIDC_MOBILE_REDIRECT_URI` derive from it, and `oidcRedirectScheme.test.ts` fails on any other module
writing it as a literal. What the rest takes, in order:

1. **The OIDC client accepts `fr.emse.canari.dev://callback`** on Authentik. Do this first, or the dev
   build cannot log in at all.
2. **A second FCM app entry** for the dev package in
   `frontend/src-tauri/gen/android/app/google-services.json` (a Firebase console action). Without it
   the dev build gets no push.
3. **A second Play listing** for `fr.emse.canari.dev`. The keystore can be reused.
4. **A Tauri config overlay** for the dev artefact (`identifier`, `productName`, and the deep-link
   scheme), with `MOBILE_APP_PACKAGE` fed from the same source. `android.yml` then picks the artefact
   with `release_kind()` instead of only picking the track.
5. **`assetlinks.json` on the dev host**, only if https App Links are wanted there.

iOS takes the same shape (bundle identifier, second App Store record), and the Android measurement
that motivated this does not need it.

**Until then**: anything measured against PRODUCTION state can only be measured on a STABLE. The
versionCode band brings a tester back: rank 99 for a stable, so `0.18.3` = 1800399 outranks
`0.18.3-alpha.1` = 1800301, and Play restores it as an ordinary update with the data intact.
Leaving the tester programme instead forces an uninstall, which wipes the state being measured.
