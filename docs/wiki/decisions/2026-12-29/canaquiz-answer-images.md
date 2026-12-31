# CanaQuiz answer images (owner, 2026-12-29)

- **"Oui, une image par réponse"**: an answer choice (multiple choice, poll) may carry at most one image, through the same upload, the same `quiz_question_images` table and the same claim as a question image. The answer text stays mandatory and is the image alt text. No new migration. Mechanism: [canaquiz-images](../../frontend/modules/canaquiz-images.md). Charter: simplicity (one storage path).
- **Quota**: the unbound upload route has no per-user quota; orphans are reclaimed after 24 h. Accepted as is (a reviewer nit recorded on the images page).
