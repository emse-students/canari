-- Migration 206 : a ranked Minesweeper win keeps the share of its gaps that are long pauses (owner, 2026-12-09: a
-- rule for the review list, measured on 448 ranked wins).
--
-- docs/wiki/frontend/modules/minesweeper.md, "The review list". A hand hesitates, so a game always holds a few gaps
-- much longer than its usual one (0.016 to 0.177 of them over 5 times the median, on every measured game); a program
-- that jitters a delay uniformly or gaussianly holds none. The server computes it from the log it already receives
-- (`gapTailShare`, `minesweeper.timings.ts`) and keeps the number, for `no_long_pauses` on the moderator's list. An
-- EVIDENCE, never a refusal.
--
-- ADDITIVE and plain (not held): one nullable column, no existing row read or changed, no backfill (NULL means
-- "not measured", and a score that predates it is never accused by it). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "gapTail";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "gapTail" double precision NULL;
