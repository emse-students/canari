-- Migration 216 : CanaQuiz moderation - the host hides a player's pseudonym or a typed answer
-- (docs/wiki/frontend/modules/canaquiz.md, "Moderation and results").
--
-- Two NULLable columns, no default, no read or rewrite of any row:
--   quiz_players."nameHiddenAt"   set when the host hides the player's pseudonym; the name then
--                                  reaches no other client, no ranking and no result. Cleared to
--                                  show it again.
--   quiz_answers."textHiddenAt"   set when the host hides a typed answer's text; the text then
--                                  reaches no list and no result. The points the answer earned stay.
--
-- ADDITIVE and plain (not held). The routes stay closed (404) behind `CANAQUIZ_ENABLED`.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE quiz_players DROP COLUMN IF EXISTS "nameHiddenAt";
--   ALTER TABLE quiz_answers DROP COLUMN IF EXISTS "textHiddenAt";

SET lock_timeout = '5s';

ALTER TABLE quiz_players ADD COLUMN IF NOT EXISTS "nameHiddenAt" timestamptz NULL;
ALTER TABLE quiz_answers ADD COLUMN IF NOT EXISTS "textHiddenAt" timestamptz NULL;
