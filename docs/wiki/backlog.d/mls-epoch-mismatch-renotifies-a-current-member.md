## P2 - A refused stale background Add should re-notify a current member's device

target: 1.12.4

When a phone's background Add is refused `epoch_mismatch`, or the phone refuses to catch up (`catch-up-too-far`: a frame still queued for its app would be stranded, [built](../services/chat-delivery-mls-background-admission-catch-up.md#a-stale-base-is-caught-up-in-memory-where-no-queued-frame-is-stranded-2026-12-24)), the stranded device waits for that one phone's app to open. Other members' devices that ARE current could answer the same `welcome_request_pending` at once.

Proposed (review of #5254, option (c) of C2): on an `epoch_mismatch` refusal of `send-welcome-and-commit`, the server re-sends the `welcome_request_pending` wake to the group's other devices whose last known epoch (the commit log's `activeEpoch` against their acknowledged commits) is current, excluding the refusing device, once per (group, requester, refused epoch) so it cannot loop. Needs: a durable once-per-key record (no clock), the target selection read from the roster, and a test that a refused stale Add reaches a current device and that a second refusal at the same epoch does not wake again. Charter: principle 2, a new device silent in its groups is an essential that is late.

Draining the stale phone's queue from the background (option (b)) stays refused: it would make the background a second reader of the queue.
