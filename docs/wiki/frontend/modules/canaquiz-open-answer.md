# CanaQuiz: the open answer question

Split from [canaquiz](canaquiz.md#the-other-question-types) to stay under the page budget. Built on the [word cloud](canaquiz-word-cloud.md#word-cloud-slice-4-fifth-part), its sibling: the same unscored free-text path, a longer text and a different screen. See the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md) for what is still to build.

## Open answer (slice 4, sixth part)

Built: `open_answer`, an unscored question where every player writes a free answer of up to 250 characters and the host's screen shows it.

- **Authoring.** `config: {}`, points always 0 (`points_invalid` otherwise). No migration (the kind column is a plain varchar). `maxOpenAnswerLength` (250) is in `canaquiz-limits.json`, asserted equal on both sides; the contract cases cover the kind on both validators.
- **The answer** is `{ text }`, judged by `judgeAnswer` (`canaquiz-scoring.ts`): `openAnswerText` drops invisible and format characters, turns every run of whitespace into one space (so a pasted paragraph is one line) and trims, KEEPING the case. At most 250 code points (an emoji is one; the phone's box counts UTF-16 units, so it is only ever stricter), not empty, not only punctuation, a raw wire bound of 1000 characters first; anything else is `CANAQUIZ_ANSWER_INVALID`. `correct` is `null`: never scored, no streak.
- **Reveal.** The host's view lists the texts in the same `typed` array as a typed or word-cloud question (identical texts are one entry with a count), capped at `CANAQUIZ_OPEN_ANSWERS_SHOWN` (12, the most given first, then alphabetical) because each card can run to 250 characters; the cap is the choice that keeps a 16:9 stage readable, and a bigger one is a constant. Host-only: free text is never sent to the phones. A hidden text is in no list and no result, only in the `typedHidden` count; `hideTypedText` is unchanged and matches the stored text exactly.
- **Screens.** Phones: the text box (label "Your answer", 250 limit), then "Your answer is on the big screen" at the reveal, no score. Projector: an invitation while the question is open (nothing shows live, so nobody copies a neighbour), then one card per answer, two to a row, a tap hiding one.
- **Choice (reversible).** The projector shows at most 12 cards and does not scroll; the host sees "N hidden" only through the results. Paging the cards is a frontend change on `typedList`.
- **Tests.** `canaquiz-open-answer.spec.ts` (authoring, normalisation, every refusal, the 250 limit, host-only list, hidden texts in the reveal and the results, the cap), the contract cases, `PhoneScreen.openanswer` and `ProjectorScreen.openanswer` tests.
- **Charter.** Principle 3: one answer per question, nothing kept beyond the game's 30 days (the Art. 30 line for CanaQuiz already names the typed text). Kindness: the one-tap hide.

## Who sees an association's quizzes and answers (owner, 2026-12-28)

An admin needs elevation (a seat in the association with the right) to see its quizzes and their answers. Already true and pinned by specs, no code left: the quiz read and the game creation are made inside the quiz (`managesFormInside`, `rewritesForm`), the results route hands the service the caller alone (`canaquiz-game.controller.spec.ts`), details on the [slider page](canaquiz-slider.md#who-sees-a-games-answers-owner-2026-12-26) and the [decision](../../decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md).
