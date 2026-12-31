-- Migration 268: "expiresAt" on the remaining swept social tables, STAMPED BY A TRIGGER that reads the
-- admin's retention setting (lead, 2026-12-31, reversible; owner, 2026-11-14: "a lowered duration applies
-- to new content only"; docs/wiki/decisions/retention-expiry-by-trigger.md). The second slice after 262.
--
--   opening_reminders   "expiresAt" = "opensAt" + retention_opening_reminder_days   (insert, and a moved opensAt)
--   content_reports     "expiresAt" = the HANDLING + retention_handled_report_days  (NULL while pending)
--   live_cuts           "expiresAt" = "cutAt" + retention_live_cut_days             (insert)
--   bookings            "expiresAt" = "endsAt" + retention_booking_days             (insert, and a moved endsAt)
--   booking_blocks      the same as bookings
--
-- The settings are core migration 058. The sweeps (`forms-reminder.scheduler.ts`, `lives.service.ts`,
-- `booking-retention.scheduler.ts`) delete by "expiresAt" ONLY and read no setting, so a changed duration
-- moves no row already stored.
--
-- A HANDLED REPORT'S CLOCK IS ITS HANDLING (lead, reversible, 2026-12-29): the stamp is made by the first
-- status change out of 'pending', from "reviewedAt" when the writer set it, else the instant of the write.
-- The column stays NULL while the report is pending, and the sweep still names its statuses, so a pending
-- row is never taken. A report inserted already handled is stamped by the insert trigger. A CHANGED DECISION
-- (reviewReport lets a moderator move reviewed <-> dismissed and rewrites "reviewedAt") RESTARTS THE CLOCK,
-- as the old sweep, which read "reviewedAt", did: a trigger on status and one on "reviewedAt" fire WHEN the
-- report is no longer pending and that column changed, and never shorten the stored expiry.
--
-- A MOVED CLOCK RE-STAMPS, with the setting in force at that moment: a "Me prevenir" ask that moves an
-- opening (`ASK_OPENING_SQL` writes "opensAt") and a rescheduled booking (`endsAt` rewritten) are a new
-- opening and a new slot; the second trigger of each table fires only when the clock really changed. A
-- RE-STAMP NEVER SHORTENS A ROW: the new expiry is GREATEST(the stored one, the computed one), so a lowered
-- setting still applies to NEW content only (owner, 2026-11-14), never to a row that merely moved.
--
-- A ROW WITH NO USABLE SETTING FAILS THE WRITE (as in 262): the platform_config row absent, or the column
-- NULL or below 1, raises naming the setting. A row that never expires is the defect this prevents.
--
-- TIME ZONES: every clock here is timestamptz; the arithmetic runs on the UTC wall clock and is converted
-- back with AT TIME ZONE 'UTC', so no session TimeZone (the deploy's psql included) adds a DST hour.
--
-- SCHEMA ONLY (no row is read or rewritten): nullable columns, indexes, plpgsql functions and triggers, so the
-- local replay may run it (`migration-class.mjs` accepts a BEFORE UPDATE OF trigger with a plain WHEN); the
-- old rows are backfilled by migration 269 (held).
--
-- ROLLING DEPLOY. The running image never names "expiresAt" and its writes are stamped anyway; its sweeps
-- keep reading the old clocks until the new image replaces it.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, and a DROP TRIGGER IF EXISTS before each CREATE.
--
-- ROLLBACK. An older image never reads the columns:
--   DROP TRIGGER IF EXISTS trg_opening_reminders_expires_at ON opening_reminders;
--   DROP TRIGGER IF EXISTS trg_opening_reminders_moved ON opening_reminders;
--   DROP TRIGGER IF EXISTS trg_content_reports_expires_at ON content_reports;
--   DROP TRIGGER IF EXISTS trg_content_reports_handled ON content_reports;
--   DROP TRIGGER IF EXISTS trg_content_reports_rereviewed ON content_reports;
--   DROP TRIGGER IF EXISTS trg_live_cuts_expires_at ON live_cuts;
--   DROP TRIGGER IF EXISTS trg_bookings_expires_at ON bookings;
--   DROP TRIGGER IF EXISTS trg_bookings_moved ON bookings;
--   DROP TRIGGER IF EXISTS trg_booking_blocks_expires_at ON booking_blocks;
--   DROP TRIGGER IF EXISTS trg_booking_blocks_moved ON booking_blocks;
--   DROP FUNCTION IF EXISTS stamp_opening_reminder_expires_at();
--   DROP FUNCTION IF EXISTS stamp_content_report_expires_at();
--   DROP FUNCTION IF EXISTS stamp_live_cut_expires_at();
--   DROP FUNCTION IF EXISTS stamp_booking_expires_at();
--   DROP FUNCTION IF EXISTS restamp_opening_reminder_expires_at();
--   DROP FUNCTION IF EXISTS restamp_content_report_expires_at();
--   DROP FUNCTION IF EXISTS restamp_booking_expires_at();
--   ALTER TABLE opening_reminders DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE content_reports DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE live_cuts DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE bookings DROP COLUMN IF EXISTS "expiresAt";
--   ALTER TABLE booking_blocks DROP COLUMN IF EXISTS "expiresAt";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE opening_reminders ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE live_cuts ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;
ALTER TABLE booking_blocks ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL;

-- The sweeps' access paths.
CREATE INDEX IF NOT EXISTS "IDX_opening_reminders_expires_at" ON opening_reminders ("expiresAt");
CREATE INDEX IF NOT EXISTS "IDX_content_reports_expires_at"
  ON content_reports ("expiresAt") WHERE "expiresAt" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "IDX_live_cuts_expires_at" ON live_cuts ("expiresAt");
CREATE INDEX IF NOT EXISTS "IDX_bookings_expires_at" ON bookings ("expiresAt");
CREATE INDEX IF NOT EXISTS "IDX_booking_blocks_expires_at" ON booking_blocks ("expiresAt");

CREATE OR REPLACE FUNCTION stamp_opening_reminder_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_opening_reminder_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_opening_reminder_days is missing or unusable (%), refusing an opening reminder that would never expire', days;
  END IF;
  NEW."expiresAt" := ((NEW."opensAt" AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_content_report_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_handled_report_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_handled_report_days is missing or unusable (%), refusing a handled report that would never expire', days;
  END IF;
  NEW."expiresAt" := ((COALESCE(NEW."reviewedAt", now()) AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_live_cut_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_live_cut_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_live_cut_days is missing or unusable (%), refusing a live cut that would never expire', days;
  END IF;
  NEW."expiresAt" := ((COALESCE(NEW."cutAt", now()) AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION stamp_booking_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_booking_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_booking_days is missing or unusable (%), refusing a booking that would never expire', days;
  END IF;
  NEW."expiresAt" := ((NEW."endsAt" AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC';
  RETURN NEW;
END
$fn$;

-- The RE-STAMP functions (a moved clock, a changed decision): same arithmetic, never shorter than what is stored.
CREATE OR REPLACE FUNCTION restamp_opening_reminder_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_opening_reminder_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_opening_reminder_days is missing or unusable (%), refusing an opening reminder that would never expire', days;
  END IF;
  NEW."expiresAt" := GREATEST(OLD."expiresAt", ((NEW."opensAt" AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC');
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION restamp_content_report_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_handled_report_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_handled_report_days is missing or unusable (%), refusing a handled report that would never expire', days;
  END IF;
  NEW."expiresAt" := GREATEST(OLD."expiresAt", ((COALESCE(NEW."reviewedAt", now()) AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC');
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION restamp_booking_expires_at() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  days integer;
BEGIN
  SELECT retention_booking_days INTO days FROM platform_config WHERE id = 1;
  IF days IS NULL OR days < 1 THEN
    RAISE EXCEPTION 'retention: platform_config.retention_booking_days is missing or unusable (%), refusing a booking that would never expire', days;
  END IF;
  NEW."expiresAt" := GREATEST(OLD."expiresAt", ((NEW."endsAt" AT TIME ZONE 'UTC') + make_interval(days => days)) AT TIME ZONE 'UTC');
  RETURN NEW;
END
$fn$;

-- WHEN clauses, not branches in the functions: a trigger fires only when its clock really changed (a moved
-- opening or slot) or when a report leaves 'pending' for the first time, and the functions stay free of any
-- data-changing word, which keeps the file replayable on a developer's database (`migration-class.mjs`).
DROP TRIGGER IF EXISTS trg_opening_reminders_expires_at ON opening_reminders;
CREATE TRIGGER trg_opening_reminders_expires_at BEFORE INSERT ON opening_reminders
  FOR EACH ROW EXECUTE FUNCTION stamp_opening_reminder_expires_at();
DROP TRIGGER IF EXISTS trg_opening_reminders_moved ON opening_reminders;
CREATE TRIGGER trg_opening_reminders_moved BEFORE UPDATE OF "opensAt" ON opening_reminders
  FOR EACH ROW WHEN (OLD."opensAt" IS DISTINCT FROM NEW."opensAt")
  EXECUTE FUNCTION restamp_opening_reminder_expires_at();

DROP TRIGGER IF EXISTS trg_content_reports_expires_at ON content_reports;
CREATE TRIGGER trg_content_reports_expires_at BEFORE INSERT ON content_reports
  FOR EACH ROW WHEN (NEW.status <> 'pending')
  EXECUTE FUNCTION stamp_content_report_expires_at();
DROP TRIGGER IF EXISTS trg_content_reports_handled ON content_reports;
CREATE TRIGGER trg_content_reports_handled BEFORE UPDATE OF status ON content_reports
  FOR EACH ROW WHEN (NEW.status <> 'pending' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION restamp_content_report_expires_at();
DROP TRIGGER IF EXISTS trg_content_reports_rereviewed ON content_reports;
CREATE TRIGGER trg_content_reports_rereviewed BEFORE UPDATE OF "reviewedAt" ON content_reports
  FOR EACH ROW WHEN (NEW.status <> 'pending' AND OLD."reviewedAt" IS DISTINCT FROM NEW."reviewedAt")
  EXECUTE FUNCTION restamp_content_report_expires_at();

DROP TRIGGER IF EXISTS trg_live_cuts_expires_at ON live_cuts;
CREATE TRIGGER trg_live_cuts_expires_at BEFORE INSERT ON live_cuts
  FOR EACH ROW EXECUTE FUNCTION stamp_live_cut_expires_at();

DROP TRIGGER IF EXISTS trg_bookings_expires_at ON bookings;
CREATE TRIGGER trg_bookings_expires_at BEFORE INSERT ON bookings
  FOR EACH ROW EXECUTE FUNCTION stamp_booking_expires_at();
DROP TRIGGER IF EXISTS trg_bookings_moved ON bookings;
CREATE TRIGGER trg_bookings_moved BEFORE UPDATE OF "endsAt" ON bookings
  FOR EACH ROW WHEN (OLD."endsAt" IS DISTINCT FROM NEW."endsAt")
  EXECUTE FUNCTION restamp_booking_expires_at();

DROP TRIGGER IF EXISTS trg_booking_blocks_expires_at ON booking_blocks;
CREATE TRIGGER trg_booking_blocks_expires_at BEFORE INSERT ON booking_blocks
  FOR EACH ROW EXECUTE FUNCTION stamp_booking_expires_at();
DROP TRIGGER IF EXISTS trg_booking_blocks_moved ON booking_blocks;
CREATE TRIGGER trg_booking_blocks_moved BEFORE UPDATE OF "endsAt" ON booking_blocks
  FOR EACH ROW WHEN (OLD."endsAt" IS DISTINCT FROM NEW."endsAt")
  EXECUTE FUNCTION restamp_booking_expires_at();

COMMIT;
