-- Migration 260: a Lydia cashier row that outlives its person's erasure (backlog "a Lydia cashier add
-- binds the person and not the number", item 4; owner decision 2026-12-28, "Garder le numero scelle
-- jusqu'a la confirmation").
--
-- WHY. An account erasure used to DELETE the person's `lydia_cashiers` rows even when Lydia had not
-- confirmed the removal of their number: Canari then no longer knew which number to remove, and no
-- trigger asked again. Now an unconfirmed Tresorier or Vendeur row is DETACHED instead: `userId`
-- becomes NULL (no account, no name; `addedByUserId` is anonymised by the same erasure; both
-- phone endings are cleared), `detachedAt` dates it, and the sealed phone stays in its existing
-- encrypted form until Lydia confirms the removal - 30 days at most, then a daily job deletes the row
-- and says so at ERROR naming the association, so a human removes the number in the Lydia console.
--
-- (1) `lydia_cashiers."userId"` drops NOT NULL. `lydia_cashiers_one_live_member` (migration 119,
--     `("associationId", "userId") WHERE "removedAt" IS NULL`) needs no change: PostgreSQL treats NULLs
--     as distinct in a unique index, so any number of detached rows coexist and none ever counts as
--     the member of an association. `lydia_cashiers_user` is a plain index and ignores NULL lookups.
-- (2) `lydia_cashiers."detachedAt"` timestamptz NULL: set by the erasure, NULL on every row before this
--     migration (no backfill: an old row is a person's, not a detached one).
--
-- ADDITIVE: one relaxed constraint and one nullable column. No row is rewritten or deleted here.
--
-- ROLLING DEPLOY. An image older than this migration never writes a NULL `userId` and never names
-- `detachedAt`, so it keeps working; it would read a detached row as a live cashier with no member
-- (`userId` NULL) - only after the NEW image's erasure created one.
--
-- ROLLBACK. Refuse while a detached row exists (its number may still be live at Lydia):
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM lydia_cashiers WHERE "userId" IS NULL) THEN
--       RAISE EXCEPTION 'migration 260 rollback refused: a detached cashier row still tracks a number';
--     END IF;
--   END $$;
--   ALTER TABLE lydia_cashiers ALTER COLUMN "userId" SET NOT NULL;
--   ALTER TABLE lydia_cashiers DROP COLUMN "detachedAt";
--
-- Idempotent for CD: DROP NOT NULL on a nullable column and IF NOT EXISTS change nothing on a replay.

SET lock_timeout = '5s';

ALTER TABLE lydia_cashiers ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE lydia_cashiers ADD COLUMN IF NOT EXISTS "detachedAt" timestamptz NULL;
