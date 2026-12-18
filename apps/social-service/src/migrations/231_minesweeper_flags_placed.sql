-- Migration 231 : Minesweeper player profile, the flags a win put on the board (owner, 2026-12-17).
--
-- docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md. ONE nullable fact on `minesweeper_scores`: how many
-- flags the player PUT on the board during a ranked win (a flag set on a hidden cell, and the mines a chord flagged; a
-- lifted flag is never subtracted). NULL for a score written before the column: unknown, never zero. A win's replay
-- fills it (and the facts of migration 217 / 221 that older rows lack) ONCE, in a global background drain (a scheduler
-- tick, one advisory lock, never a request); the profile counts replay-derived totals only over rows where it is set and
-- says how many.
--
-- ADDITIVE and plain (not held): one nullable column, no backfill of it here (SQL cannot replay a game), and one catch-up INSERT of rows that did not exist (below).
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads it:
--   DROP TABLE IF EXISTS minesweeper_catalogue_epochs;
--   DROP INDEX IF EXISTS idx_minesweeper_scores_facts_pending;
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "factsUnreadable";
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "flagsPlaced";
--   DELETE FROM minesweeper_achievements WHERE achievement = 'youllbeback' AND "earnedAt" < <the migration date>; (only to undo the catch-up)

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "flagsPlaced" int NULL;

-- A terminal mark: the replay of this win could not be read for its facts. The drain marks it in the same transaction
-- as its error line, so a defective win is reported ONCE and never tried again (and the profile does not count it).
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "factsUnreadable" boolean NULL;

-- When each achievement joined the catalogue, stamped by the migration that ships it, for the meta "any%": a holder who
-- earned it BEFORE an entry existed is not asked for that entry, whatever day the deploy happens (no date is written in code).
CREATE TABLE IF NOT EXISTS minesweeper_catalogue_epochs (
  achievement varchar(64) PRIMARY KEY,
  "addedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO minesweeper_catalogue_epochs (achievement) VALUES ('youllbeback') ON CONFLICT (achievement) DO NOTHING;

-- The drain's queue: only the wins still waiting for their facts are in this index, so an empty tick is one cheap read.
CREATE INDEX IF NOT EXISTS idx_minesweeper_scores_facts_pending
  ON minesweeper_scores ("verifiedAt" DESC)
  WHERE "flagsPlaced" IS NULL AND "factsUnreadable" IS NOT TRUE;

-- "You'll be back" (owner, 2026-12-17), a new EVENT: a win that is the player's new best AND takes the place back from a
-- rival who had passed them (the rule is `awardEvents` in minesweeper.achievements.service.ts, `/* ach:youllbeback */`,
-- which this statement repeats over the whole history). Given ONCE here, silently (a row, no push, no banner), as Top
-- Gun was in 221: to the EARLIEST win of each player that qualifies, credited to that score (removing it revokes the
-- badge) and dated by its `verifiedAt`. ON CONFLICT keeps a re-run from touching a row that exists. Banned players and
-- banned rivals are left out; the review cohort is not known to SQL here (it holds no real player).
-- The meta "any%" is judged against the catalogue of its award date (`minesweeper_catalogue_epochs`), so nobody holding it loses it for want of this one.
-- MEASURED (PostgreSQL 16, synthetic: 1000 players, 20000 scores): this INSERT takes about 5 s, 60000 scores about 25 s
-- (it grows with scores x rivals, once); the live query of one win takes 0.4 ms on the existing `idx_minesweeper_scores_user`
-- (an index on (userId, verifiedAt) INCLUDE (durationMs) changed nothing, so none is added).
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

-- The three other rank EVENTS - "I'll be back" (`back`), "Il ne peut en rester qu'un" (`highlander`) and "Je suis le roi du monde"
-- (`king`) - were judged only on wins written after the achievements shipped (1.11.1), and migration 221 caught up Top Gun
-- alone, so a player who was first of a promo before then holds none. Given ONCE here, silently, by the LIVE rules of
-- `awardEvents` (strict comparisons; banned players left out; the cohort is not known to SQL, as in 221), each credited
-- to the EARLIEST moment that qualifies and dated by the credited score's `verifiedAt`; ON CONFLICT leaves a row that exists.
-- A moment is a win of the player, judged on the scores up to its `verifiedAt` ("PROMO_FIRST_MIN_PLAYERS" is 2):
--   back       the win is strictly faster than every earlier score of the player;
--   highlander the win IS the player's best at that moment, the player has a promo, at least 2 players of that promo had
--              scored by then, and nobody of the promo was as fast or faster (so a promo that had ONE player, then two, is
--              not awarded at the solo win but at the first later win that is a best);
--   king       at least 2 players had scored, and nobody else was as fast or faster than the player's best (credited to that
--              best score, as live, which may precede the winning moment).
-- An event later lost (someone faster afterwards) STAYS, exactly as live: an event is a moment, not a standing.
INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
SELECT DISTINCT ON (w."userId") w."userId", 'back', 0, w.id, w."verifiedAt"
FROM minesweeper_scores w
WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = w."userId")
  AND w."durationMs" < (SELECT MIN(p."durationMs") FROM minesweeper_scores p
                        WHERE p."userId" = w."userId" AND p."verifiedAt" < w."verifiedAt")
