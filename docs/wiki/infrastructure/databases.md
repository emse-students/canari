# Databases

PostgreSQL, Redis and Garage (S3). **`auth_db` is the only relational database**: every service shares it (logical separation by table, not database). Table names are the live ones (TypeORM snake_cases the entity class name, so most are singular unless the entity declares `@Entity('...')`). Full schema: `docs/wiki/architecture.md`.

## PostgreSQL

**Image**: `postgres:18-alpine`, pinned by digest, in the three compose files (`infrastructure/docker-compose.prod.yml`, `docker-compose.dev.yml`, `local/docker-compose.yml`) and in `boot-nest-apps` of `ci.yml`. **Bump the digest with all of them, never alone**: CI must prove `synchronize` (extensions included) on the major production runs. A minor bump keeps the cluster on its volume (no dump). **Port**: 5432 (container), 5433 (dev host). Live volumes: `infrastructure_postgres_data_18`, `canari-dev_postgres_data_18`.

| Service | Tables (key ones) |
|---|---|
| core-service | `users` (the personal notepad is a `notes` column), `platform_config` |
| chat-delivery-service | `key_package`, `one_time_key_package`, `queued_message`, `queued_payload`, `dm_groups`, `dm_group_members`, `dm_device_group_memberships`, `dm_user_dismissed_groups`, `group_invites`, `mls_commit_log`, `mls_group_info`, `push_token`, `revoked_device`, `pin_verifier` |
| social-service | `channel_*` (workspaces, channels, members, roles, messages, key distributions), `workspace_invites`, `forms`, `submissions`, `form_reminders`, `opening_reminders`, `association*`, `purchase_records`, `webhook_deliveries`, `product_checkouts` ([payments](../frontend/modules/payments.md)), `booking_*` and `bookings` ([bookings](../bookings-chantier.md)) |

### Reaching it from a workstation

Production's Postgres runs on the production host in compose project `canari-prod`; reach it with `docker exec` into its container as the database user ([estate-migration](estate-migration.md)). A box that used to host the estate may accept a connection and run no container: `No such container` reads like a typo, not the wrong machine.

