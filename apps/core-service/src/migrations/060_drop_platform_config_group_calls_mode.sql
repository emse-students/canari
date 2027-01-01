-- canari:hold-for-owner - a DROP COLUMN: `platform_config.group_calls_mode`, the retired group-calls switch.
--
-- Migration 060: the column goes (the switch was removed on 2026-12-27: production read it `mesh`, a group
-- call is always open on the peer-to-peer mesh; docs/wiki/frontend/admin-platform-redesign.md).
--
-- WHY IT IS DEAD. chat-delivery-service stopped reading it, the admin picker and the PATCH field went, and
-- core-service stopped mapping it (stage one, first shipped in `1.12.5`, the stable `prod-released` points at).
-- `GET /api/version` no longer publishes `calls.groupMode` at all (removed, docs/wiki/legacy-compatibility.md). `1.12.4`
-- and older still map the column, so once this file has run an image that old fails on every
-- `platform_config` read. NO FLOOR IS ENFORCED YET (the rollback-floor gate is planned,
-- docs/wiki/backlog.d/p2-deploy-refuses-a-tag-older-than-the-rollback-floor.md); migrations 055 and 056
-- already require `1.12.4` or newer, and this one raises that to `1.12.5`.
--
-- COUNT BEFORE (read-only, on the estate about to run it): must answer `mesh`.
--   SELECT group_calls_mode FROM platform_config WHERE id = 1;
--
-- ROLLBACK. The deploy takes a backup right before a held migration. The shape comes back with
--   ALTER TABLE platform_config ADD COLUMN IF NOT EXISTS group_calls_mode varchar(16) NOT NULL DEFAULT 'mesh';
--   ALTER TABLE platform_config ADD CONSTRAINT "CHK_platform_config_group_calls_mode"
--     CHECK (group_calls_mode IN ('off', 'mesh'));
-- and no value is lost that mattered: the column was inert.
--
-- LOCKS. ACCESS EXCLUSIVE on `platform_config` (one row, read on request paths) for a catalogue
-- change alone (a dropped column is only marked dropped - no scan, no rewrite), released at COMMIT.
-- A request holding a lock makes the migration give up after 5 s rather than queue every read
-- behind it; the re-run is safe.
--
-- IDEMPOTENT: `DROP CONSTRAINT IF EXISTS` and `DROP COLUMN IF EXISTS`, so a replay, or a local stack whose
-- `synchronize` never had the column, does nothing. The column's CHECK goes with it; no CASCADE: no index
-- or view names it, and one that did should stop this file loudly rather than go with it.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_group_calls_mode";
ALTER TABLE platform_config DROP COLUMN IF EXISTS group_calls_mode;

COMMIT;
