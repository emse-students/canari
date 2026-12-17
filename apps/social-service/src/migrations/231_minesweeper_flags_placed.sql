-- Migration 231 : Minesweeper player profile, the flags a win put on the board (owner, 2026-12-17).
--
-- docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md. ONE nullable fact on `minesweeper_scores`: how many
-- flags the player PUT on the board during a ranked win (a flag set on a hidden cell, and the mines a chord flagged; a
-- lifted flag is never subtracted). NULL for a score written before the column: unknown, never zero. A win's replay
-- fills it (and the facts of migration 217 / 221 that older rows lack) ONCE, from the player's own reads of their
-- profile, in a bounded drain; the profile counts replay-derived totals only over rows where it is set and says how many.
--
-- ADDITIVE and plain (not held): one nullable column, no row read or changed, no backfill here (SQL cannot replay a game).
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads it:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "flagsPlaced";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "flagsPlaced" int NULL;
