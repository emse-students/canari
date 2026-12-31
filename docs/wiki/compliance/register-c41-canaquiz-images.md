# Register of processing - C41, CanaQuiz question and answer images

Part of the [Art. 30 register](register-of-processing.md), row C41 of [register-canari-mail-and-services](register-canari-mail-and-services.md). Lawful basis 6.1.b, like the rest of C41.

- **What**: a picture an author attached to a question or to an answer choice of a quiz (owner, 2026-12-29: at most one per answer). It is a PUBLIC upload owned by the author (media-service, the post-photo route), recorded in `quiz_question_images` (migration 265: media id, quiz id, uploader account id, date). It is shown to the players of a game and is NOT part of a game's results.
- **Retention**: kept as long as its quiz. Deleted with the quiz, or when an edit drops it, once no unfinished game still shows it. An upload no quiz cites is deleted after 24 hours by an hourly reconciliation (`CanaquizImagesService`). The 30-day results sweep never touches an image.
- **Account deletion**: the media service deletes the files the account owned; the erasure removes the rows and strips the picture from the questions and from the frozen questions of a game not yet swept (`account-erasure.ts`, labels `quiz_question_images*`).
- **Mechanism**: [canaquiz-images](../frontend/modules/canaquiz-images.md).
