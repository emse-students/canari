## P2 - A new device stranded in many groups: the background admits only a few at a time (stale base and burst pace left)

target: 1.12.4

Found by step 2 of the WP-W4 reading (Mi 9T, dev, 2026-12-19). A device signed in as new was waiting in 42 groups; the Mi's background admissions (`processWelcomeRequestBackground`, driven by envelope wakes) accepted 6 of 42 in the best run. The rest ended in:

- `409 epoch_mismatch` from stale local state ("built on base N, the group is at N+4 - the Add is cleared, left to the foreground"), and
- `add-lock not acquired ... (Unreachable(cause=UnknownHostException)) -> not retried, left to the foreground`, about 15 to 45 seconds into the background burst (the network of a background app is not yet, or no longer, reliable).

Processing also stalled while the app was killed, until the app was opened. Nothing is lost (the foreground finishes the admission), but a new device is silent for a long time in most of its groups.

**Done (2026-12-19, owner's decision)** - slice A and the kept warm hold: an unreachable add lock or key-package fetch, and a warm-process refusal, no longer end the wake; the request is held and replayed by an event, so the admission completes at the next open at the latest ([built](../services/chat-delivery-mls-background-welcome.md#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19), [decision](../decisions/2026-12-19/a-warm-phone-keeps-an-admission-for-the-next-open.md)). Staging on a warm process's live manager is REFUSED by the owner and is not to be reopened.

**Done (2026-12-24)** - slice C, the stale base, WITHIN the past-epoch window: the cold prepare applies the group's commits (at most two) in memory before the Add, so it builds on the current epoch ([built](../services/chat-delivery-mls-background-welcome.md#a-stale-base-is-caught-up-in-memory-within-the-past-epoch-window-2026-12-24)).

**Left (C2, D):**

- **C2 - a phone more than two epochs behind** (the "N+4" of the sitting). Writing a jump past `max_past_epochs` would make the frames still queued for the app at the skipped epochs unreadable, so the background refuses (`catch-up-too-far`) and the app's open admits. The open choice: (a) leave it (recommended: nothing is ever lost, the delay is the cost), (b) the background also drains this device's queued frames of the group in order between the commits (a second reader of the queue, an ownership change), (c) let another member's current device answer sooner (server side: an `epoch_mismatch` refusal re-notifies the other devices). Needs the owner or the lead.
- **D - the pace of a burst of 42.** Each wake loads and decrypts `mls.bin` on its own (the catch-up adds one epoch read per request). The principled form is one serialised drain pass per wake from the server's pending list, one load, a fixed order, stopped by the wake lock's budget and the rest handed to the held replay. Needs an Opus design.
- **Reading owed (the lead's, Mi 9T)** on the build carrying this: with the API blocked during a burst of `welcome_request_pending` wakes, `kept for a replay` lines and no loss; at the network's return the held requests replay (`replay HANDLED`) and the device is admitted in the groups a cold process can reach; on a warm phone the lines read `WARM_PROCESS ... kept` and no pass refetches them (`COLD_ONLY`). New: for a group one or two commits behind, `caught up by N commit(s) before the Add` and an `accepted` answer, no `epoch_mismatch`.

The mechanisms already tracked are [MLS joins, Welcomes and the add lock](mls-joins-welcomes-and-the-add-lock.md), [key packages and device admission](mls-key-package-pool-and-device-admission.md) and [state ownership and resume](mls-state-ownership-native-checkpoint-and-resume.md). The raw logs of the sitting are local only (not committed).
