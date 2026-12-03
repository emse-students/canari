-- Migration 194 : a ranked Minesweeper win records whether the server SAW the game begin (owner,
-- 2026-12-03: how to make a faked score as hard as possible for an AI).
--
-- docs/wiki/frontend/modules/minesweeper.md, "A game the server saw begin". A challenge is issued
-- possibly hours before it is played (a spare, or an offline game), so the time since ISSUE bounds
-- nothing: a forger who solved the seed offline only had to wait out the length he claimed, in
-- parallel across spares. The client reports the first dig (`started`, durable, so it survives
-- offline); the server now keeps WHEN it received that report. A win whose claimed length fits in the
-- time between that report and the submit is WITNESSED: the player really spent that long. A win that
-- does not (played offline, report delayed) is accepted as before and marked, never refused (a win is
-- never lost to a clock, owner 2026-11-30); a moderator reads the mark beside the replay.
--
-- - minesweeper_challenges."playedAt": when the server first received the first-dig report. NULL until
--   then (and for every row that predates this column).
-- - minesweeper_scores."witnessed": NULL for a score written before this column (not judged), true or
--   false for one written after.
--
-- ADDITIVE and plain (not held): two nullable columns, no existing row read or changed, no backfill.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads either column:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS witnessed;
--   ALTER TABLE minesweeper_challenges DROP COLUMN IF EXISTS "playedAt";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_challenges ADD COLUMN IF NOT EXISTS "playedAt" timestamptz NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS witnessed boolean NULL;
