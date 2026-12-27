# CanaQuiz: the slider question

Split from [canaquiz](canaquiz.md#the-other-question-types) to stay under the page budget. See also the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md) for the types still to build and the [ordering page](canaquiz-ordering.md) it follows.

## Slider (slice 4, fourth part)

Built: `slider`, a scored question where the player picks a whole number on a range and a margin decides how close earns points. The design says accuracy 80 %, speed 20 % ([backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md)); the choices below were left open and are the reversible recommended ones.

- **Authoring.** `config: { min, max, correct, margin }`, four whole numbers. Refusals, in the order the validators check them: any bound not a whole number is `config_invalid`; `max <= min` or a span above 1000 (`maxSliderSpan` in `canaquiz-limits.json`) is `slider_range`; a right value outside `[min, max]` is `slider_correct`; a margin below 0 or above the span is `slider_margin`. A margin of 0 means only the exact value scores. The kind column is a plain varchar, so there is no migration. The two validators share their cases in `canaquiz-question.cases.json`.
- **What players get.** `publicQuestion` sends `min` and `max` only: never the right value, never the margin (a margin would narrow the search).
- **The answer** is `{ value: number }`, a whole number in range; anything else (a float, a string, out of range) is `CANAQUIZ_ANSWER_INVALID`. The boolean `value` of true/false is told apart by the question's kind.
- **Scoring** (`scoreSlider`, `canaquiz-scoring.ts`). Inside the margin the answer is correct (it extends the streak) and earns `points * (0.8 * accuracy + 0.2 * speed)`, rounded. `accuracy = 1 - distance / (margin + 1)`: 1 on the exact value, falling linearly, and still above 0 on the edge of the margin, so any answer inside it earns something. `speed` decays linearly with the SERVER's clock like every kind; late earns 0, past the margin earns 0 and is wrong.
- **Reveal.** `correct` is `[value]`, `margin` is the margin, and `counts` is a histogram across the range: at most 10 equal-width bars (one per value when the range is narrower), built by `sliderCounts` and mirrored by the client's `sliderBars` (`sliderView.ts`), which marks the bars holding a value inside the margin. The summary PDF prints the right value and its margin.
- **Phones.** A range input starting in the middle, the value shown large, a send button (the answer is sent on purpose, never on release, so a slip of the thumb does not lock the answer). The projector announces the range, then at the reveal the right value, the margin and the bars.
- **Tests.** `canaquiz-slider.spec.ts` (no leak, histogram, reveal, authoring), `canaquiz-scoring.spec.ts` (judging, the 80/20 split, ties and late), the contract cases, the PostgreSQL integration spec (points on the server clock), `sliderView.test.ts`, `PhoneScreen.slider` and `ProjectorScreen.slider` tests, `resultsSummary.test.ts`.
- **Charter.** Principle 3: one answer per question, nothing kept beyond the game's 30 days.

## Who sees a game's answers (owner, 2026-12-26)

An admin does not see the answers of an association's quiz without elevation, like everywhere else in an association ([decision](../../decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md)). It already held here and is now pinned: the quiz read and the game creation are made INSIDE the quiz (`managesFormInside`, `rewritesForm`: the member's flag, no admin tier), and the results route hands the service the caller alone (`canaquiz-game.controller.spec.ts` fails if an admin marker is added), the service answering 404 to anyone who is not the host. An admin who needs them seats themselves in the association with the right first.
