-- Migration 207 : CanaQuiz slice 1 - a quiz and its questions (docs/wiki/frontend/modules/canaquiz.md,
-- docs/wiki/backlog.d/canaquiz-a-live-quiz-anyone-can-run.md).
--
-- `quizzes`: who authored it (`ownerId`, an opaque account id: `users` is core-service's, so no foreign
-- key) and for which association, if any (`associationId`, the forms authority: MANAGE_FORMS). `revision`
-- counts the saves so two editors never overwrite each other. `deletedAt` is a soft delete: a quiz a
-- game once played keeps its row.
-- `quiz_questions`: the questions in play order (`position` from 0, unique per quiz); `config` is the
-- kind's own payload, validated by `canaquiz-question.ts` and its contract (libs/contracts).
--
-- Ids default to uuid_generate_v4(), as TypeORM names it, so the baseline equivalence holds.
-- ADDITIVE and plain (not held): two new tables, no existing row read or changed. The routes stay
-- closed (404) behind `CANAQUIZ_ENABLED`, which is off. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the tables:
--   DROP TABLE IF EXISTS quiz_questions;
--   DROP TABLE IF EXISTS quizzes;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS quizzes (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "ownerId" varchar(255) NOT NULL,
  "associationId" uuid NULL,
  "title" varchar(120) NOT NULL,
  "description" varchar(500) NULL,
  "defaultTimeLimitSec" integer NOT NULL DEFAULT 20,
  "revision" integer NOT NULL DEFAULT 1,
  "deletedAt" timestamptz NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS quizzes_owner ON quizzes ("ownerId");
CREATE INDEX IF NOT EXISTS quizzes_association ON quizzes ("associationId");

CREATE TABLE IF NOT EXISTS quiz_questions (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "quizId" uuid NOT NULL REFERENCES quizzes ("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "kind" varchar(20) NOT NULL,
  "prompt" varchar(300) NOT NULL,
  "points" integer NOT NULL DEFAULT 1000,
  "timeLimitSec" integer NULL,
  "config" jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_questions_quiz_position ON quiz_questions ("quizId", "position");

COMMIT;
