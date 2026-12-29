-- Migration 263: backfill "expiresAt" on the rows that predate migration 262's triggers, then make
-- the column NOT NULL (lead, 2026-12-29, reversible; docs/wiki/decisions/retention-expiry-by-trigger.md).
-- canari:hold-for-owner: it rewrites every row of three tables (a backfill) and tightens the columns
--
-- Each old row is given the expiry the sweep applied to it before: its creation (or deletion) date
-- plus the CONSTANT the sweep used - 365 days for a salon message, 30 for a tombstone, 90 for a
-- notification - and NEVER the current setting, so no row changes the time at which it would have
-- been deleted. Only rows still NULL are touched, so a replay changes nothing, and a row the trigger
-- stamped between 262 and this file keeps its stamp.
--
-- Pinned salon messages are backfilled too (the sweep still excludes them by `pinned`, so a message
-- pinned and later unpinned has a stamp that reads from its creation, as before).
--
-- SIZE AND LOCKS. One UPDATE per table, in this transaction: `post_notifications` is the large one (a
-- row per notification of the last 90 days, thin). The lock_timeout below refuses to wait on a hot
-- table rather than queue every writer behind this file; the deploy ledger replays the file.
--
-- TIME ZONE: the arithmetic runs on the UTC wall clock and converts back with AT TIME ZONE 'UTC' (see 262), so the
-- deploy session's TimeZone shifts nothing.
--
-- AFTER IT: "expiresAt" is NOT NULL, so an insert the trigger could not stamp fails loudly (the trigger
-- raises first; this is the second line). The sweeps delete by "expiresAt" only.
--
-- ROLLBACK (data kept; the columns stay, nullable, for the older image that ignores them):
--   ALTER TABLE channel_messages ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE channel_message_client_tombstones ALTER COLUMN "expiresAt" DROP NOT NULL;
--   ALTER TABLE post_notifications ALTER COLUMN "expiresAt" DROP NOT NULL;

BEGIN;
SET lock_timeout = '10s';

UPDATE channel_messages
   SET "expiresAt" = ("createdAt" + make_interval(days => 365)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE channel_message_client_tombstones
   SET "expiresAt" = (("deletedAt" AT TIME ZONE 'UTC') + make_interval(days => 30)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;
UPDATE post_notifications
   SET "expiresAt" = ("createdAt" + make_interval(days => 90)) AT TIME ZONE 'UTC'
 WHERE "expiresAt" IS NULL;

ALTER TABLE channel_messages ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE channel_message_client_tombstones ALTER COLUMN "expiresAt" SET NOT NULL;
ALTER TABLE post_notifications ALTER COLUMN "expiresAt" SET NOT NULL;

COMMIT;

-- Fresh statistics for the planner: the sweeps now read "expiresAt", a column that was all NULL a moment ago.
ANALYZE channel_messages;
ANALYZE channel_message_client_tombstones;
ANALYZE post_notifications;
