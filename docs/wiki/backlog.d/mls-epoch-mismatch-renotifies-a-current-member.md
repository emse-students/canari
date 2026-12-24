## P2 - A phone's own refusal to catch up should also re-notify a current member's device

target: 1.12.4

The server half is built: an `epoch_mismatch` refusal of `send-welcome-and-commit` re-wakes the group's current devices once per epoch ([built](../services/chat-delivery-mls-background-admission-catch-up.md#a-refused-stale-add-wakes-the-current-members-2026-12-24)).

What is left: the phone refuses `catch-up-too-far` or `queued-frame-would-strand` ON the phone, before any commit is sent, and tells the server nothing, so the stranded device still waits for its own app. Needs: a small typed report from the phone (a new push-secret route carrying group, requester and the refusal kind) that calls the same `renotifyCurrentMembersOfStaleAdd` with the server epoch (its claim already makes it once per epoch), a Kotlin call at the two refusal sites, and a test that each refusal reaches a current device. Charter: principle 2.

Draining the stale phone's queue from the background (option (b)) stays refused: it would make the background a second reader of the queue.
