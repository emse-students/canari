-- Migration 207 : the association row keeps Lydia's own words for the last refusal of its Business (owner, 2026-12-10).
--
-- docs/wiki/decisions/2026-12-10/lydia-validated-clears-a-refusal.md. When Lydia answers a real `request/do` with
-- error 5 or 2701, the cause is already typed (`lydiaReadinessCause`); what the managers need to act is the sentence
-- Lydia sent ("Ce lieu d'activite est temporairement bloque"). It is DISPLAYED only, never classified on, and holds
-- no token. Written by `AssociationsService.setLydiaReadiness` with the cause, cleared when the Business is ready.
--
-- ADDITIVE and plain (not held): one nullable column, no existing row read or changed, no backfill (NULL means
-- "no message on record"). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE associations DROP COLUMN IF EXISTS "lydiaReadinessDetail";
--   ALTER TABLE associations DROP COLUMN IF EXISTS "lydiaClearedRefusal";

SET lock_timeout = '5s';

ALTER TABLE associations ADD COLUMN IF NOT EXISTS "lydiaReadinessDetail" varchar(300) NULL;

-- The refusal cause an unsigned VALIDATED cleared, so the same refusal again (nothing proven between) tells nobody twice.
ALTER TABLE associations ADD COLUMN IF NOT EXISTS "lydiaClearedRefusal" varchar(20) NULL;
