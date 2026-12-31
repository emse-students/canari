-- Migration 265: the images CanaQuiz questions show, and who may cite them (owner decision, 2026-12-29).
--
-- See docs/wiki/frontend/modules/canaquiz-images.md.
--
-- A question's image is a PUBLIC asset at the media service (`GET /api/media/public/<id>`, no session,
-- so a guest player reads it), uploaded by the quiz author and cited from `quiz_questions.config.imageUrl`.
-- One row here per image, modelled on `form_item_images` (136):
-- - "quizId" NULL: uploaded from the create page, before the quiz exists - citable only by its uploader's
--   next save, which sets "quizId" (the claim);
-- - "quizId" set: citable by that quiz's questions, and by no other quiz's.
--
-- THIS TABLE IS THE ALLOWLIST OF THE RELEASE. `canaquiz-images.service.ts` deletes a blob only when its id
-- has a row here AND no live quiz (nor unfinished game) cites it, re-read under the image's advisory lock;
-- the media service deletes it only if it is a public asset. A row older than a day that nothing cites is
-- released by the hourly reconciliation. An erased uploader's rows go with the account (erasure statement).
--
-- No foreign key on "quizId": a retired quiz keeps its row (soft delete) and its images must stay listed
-- until their blobs are released.
-- NO BACKFILL: no quiz carried an image before this migration.
--
-- ADDITIVE: a new table and three indexes. Idempotent for CD: IF NOT EXISTS. LOCKS: only the new table.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS quiz_question_images (
  "mediaId"    uuid         PRIMARY KEY,
  "quizId"     uuid         NULL,
  "uploaderId" varchar(255) NOT NULL,
  "createdAt"  timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS quiz_question_images_quiz_idx ON quiz_question_images ("quizId");
CREATE INDEX IF NOT EXISTS quiz_question_images_created_idx ON quiz_question_images ("createdAt");
CREATE INDEX IF NOT EXISTS quiz_question_images_uploader_idx ON quiz_question_images ("uploaderId");

COMMIT;