- **`auth_db` is the only database.** social-service's `DB_DATABASE` default `canari_social` does not exist on prod; naming it fails and looks like a permissions problem.
- **The container name is the only thing that says which estate you are in.** The same host carries a second Postgres for dev (project `canari-dev`, production's schema and a fictional seed, [dev-environment](dev-environment.md)); a `psql` prompt cannot tell them apart. Select by compose label, as `infrastructure/dev/reset-dev-to-seed.sh` does:

```
docker ps --filter label=com.docker.compose.project=canari-prod \
          --filter label=com.docker.compose.service=postgres --format '{{.Names}}'
```

- **Anything binary never passes through a text-encoding shell.** PowerShell text-encodes stdout, so a `pg_dump | gzip` through it restores to nothing. Dumps, restores and byte pipes go through Bash; text queries may use either. Quote SQL single-outer, doubled-inner: `ssh <production-host> 'docker exec <prod-postgres-container> psql -U <db-user> -d auth_db -x -c "SELECT ... WHERE id = ''uuid''"'`.

### The `/adminer/` route - the database in a browser, for global admins

**Production only.** Adminer runs published on the host loopback; the route is a second, gated way in through the frontend nginx.

**The problem is the credential, not the proxy.** A browser that opens a page sends no `Authorization` header, and the app keeps its token in memory. So the gate is its own credential, and **`/internal/auth/verify` must never be pointed at `/adminer/`**: it answers 200 to a signed-out caller and nginx reads any 2xx as permission.

```
 admin page (web)                    nginx                        core-service              adminer
 POST /api/auth/adminer-session ---------------------------------> access token + role in DB
        <-------- Set-Cookie: canari_adminer (signed, HttpOnly, Secure, Strict, path /adminer/, 15 min)
 open /adminer/ ------------------> auth_request /internal/auth/adminer --> adminer-verify
                                     401 -> a bare 404                     (cookie live? still admin?)
                                     200 -> strip our cookie, clear identity headers ----------> login form
```

- **The cookie is stateless and signed** (`AdminerAccessService`): HMAC-SHA256 over user and expiry, with a key derived from `INTERNAL_SHARED_SECRET` (domain-labelled so one secret does not sign two things the same way). 15 minutes, **no renewal**, sent on `/adminer/` only.
- **Every request re-asks core-service whether the owner is still a global admin**, from the database (never the token's claim), because removing the role must end access at the next click.
- **It fails closed**: without `ADMINER_ENABLED=true` and a 32+ character `INTERNAL_SHARED_SECRET`, core-service issues and verifies nothing and says so at startup. Dev and local composes carry an explicit `"false"` (the wiring test requires every production key declared elsewhere). `POST adminer-session` is a 404 there, not a 403. If core-service is down the gate answers 500 and proxies nothing.
- **Every refusal is a bare 404.** Only GET, HEAD, POST reach Adminer; the four identity headers are cleared and our cookie is stripped (a `map` keeps Adminer's own `adminer_*` cookies), so upstream never holds a replayable session.
- The page is never cached, framed or indexed and carries its own CSP with no third-party host.
- It is the first of two doors: Adminer asks for the database user and password itself; Canari never holds or forwards one. Narrowing to a `SELECT`-only role is tracked in the [backlog](../backlog.md).
- Audit: every session opened, refusal, bad signature or lost role is a `warn` line in core-service.
- Web only (cookie scoped to the app's origin; native apps show an explanation).
- **PHP hardening**: `infrastructure/adminer/php-hardening.ini` is mounted read-only (`session.upload_progress.enabled = Off`). The image is upstream's, pinned by tag and digest in production's compose (`canari.deploy.replace: pinned`, moved by Dependabot); PHP is patched by moving the digest, never by the host's unattended upgrades ([cicd](../cicd.md#container-images-are-scanned-2026-10-23)).
- **Verify**: `adminer-route.test.mjs` (`make test-ci-scripts`) builds the nginx image from the real `Dockerfile.frontend` and drives it with fake upstreams: no or bad cookie 404; a good one proxies with the prefix stripped, query kept, our cookie removed, a forged `X-User-Id` dropped; PUT and DELETE 404; `/internal/auth/adminer` unreachable from outside. Traps it guards: `rewrite ... break` ends the rewrite phase (a later `set` never runs), and `return 301 /adminer/` drops the port behind a proxy (`absolute_redirect off`). Not verified: real Adminer's relative redirects.

### Migrations

A fresh database is built from the per-service baselines (`apps/*/src/baseline/baseline.sql`, frozen at a stable tag) then the newer migrations: [migration-baseline](migration-baseline.md).

NestJS services use TypeORM. In development `synchronize: true`; in production `synchronize: false`, so **every entity change needs a hand-written SQL file** in that service's `src/migrations/` or the column does not exist in production. **TypeORM builds no deployed schema**: `synchronize` is an explicit `TYPEORM_SYNCHRONIZE=1` (local stack and CI boot probe only), and a service refuses to start with it beside `NODE_ENV=production`.

The CD workflow (`.github/workflows/serve-prod.yml`, "Run database migrations") sorts `apps/*/src/migrations/*.sql` by path and applies each file not in the `schema_migrations` ledger (`filename`, `checksum`, `applied_at`) inside the postgres container with `ON_ERROR_STOP=1`; a failing migration fails the deploy.

Rules:

- **Idempotent, always**, because a deploy that dies mid-run re-runs later files. `IF [NOT] EXISTS`, or a `DO $$` guard for DDL without one.
- **Never edit an applied migration**: the checksum is recorded and production keeps the version it ran. Write a new one.
- **Quote camelCase columns**, because unquoted `writePolicy` folds to `writepolicy`.
- **One number per service directory**: gaps are fine, duplicates are not (ordering would depend on the rest of the filename).
- **Backfills are narrowly conditioned**, because a one-shot data backfill that replays silently reverts admin changes.
- **A migration the owner must see is HELD.** A `-- canari:hold-for-owner` line, or any statement not plainly additive (any `DROP` but `CONSTRAINT`, `DEFAULT`, `NOT NULL`, `INDEX|TRIGGER <name>`; `RENAME`, `TRUNCATE`, `DELETE FROM`, `MERGE`, a column `TYPE` change, dynamic `EXECUTE`, `COPY ... PROGRAM`, `DETACH PARTITION`, `CREATE RULE`, a psql backslash command; anything the scanner cannot be sure it reads as psql does: non-ASCII outside a string or comment, a CR in a line, `standard_conforming_strings`) refuses the release tag and fails the deploy before anything applies, until `infrastructure/migration-approvals.txt` approves the file's checksum (a line the owner merges by hand). **A held file merged to `main` blocks every release until approved or reverted.** An approved one applies right after a database dump ([cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)).
- **A CHECK that evaluates to NULL passes**: `COALESCE` or `IS NOT NULL` every nullable operand.
- **A database with no ledger is never handed the migration loop.** The local estate runs `synchronize` and has no `schema_migrations`; sourcing `infrastructure/lib/migrations.sh` against it treats every file as unapplied and replays one-shot data migrations (it once deleted every community). The file set is a patch set, not a schema: a brand-new production database comes from a backup restore ([backup](backup.md)), never from replaying migrations.
- To check production against the entities, compare `information_schema.columns` with the `@Column` declarations.

#### Extensions and an EXCLUDE constraint

- **The migration role can create an extension**: the deploy runs `psql -U "$POSTGRES_USER"`, the bootstrap superuser. Installed: `pg_trgm`, `unaccent` (core-service creates them at boot) and `btree_gist` (migration 087, `SCHEMA public`, wrapped so a refusal fails the deploy with the one command a superuser must run). **An extension an entity's DDL needs must also exist where `synchronize` builds the schema**: social-service's `dataSourceFactory` (`src/common/synchronize-prerequisites.ts`) creates the listed extensions, only when synchronising.
- **An EXCLUDE constraint holds under contention but its losers are not always told `23P01`**: concurrent bare inserts on one slot gave one winner and the rest `40P01 deadlock_detected`. `SELECT ... FOR UPDATE` on the parent row (the resource) first, in the same transaction, serialises writers so every loser gets `23P01` (`isExclusionViolation`). Both shapes run in `bookings.integration.spec.ts`.

### Backup

Daily `pg_dump -d auth_db --clean --if-exists`, gzip: [backup](backup.md).

### Crossing a major version - the rehearsed procedure

**A datastore major is an operation, not a dependency update.** An auto-merged `postgres:15 -> 18` once exited against the existing data directory and every service lost `auth_db` for 33 minutes; `.github/scripts/lib/ceiling.sh` now refuses that class of update, `version-gap.yml` stays `evidence: none`, and **18 -> 19 needs this same procedure and window**. The 15 -> 18 crossing was performed with a logical dump and restore onto a new volume (so nothing ever opened a 15 data directory, which is what the ceiling asks).

**18+ refuses the old layout for two reasons that must be answered in the same change**: a 15 cluster is not readable by 18 (`pg_upgrade` needs both majors' binaries, which no official image carries), and 18+ expects one mount at `/var/lib/postgresql` with the cluster in a major-version subdirectory, where this repository used to mount `postgres_data` at `/var/lib/postgresql/data`. Starting 18 on a 15 volume prints "there appears to be PostgreSQL data in ..." and exits 1 before postgres starts.

The path is a logical dump and restore (a small database restores in seconds, so `pg_upgrade` buys nothing). Re-measure the size before the window.

1. **Dump, off production, through Bash**: `ssh <production-host> 'docker exec <prod-postgres-container> pg_dump -U <db-user> -d auth_db -Fc' > prod-auth_db.dump`.
2. **Verify the dump is readable, not merely written**: `pg_restore --list`, then restore into a fresh cluster of the new major with the new mount (`-v pg18_verify_data:/var/lib/postgresql`) using `pg_restore --no-owner --exit-on-error -U canari -d auth_db`. **`--exit-on-error` is not optional**: otherwise `pg_restore` reports errors and exits 0.
3. **Compare per table, never a total.** Tables, indexes, constraint classes `c`/`f`/`p`/`u`, enum types, invalid indexes, extensions, collation must match. Expected differences: the tables that move while the estate is live (queues, one-time key packages, notifications), and **constraint class `n`**, since PostgreSQL 17 catalogues NOT NULL constraints (a `count(*) FROM pg_constraint` check goes red on a correct migration). Then run the hot paths (the `pg_trgm` + `unaccent` search, the association joins). Both images are Alpine (musl), so the sort order does not move under the indexes.
4. **Boot the application** (core-service) against the new cluster.
5. **Cutover is user-visible downtime on both estates.** The image tag and the mount move in ONE commit (mounting `/var/lib/postgresql` while the image is 15 makes 15 initialise a fresh cluster over the volume), across the three compose files. **A merge is safe; a release is not**: nothing deploys on a push (`serve-prod.yml` is called by `release.yml` alone, on a stable, `serve-dev.yml` on a pre-release), but a release before the new volumes hold data recreates postgres on an EMPTY volume, which 18 accepts, so the estate comes up green and serves nothing until `require_orm_schema` in `deploy-environment.sh` fails with "this production schema is GONE". **Dev crosses first**: a stable needs a pre-release that served dev at that commit, and dev's seed is reloaded by `reset-dev-to-seed.sh`, so dev needs no dump.

The sequence on the box (the checkout carries `infrastructure/.env` with `TAG`; the stop list is derived because a typed one goes stale):

```sh
cd <deploy-checkout>
dc() { docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env "$@"; }
dc stop $(dc config --services | grep -vE '^(postgres|redis|garage|adminer)$')   # writers only
docker exec infrastructure-postgres-1 pg_dump -U canari -d auth_db -Fc > /tmp/cutover.dump
pg_restore --list /tmp/cutover.dump | tail -1                                     # read it back
git fetch origin main && git checkout origin/main -- infrastructure/docker-compose.prod.yml
dc up -d postgres && dc exec -T postgres pg_isready -U canari -d auth_db          # 18 on the NEW volume
docker cp /tmp/cutover.dump infrastructure-postgres-1:/tmp/cutover.dump
dc exec -T postgres pg_restore --no-owner --exit-on-error -U canari -d auth_db /tmp/cutover.dump
# compare per table BEFORE any writer returns, then:
dc up -d
```

**The rollback is written before the window opens, and it is the point of the new volume**: the old `postgres_data` is never written by 18, so rolling back is `git checkout HEAD -- infrastructure/docker-compose.prod.yml` and `dc up -d`, in under a minute. It is good only until the first write lands on 18. Delete an old volume BY NAME after checks (no container references it, its `PG_VERSION` is the old major, the live pair is the new one), never `docker volume prune`.

## Redis

**Image**: `redis:alpine`. **Port**: 6379 (container), 6380 (dev host). **Not persisted** (no AOF/RDB): presence and pending frames are ephemeral; history streams are the durable record.

| Key / channel | Type | Purpose |
|---|---|---|
| `chat:messages` | pub/sub | chat-delivery-service -> chat-gateway: `{ recipientId, deviceId, proto, groupId, senderId, ... }` |
| `chat:channel_events` | pub/sub | social-service -> chat-gateway: `{ type, data, userIds[], timestamp }` |
| `user:online:{userId}:{deviceId}` | string | Presence, TTL 20 s, refreshed on each WebSocket Pong, deleted on clean disconnect; value `sessions-1` from a current gateway (never written over an older gateway's `true`) |
| `addressing:sessions:{userId}:{deviceId}` | hash | One field `{process}:{connection}` per live session on any gateway process, valued `addressed-history-1` or `-` only (shipped chat-delivery compares it whole); each field written with its expiry (`HSETEX`, the presence TTL) and removed when its session ends |
| `addressing:join-ask:{userId}:{deviceId}` | hash | Twin of the above, valued `join-ask-1` or `-`, written and removed by the same scripts |
| `addressing:left:{userId}:{deviceId}` | hash | Sessions that ended, each for one presence TTL, so a refresh in flight cannot rewrite a retired session's field |
| `history:{groupId}` | stream | Appended on each `POST /api/mls/send`; read via `GET /api/mls/history/:groupId?after=<streamId>` |
| `group:members:{groupId}` | set | Active device members (welcome forward) |
| `pending_welcomes:{userId}` | list | WS frames queued while a device is offline |
| `mls:addlock:{groupId}` | string | Distributed add-lock, one holder per group (`ADD_LOCK_TTL_SEC`, 30 s) |

The `addressing:*` keys are read by chat-delivery before it addresses a history answer ([history-answer-addressing](../protocols/history-answer-addressing.md), [chat-gateway](../services/chat-gateway-presence.md#presence)).

## Garage

**Image**: `dxflrs/garage:v2.3.0` (replaced MinIO, unmaintained upstream, [docker](docker.md)). **S3 API port**: 3900 (container; dev host `GARAGE_API_HOST_PORT`, default 19100). **Admin API port**: 3903 (health check and CLI). S3-compatible store used only by media-service through the generic `minio` npm client.

One bucket, `canari-media` (`GARAGE_BUCKET`), holds both encrypted media blobs (AES-256-GCM, client-side) and resized public images (`storage.service.ts`). The `garage_data` and `garage_meta` volumes are backed up by the deduplicated restic repository (`infrastructure/backup/backup-objects.sh`), not a tar ([backup](backup.md)).

### Finding every media reference a copy carries but cannot serve

No copy of production exists (production data is never copied); this is the lesson kept for the day a copy of anything returns. A copy restores a Postgres dump and never touches Garage, so every media id in restored rows names a blob only production's store holds. `infrastructure/lib/copy-strips.sh` clears them and counts what is left, refusing the restore unless zero.

**That count enumerates columns, which is a claim about a schema, and goes stale in silence**: it once reported 0 over rows still pointing at production (`posts.comments` is a jsonb array whose `media` sits below any column list). Settle it by asking the database: run this against a fresh copy after any schema change that adds a place a media reference can hide, and add what it names to both the strip and the count in `copy-strips.sh` (which cannot run it itself: `local-copy-guards.test.sh` fails if that file mentions `docker exec` or `psql`, since the writable-target allowlist belongs in the script owning the target):

```sh
docker exec canari-local-postgres-1 psql -U admin -d auth_db -tAc "
do \$\$ declare r record; n bigint; begin
  for r in select c.table_name, c.column_name from information_schema.columns c
           join information_schema.tables t on t.table_name = c.table_name
             and t.table_schema = 'public' and t.table_type = 'BASE TABLE'
           where c.table_schema = 'public'
             and c.data_type in ('text','jsonb','character varying') loop
    execute format('select count(*) from %I where %I::text ~ %L',
                   r.table_name, r.column_name, 'mediaId|/api/media/') into n;
    if n > 0 then raise notice 'RESIDUE % . % rows=%', r.table_name, r.column_name, n; end if;
  end loop; end \$\$;"
```

## See also

[backup](backup.md), [migration-baseline](migration-baseline.md), [storage-and-retention](storage-and-retention.md), [dev-environment](dev-environment.md).
