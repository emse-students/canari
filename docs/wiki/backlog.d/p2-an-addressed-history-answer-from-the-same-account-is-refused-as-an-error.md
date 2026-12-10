## P2 - A late third history answer is logged as a REFUSED error on a brand-new device

target: 1.10.1

Seen on HEAL-NEW-0 (dev, 2026-12-10, build 6e679c50a): the new device's console held three
`[HISTORY_ADDRESSED] REFUSED an addressed history_bundle ... - no-open-ask` errors, each from the
SAME account's other seat, with no page restart (so the `ask-no-longer-held` explanation of
[history-answer-addressing](../protocols/history-answer-addressing.md) does not apply). The same groups
also received their answers (22, 38 and 52 restored messages), so nothing was lost.

Cause, from `takeAddressedAsk` (`frontend/src/lib/utils/chat/historyAddressing.ts`): an ask is
deleted as soon as `closedBy.size >= MAX_ANSWERERS_PER_ASK` (2), so a further answer to it finds no
ask and reads `no-open-ask`, a refusal logged at error level, not the `answerers-full` it really is.
The wiki calls this an accepted cost; it breaks the noise rule (a line is expected AND necessary or
a symptom). Fix: keep a bounded tombstone of recently closed ask ids so the extra answer is
classified `answered-already`, and log THAT at the level the design gives it; or stop the third
answerer upstream. Needs a test: three answers to one ask, the third refused as `answered-already`.

Found in the same row: 19 `state_unsafe_mutation` exceptions (`https://svelte.dev/e/state_unsafe_mutation`,
stack in a `delete` on a reactive map or set) on the new device. A reactive collection is mutated
inside a derived or a template expression; read the stack with a debug build and move the delete into
an effect or an event handler. Not explained by this entry and not yet fixed.
