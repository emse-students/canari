-- canari:hold-for-owner - a DROP COLUMN: `queued_message."content"`, the pre-MLS plaintext payload.
--
-- Migration 244: the retired `content` column of the delivery queue goes.
--
-- WHAT IS DESTROYED. The column held the plaintext body of a message queued by the pre-MLS send
-- path. That path was refused on 2026-10-22 (`proto_required`), the entity field and every read of
-- the column were removed on 2026-12-24 (#5326), and a read-only count on production found 0 rows
-- with `content IS NOT NULL` out of 75070. Nothing is lost: there is no data to give back.
--
-- COUNT BEFORE (read-only, on the estate about to run it):
--   SELECT count(*) FROM queued_message WHERE content IS NOT NULL;
--
-- WHY IT IS SAFE NOW. The unmapping (#5326) is an ancestor of `prod-released` (`v1.12.3`), and dev
-- serves an image carrying it (dev floor: `v1.12.3-alpha.6`). Migrations apply BEFORE the rolling
-- replacement, and the image before the unmapping (before `v1.12.3-alpha.6`) names `"content"` in its
-- queue INSERTs and SELECTs: with the unmapping already in production the old container keeps working
-- during the window. `migration-drop-column.test.mjs` fails a drop
-- of a column `prod-released` still maps.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `v1.12.3` (the stable carrying the unmapping; on dev, older than
-- `v1.12.3-alpha.6`) may
-- serve after this has run: it would fail every queue INSERT and SELECT on the missing column. The
-- shape comes back with
--   ALTER TABLE queued_message ADD COLUMN IF NOT EXISTS "content" varchar NULL;
-- and the deploy takes a backup right before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `queued_message` for a catalogue change alone (a dropped column is only
-- marked dropped - no scan, no rewrite), released at COMMIT. Every send writes and every pull reads
-- this table, so a request holding a lock makes the migration give up after 5 s rather than queue
-- them all behind it; the re-run is safe.
--
-- IDEMPOTENT: `DROP COLUMN IF EXISTS`. No CASCADE: no index, view or constraint names the column,
-- and one that did should stop this file loudly rather than go with it.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE queued_message DROP COLUMN IF EXISTS "content";

COMMIT;
