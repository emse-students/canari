-- Migration 269: backfill "expiresAt" on the rows that predate migration 268's triggers, then tighten the
-- columns where the row always has one (lead, 2026-12-31, reversible;
-- docs/wiki/decisions/retention-expiry-by-trigger.md).
-- canari:hold-for-owner: it rewrites every row of five tables (a backfill) and tightens three columns
--
-- Each old row is given the expiry its sweep applied to it before: the clock plus the CONSTANT the sweep
-- used, NEVER the current setting, so no row changes the time at which it would have been deleted:
--   opening_reminders  "opensAt" + 30 days
--   content_reports    HANDLED rows only (status reviewed or dismissed): COALESCE("reviewedAt","createdAt") + 90 days;
--                      ("createdAt" is a UTC wall clock without zone, so both sides are brought to it); a pending row keeps NULL
--   live_cuts          "cutAt" + 90 days
--   bookings, booking_blocks   "endsAt" + 1 year (a calendar year, the old `BOOKING_MAX_AGE` = '1 year': 366 days
--                      across a 29 February; the setting's default for NEW rows is 365 days)
-- Only rows still NULL are touched, so a replay changes nothing, and a row the trigger stamped between 267
-- and this file keeps its stamp.
--
-- SIZE AND LOCKS. One UPDATE per table, in this transaction. `lock_timeout` refuses to wait on a hot table
-- rather than queue every writer behind this file; the deploy ledger replays the file.
--
-- AFTER IT: "expiresAt" is NOT NULL on opening_reminders, live_cuts, bookings and booking_blocks (the
-- trigger raises first; this is the second line). It stays nullable on content_reports: NULL IS "pending".
--
-- ROLLBACK (data kept; the columns stay, nullable, for the older image that ignores them):
--   ALTER TABLE opening_reminders ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE live_cuts ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE bookings ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE booking_blocks ALTER COLUMN "expiresAt" DROP NOT NULL;

BEGIN;
SET lock_timeout = '10s';

UPDATE opening_reminders
   SET "expiresAt" = (("opensAt" AT TIME ZONE 'UTC') + make_interval(days => 30)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE content_reports
   SET "expiresAt" = (COALESCE("reviewedAt" AT TIME ZONE 'UTC', "createdAt") + make_interval(days => 90)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL AND status IN ('reviewed', 'dismissed');
UPDATE live_cuts
   SET "expiresAt" = (("cutAt" AT TIME ZONE 'UTC') + make_interval(days => 90)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE bookings
   SET "expiresAt" = (("endsAt" AT TIME ZONE 'UTC') + interval '1 year') AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE booking_blocks
   SET "expiresAt" = (("endsAt" AT TIME ZONE 'UTC') + interval '1 year') AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;

ALTER TABLE opening_reminders ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE live_cuts ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE bookings ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE booking_blocks ALTER COLUMN "expiresAt" SET NOT NULL;

COMMIT;

-- Fresh statistics for the planner: the sweeps now read "expiresAt", a column that was all NULL a moment ago.
ANALYZE opening_reminders;
ANALYZE content_reports;
ANALYZE live_cuts;
ANALYZE bookings;
ANALYZE booking_blocks;
