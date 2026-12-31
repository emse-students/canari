# CanaQuiz: question and answer images

**Owner decision, 2026-12-29**: a CanaQuiz question can carry an image, and so can each answer choice ("Oui, une image par réponse": at most ONE per answer, the same upload, table and claim, the answer text staying mandatory and serving as the image's alternative). It is stored as a public media upload owned by the quiz author, like a post photo, and deleted with the quiz or with the author's account. Players see it during the game. Product page: [canaquiz](canaquiz.md); backlog entry: [canaquiz-a-live-quiz-anyone-can-run](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md). Charter: simplicity (one storage path, the one forms and posts use).

## What is stored, and where

- **The file** goes through the existing public upload (`AssociationsService.uploadPublicImage`, media-service `POST /media/upload/public`, the 1600 px `content` bound, re-encoded to WebP so no EXIF survives), forwarded with the CALLER's own token: the uploader is the media owner, so the account erasure already deletes it (`removeAllOwnedBy`). No new storage path, no new media route.
- **The citation** is `quiz_questions.config.imageUrl` (the public route `/api/media/public/<id>`, the only shape the validator accepts) and an optional `config.imageAlt` (300 characters). It lives in the config of ANY kind (a slide included), validated after the kind's own rules in both validators (`image_invalid`, `image_alt_too_long`, in the shared cases file); changing a question's kind keeps its picture.
- **The allowlist** is `quiz_question_images` (migration 265): `mediaId`, `quizId` (null until the create page's first save), `uploaderId`, `createdAt`. A blob is deleted only if its id has a row here: an id with no row was never a quiz image (a logo, a post photo) whatever a quiz says.

## Answer images

- **Where**: `config.answers[i].imageUrl` of a `multiple_choice` or a `poll` (the only kinds with answer choices), the same public-route shape as a question's; no `imageAlt` of its own, the answer's text (mandatory, 100 characters) is the alternative in the editor preview and in the game. A bad shape is `image_invalid` (shared cases file); the first broken rule per answer is its text, then its image.
- **No new table or migration**: `quiz_question_images` holds any image of a quiz. `canaquizImageIds` returns the question's and the answers' ids together, so the claim (`claimForSave`), the release of dropped images, the quiz retirement and the reconciliation need no second path; the citation checks (`isCited`, `reconcileOnce`) also match the answers by jsonb containment, in `quiz_questions.config` and in the frozen `quiz_games.questions`.
- **Erasure**: two more statements (`quiz_question_images_in_answers`, `quiz_question_images_in_game_answers`) strip `imageUrl` from the answers of the uploader's images, in the questions and in the frozen game questions, before the rows go.
- **Game**: `publicQuestion` adds `choiceImages`, parallel to `choices` (a route or null), only when one answer has a picture, and never the `correct` flag. The projected screen draws each picture in its tile; a phone draws them only in a phones-only game (`ChoiceImage.svelte`), like the question text.
- **Editor**: each answer row carries the same `QuestionImageField` (`withAlt` false, `compact`), so a save waits for any upload in flight.

## Quota

The unbound upload route (`POST /api/canaquiz/quizzes/image`, the create page's) has **no per-user quota**: any signed-in member may upload, bounded only by the media service's own limits, and an upload no quiz cites is reclaimed after 24 hours by the hourly reconciliation. A reviewer's nit; the owner accepted it on 2026-12-29 (the cost is bounded by the 24 h reclaim, and a quota would be a second mechanism to keep), see [decisions](../../decisions/2026-12-29/canaquiz-answer-images.md).

## Who may upload, and what a save may cite

- `POST /api/canaquiz/quizzes/:id/image`: only someone who may REWRITE the quiz (the personal owner, or a member holding MANAGE_FORMS of its association; a platform admin or a player is answered `404` or `403`, as for any rewrite). `POST /api/canaquiz/quizzes/image` is the create page's: any signed-in member, the image stays unbound and citable by that member alone.
- A save (`claimForSave`, in the save's transaction, under a per-image advisory lock) may cite an image only if its row names THIS quiz, or is unbound and uploaded by the caller (the save binds it). Anything else is `400 CANAQUIZ_IMAGE_NOT_YOURS`. An id is not a secret; without this a manager could cite another quiz's image and have it deleted under the other quiz.

## Lifetime

- Deleted with the quiz: retiring it releases its images; an edit releases the ones it dropped. A release re-reads the citations under the lock and deletes only an image no live quiz and no UNFINISHED game still cites (a running game shows a frozen copy of the questions and outlives an edit or a retirement).
- An upload no quiz cites (abandoned on the create page, a failed release) is released after 24 hours by an hourly reconciliation (:23). The 30-day results sweep never touches an image: it lives with the quiz, not with a game.
- Account erasure (`ERASURE_STATEMENTS`, labels `quiz_question_images*`): the questions and the frozen game questions lose the picture, then the uploader's rows go; the media service deletes the files. The quiz itself stays, like a form's.
- The Art. 30 row [C41 images](../../compliance/register-c41-canaquiz-images.md) names the table and these lifetimes.

## The screens

- **Editor** (`QuestionImageField.svelte`): pick (JPEG, PNG or WebP), replace, remove, and a text alternative. The picture is resized on the device with the post preset (`prepareQuestionImage`, shared with a form question's image); **there is no crop**, as for a post photo and a form image, because the whole picture is what the question asks about. A save waits for an upload in flight.
- **Game** (`QuestionImage.svelte`): the whole picture, never cropped, on the projected screen while a question or slide is open, and on the phone only when the phone shows the question text (phones-only game); the phone of a projected game carries just the answer controls. The server adds `imageUrl` and `imageAlt` to the public question (`publicQuestion`), never anything of the answer key.

## Tests

`canaquiz-images.service.spec.ts` (upload ownership, the claim, the release), `canaquiz.service.spec.ts` (create, edit, retire, only a rewriter uploads), `canaquiz-images.integration.spec.ts` (the SQL against PostgreSQL: claim, deletion with the quiz, a running game keeping the image, reconciliation, erasure), the shared cases (`libs/contracts/canaquiz-question.cases.json`), `canaquizImage.test.ts`, `QuestionImage.svelte.test.ts`, `QuestionImageField.svelte.test.ts`.
