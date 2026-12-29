-- Migration 057: three retention durations that a DATABASE TRIGGER of social-service reads
-- (lead, 2026-12-29, reversible: docs/wiki/decisions/retention-expiry-by-trigger.md; owner, 2026-11-14:
-- "every retention duration becomes a platform admin setting ... a lowered duration applies to new
-- content only"; docs/wiki/retention-settings.md).
--
--   retention_channel_message_days    a salon message, from its creation (365; never below 365: the
--                                     client's seed floor, `GRAINE_RETENTION_FLOOR_DAYS`).
--   retention_channel_tombstone_days  the client-id trace of a deleted salon message, from its deletion (30).
--   retention_notification_days       an in-app notification (`post_notifications`), from its creation (90).
--
-- Each DEFAULT is the value the sweep applied before, so an estate keeps today's behaviour until a
-- global admin moves one at `/admin/platform`. Social-service's migration 262 creates the triggers
-- that stamp each row's "expiresAt" from these columns AT THE INSERT; no sweep reads a setting.
--
-- ADDITIVE ONLY: columns with defaults, and CHECKs. A release that predates these columns never reads
-- them, so a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor failed.

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_channel_message_days INTEGER NOT NULL DEFAULT 365;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_channel_tombstone_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_notification_days INTEGER NOT NULL DEFAULT 90;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_channel_message_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_channel_message_days"
  CHECK (retention_channel_message_days BETWEEN 365 AND 3650);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_channel_tombstone_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_channel_tombstone_days"
  CHECK (retention_channel_tombstone_days BETWEEN 1 AND 365);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_notification_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_notification_days"
  CHECK (retention_notification_days BETWEEN 1 AND 3650);
