-- Migration 194: an association's live is ended and moderated by its other holders (owner,
-- 2026-11-15, decisions 7 and 18; docs/wiki/moderation-authority.md).
--
-- 1. `lives_end_reason` and `live_cuts_live_end_reason` accept 'association': a live ended by a
--    holder of `POST_AS_ASSO` in the association it spoke for, who is not its broadcaster. It is the
--    place's own act, not moderation - no strike, the replay verdict of an ordinary end - and the
--    broadcaster's screen says who ended it (the association, never the person). A cut of a live
--    already ended that way copies the reason, as it copies every other.
-- 2. `live_chat_reported_lines` keeps the live's two owners, "liveAssociationId" and
--    "liveBroadcasterId", written by the report's transaction from the live row it already reads. A
--    live with no replay is purged within seconds of its end, and the line outlives it (up to 90
--    days): without them nothing named whose live it was, so the report fell to the platform admin
--    alone and the hide after the end (decision 18) had no regulator to ask. Backfilled from the
--    live where its row still stands, else from its cut; a line whose live is already purged keeps NULL and stays the
--    platform admin's, as before. "liveBroadcasterId" is an account id: the broadcaster's erasure
--    anonymises it (`LIVES_ERASURE_STATEMENTS`), as it does "authorId".
--
-- ADDITIVE: two constraints re-created wider (the DROP ... IF EXISTS then ADD idiom of 097), two
-- nullable columns, one UPDATE of the new columns only. Idempotent for CD.
--
-- ROLLBACK. An older image never writes 'association' and reads it as an unknown reason (its client
-- answers a generic end); the columns are ignored by an image that does not name them. To narrow
-- the constraints again, first `UPDATE lives SET "endReason" = 'broadcaster' WHERE "endReason" =
-- 'association'` (and the same on live_cuts."liveEndReason"), then re-add 097's definitions.
--
-- LOCKS. `lives` and `live_cuts` hold a handful of rows (a live row goes at its end's purge, a cut
-- after its retention): the re-validated CHECK scans them under a brief exclusive lock.
-- lock_timeout makes a contended deploy fail loudly rather than queue.

SET lock_timeout = '5s';

ALTER TABLE lives DROP CONSTRAINT IF EXISTS lives_end_reason;
ALTER TABLE lives ADD CONSTRAINT lives_end_reason
  CHECK ("endReason" IS NULL OR "endReason" IN ('broadcaster', 'association', 'dropped', 'max_duration', 'erased', 'cut'));

ALTER TABLE live_cuts DROP CONSTRAINT IF EXISTS live_cuts_live_end_reason;
ALTER TABLE live_cuts ADD CONSTRAINT live_cuts_live_end_reason
  CHECK ("liveEndReason" IN ('broadcaster', 'association', 'dropped', 'max_duration', 'cut'));

ALTER TABLE live_chat_reported_lines ADD COLUMN IF NOT EXISTS "liveAssociationId" uuid NULL;
ALTER TABLE live_chat_reported_lines ADD COLUMN IF NOT EXISTS "liveBroadcasterId" varchar(255) NULL;

UPDATE live_chat_reported_lines k
   SET "liveAssociationId" = l."associationId", "liveBroadcasterId" = l."broadcasterId"
  FROM lives l
 WHERE l.id = k."liveId" AND k."liveBroadcasterId" IS NULL;

-- A live CUT and purged still names its owners in its cut.
UPDATE live_chat_reported_lines k
   SET "liveAssociationId" = c."associationId", "liveBroadcasterId" = c."broadcasterId"
  FROM live_cuts c
 WHERE c."liveId" = k."liveId" AND k."liveBroadcasterId" IS NULL;
