-- Migration 225: the pull's keyset index (2026-12-17).
--
-- `GET /mls/messages/:userId/:deviceId` pages by a keyset cursor, `(createdAt, id)` strictly after
-- the last row served (`messaging.service.ts` `pullMessages`, docs/wiki/frontend/modules/chat.md,
-- docs/wiki/frontend/modules/chat.md#the-pull-cursor-is-a-keyset-2026-12-17). The filter and the
-- ORDER BY createdAt, id both walk this one index: with the equality on (recipientId, deviceId) in
-- front, a page is an index range scan of `limit` rows, not a sort of the device's whole queue.
--
-- The older index on (recipientId, deviceId) alone is now a strict PREFIX of this one and is NOT
-- dropped here: the previous release still reads through it until this one is proven (a rollback
-- must find it), and a DROP is a destructive statement the migration gate holds. It is listed in
-- docs/wiki/backlog.d/held-migrations-and-dead-schema.md for the cleanup after the release.
--
-- CONCURRENTLY, as migration 034 built its index on this same table: a plain CREATE INDEX holds
-- SHARE on `queued_message` for the whole build and blocks every send. The runner allows it:
-- `infrastructure/lib/migrations.sh` feeds the file to psql on stdin with no `--single-transaction`,
-- so each statement commits on its own (hence no BEGIN/COMMIT here).
--
-- A CONCURRENT BUILD THAT FAILS LEAVES AN INVALID INDEX BEHIND, under this very name - the lock
-- timeout is one way to fail it. `IF NOT EXISTS` would then skip the build and keep an index the
-- planner never uses, so a leftover that is not valid is dropped first (a plain DROP INDEX: a DO
-- block cannot run DROP INDEX CONCURRENTLY; it takes the table lock for an instant, under the same
-- lock timeout).
--
-- ADDITIVE ONLY: one index, no column, no rewrite. Idempotent. DOWN (manual, loses nothing):
-- DROP INDEX IF EXISTS "IDX_queued_message_pull_keyset";
SET lock_timeout = '5s';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('"IDX_queued_message_pull_keyset"') AND NOT indisvalid
    ) THEN
        RAISE NOTICE 'dropping the INVALID leftover of IDX_queued_message_pull_keyset';
        DROP INDEX "IDX_queued_message_pull_keyset";
    END IF;
END
$$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "IDX_queued_message_pull_keyset"
    ON queued_message ("recipientId", "deviceId", "createdAt", "id");
