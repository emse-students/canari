# CanaQuiz: the ordering question

Split from [canaquiz](canaquiz.md#the-other-question-types) to stay under the page budget. See also the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md) for the types still to build.

## Ordering (slice 4, third part)

Built: `ordering` (3 or 4 items, scored like a choice question: all or nothing, half flat and half decaying with the server's clock). The next families (slider, word cloud, open answer, scale, pin, brainstorm) are in the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md).

- **Authoring.** `config: { items: string[] }`, stored in the RIGHT order (3 to 4 items, 100 characters each, no two alike ignoring case; reasons `items_count`, `choice_text`, `items_duplicate`). The kind column is a plain varchar, so there is no migration.
- **Shown shuffled, drawn once per game.** `drawShownOrder` (`canaquiz-ordering.ts`) draws the display order from crypto randomness when the game is created (`withShownOrders` in `createGame`) and stores it as `shown` in the game's question snapshot, so it survives a restart and is the same for phone, projector, reload and scorer. It is NOT derived from the items: a seeded shuffle of the items was brute-forced by the review (the true order always survived a narrowing to 2-4 of 24). Never the identity (redrawn, not rotated). `publicQuestion` sends `items` in that order and never `shown`; a snapshot without a valid `shown` throws and logs.
- **The answer** is `{ order: number[] }`: display positions, first rank first, a permutation of all of them (anything else is `CANAQUIZ_ANSWER_INVALID`). Positions, never stored indexes, because a stored index IS the rank and would hand over the answer. `judgeOrder` marks only the exact order right; a late or missing answer is the generic 0 of every kind.
- **Reveal.** `correct` is the display positions in the right order; `counts[rank]` is how many players put the right item at that rank (the PDF prints both).
- **Phones.** Tap the items in order (a shape per item, text shown in phones mode), the answer leaves at the last tap (`orderPick.ts`), "Undo the last one" takes a pick back. The projector shows the items, then the right order with its counts.
- **Tests.** `canaquiz-ordering.spec.ts` (injected-RNG draw, not a function of the items, every malformed order, ties and late, reveal counts incl. out-of-range), `ProjectorScreen.ordering.svelte.test.ts` (the key only at the reveal), the contract cases, `orderPick.test.ts`, `PhoneScreen.ordering.svelte.test.ts`, `resultsSummary.test.ts`.
- **Charter.** Principle 3: nothing is added that pulls a player back; the question is answered once and the order is not kept beyond the game's 30 days.
