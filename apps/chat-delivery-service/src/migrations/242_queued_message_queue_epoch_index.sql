-- Migration 242: the queue-epoch read's index (2026-12-24).
--
-- `queuedFrameEpochsOf` (`messaging.service.ts`) runs inside every member commit's advance
-- transaction: it reads ONE group's undelivered frames of ONE device (equality on recipientId,
-- deviceId and groupId, then isCommit/isWelcome IS NOT TRUE, ORDER BY createdAt). The only index
-- that served it was (recipientId, deviceId), so it walked the device's undelivered rows of EVERY
-- group before the group filter. With groupId third and createdAt last the read is an index range
-- scan of that group's rows already in order, whatever the length of the rest of the queue
-- (docs/wiki/services/chat-delivery-mls-background-welcome.md, the commit gate).
--
-- CONCURRENTLY, as migrations 034 and 225 built theirs on this same table: a plain CREATE INDEX
-- holds SHARE on `queued_message` for the whole build and blocks every send. The runner allows it:
-- `infrastructure/lib/migrations.sh` feeds the file to psql on stdin with no `--single-transaction`,
-- so each statement commits on its own (hence no BEGIN/COMMIT here).
--
-- A CONCURRENT BUILD THAT FAILS LEAVES AN INVALID INDEX BEHIND, under this very name. `IF NOT
-- EXISTS` would then skip the build and keep an index the planner never uses, so a leftover that is
-- not valid is dropped first (a plain DROP INDEX: a DO block cannot run DROP INDEX CONCURRENTLY).
--
-- ADDITIVE ONLY: one index, no column, no rewrite. Idempotent. DOWN (manual, loses nothing):
-- DROP INDEX IF EXISTS "IDX_queued_message_queue_epoch";
SET lock_timeout = '5s';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('"IDX_queued_message_queue_epoch"') AND NOT indisvalid
    ) THEN
        RAISE NOTICE 'dropping the INVALID leftover of IDX_queued_message_queue_epoch';
        DROP INDEX "IDX_queued_message_queue_epoch";
    END IF;
END
$$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "IDX_queued_message_queue_epoch"
    ON queued_message ("recipientId", "deviceId", "groupId", "createdAt");
