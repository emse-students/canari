# The migration baselines

Decision: [migrations are consolidated into a baseline](../decisions/2026-12-09/migrations-are-consolidated-into-a-baseline.md)
(owner, 2026-12-09). Tool: `tools/migration-baseline/` (bun). Runner: `infrastructure/lib/migration-baseline.sh`,
called from `apply_migrations` in `infrastructure/lib/migrations.sh`.

## What a baseline is

`apps/<service>/src/baseline/baseline.sql` (chat-delivery, core, media, social): the whole schema of that
service as of a **cut**, in one file, GENERATED. Its header is what the runner reads:

```
-- canari:baseline <service>
-- canari:cut <stable tag>
-- canari:replaces <repo-relative path of a migration file>      (one line per file)
-- canari:seeded <table>                                         (reference data it carries)
```

The files it replaces stay on disk in this release (see [the deletion](../backlog.d/held-migrations-and-dead-schema.md#p3---delete-the-migration-files-each-baseline-replaces-once-production-and-dev-are-proven-past-them)).
The cut is the latest STABLE tag (`v1.9.2`), so a production database, which has applied exactly that file
set, is "past" the baseline. Newer files (core `046`, social `204`, `205` and `206`) are ordinary migrations on top.

**THE BASELINE IS FROZEN AT ITS CUT.** It is generated from the entities AND the migration files AS THEY WERE AT
THE TAG (`git archive`, compiled into `.baseline-build`), never from HEAD. A column an entity lost after the cut
(social `packedMoves`) is therefore still in the baseline, and the newer file that drops it (`206`) takes it
away: baseline + newer files is the chain at every commit, and the committed bytes do not move when the
entities do. The equivalence test builds the REFERENCE the same way (the cut's files over the cut's entities,
then the newer files, then HEAD's entities are compared by `check`), so it is not circular: a baseline built
from HEAD would differ from it. The tag must be fetched (CI fetches it by name from the header; a shallow clone
has none).

## Why the source is "entities, then the chain"

The migrations are deltas on a schema the ORM built (TypeORM `synchronize` is off in production and dev,
the first deploy of an estate synchronised once). `ORM_SENTINEL_TABLE` (`dm_group_members`) is what
`require_orm_schema` tests for. So the faithful fresh schema is: synchronize every current entity, then
replay the chain. The generator does exactly that on PGlite (an in-process WASM Postgres; `pg_dump` from
`pglite-tools`), with `btree_gist`, `pg_trgm`, `unaccent` and `uuid-ossp` available. The entities are
compiled with `tsc` into `.baseline-build` (never committed) because bun emits no decorator metadata.

Three chain files reference a column the current entities no longer have (`social` `046`, `071`, `128`):
on an entity-built database the statement fails with `42703`. They are listed in `EMPTY_DATABASE_NOOPS`
with the reason; only those two error codes are tolerated, and a listed file that runs clean is an error,
so the list cannot go stale silently.

Each dump block is attributed to the service whose phase first produced its key; constraints, indexes,
triggers and data follow their table. That is what makes four per-service files out of one database.

## What the runner does with a baseline

For each baseline, against the ledger `schema_migrations` (`filename`, `checksum`, `applied_at`):

| State | Ledger vs replaced files | Outcome |
| --- | --- | --- |
| past | the baseline's OWN row is recorded, or ALL replaced files are | nothing runs (the baseline is recorded when only the files were); the replaced files are never run again |
| fresh | NONE recorded, and no public table but the ledger | the baseline runs in ONE transaction with its ledger row |
| unused | NONE recorded, but tables exist | the replaced files run as before (the baseline is not used); REFUSED in production, `BASELINE_UNUSED_IN_PRODUCTION`, unless `CANARI_ALLOW_UNUSED_BASELINE=1` |
| partial | SOME recorded | REFUSED, `BASELINE_PARTIAL_LEDGER`, nothing is "fixed" |

**A fresh database is not replayed on its next deploy (decision 2026-12-10, option "a recorded baseline means
past").** A database a baseline built holds the baseline's ledger row and NO replaced file, which looked like
"unused" and would have replayed the old chain over a finished schema. The baseline's own row now answers
"was this schema built from it" on its own, so the next deploy skips every replaced file. The alternative
(recording every replaced file with the baseline) was refused: it writes ~300 rows that are not history, and
a later deletion of the files would then have two ledgers to reconcile. An edited replaced file that still
exists is only warned about (`warn_edited_replaced`), as the checksum rule always did.

Other typed refusals: `BASELINE_NO_HEADER` (a baseline without its header), `BASELINE_PROBE_FAILED` (the
database could not be asked), `BASELINE_FRESH_IN_PRODUCTION` (an EMPTY production database: it would be
created from scratch; set `CANARI_ALLOW_FRESH_BASELINE=1` when that is intended). An unreadable ledger is a
refusal before anything else. `require_orm_schema` only runs when no baseline is about to be applied (a
baseline carries the schema the ORM would have built). The owner-hold check (`require_owner_approvals`)
still examines the files that are going to run; a baseline never needs an approval line because it only
re-states what is applied.

Why partial is refused and not repaired: a database that recorded part of a set has a history the
generator did not see; running the baseline on it would re-create objects, running the rest of the files
would be a guess. Principle 2 (the essential is never lost) says stop and name the cause.

## What the baseline carries, object by object

| Kind | How |
| --- | --- |
| Tables, columns, defaults, sequences, constraints, indexes, triggers, functions, enums | `pg_dump --schema-only`, normalised for comparison (see below) |
| HELD migrations (`-- canari:hold-for-owner`, 21 files, all inside the cut) | their NET effect is in the baseline, never the file; a baseline is only recorded on a database that has already applied (and so approved) them. A held file NEWER than a cut stays a file, stays held |
| Data migrations (backfills, repairs, deletes) | not replayed: on a fresh database the tables are empty, so a backfill is a no-op. The 3 files that fail on an empty database are the tolerated list above |
| Seed / reference data | detected as every table holding a row after the replay: `mail_check_round` (chat-delivery, 1 row) and `spaces` (social, 10 rows, seeded by `071`) are emitted as `INSERT`s and named by `canari:seeded`. A column whose default is volatile (the random `id`, `now()`) is left out of the `INSERT` so the default fires at install and a regeneration is byte-identical (an error if a row of another table references such a column) |
| Extensions | `btree_gist` and `uuid-ossp` (chat-delivery) are in the file. `pg_trgm` and `unaccent` are created by the services at boot (`synchronize-prerequisites.ts`), not by a migration, so they are not in the baseline |
| Roles and grants | none exist in the chain; the dump is `--no-owner --no-privileges`, so the connecting role owns everything, as today |
| Cross-service foreign keys | baselines load in service order (chat-delivery, core, media, social); the equivalence test loads them that way |

## Proof of equivalence

`bun test` in `tools/migration-baseline/` (`make test-migration-baseline`, a CI step beside
`test-ci-scripts`):

- baseline + newer files on one database, the whole old chain on another, both dumped with `pg_dump
  --schema-only`, normalised, compared block by block. Zero differences.
- the normaliser sorts blocks and table columns, drops `plpgsql`, and rewrites one PostgreSQL round-trip
  artefact (`(ARRAY['a'::character varying])::text[]` parses back as `ARRAY[('a'::character varying)::text]`,
  so a CHECK or partial index deparses two ways).
- mutation proofs that run every time: a column added to a baseline, a constraint removed from one, a newer
  file forgotten, a baseline missing - each MUST be reported, or the test is not testing.
- the shell runner is tested with a stateful `psql` stub through the REAL `migrations.sh`
  (`.github/scripts/tests/migration-baseline-runner.test.sh`, 36 assertions: each state, the production
  guard, a failing baseline, a headerless one, FRESH THEN DEPLOYED AGAIN, UNUSED IN PRODUCTION, AN EDITED
  REPLACED FILE; the stub refuses an unqualified ledger INSERT after the baseline's `search_path` preamble).
- a REAL server: `.github/scripts/tests/migration-baseline-postgres.test.sh` (`make
  test-migration-baseline-postgres`, a line of `make test-ci-scripts`, whose CI job feeds `CI passed` and holds the service; unset on a workstation it prints SKIPPED) runs the
  real `apply_migrations` and the real `psql` against the CI `postgres:18` service on an EMPTY database, then
  deploys a second time as production: nothing applied, nothing refused, the ledger unchanged. The first
  version failed 42P01 on every real fresh install (the baseline empties `search_path`, the unqualified ledger
  INSERT then found no table); the stub could not see it. The runner now sends `RESET search_path` and
  `public.schema_migrations`.
- frozen: regenerating from the cut tag reproduces every committed byte, with HEAD playing no part (`the
  baselines are frozen at their cut`; mutated by building from HEAD's entities, it fails).

**Deviation from the brief:** the comparison runs on PGlite (PG 19 wasm) inside a bun test, not against the
CI Postgres 18 service, because the CI runners have no `pg_dump` 18. **Limitation:** "current entities +
chain" is proven equal to the baseline, not to production; no production access was used. The deletion
step carries that proof ([entry](../backlog.d/held-migrations-and-dead-schema.md#p3---delete-the-migration-files-each-baseline-replaces-once-production-and-dev-are-proven-past-them)).

## Regenerating

```sh
cd tools/migration-baseline && bun install --frozen-lockfile
bun cli.mjs generate            # same cut: the tag the header names, entities and files as they were there
bun cli.mjs generate --cut-tag v1.9.2   # a new cut (fetch the tag first)
bun cli.mjs check               # baseline + newer == chain
bun churn.mjs                   # the report below, as JSON
```

A new migration is NEVER folded into a baseline by hand: it is a new file, and a later cut regenerates.

The cut is frozen by name AND by commit: every baseline carries `-- canari:cut-commit <sha>` (the commit
`v1.9.2` pointed at), and `generate`, `check` and the frozen test refuse when the tag now points elsewhere
(this repo moves a stable tag onto the shipped alpha commit, so a name alone can drift). Moving it back
fixes that; re-cutting on purpose is `generate --cut-tag <tag>`.

When HEAD's toolchain (`tsc`, `typeorm`) can no longer compile the cut's entities, the frozen byte-equality
test fails loudly, and that is the signal, not a flake: either regenerate once with the old toolchain
pinned, or re-cut on purpose at a newer stable tag (`generate --cut-tag <tag>`) and review the whole diff
of every baseline. Never edit a `baseline.sql` by hand to make the test pass.

## What the baseline collapses (`bun churn.mjs`, 307 files)

Each file was replayed on the entity-built base and the catalog (tables, columns, indexes, constraints,
triggers, functions, types) snapshotted after it, then compared with the final schema. A fresh install
never sees any of this.

**Objects created and then dropped (30), by service**

- chat-delivery: `dm_groups.successorClaimedByDeviceId` (`004` added, `009` dropped).
- core, media: none.
- social:
  - `associations.is_bde`, `document_vault_key`, `document_quota_bytes` and their NOT NULL constraints (`001`, dropped by `012`).
  - `channel_messages.reactions` (`034`, `040`); `channels.masterSecret` (`003`, `041`); `channel_workspaces.archived` (`033`, `046`).
  - `forms.memberPriceEnabled` and `memberPriceVariantKey` (`050`, `051`).
  - the table `post_audiences` with its columns, primary key, unique index, two CHECKs and foreign key (`071`, `073`).
  - the constraint `read_grant_journal_campus_not_null` (`078`, `132`).
  - the indexes `idx_poster_projects_single_publication` (`035`, `147`) and `idx_posts_reels_expiry` (`069`, `156`).

**Migrations whose net effect is nil (7)** - every object they added is gone and every one they removed is
back: chat-delivery `004_group_successor_claimed_by`; social `001_permissions_bitmask`,
`003_channels_missing_columns`, `033_workspace_archived`, `034_channel_message_reactions`,
`035_poster_publication`, `050_forms_cotisation_by_reference`.

**Migrations with no schema effect on an entity-built database (197):** chat-delivery 51 (8 data, 43 DDL
guarded by `IF NOT EXISTS`), core 24 (3 data, 21 DDL), social 122 (18 data, 101 DDL, 3 other), media 0 (all 4
add objects). These are the files that existed to bring
a database the ORM had not yet synchronised in line; the entities already say the same.

A rename shows up as a drop plus a create, and a name built at runtime is invisible to a text search: this
is evidence for a reader, not a verdict.

## What the final schema carries that nothing reads

Tables and columns added by migrations whose name appears in no service source (specs excluded; indexes
are not scanned, the planner reads them). Evidence per object and the removal, as ONE reviewed migration,
are in [the entry](../backlog.d/held-migrations-and-dead-schema.md#p3---drop-the-objects-the-final-schema-carries-that-no-code-reads-or-writes); **nothing is dropped in this
change.**

- `association_categories` and `associations."categoryId"`: only migrations `021` and `147` and specs name
  them; already tracked in [drop the global association categories](../backlog.d/held-migrations-and-dead-schema.md#p3---drop-association_categories-and-associationscategoryid-left-in-the-schema-by-migration-147).
- `association_logo_url_rewrites` (4 columns): written once by migration `106` as an audit copy; one spec
  reads it, no service does.
- `lydia_enrolled_businesses."enrolledAt"`: filled by its `DEFAULT now()`, never read (the table itself is
  live: `lydia-contract-flux.ts` joins and inserts).
