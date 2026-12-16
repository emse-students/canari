-- Migration 215 : CanaQuiz game screens - a player the host removed, and a guest's character
-- (docs/wiki/frontend/modules/canaquiz.md, "The game screens").
--
-- Two NULLable columns on `quiz_players`, no default:
--   `removedAt`  set when the host removes the player from the lobby; the row STAYS so the removed
--                phone can still read its state and draw the "removed" screen, but it is counted and
--                ranked nowhere.
--   `character`  the character spec a GUEST drew at join (a member's lives in core-service
--                `canaquiz_characters`); validated by the server against the shared catalogue sizes.
--
-- ADDITIVE and plain (not held): two nullable columns added without a rewrite; no row read or changed.
-- The routes stay closed (404) behind `CANAQUIZ_ENABLED`. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE quiz_players DROP COLUMN IF EXISTS "removedAt", DROP COLUMN IF EXISTS "character";

SET lock_timeout = '5s';

ALTER TABLE quiz_players
  ADD COLUMN IF NOT EXISTS "removedAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "character" jsonb NULL;
