# The migration baselines

Decision: [migrations are consolidated into a baseline](../decisions/2026-12-09/migrations-are-consolidated-into-a-baseline.md) (owner). Tool: `tools/migration-baseline/` (bun). Runner: `infrastructure/lib/migration-baseline.sh`, called from `apply_migrations` in `infrastructure/lib/migrations.sh`.

## What a baseline is

`apps/<service>/src/baseline/baseline.sql` (chat-delivery, core, media, social): the whole schema of that service as of a **cut**, in one GENERATED file. Its header is what the runner reads:

```
-- canari:baseline <service>
-- canari:cut <stable tag>
-- canari:cut-commit <sha>
-- canari:replaces <repo-relative path of a migration file>      (one line per file)
-- canari:seeded <table>                                         (reference data it carries)
```

The files it replaces stay on disk until a later change deletes them ([entry](../backlog.d/held-migrations-and-dead-schema.md#p3---delete-the-migration-files-each-baseline-replaces-once-production-and-dev-are-proven-past-them)). The cut is the latest stable tag, so a production database, which has applied exactly that file set, is "past" the baseline; newer files are ordinary migrations on top.

**The baseline is frozen at its cut.** It is generated from the entities AND migration files as they were at the tag (`git archive`, compiled into `.baseline-build`), never from HEAD, so the committed bytes do not move when entities do. A column an entity lost after the cut stays in the baseline and the newer file that drops it takes it away: baseline + newer files is the chain at every commit. The cut is frozen by name AND commit (`canari:cut-commit`): `generate`, `check` and the frozen test refuse when the tag now points elsewhere (a stable tag is moved onto the shipped alpha commit). The tag must be fetched (CI fetches it by name; a shallow clone has none).

**Why "entities, then the chain".** Migrations are deltas on a schema the ORM built (`synchronize` is off in production and dev; the first deploy synchronised once). `ORM_SENTINEL_TABLE` (`dm_group_members`) is what `require_orm_schema` tests. So the generator synchronizes every current entity, then replays the chain on PGlite (in-process WASM Postgres; `pg_dump` from `pglite-tools`) with `btree_gist`, `pg_trgm`, `unaccent`, `uuid-ossp`. Entities are compiled with `tsc` (bun emits no decorator metadata). Chain files referencing a column the entities no longer have are listed in `EMPTY_DATABASE_NOOPS` with the reason (only error `42703` and the like are tolerated, and a listed file that runs clean is an error, so the list cannot go stale). Each dump block is attributed to the service whose phase first produced its key; constraints, indexes, triggers and data follow their table.

## What the runner does with a baseline

Against the ledger `schema_migrations`:

| State | Ledger vs replaced files | Outcome |
| --- | --- | --- |
| past | the baseline's own row is recorded, or ALL replaced files are | nothing runs (the baseline is recorded when only the files were) |
| fresh | NONE recorded, and no public table but the ledger | the baseline runs in ONE transaction with its ledger row |
| unused | NONE recorded, but tables exist | the replaced files run as before; REFUSED in production (`BASELINE_UNUSED_IN_PRODUCTION`) unless `CANARI_ALLOW_UNUSED_BASELINE=1` |
| partial | SOME recorded | REFUSED (`BASELINE_PARTIAL_LEDGER`), nothing is "fixed" |

- **A recorded baseline means past**: a database a baseline built holds the baseline's ledger row and no replaced file; the next deploy must not replay the old chain over a finished schema. The alternative (recording every replaced file) was refused: it writes hundreds of rows that are not history. An edited replaced file that still exists is only warned about (`warn_edited_replaced`).
- **Partial is refused, not repaired**: a database that recorded part of a set has a history the generator did not see (principle 2: the essential is never lost; stop and name the cause).
- Other typed refusals: `BASELINE_NO_HEADER`, `BASELINE_PROBE_FAILED` (the database could not be asked), `BASELINE_FRESH_IN_PRODUCTION` (an empty production database; `CANARI_ALLOW_FRESH_BASELINE=1` when intended). An unreadable ledger is refused first. `require_orm_schema` runs only when no baseline is about to apply. `require_owner_approvals` still examines the files that will run; a baseline needs no approval line because it only re-states what is applied.
- The baseline empties `search_path`, so the runner sends `RESET search_path` and uses `public.schema_migrations`.

## What the baseline carries

| Kind | How |
| --- | --- |
| Tables, columns, defaults, sequences, constraints, indexes, triggers, functions, enums | `pg_dump --schema-only`, normalised for comparison |
| Held migrations (`-- canari:hold-for-owner`, all inside the cut) | their net effect is in the baseline, never the file; recorded only on a database that already applied (and approved) them. A held file newer than a cut stays a file and stays held |
| Data migrations | not replayed: on a fresh database the tables are empty |
| Seed / reference data | every table holding a row after the replay (`mail_check_round`, `spaces`) is emitted as `INSERT`s and named by `canari:seeded`; a volatile default (random `id`, `now()`) is left out so a regeneration is byte-identical |
| Extensions | `btree_gist` and `uuid-ossp` (chat-delivery) are in the file; `pg_trgm` and `unaccent` are created by the services at boot (`synchronize-prerequisites.ts`) |
| Roles and grants | none (`--no-owner --no-privileges`; the connecting role owns everything) |
| Cross-service foreign keys | baselines load in service order (chat-delivery, core, media, social) |

## Proof of equivalence

`bun test` in `tools/migration-baseline/` (`make test-migration-baseline`, a CI step beside `test-ci-scripts`):

- baseline + newer files on one database, the old chain on another, both `pg_dump --schema-only`, normalised (blocks and columns sorted, `plpgsql` dropped, one PostgreSQL round-trip deparse artefact rewritten) and compared block by block: zero differences.
- mutation proofs that run every time: a column added to a baseline, a constraint removed, a newer file forgotten, a baseline missing; each must be reported.
- the shell runner is tested with a stateful `psql` stub through the real `migrations.sh` (`migration-baseline-runner.test.sh`: each state, the production guard, a failing and a headerless baseline, fresh then deployed again, unused in production, an edited replaced file).
- a real server: `migration-baseline-postgres.test.sh` (`make test-migration-baseline-postgres`, a line of `make test-ci-scripts`; SKIPPED when no server) runs the real `apply_migrations` and `psql` against the CI `postgres:18` service on an empty database, then deploys again as production: nothing applied, nothing refused, ledger unchanged.
- frozen: regenerating from the cut tag reproduces every committed byte, with HEAD playing no part.
- Limit: "current entities + chain" is proven equal to the baseline, not to production. The comparison runs on PGlite (PG 19 wasm) because CI runners have no `pg_dump` 18.

## Comparing a live estate

`bun cli.mjs compare <live.sql> [--release <tag>]` answers what no test here can: does production or dev hold
the schema the baselines build? `live.sql` is that estate's `pg_dump --schema-only`; `--release` is the tag it
runs (`prod-released`, `dev-deployed`), so a file merged since is not reported as missing. It builds baseline +
that release's newer files on PGlite, then compares block by block and prints both SQL texts of any difference.

- **Only six live-only blocks are excused, by name** (`LIVE_ONLY` in `cli.mjs`): the runner's ledger and its
  key, and the `pg_trgm` and `unaccent` extensions with their comments. A new excuse names its creator.
- A CRLF dump is read as LF. An input with no schema block, or without `pg_dump`'s final footer (truncated), is
  refused, never read as missing objects. An unknown argument is refused, and the commit the tag resolved to is printed.
- **A name or a spelling is not a difference** (`equivalence.mjs`, `compare` only; `check` stays literal): a
  constraint, index or CHECK whose definition is identical under another name, when one of the two names is
  a TypeORM hash (`PK_...`, `FK_...`, `UQ_...`, `CHK_...`, `IDX_...`, `REL_...`), each pairing once and logged as
  `name only:`; `uuid_generate_v4()` = `gen_random_uuid()` (both random uuids); `'1'::smallint` and `'1'::bigint` = `1`; the name of a
  NOT NULL. Two hand-written names, a unique index against a unique constraint, and everything else stay
  differences. Column order is ignored. A later migration that drops a constraint BY NAME must allow for both.
- A PostgreSQL 18 dump of a database built by these files compared with zero differences (2027-01-02,
  throwaway container), so a difference on an estate is not the dump tool's version.

## Proof 2, read 2027-01-02: both estates differ from the baselines in substance

Dev (`dev-deployed`) and production (`prod-released`) gave the same result: 323 differing blocks raw, of which
233 are name or spelling only, 0 column order only, and **90 real, identical on the two estates**. Cause: the
generator synchronizes the entities FIRST, then replays the chain, so a `CREATE TABLE IF NOT EXISTS` of the
chain is a no-op there, while on the estates it built the table. `check` cannot see this (it compares the
baselines with that same order). A FRESH database therefore differs from the estates.

| Lacking in baseline + newer, held by both estates | |
| --- | --- |
| 21 foreign keys, all `ON DELETE CASCADE` but `spaces_bdeAssociationId_fkey` and `poster_entries_zoneId_fkey` (`SET NULL`) | `association_audiences`, `association_role_history`, `channel_message_fanout`, `dm_group_last_message`, `form_respondents`, `form_seat_holds`, `member_repost_notices`, `member_reposts`, `minesweeper_replays`, `partnership_codes`, `post_republications` (2), `post_told`, `poster_entries` (3), `poster_zones`, `proposals` (2), `push_envelope`, `spaces` |
| 11 CHECK constraints | `distribution_departures` (outcome), `lydia_refunds` (amount > 0, kind, status), `pin_reset_attempt` (state), `post_told` (via), `profile_correction_requests` (status), `proposals` (status, decided, not to self), `user_blocks` (not self) |
| 5 indexes | `dm_user_dismissed_groups."userId"`, `purchase_records."userId"`, `revoked_device."userId"`, `user_tags."userId"`, `webhook_deliveries."productId"` |
| 1 table | `users_pre_wp3`, a backup table of a past repair (holds user rows; dropping it is the owner's) |

| Type or default (table: baseline, live) | |
| --- | --- |
| `timestamp` against `timestamptz`, 11 columns | `createdAt` of `document_reviewer_grants`, `group_invites`, `legacy_cotisations`, `partnership_cards`, `partnership_codes`, `poster_projects`, `user_blocks`, `workspace_invites`; `updatedAt` of `partnership_cards`, `poster_projects`; `association_role_history.created_at` |
| `varchar` against a bounded `varchar` | `association_products."iconUrl"` and `partnership_cards."iconUrl"` (500), `channels."writePolicy"` (32) |
| `post_notifications` | `"associationId"` varchar, live `uuid`; `"associationLogoUrl"` varchar, live `text` |
| `platform_config.id` | `DEFAULT 1` in the baseline, no default live |

| Index or uniqueness | |
| --- | --- |
| 4 indexes of one name, other order | `IDX_admin_flag_changes_at`, `IDX_platform_config_changes_at` (live `at DESC, id DESC`), `IDX_bio_erasures_untold` (live `NULLS FIRST`), `IDX_post_notifications_recipient_created` (live `"createdAt" DESC`) |
| 4 UNIQUE constraints (and the live side of one of them) | `group_invites.token`, `workspace_invites.token`, `user_blocks` pair: live enforces each by a unique index of another name. `UQ_device_signature_key`: constraint in the baseline, unique index live (2 blocks) |
| 35 indexes only in the baseline | `IDX_...` hash indexes of entity decorators. 31 duplicate a live index or unique index on the same columns (or its leading column); `legacy_cotisations."matchKey"`, `webhook_deliveries."nextAttemptAt"` are only partially covered live; `minesweeper_scores."durationMs"` and `profile_changes."userId"` are covered by a wider one |

What aligns them is a NEW migration per service (not written): it adds to a fresh database what the estates hold
(keys, CHECKs, types) and needs a decision per line for the rest. Re-run `compare` until it exits 0.

## Regenerating

```sh
cd tools/migration-baseline && bun install --frozen-lockfile
bun cli.mjs generate            # same cut: entities and files as they were at the tag
bun cli.mjs generate --cut-tag <tag>   # a new cut (fetch the tag first)
bun cli.mjs check               # baseline + newer == chain
bun churn.mjs                   # what the baseline collapses, as JSON
```

- **A new migration is never folded into a baseline by hand**: it is a new file, and a later cut regenerates.
- When HEAD's toolchain (`tsc`, `typeorm`) can no longer compile the cut's entities, the frozen byte-equality test fails loudly: that is the signal, not a flake. Regenerate once with the old toolchain pinned, or re-cut on purpose at a newer stable tag and review the whole diff of every baseline. **Never edit a `baseline.sql` by hand to make the test pass.**

## What the final schema carries that nothing reads

Evidence and the removals are in [the entry](../backlog.d/held-migrations-and-dead-schema.md) and the migrations' headers: `association_categories`, `associations."categoryId"` and `association_logo_url_rewrites` are dropped by held social `264`, the redundant `queued_message` prefix index by held chat-delivery `247` (built 2026-12-29); `lydia_enrolled_businesses."enrolledAt"` (default only, never read; the table is live) waits for the owner's verdict.

## A column unmapped before its drop ships

The HEAD check compares the baselines against the chain over HEAD's entities, so an entity field removed without a migration is a difference. The unmap-then-drop rule leaves a column in the database for one release on purpose, so `RETIRED_COLUMNS` in `tools/migration-baseline/lib.mjs` names each such column and the HEAD reference keeps it. Delete the entry in the pull request that adds the drop migration; the list is empty between two pairs (chat-delivery 244 emptied it). `baseline.test.mjs` proves the mechanism with an injected entry: a stale one, whose drop already ran, shows as a difference.
