-- Migration 211 : CanaQuiz slice 2 - the live game (docs/wiki/frontend/modules/canaquiz.md,
-- docs/wiki/backlog.d/canaquiz-a-live-quiz-anyone-can-run.md).
--
-- `quiz_games`: one run of a quiz. `questions` is a SNAPSHOT of the quiz taken at creation (time limits
-- resolved), so an edit or a retirement of the quiz never changes a game in progress. `code` is the
-- 6-digit join code, unique among the games that are not finished (partial unique index: a finished
-- game frees its code). `status` is the state machine (lobby, question, reveal, ranking, finished),
-- `currentIndex` the question in play (-1 in the lobby), `questionOpenedAt` / `questionClosesAt` the
-- SERVER's clock for that question (closesAt is null for a slide). `finishedAt` and `createdAt` are what
-- the 30-day results sweep (slice 4) keys on: deleting a game cascades to its players and answers.
-- `quiz_players`: who plays. `userId` is an opaque account id (null for a guest, slice 3, who then has
-- only a pseudonym); `points` and `streak` are the running totals, written when a question closes.
-- `quiz_answers`: ONE row per (game, question, player), the idempotence key; `points` is what it earned.
--
-- ADDITIVE and plain (not held): three new tables, no existing row read or changed. The routes stay
-- closed (404) behind `CANAQUIZ_ENABLED`, which is off. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the tables:
--   DROP TABLE IF EXISTS quiz_answers;
--   DROP TABLE IF EXISTS quiz_players;
--   DROP TABLE IF EXISTS quiz_games;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS quiz_games (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "quizId" uuid NOT NULL REFERENCES quizzes ("id") ON DELETE RESTRICT, -- RESTRICT is intended: a quiz is soft-deleted (deletedAt), never hard-deleted, so a played game keeps its quiz
  "hostId" varchar(255) NOT NULL,
  "code" varchar(6) NOT NULL,
  "mode" varchar(20) NOT NULL DEFAULT 'projector_phones',
  "status" varchar(20) NOT NULL DEFAULT 'lobby',
  "currentIndex" integer NOT NULL DEFAULT -1,
  "questionOpenedAt" timestamptz NULL,
  "questionClosesAt" timestamptz NULL,
  "questions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "finishedAt" timestamptz NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_games_live_code ON quiz_games ("code") WHERE "status" <> 'finished';
CREATE INDEX IF NOT EXISTS quiz_games_quiz ON quiz_games ("quizId");
CREATE INDEX IF NOT EXISTS quiz_games_created ON quiz_games ("createdAt");

CREATE TABLE IF NOT EXISTS quiz_players (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "gameId" uuid NOT NULL REFERENCES quiz_games ("id") ON DELETE CASCADE,
  "userId" varchar(255) NULL,
  "pseudonym" varchar(30) NOT NULL,
  "points" integer NOT NULL DEFAULT 0,
  "streak" integer NOT NULL DEFAULT 0,
  "joinedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_players_game_user ON quiz_players ("gameId", "userId") WHERE "userId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS quiz_players_game ON quiz_players ("gameId");

CREATE TABLE IF NOT EXISTS quiz_answers (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "gameId" uuid NOT NULL REFERENCES quiz_games ("id") ON DELETE CASCADE,
  "questionIndex" integer NOT NULL,
  "playerId" uuid NOT NULL REFERENCES quiz_players ("id") ON DELETE CASCADE,
  "answer" jsonb NOT NULL,
  "correct" boolean NULL,
  "points" integer NOT NULL DEFAULT 0,
  "elapsedMs" integer NOT NULL,
  "answeredAt" timestamptz NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_answers_game_question_player ON quiz_answers ("gameId", "questionIndex", "playerId");

COMMIT;
