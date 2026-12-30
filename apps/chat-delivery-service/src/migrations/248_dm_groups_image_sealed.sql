-- Migration 248: `dm_groups."imageSealed"` - the group picture is an ENCRYPTED attachment (owner, 2026-12-30).
--
-- A group picture used to be a PUBLIC media object any visitor could fetch by id. It is now encrypted by
-- the device like a conversation attachment: the key travels only inside an MLS frame, and the server
-- keeps the object's id so media reclaim and erasure keep working on ids. This flag says which kind
-- `imageMediaId` names: true for an encrypted picture, false (the default) for a public one that an
-- older client set, which stays served until the client floor carries the reader.
--
-- EVERY EXISTING ROW READS false: its picture is public, as it was. Safe direction.
--
-- ADDITIVE ONLY: a column with a default. A release that predates it never reads it, so a rollback is
-- safe. Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

-- The group row is read by every send and every list: give up rather than queue behind a long
-- transaction (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly. Safe to re-run.
SET lock_timeout = '5s';

ALTER TABLE "dm_groups"
    ADD COLUMN IF NOT EXISTS "imageSealed" BOOLEAN NOT NULL DEFAULT false;
