-- Migration 254 : the summary of a lost or left RANKED minesweeper game, and the 3BV of a win (owner, 2026-12-26;
-- docs/wiki/frontend/modules/minesweeper-stats.md).
--
-- `minesweeper_loss_summaries`: ONE row per ranked challenge the player lost or left, written by the phone at the end of
-- the game (or later, from its owed list) - a duration, the safe cells opened, the mines flagged right, the flags put and
-- the share of the board cleared. Never the moves: the server still does not know a lost game, only its summary. The
-- challenge id is the key, so a summary sent twice (a retry, two devices) is stored once. Read ONLY for the player's own
-- stats screen (the totals then count every ranked game); no other member's view carries a column of it. It goes with
-- its challenge, and with its player (account erasure).
--
-- `minesweeper_scores."bbbv"`: the 3BV of the board of a win (the fewest clicks that clear it), NULL until the win's
-- replay has been read - at the submit for a new win, by the facts drain for the older ones. NULL is "not read yet"; 0 is
-- "read, and no board could be measured" (a one-move log), so the drain never rereads it.
--
-- ADDITIVE and plain (not held): one new table, one nullable column, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads either:
--   DROP INDEX IF EXISTS idx_minesweeper_scores_bbbv_pending;
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "bbbv";
--   DROP TABLE IF EXISTS minesweeper_loss_summaries;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS minesweeper_loss_summaries (
  "challengeId" uuid PRIMARY KEY REFERENCES minesweeper_challenges (id) ON DELETE CASCADE,
  "userId" varchar(255) NOT NULL,
  "durationMs" int NOT NULL CHECK ("durationMs" BETWEEN 0 AND 86400000),
  "cellsOpened" int NOT NULL CHECK ("cellsOpened" BETWEEN 0 AND 100000),
  "minesFound" int NOT NULL CHECK ("minesFound" BETWEEN 0 AND 100000),
  "flagsPlaced" int NOT NULL CHECK ("flagsPlaced" BETWEEN 0 AND 100000),
  "clearedPercent" smallint NOT NULL CHECK ("clearedPercent" BETWEEN 0 AND 100),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_minesweeper_loss_summaries_user ON minesweeper_loss_summaries ("userId");

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "bbbv" int NULL;

-- The drain's second queue: wins whose board has not been measured yet.
CREATE INDEX IF NOT EXISTS idx_minesweeper_scores_bbbv_pending
  ON minesweeper_scores ("verifiedAt" DESC)
  WHERE "bbbv" IS NULL AND "factsUnreadable" IS NOT TRUE;

COMMIT;