ORDER BY w."userId", w."verifiedAt" ASC
ON CONFLICT ("userId", achievement, tier) DO NOTHING;

INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
SELECT DISTINCT ON (w."userId") w."userId", 'highlander', 0, w.id, w."verifiedAt"
FROM minesweeper_scores w
JOIN users u ON u.id = w."userId" AND u.promo IS NOT NULL
WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = w."userId")
  AND NOT EXISTS (SELECT 1 FROM minesweeper_scores p
                  WHERE p."userId" = w."userId" AND p."verifiedAt" < w."verifiedAt" AND p."durationMs" <= w."durationMs")
  AND NOT EXISTS (SELECT 1 FROM minesweeper_scores x JOIN users xu ON xu.id = x."userId"
                  WHERE xu.promo = u.promo AND x."userId" <> w."userId" AND x."verifiedAt" <= w."verifiedAt"
                    AND x."durationMs" <= w."durationMs"
                    AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = x."userId"))
  AND (SELECT COUNT(DISTINCT x."userId") FROM minesweeper_scores x JOIN users xu ON xu.id = x."userId"
       WHERE xu.promo = u.promo AND x."verifiedAt" <= w."verifiedAt"
         AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = x."userId")) >= 2
ORDER BY w."userId", w."verifiedAt" ASC
ON CONFLICT ("userId", achievement, tier) DO NOTHING;

INSERT INTO minesweeper_achievements ("userId", achievement, tier, "scoreId", "earnedAt")
SELECT DISTINCT ON (w."userId") w."userId", 'king', 0, mine.id, mine."verifiedAt"
FROM minesweeper_scores w
CROSS JOIN LATERAL (
  SELECT p.id, p."durationMs", p."verifiedAt" FROM minesweeper_scores p
  WHERE p."userId" = w."userId" AND p."verifiedAt" <= w."verifiedAt"
  ORDER BY p."durationMs" ASC, p."verifiedAt" ASC LIMIT 1
) mine
WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = w."userId")
  AND NOT EXISTS (SELECT 1 FROM minesweeper_scores x
                  WHERE x."userId" <> w."userId" AND x."verifiedAt" <= w."verifiedAt" AND x."durationMs" <= mine."durationMs"
                    AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = x."userId"))
  AND (SELECT COUNT(DISTINCT x."userId") FROM minesweeper_scores x
       WHERE x."verifiedAt" <= w."verifiedAt"
         AND NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = x."userId")) >= 2
ORDER BY w."userId", w."verifiedAt" ASC
ON CONFLICT ("userId", achievement, tier) DO NOTHING;
