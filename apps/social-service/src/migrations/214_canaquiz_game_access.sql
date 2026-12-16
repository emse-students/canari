-- Migration 214 : CanaQuiz slice 3 - who may join a game and under what name
-- (docs/wiki/frontend/modules/canaquiz.md, "Players and realtime").
--
-- Three columns on `quiz_games`, all chosen by the host at launch and all defaulting to the strictest
-- reading, so a game created before this migration behaves as it always did:
--   `guestsAllowed`  false: only platform members join; true: a visitor with no account joins with the
--                    code and a pseudonym (a game's "PUBLIC" reading, as a public form's `/f/:id`).
--   `pseudonyms`     false: a member plays under their display name; true: every player picks a pseudonym.
--   `joinsClosed`    false: new players may join; true: the host closed the lobby (a rejoin by a player
--                    already in the game is still answered).
--
-- ADDITIVE and plain (not held): three NOT NULL columns with a constant default, which Postgres adds
-- without rewriting the table; no row read or changed. The routes stay closed (404) behind
-- `CANAQUIZ_ENABLED`, which is off. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE quiz_games DROP COLUMN IF EXISTS "guestsAllowed", DROP COLUMN IF EXISTS "pseudonyms",
--     DROP COLUMN IF EXISTS "joinsClosed";

SET lock_timeout = '5s';

ALTER TABLE quiz_games
  ADD COLUMN IF NOT EXISTS "guestsAllowed" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "pseudonyms" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "joinsClosed" boolean NOT NULL DEFAULT false;
