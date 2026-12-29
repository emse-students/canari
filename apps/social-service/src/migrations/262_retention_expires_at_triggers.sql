-- Migration 262: "expiresAt" on the three swept tables, STAMPED AT THE INSERT BY A TRIGGER that reads
-- the admin's retention setting (lead, 2026-12-29, reversible; owner, 2026-11-14: "a lowered duration
-- applies to new content only"; docs/wiki/decisions/retention-expiry-by-trigger.md).
--
--   channel_messages                      "expiresAt" = "createdAt" + platform_config.retention_channel_message_days
--   channel_message_client_tombstones     "expiresAt" = "deletedAt" + platform_config.retention_channel_tombstone_days
--   post_notifications                    "expiresAt" = "createdAt" + platform_config.retention_notification_days
--
-- The settings are core migration 057. The sweeps (`channel-retention.scheduler.ts`,
-- `forms-reminder.scheduler.ts`) delete by "expiresAt" ONLY and read no setting, so a changed duration
-- moves no row already stored. The stamp is made where EVERY writer passes, the database, so no insert
-- site (there are over a dozen for notifications) can forget it.
--
-- A ROW WITH NO USABLE SETTING FAILS THE INSERT: the platform_config row absent, or the column NULL or
-- below 1, raises, because a row that never expires is the defect this exists to prevent. The
-- message names the setting. Core creates the row at boot, so on an estate that runs the services
-- together this never fires; it is the loud answer for the one that does not.
--
-- TIME ZONES. "createdAt" of channel_messages and post_notifications is `timestamp WITHOUT time zone`, written
-- as UTC; "expiresAt" is timestamptz. A bare `createdAt + interval` cast to timestamptz would read the
-- DEPLOY'S psql session zone and shift every expiry, and `timestamptz + days` adds calendar days in the
-- session zone (a DST hour). So the arithmetic is done on the UTC wall clock and converted back with
-- AT TIME ZONE 'UTC': the same instant under any session TimeZone. The tombstone's "deletedAt" is
-- timestamptz and is brought to the UTC wall clock first for the same reason.
--
-- ADDITIVE AND SCHEMA-ONLY (so the local replay may run it): nullable columns, three indexes,
-- three plpgsql functions, three triggers. No row is read or rewritten here; the existing rows are
-- backfilled by migration 263 (held), which then makes the columns NOT NULL. Between the two, a
-- row the old image inserts is stamped by the trigger like any other.
--
-- ROLLING DEPLOY. The running image never names "expiresAt" and its inserts are stamped anyway; its
-- sweeps keep reading "createdAt" until the new image replaces it.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, and a DROP TRIGGER IF EXISTS before each CREATE.
--
-- ROLLBACK. An older image never reads the columns:
--   DROP TRIGGER IF EXISTS trg_channel_messages_expires_at ON channel_messages;
--   DROP TRIGGER IF EXISTS trg_channel_tombstones_expires_at ON channel_message_client_tombstones;
--   DROP TRIGGER IF EXISTS trg_post_notifications_expires_at ON post_notifications;
--   DROP FUNCTION IF EXISTS stamp_channel_message_expires_at();
--   DROP FUNCTION IF EXISTS stamp_channel_tombstone_expires_at();
--   DROP FUNCTION IF EXISTS stamp_post_notification_expires_at();
--   ALTER TABLE channel_messages DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE channel_message_client_tombstones DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE post_notifications DROP COLUMN IF EXISTS "expiresAt";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE channel_messages ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE channel_message_client_tombstones ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;

-- The sweeps' access paths. Pinned messages are exempt from the sweep, so the index excludes them.
CREATE INDEX IF NOT EXISTS "IDX_channel_messages_expires_at"
  ON channel_messages ("expiresAt") WHERE pinned = false;
CREATE INDEX IF NOT EXISTS "IDX_post_notifications_expires_at"
  ON post_notifications ("expiresAt");

CREATE OR REPLACE FUNCTION stamp_channel_message_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_channel_message_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_channel_message_days is missing or unusable (%), refusing a salon message that would never expire', days;
  END IF;
  NEW."expiresAt" := (COALESCE(NEW."createdAt", now() AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_channel_tombstone_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_channel_tombstone_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_channel_tombstone_days is missing or unusable (%), refusing a tombstone that would never expire', days;
  END IF;
  NEW."expiresAt" := (COALESCE(NEW."deletedAt" AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_post_notification_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_notification_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_notification_days is missing or unusable (%), refusing a notification that would never expire', days;
  END IF;
  NEW."expiresAt" := (COALESCE(NEW."createdAt", now() AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_channel_messages_expires_at ON channel_messages;
CREATE TRIGGER trg_channel_messages_expires_at BEFORE INSERT ON channel_messages
  FOR EACH ROW EXECUTE FUNCTION stamp_channel_message_expires_at();

DROP TRIGGER IF EXISTS trg_channel_tombstones_expires_at ON channel_message_client_tombstones;
CREATE TRIGGER trg_channel_tombstones_expires_at BEFORE INSERT ON channel_message_client_tombstones
  FOR EACH ROW EXECUTE FUNCTION stamp_channel_tombstone_expires_at();

DROP TRIGGER IF EXISTS trg_post_notifications_expires_at ON post_notifications;
CREATE TRIGGER trg_post_notifications_expires_at BEFORE INSERT ON post_notifications
  FOR EACH ROW EXECUTE FUNCTION stamp_post_notification_expires_at();

COMMIT;
