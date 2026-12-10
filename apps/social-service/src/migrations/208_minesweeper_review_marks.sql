-- Migration 208 : a ranked Minesweeper win keeps four numbers of its log for the review list (owner, 2026-12-10,
-- after an attacker and defender review; each mark measured at 0 of 448 ranked wins).
--
-- docs/wiki/frontend/modules/minesweeper.md, "The review list". The server computes them from the log it already
-- receives and replays: "gamePace" (moves a second over the whole game, `fast_game_pace` above 3.0), "medianGapMs"
-- (the median gap between moves, `fast_median_gap` under 160 ms), "gapShape" (the 90th percentile of the gaps over
-- their median, `narrow_rhythm` under 2.2) and "flagTapShare" (explicit flags plus taps that changed nothing, over the
-- moves, `no_flags_or_chords` under 0.10). EVIDENCE for a moderator, never a refusal.
--
-- ADDITIVE and plain (not held): four nullable columns, no existing row read or changed, no backfill (NULL means
-- "not measured", and a score that predates them is never accused by them). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "gamePace", DROP COLUMN IF EXISTS "medianGapMs",
--     DROP COLUMN IF EXISTS "gapShape", DROP COLUMN IF EXISTS "flagTapShare";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "gamePace" double precision NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "medianGapMs" double precision NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "gapShape" double precision NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "flagTapShare" double precision NULL;
