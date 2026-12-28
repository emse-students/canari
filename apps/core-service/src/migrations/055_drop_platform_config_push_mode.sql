-- canari:hold-for-owner - a DROP COLUMN: `platform_config.push_mode`, the retired estate switch.
--
-- Migration 055: the column goes (owner, 2026-12-24 and 2026-12-27: every push is a wake, Google and
-- Apple see no content; docs/wiki/protocols/content-free-push-2026-12.md sections 12 to 15).
--
-- WHY IT IS DEAD. chat-delivery stopped reading it on 2026-12-25 (the server wakes every device that
-- declared a version), the admin picker and the PATCH field went the same day, and core-service
-- stopped mapping it on 2026-12-26 (first shipped in `1.12.4`). `GET /api/version` publishes
-- `push.mode` as a constant, never from this column. The release that ships this file is the one
-- AFTER the release that stopped mapping the column, so the oldest image a rollback can reach
-- (`1.12.4`) no longer names it: `1.12.3` still mapped it, and the rollback floor this file sets is
-- `1.12.4`.
--
-- COUNT BEFORE (read-only, on the estate about to run it): the value an admin last left, which
-- nothing reads any more.
--   SELECT push_mode FROM platform_config;
--
-- ROLLBACK. The deploy takes a backup right before a held migration. The shape comes back with
--   ALTER TABLE platform_config ADD COLUMN IF NOT EXISTS push_mode character varying(16) NOT NULL DEFAULT 'wake';
--   ALTER TABLE platform_config ADD CONSTRAINT "CHK_platform_config_push_mode"
--     CHECK (push_mode IN ('full', 'wake'));
-- and no value is lost that mattered: the column was inert.
--
-- LOCKS. ACCESS EXCLUSIVE on `platform_config` (one row, read on request paths) for a catalogue
-- change alone (a dropped column is only marked dropped - no scan, no rewrite), released at COMMIT.
-- A request holding a lock makes the migration give up after 5 s rather than queue every read
-- behind it; the re-run is safe.
--
-- IDEMPOTENT: `DROP COLUMN IF EXISTS`, so a replay, or a local stack whose `synchronize` never had
-- the column, does nothing. The column's CHECK goes with it; no CASCADE: no index or view names it,
-- and one that did should stop this file loudly rather than go with it.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE platform_config DROP COLUMN IF EXISTS push_mode;

COMMIT;
