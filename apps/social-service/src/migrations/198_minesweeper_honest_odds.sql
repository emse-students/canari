-- Migration 198 : a ranked Minesweeper win keeps the odds that an honest player survives its guesses (owner,
-- 2026-12-03: an automatic review list for the top of the ranking).
--
-- docs/wiki/frontend/modules/minesweeper.md, "The review list". The server already computes those odds on
-- every submit (`cheat.ts`, refused below one in a million) and threw the number away; a score between
-- one in a million and one in a thousand is not refused but is worth a moderator's look, so it is kept.
--
-- ADDITIVE and plain (not held): one nullable column, no existing row read or changed, no backfill (NULL means
-- "not measured", and a score that predates it is never accused by it). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "honestOdds";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "honestOdds" double precision NULL;
