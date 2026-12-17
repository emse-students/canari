-- Migration 225: the pull's keyset index (2026-12-17).
--
-- `GET /mls/messages/:userId/:deviceId` pages by a keyset cursor, `(createdAt, id)` strictly after
-- the last row served (`messaging.service.ts` `pullMessages`, docs/wiki/frontend/modules/chat.md,
-- docs/wiki/backlog.d/a-keyset-pull-cursor-replaces-offset-paging.md). The filter and the
-- ORDER BY createdAt, id both walk this one index: with the equality on (recipientId, deviceId) in
-- front, a page is an index range scan of `limit` rows, not a sort of the device's whole queue.
-- The older index on (recipientId, deviceId) alone is a prefix of this one and stays: other readers
-- (the ACK, the count, the purge) are tuned on it and nothing here asks to drop it.
--
-- ADDITIVE ONLY: one index, no column, no rewrite. Idempotent: IF NOT EXISTS. Not CONCURRENTLY, as
-- migration 059: the queue is a few thousand rows and the build holds a SHARE lock (writes wait,
-- reads do not) for one pass. lock_timeout: give up after five seconds rather than queue behind a
-- long transaction; the deploy then fails loudly and a re-run is safe.
-- DOWN (manual, loses nothing): DROP INDEX IF EXISTS "IDX_queued_message_pull_keyset";
SET lock_timeout = '5s';

BEGIN;

CREATE INDEX IF NOT EXISTS "IDX_queued_message_pull_keyset"
  ON queued_message ("recipientId", "deviceId", "createdAt", "id");

COMMIT;
