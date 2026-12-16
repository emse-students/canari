-- Migration 217 : Minesweeper achievements (owner, 2026-12-15, charter principle 3).
--
-- docs/wiki/frontend/modules/minesweeper.md, "Achievements". One row per (player, achievement, tier) EARNED, never a
-- row for a loss: the primary key IS the idempotence (a second award inserts nothing). `scoreId` names the verified
-- ranked win that earned it, and deleting that score (a moderator's removal) sets it NULL, never deletes the row: the service then
-- re-credits the row to another win that still justifies it (keeping its `earnedAt`) or revokes it (it is the only
-- writer, under the player's advisory lock). The others are recomputed from the surviving scores. Five nullable facts on `minesweeper_scores` record what the
-- replay saw of a win (guesses survived, flag actions, wasted moves, wrong flags, every mine flagged): NULL for a score written before, and a NULL
-- never earns the achievement that reads it.
--
-- ADDITIVE and plain (not held): one new table, five nullable columns, no row read or changed, no backfill.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads them:
--   DROP TABLE IF EXISTS minesweeper_achievements;
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "guessCount", DROP COLUMN IF EXISTS "flagActions",
--     DROP COLUMN IF EXISTS "wastedMoves", DROP COLUMN IF EXISTS "wrongFlags",
--     DROP COLUMN IF EXISTS "allMinesFlagged";

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS minesweeper_achievements (
  "userId"      varchar(255) NOT NULL,
  achievement   varchar(32)  NOT NULL,
  tier          smallint     NOT NULL DEFAULT 0,
  "scoreId"     uuid         NULL REFERENCES minesweeper_scores (id) ON DELETE SET NULL,
  "earnedAt"    timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", achievement, tier)
);

CREATE INDEX IF NOT EXISTS "IDX_minesweeper_achievements_score" ON minesweeper_achievements ("scoreId");

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "guessCount" int NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "flagActions" int NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "wastedMoves" int NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "wrongFlags" int NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "allMinesFlagged" boolean NULL;
