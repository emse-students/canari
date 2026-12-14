# The ~300 migrations are consolidated into one generated baseline per service

Decided by the owner on 2026-12-09: the chains had grown to about 300 files (social 195, chat-delivery 62,
core 44, media 4), most of them deltas on a schema nobody can read in one place, some contradicting each
other (a column added then dropped, an index replaced, a table made then removed). A fresh database
should be built from one file, not by replaying that history.

Charter principles touched ([principes](../../../principes.md)): **2 - the essential is never lost** (a
production database must never be re-created, half-created or "repaired" by this change, so every state the
runner can meet has a defined, loud outcome) and **7 - simplicity** and **8 - durability** (a schema that a
newcomer can read, and a chain that does not grow for ever). Principle 2 wins every conflict below.

## What was decided

1. **One baseline per service**, `apps/<service>/src/baseline/baseline.sql`: the full schema as of a named
   cut (the files of the latest STABLE tag), plus the migrations after it, which stay ordinary files.
2. **It is generated, never written.** `bun tools/migration-baseline/cli.mjs generate` builds the schema the
   way a real deploy does (the entities' ORM schema, then the chain replayed on a throwaway Postgres) and
   dumps it with `pg_dump --schema-only`. `check` proves baseline + newer files equals the whole old chain.
3. **The runner decides by its own ledger** (`schema_migrations`), see the four states in
   [migration-baseline](../../infrastructure/migration-baseline.md#what-the-runner-does-with-a-baseline).
   A database already past the baseline (production, dev) never runs it, it only records it; a partly
   recorded one is REFUSED with a typed error; a fresh one runs it, and the row in the ledger commits with
   it. An empty PRODUCTION database is refused unless the operator says it is intended.
4. **The old files stay in this change.** Deleting them is a later step, only once production and dev are
   shown to have recorded every one of them, with a read-only proof
   ([the entry](../../backlog.d/held-migrations-and-dead-schema.md#p3---delete-the-migration-files-each-baseline-replaces-once-production-and-dev-are-proven-past-them)).
5. **Dead objects found on the way are listed, never dropped here**
   ([the entry](../../backlog.d/held-migrations-and-dead-schema.md#p3---drop-the-objects-the-final-schema-carries-that-no-code-reads-or-writes)).

## The cut is the latest stable, not the latest alpha

The baseline replaces the file set of `v1.9.2`. A cut on the newest alpha would make production (which has
applied `v1.9.2`'s files only) a PARTIAL state the runner must refuse, on the very first deploy. Two newer
files therefore stay deltas on top of it (core `046`, social `204`) and are applied as before.

## The safest order, and why

1. Merge this change. Dev (pre-release) takes it: every file is recorded, so each baseline is only
   recorded. That is the first real proof of the "past" state, on the estate that mirrors production.
2. A stable ships it to production the same way: the schema is not touched, four ledger rows are added.
3. Wait for a release cycle with no rollback to a release older than the baseline (the older release still
   reads its own files, which the ledger still lists).
4. Only then the deletion step: run the read-only ledger proof on production AND dev, run the schema-only
   dump comparison against both (the lead, with the tool's normaliser), and delete the replaced files in
   one reviewed pull request. Deleting first would break the "past" check (a ledger row with no file is
   harmless, but a file missing from a database still on an older release is not).

## What this decision does not claim

The baseline is built from "current entities + the chain". Nothing here can prove that equals production
byte for byte, because that needs the production catalog and this change never connects to it. The
deletion step owns that proof and is blocked on it.

Equivalence is tested on PGlite (an in-process WASM Postgres), not on the CI Postgres 18 service, because
the runners hold no `pg_dump` of the matching version; the generated preamble is version-neutral so the
same file loads on both.
