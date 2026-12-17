-- Migration 231 : Minesweeper player profile, the flags a win put on the board (owner, 2026-12-17).
--
-- docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md. ONE nullable fact on `minesweeper_scores`: how many
-- flags the player PUT on the board during a ranked win (a flag set on a hidden cell, and the mines a chord flagged; a
-- lifted flag is never subtracted). NULL for a score written before the column: unknown, never zero. A win's replay
-- fills it (and the facts of migration 217 / 221 that older rows lack) ONCE, from the player's own reads of their
-- profile, in a bounded drain; the profile counts replay-derived totals only over rows where it is set and says how many.
--
-- ADDITIVE and plain (not held): one nullable column, no backfill of it here (SQL cannot replay a game), and one catch-up INSERT of rows that did not exist (below).
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads it:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "flagsPlaced";
--   DELETE FROM minesweeper_achievements WHERE achievement = 'youllbeback' AND "earnedAt" < <the migration date>; (only to undo the catch-up)

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "flagsPlaced" int NULL;

-- "You'll be back" (owner, 2026-12-17), a new EVENT: a win that is the player's new best AND takes the place back from a
-- rival who had passed them (the rule is `awardEvents` in minesweeper.achievements.service.ts, `/* ach:youllbeback */`,
-- which this statement repeats over the whole history). Given ONCE here, silently (a row, no push, no banner), as Top
-- Gun was in 221: to the EARLIEST win of each player that qualifies, credited to that score (removing it revokes the
-- badge) and dated by its `verifiedAt`. ON CONFLICT keeps a re-run from touching a row that exists. Banned players and
-- banned rivals are left out; the review cohort is not known to SQL here (it holds no real player).
-- The meta "any%" is made sticky in the same change, so nobody holding it loses it for want of this one.
INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
SELECT DISTINCT ON (w."userId") w."userId", 'youllbeback', 0, w.id, w."verifiedAt"
FROM minesweeper_scores w
WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = w."userId")
  AND w."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                        WHERE p."userId" = w."userId" AND p."verifiedAt" < w."verifiedAt")
  AND EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT s."userId" AS rid FROM minesweeper_scores s
      WHERE s."userId" <> w."userId" AND s."verifiedAt" <= w."verifiedAt"
        AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = s."userId")
    ) rv
    WHERE w."durationMs" < (SELECT MIN(x."durationMs") FROM minesweeper_scores x
                            WHERE x."userId" = rv.rid AND x."verifiedAt" <= w."verifiedAt")
      AND EXISTS (
        SELECT 1 FROM minesweeper_scores r
        WHERE r."userId" = rv.rid AND r."verifiedAt" < w."verifiedAt"
          AND r."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                                WHERE p."userId" = w."userId" AND p."verifiedAt" < r."verifiedAt")
          AND EXISTS (
            SELECT 1 FROM minesweeper_scores pu
            WHERE pu."userId" IN (w."userId", rv.rid) AND pu."verifiedAt" < r."verifiedAt"
              AND (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                   WHERE p."userId" = w."userId" AND p."verifiedAt" <= pu."verifiedAt")
                < (SELECT MIN(x."durationMs") FROM minesweeper_scores x
                   WHERE x."userId" = rv.rid AND x."verifiedAt" <= pu."verifiedAt")
          )
      )
  )
ORDER BY w."userId", w."verifiedAt" ASC
ON CONFLICT ("userId", achievement, tier) DO NOTHING;
