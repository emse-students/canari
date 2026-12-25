-- canari:hold-for-owner - a DROP COLUMN: `platform_config.live_replays_mode` and its CHECK.
--
-- Migration 055: the retired live replays switch goes (docs/wiki/live-replays.md, "The platform
-- switch is removed", 2026-12-24).
--
-- WHAT IS DESTROYED. A two-state setting (`off` or `on`) of the single `platform_config` row. It read
-- `on` on production and dev on 2026-12-24, and nothing has read or written it since the switch was
-- removed: replays are always on. Nothing is lost that a reader could still use.
--
-- COUNT BEFORE (read-only, on the estate about to run it):
--   SELECT live_replays_mode FROM platform_config WHERE id = 1;   -- expected: on
--
-- WHY IT IS SAFE ONLY NOW. TypeORM names every mapped column in each SELECT and INSERT, and
-- migrations apply BEFORE the rolling replacement. `v1.12.3` (the stable before the unmapping) maps
-- the column, so this migration must reach an estate only once the image serving and every rollback
-- target is `v1.12.4` or later (the unmapping, `platform-config-live-replays-unmapped.spec.ts`).
-- `migration-drop-column.test.mjs` fails a drop of a column `prod-released` still maps, so it stays
-- red until `v1.12.4` is the stable. Merge the approval line AFTER that, never before.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `v1.12.4` may serve after this has run: it would
-- fail every platform_config statement. The shape comes back with
--   ALTER TABLE platform_config ADD COLUMN IF NOT EXISTS live_replays_mode varchar(16) NOT NULL DEFAULT 'off';
--   ALTER TABLE platform_config ADD CONSTRAINT "CHK_platform_config_live_replays_mode"
--     CHECK (live_replays_mode IN ('off', 'on'));
-- (the value `on` is the one to restore). The deploy takes a backup right before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `platform_config` (one row) for catalogue changes alone - a dropped
-- column is only marked dropped, no scan, no rewrite - released at COMMIT. The table is read on
-- almost every request, so a request holding a lock makes the migration give up after 5 s rather
-- than queue them all behind it; the re-run is safe.
--
-- IDEMPOTENT: `DROP CONSTRAINT IF EXISTS` and `DROP COLUMN IF EXISTS`, so a replay, or a local stack
-- whose `synchronize` never had the column, does nothing. No CASCADE: nothing else names the column,
-- and something that did should stop this file loudly rather than go with it.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_live_replays_mode";
ALTER TABLE platform_config DROP COLUMN IF EXISTS live_replays_mode;

COMMIT;
