-- Migration 059: the media tombstone duration becomes a platform admin setting (owner, 2026-11-14:
-- "every retention duration becomes a platform admin setting ... a lowered duration applies to new
-- content only"; docs/wiki/retention-settings.md). The last slice after migrations 057 and 058.
--
--   retention_media_tombstone_days  how long the index of media-service keeps the TOMBSTONE a purge
--                                   leaves (the record that lets a device reopen an expired media and
--                                   re-upload its copy), from the purge (90).
--
-- The DEFAULT is the value the sweep applied before (90 days), so an estate keeps today's behaviour
-- until a global admin moves it at `/admin/platform`. Media-service holds the value in memory and
-- stamps each NEW tombstone with its expiry at the purge; the sweep trims by that stamp, and a
-- tombstone without one (every one written before) keeps 90 days from its purge.
--
-- ADDITIVE ONLY: one column with a default, and a CHECK. A release that predates the column never
-- reads it, so a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor
-- failed.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_media_tombstone_days INTEGER NOT NULL DEFAULT 90;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_media_tombstone_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_media_tombstone_days"
  CHECK (retention_media_tombstone_days BETWEEN 1 AND 3650);

COMMIT;
