-- Migration 001 (media-service): the media index moves out of the JSON file into Postgres (owner,
-- 2026-12-05; docs/wiki/services/media-service.md, "Moving the state to Postgres", slice 1).
--
-- `media_index_entries`: one row per object the service ever registered, `entry` the very JSON object
-- the file held for it (class, owner, clocks, holds). `media_erased_owners`: the erased-owner record
-- (a keyed digest of the account id -> time of the latest erasure call, in ms). A NULL value is a
-- REMOVAL (a trimmed tombstone, a forgotten record), kept as a row so a replica that has not read it
-- yet still learns of it. `seq` orders the rows: every write is given one more than the highest
-- committed, under the advisory lock every writer takes (media-index-postgres.ts), so "every row
-- after my watermark" is exactly what a replica has not seen.
--
-- ADDITIVE ONLY: two new tables and their `seq` indexes, nothing existing is touched. The previous
-- release never reads them; this release imports the JSON file at its first boot (the file carries no
-- `postgresSeq`, so it was written by a build without Postgres) and keeps writing that file as a
-- rollback snapshot, so a rollback to the previous release reads the index as it is.
--
-- LOCKS: none on any existing table. `lock_timeout` bounds the catalogue lock anyway, so a contended
-- deploy fails loudly rather than queue.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run, and the local estate
-- replays it at every start (infrastructure/local/migrations-local-replay.txt).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS media_index_entries (
  media_id uuid PRIMARY KEY,
  entry jsonb,
  seq bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS media_index_entries_seq ON media_index_entries (seq);

CREATE TABLE IF NOT EXISTS media_erased_owners (
  owner_key text PRIMARY KEY,
  erased_at bigint,
  seq bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS media_erased_owners_seq ON media_erased_owners (seq);
