-- Migration 249: backfill "expiresAt" on the rows that predate migration 248's triggers, then make the column
-- NOT NULL (lead, 2026-12-31, reversible; docs/wiki/decisions/retention-expiry-by-trigger.md).
-- canari:hold-for-owner: it rewrites every row of two tables (a backfill, `queued_message` being the hot one) and tightens the columns
--
-- Each old row is given the expiry its sweep applied to it before: "createdAt" + the CONSTANT (90 days for a
-- queued frame, 365 for a commit), NEVER the current setting, so no row changes the time at which it would
-- have been deleted. Only rows still NULL are touched: a replay changes nothing, and a row the trigger stamped
-- between 248 and this file keeps its stamp.
--
-- SIZE AND LOCKS. One UPDATE per table in this transaction. `queued_message` holds at most the undelivered
-- frames of the last 90 days (thin rows: payloads are shared, migration 034/244); the lock_timeout refuses to
-- queue every sender behind this file. Run it in a quiet hour; the deploy ledger replays it if it gives up.
--
-- AFTER IT: "expiresAt" is NOT NULL, so an insert the trigger could not stamp fails loudly (the trigger raises
-- first; this is the second line).
--
-- ROLLBACK (data kept; the columns stay, nullable, for the older image that ignores them):
--   ALTER TABLE queued_message ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE mls_commit_log ALTER COLUMN "expiresAt" DROP NOT NULL;

BEGIN;
SET lock_timeout = '10s';

UPDATE queued_message
   SET "expiresAt" = ("createdAt" + make_interval(days => 90)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE mls_commit_log
   SET "expiresAt" = ("createdAt" + make_interval(days => 365)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;

ALTER TABLE queued_message ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE mls_commit_log ALTER COLUMN "expiresAt" SET NOT NULL;

COMMIT;

ANALYZE queued_message;
ANALYZE mls_commit_log;
