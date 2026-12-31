-- Migration 267: CanaQuiz brainstorm question (backlog entry canaquiz-a-live-quiz-anyone-can-run, 2026-12-31).
--
-- See docs/wiki/frontend/modules/canaquiz-pin-brainstorm.md.
--
-- A brainstorm runs in three host-run steps inside ONE question: collect (each player sends up to 5
-- ideas), group (the server grouped near-identical ideas, the host fixes the groups by hand), vote
-- (each player has 3 votes). Three additions, all additive:
--   quiz_games."phase"   the step of an open brainstorm ('collect' | 'group' | 'vote'); NULL for every
--                        other kind of question. A plain nullable column, no default, no rewrite.
--   quiz_ideas           one row per idea. "groupId" is the group the idea sits in (set when the collect
--                        step closes, moved by the host in the group step); "hiddenAt" is the host's hide
--                        gesture (a hidden idea reaches no list, no vote and no result).
--   quiz_idea_votes      one row per (player, group) vote of a question; at most 3 per player.
-- Both tables cascade from the game and from the player, so the 30-day results sweep and the erasure of
-- an account remove them with the rest of the game. Free text lives here only until then.
--
-- ADDITIVE and idempotent for CD (IF NOT EXISTS). LOCKS: a nullable column without default on
-- quiz_games (instant) and two new tables. The routes stay closed (404) behind CANAQUIZ_ENABLED.
--
-- ROLLBACK. An older image never reads any of it:
--   DROP TABLE IF EXISTS quiz_idea_votes; DROP TABLE IF EXISTS quiz_ideas;
--   ALTER TABLE quiz_games DROP COLUMN IF EXISTS "phase";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE quiz_games ADD COLUMN IF NOT EXISTS "phase" varchar(8) NULL;

CREATE TABLE IF NOT EXISTS quiz_ideas (
  "id"            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  "gameId"        uuid         NOT NULL,
  "questionIndex" int          NOT NULL,
  "playerId"      uuid         NOT NULL,
  "text"          varchar(100) NOT NULL,
  "groupId"       int          NOT NULL DEFAULT 0,
  "hiddenAt"      timestamptz  NULL,
  "createdAt"     timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT quiz_ideas_gameId_fkey FOREIGN KEY ("gameId") REFERENCES quiz_games ("id") ON DELETE CASCADE,
  CONSTRAINT quiz_ideas_playerId_fkey FOREIGN KEY ("playerId") REFERENCES quiz_players ("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS quiz_ideas_game_question ON quiz_ideas ("gameId", "questionIndex");
CREATE INDEX IF NOT EXISTS quiz_ideas_player ON quiz_ideas ("playerId");

CREATE TABLE IF NOT EXISTS quiz_idea_votes (
  "id"            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "gameId"        uuid        NOT NULL,
  "questionIndex" int         NOT NULL,
  "playerId"      uuid        NOT NULL,
  "groupId"       int         NOT NULL,
  "createdAt"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quiz_idea_votes_gameId_fkey FOREIGN KEY ("gameId") REFERENCES quiz_games ("id") ON DELETE CASCADE,
  CONSTRAINT quiz_idea_votes_playerId_fkey FOREIGN KEY ("playerId") REFERENCES quiz_players ("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS quiz_idea_votes_player_group
  ON quiz_idea_votes ("gameId", "questionIndex", "playerId", "groupId");
CREATE INDEX IF NOT EXISTS quiz_idea_votes_player ON quiz_idea_votes ("playerId");

COMMIT;
