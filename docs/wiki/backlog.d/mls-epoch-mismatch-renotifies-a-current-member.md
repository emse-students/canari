## P2 - A refused catch-up on the phone, or a strand refusal, should also re-notify a current member

target: 1.12.4

The server half for `epoch_mismatch` is built: it re-wakes the group's current devices while the ask is open, once per epoch ([built](../services/chat-delivery-mls-background-admission-catch-up.md#a-refused-stale-add-wakes-the-current-members-2026-12-24)).

What is left: (1) the phone refuses `catch-up-too-far` ON the phone before any commit is sent and tells the server nothing; (2) `queued_frame_would_strand`, refused by the server on `send-welcome-and-commit` since #5267, is not re-notified (the stranded device is the COMMITTER, so a current device is the right answer there too, but the refusal is of a different kind and was left out). Needs: for (2) one more reason in the controller's trigger; for (1) a small typed report route (group, requester, refusal kind) calling the same `renotifyCurrentMembersOfStaleAdd` (its claim already makes it once per epoch) plus a Kotlin call at the refusal site; a test per refusal that a current device is woken. Charter: principle 2.

Draining the stale phone's queue from the background (option (b)) stays refused: it would make the background a second reader of the queue.
