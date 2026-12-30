-- Migration 249: `dm_groups."imageSealed"` - the group picture is an ENCRYPTED attachment (owner, 2026-12-30).
--
-- A group picture used to be a PUBLIC media object any visitor could fetch by id. It is now encrypted by
-- the device like a conversation attachment: the key travels only inside an MLS frame, and the server
-- keeps the object's id so media reclaim and erasure keep working on ids. This flag says which kind
-- `imageMediaId` names: true for an encrypted picture, false (the default) for a public one that an
-- older client set, which stays served until the client floor carries the reader.
--
-- `imageAt` is the server time that DATES the statement the row names (the queue time of the group
-- frame that carries the picture, which every device orders by). The row is written only AFTER that
-- frame is delivered and only when the statement is newer than the one it holds, the rule the devices
-- apply: the row and the members' picture follow ONE order and cannot name different objects.
-- NULL for a picture an older client set, which any dated statement outranks.
--
-- EVERY EXISTING ROW READS false: its picture is public, as it was. Safe direction.
--
-- ADDITIVE ONLY: a column with a default. A release that predates it never reads it, so a rollback is
-- safe. Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

-- The group row is read by every send and every list: give up rather than queue behind a long
-- transaction (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly. Safe to re-run.
SET lock_timeout = '5s';

ALTER TABLE "dm_groups"
    ADD COLUMN IF NOT EXISTS "imageSealed" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "imageAt" BIGINT;
