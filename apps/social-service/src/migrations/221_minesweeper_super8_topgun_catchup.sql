-- Migration 221 : Minesweeper "Super 8" fact, and the one-time catch-up of "Top Gun" (owner, 2026-12-17).
--
-- docs/wiki/decisions/2026-12-17/minesweeper-achievements-tuned.md. (220 is taken by another pull request's
-- migration; the ledger orders by file name, nothing needs the numbers to be contiguous.)
--
-- 1. One nullable fact on `minesweeper_scores`: whether the replayed board held a safe cell showing 8 ("Super 8", a
--    `win` achievement judged by the server). NULL for a score written before the column: unknown, never "no".
-- 2. "Top Gun" (rank 10 or better in the general ranking) was an EVENT, awarded at the win, so a player who was in
--    the top 10 before the achievements shipped has none. It is given ONCE here, silently (a row, no push, no
--    banner), to the players in the top 10 NOW: each player's best time (their fastest score, the earliest on a
--    tie), banned players left out as every ranking does, ranked with RANK() so that ties share a place exactly as
--    the live award does ("fewer than 10 players strictly faster"). The row is credited to that best score, so
--    removing it revokes the badge as it revokes the live one (the foreign key sets it NULL, then `reconcile`
--    deletes it), and `earnedAt` is that score's `verifiedAt`.
--    WHY SQL AND NOT A RECONCILE: a reconcile re-derives on every read, so a rule "whoever is in the top 10 holds
--    Top Gun" would hand it to every later climber without the win that earned it and re-grant what a removal
--    revoked: Top Gun is a moment, and this is the one moment it is replayed. The ledger runs a migration once, and
--    ON CONFLICT keeps a re-run (a manual replay) from touching a row that exists. No clock is read.
--    The review cohort (the fictional accounts ranked apart) is not known to SQL here: it holds no real player.
--
-- ADDITIVE: one nullable column, and INSERTs of rows that did not exist (no row read back, changed or deleted).
-- Not held.
--
-- ROLLBACK. An older image never reads the column or the rows it did not write:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "hasEight";
--   DELETE FROM minesweeper_achievements WHERE achievement = 'topgun' AND "earnedAt" < <the migration's date>;
--   (only if the catch-up itself must be undone; a live award is a row like any other)

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "hasEight" boolean NULL;

WITH best AS (
  SELECT DISTINCT ON (s."userId") s."userId" AS uid, s.id AS score_id, s."durationMs" AS ms, s."verifiedAt" AS verified
  FROM minesweeper_scores s
  WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
  ORDER BY s."userId", s."durationMs" ASC, s."verifiedAt" ASC
),
ranked AS (
  SELECT uid, score_id, verified, RANK() OVER (ORDER BY ms ASC) AS place FROM best
)
INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
SELECT uid, 'topgun', 0, score_id, verified FROM ranked WHERE place <= 10
ON CONFLICT ("userId", achievement, tier) DO NOTHING;
