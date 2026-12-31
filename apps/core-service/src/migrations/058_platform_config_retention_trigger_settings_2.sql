-- Migration 058: four more retention durations that a DATABASE TRIGGER of social-service reads
-- (lead, 2026-12-31, reversible: docs/wiki/decisions/retention-expiry-by-trigger.md; owner, 2026-11-14:
-- "every retention duration becomes a platform admin setting ... a lowered duration applies to new
-- content only"; docs/wiki/retention-settings.md). The second slice after migration 057.
--
--   retention_opening_reminder_days  an opening reminder, from its opening instant (30).
--   retention_handled_report_days    a handled content report, from the moment it was HANDLED (90; never
--                                    below 90: the moderation journal keeps its acts 90 days and a report
--                                    must not vanish before the act that answers it).
--   retention_live_cut_days          a live staff cut, from the cut (90; never below 90: the strike ladder
--                                    reads the last 90 days of cuts, `LIVE_STRIKE_WINDOW_MS`).
--   retention_booking_days           a booking or a booking block, from the end of its slot (365; at least 30).
--
--   retention_queued_message_days    a queued MLS frame, from its enqueue (90; never below 90: a device is
--                                    treated as gone after 90 days without a key package, and a frame dropped
--                                    sooner would leave a LIVE device behind).
--   retention_commit_log_days        an MLS commit of the replay log, from its recording (365; at least 90).
--
-- Each DEFAULT is the value the sweep applied before, so an estate keeps today's behaviour until a
-- global admin moves one at `/admin/platform`. Social-service's migration 268 and chat-delivery's
-- migration 248 create the triggers that stamp each row's "expiresAt" from these columns; no sweep reads a setting.
--
-- ADDITIVE ONLY: columns with defaults, and CHECKs. A release that predates these columns never reads
-- them, so a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor failed.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_opening_reminder_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_handled_report_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_live_cut_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_booking_days INTEGER NOT NULL DEFAULT 365;

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_queued_message_days INTEGER NOT NULL DEFAULT 90;
ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS retention_commit_log_days INTEGER NOT NULL DEFAULT 365;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_opening_reminder_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_opening_reminder_days"
  CHECK (retention_opening_reminder_days BETWEEN 1 AND 365);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_handled_report_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_handled_report_days"
  CHECK (retention_handled_report_days BETWEEN 90 AND 3650);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_live_cut_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_live_cut_days"
  CHECK (retention_live_cut_days BETWEEN 90 AND 3650);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_booking_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_booking_days"
  CHECK (retention_booking_days BETWEEN 30 AND 3650);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_queued_message_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_queued_message_days"
  CHECK (retention_queued_message_days BETWEEN 90 AND 3650);
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_retention_commit_log_days";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_retention_commit_log_days"
  CHECK (retention_commit_log_days BETWEEN 90 AND 3650);

COMMIT;
