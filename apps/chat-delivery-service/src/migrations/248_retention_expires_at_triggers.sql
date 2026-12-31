-- Migration 248: "expiresAt" on the queued MLS frames and the MLS commit log, STAMPED AT THE INSERT BY A
-- TRIGGER that reads the admin's retention setting (lead, 2026-12-31, reversible; owner, 2026-11-14: "a
-- lowered duration applies to new content only"; docs/wiki/decisions/retention-expiry-by-trigger.md).
--
--   queued_message   "expiresAt" = "createdAt" + platform_config.retention_queued_message_days   (90, never below 90)
--   mls_commit_log   "expiresAt" = "createdAt" + platform_config.retention_commit_log_days       (365, at least 90)
--
-- The settings are core migration 058. The sweeps (`cleanupExpiredQueuedMessages`, `pruneExpiredCommitLog`)
-- delete by "expiresAt" ONLY and read no setting, so a changed duration moves no row already stored.
--
-- THE QUEUE WINDOW IS RAISE-ONLY: a device with no key package for 90 days (`RETENTION_WINDOW_MS`, a constant)
-- is treated as gone and reset for a full re-invite; a frame dropped sooner would leave a LIVE device behind.
--
-- A ROW WITH NO USABLE SETTING FAILS THE INSERT (as in social 262): `platform_config` row absent, or the column
-- NULL or below 1, raises naming the setting; the failed send is atomic and retried by the client.
--
-- TIME ZONES: both "createdAt" are `timestamp WITHOUT time zone` (UTC wall clock); "expiresAt" is timestamptz.
-- The arithmetic runs on the UTC wall clock and is converted back with AT TIME ZONE 'UTC'.
--
-- SCHEMA ONLY (no row is read or rewritten): nullable columns, two plpgsql functions, two triggers; the old rows
-- are backfilled by migration 249 (held). NO INDEX: `queued_message` is the hottest table of the service and a
-- plain CREATE INDEX would lock its writes; the sweeps scanned it on "createdAt" (also unindexed as a leading
-- column) before, and still do hourly.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF EXISTS before each CREATE.
--
-- ROLLBACK. An older image never reads the columns:
--   DROP TRIGGER IF EXISTS trg_queued_message_expires_at ON queued_message;
--   DROP TRIGGER IF EXISTS trg_mls_commit_log_expires_at ON mls_commit_log;
--   DROP FUNCTION IF EXISTS stamp_queued_message_expires_at();
--   DROP FUNCTION IF EXISTS stamp_mls_commit_log_expires_at();
--   ALTER TABLE queued_message DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE mls_commit_log DROP COLUMN IF EXISTS "expiresAt";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE queued_message ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE mls_commit_log ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;

CREATE OR REPLACE FUNCTION stamp_queued_message_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_queued_message_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_queued_message_days is missing or unusable (%), refusing a queued message that would never expire', days;
  END IF;
  NEW."expiresAt" := (COALESCE(NEW."createdAt", now() AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_mls_commit_log_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_commit_log_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_commit_log_days is missing or unusable (%), refusing a commit that would never expire', days;
  END IF;
  NEW."expiresAt" := (COALESCE(NEW."createdAt", now() AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_queued_message_expires_at ON queued_message;
CREATE TRIGGER trg_queued_message_expires_at BEFORE INSERT ON queued_message
  FOR EACH ROW EXECUTE FUNCTION stamp_queued_message_expires_at();

DROP TRIGGER IF EXISTS trg_mls_commit_log_expires_at ON mls_commit_log;
CREATE TRIGGER trg_mls_commit_log_expires_at BEFORE INSERT ON mls_commit_log
  FOR EACH ROW EXECUTE FUNCTION stamp_mls_commit_log_expires_at();

COMMIT;
