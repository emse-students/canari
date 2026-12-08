-- Migration 202 : a ranked Minesweeper win keeps how the time between its moves follows their distance (owner,
-- 2026-12-08: a rule for the review list, measured on 448 ranked wins).
--
-- docs/wiki/frontend/modules/minesweeper.md, "The review list". A hand needs time to reach a cell, so far moves
-- are slower: the rank correlation of the gap and the distance was 0.27 to 0.67 in every measured game. The
-- server computes it from the log it already receives (`travelRho`, `minesweeper.timings.ts`) and keeps the
-- number, for `no_travel_time` on the moderator's list. An EVIDENCE, never a refusal.
--
-- ADDITIVE and plain (not held): one nullable column, no existing row read or changed, no backfill (NULL means
-- "not measured", and a score that predates it is never accused by it). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "travelRho";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "travelRho" double precision NULL;
