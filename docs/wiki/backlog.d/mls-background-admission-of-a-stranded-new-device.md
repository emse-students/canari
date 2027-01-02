## P2 - New phone stuck outside many groups: let the background let it in faster

target: 1.12.6

Found by step 2 of the WP-W4 reading (Mi 9T, dev, 2026-12-19). A device signed in as new was waiting in 42 groups; the Mi's background admissions (`processWelcomeRequestBackground`, driven by envelope wakes) accepted 6 of 42 in the best run. The rest ended in:

- `409 epoch_mismatch` from stale local state ("built on base N, the group is at N+4 - the Add is cleared, left to the foreground"), and
- `add-lock not acquired ... (Unreachable(cause=UnknownHostException)) -> not retried, left to the foreground`, about 15 to 45 seconds into the background burst (the network of a background app is not yet, or no longer, reliable).

Processing also stalled while the app was killed, until the app was opened. Nothing is lost (the foreground finishes the admission), but a new device is silent for a long time in most of its groups.

**Done (2026-12-19, owner's decision)** - slice A and the kept warm hold: an unreachable add lock or key-package fetch, and a warm-process refusal, no longer end the wake; the request is held and replayed by an event, so the admission completes at the next open at the latest ([built](../services/chat-delivery-mls-background-welcome.md#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19), [decision](../decisions/2026-12-19/a-warm-phone-keeps-an-admission-for-the-next-open.md)). Staging on a warm process's live manager is REFUSED by the owner and is not to be reopened.

**Done (2026-12-24)** - slice C, the stale base, where no queued frame is stranded: the cold prepare applies the group's commits in memory before the Add, bounded by the epochs of the frames still queued for the device (the server names them), so it builds on the current epoch ([built](../services/chat-delivery-mls-background-admission-catch-up.md#a-stale-base-is-caught-up-in-memory-where-no-queued-frame-is-stranded-2026-12-24)).

**Done (2027-01-02)** - the phone's admission-refusal report has its own rate limit, so a burst no longer loses it to the default of 10 a minute ([why](../services/chat-delivery-mls-background-admission-catch-up.md#a-refused-stale-add-wakes-the-current-members-2026-12-24)).

**Left (D):** (C2, a phone whose queue forbids the catch-up, is decided and recorded in [the service page](../services/chat-delivery-mls-background-admission-catch-up.md).)

- **D - the pace of a burst of 42.** Each wake loads and decrypts `mls.bin` on its own (the catch-up adds one epoch read per request: a MEMOISED group now costs one state-lock epoch read and one `push/commits` call per re-ask, where it used to cost a file read - the stale memo is only moot once the fetched commits reach the epoch it recorded). The principled form is one serialised drain pass per wake from the server's pending list, one load, a fixed order, stopped by the wake lock's budget and the rest handed to the held replay. Needs an Opus design.
  **Not built (2027-01-02):** neither this entry nor the wiki settles who owns the loaded state across requests, how a pass and the per-push runs exclude each other, where the budget stops it, or how it shares the add lock. These are MLS state-ownership choices, not to be invented in a build. Recommended: take the reading below first, since "6 of 42" predates slice C, the kept hold and the report limit; design D only if the burst still does not complete.
- **Reading owed (the lead's, Mi 9T)** on the build carrying this: with the API blocked during a burst of `welcome_request_pending` wakes, `kept for a replay` lines and no loss; at the network's return the held requests replay (`replay HANDLED`) and the device is admitted in the groups a cold process can reach; on a warm phone the lines read `WARM_PROCESS ... kept` and no pass refetches them (`COLD_ONLY`). New: for a group one or two commits behind, `caught up by N commit(s) before the Add` and an `accepted` answer, no `epoch_mismatch`. In a burst of more than 10 refused groups, no `reportAdmissionRefused: HTTP 429`; note how many of the waiting groups are admitted and in how long, which decides D.

The mechanisms already tracked are [MLS joins, Welcomes and the add lock](mls-joins-welcomes-and-the-add-lock.md), [key packages and device admission](mls-key-package-pool-and-device-admission.md) and [state ownership and resume](mls-state-ownership-native-checkpoint-and-resume.md). The raw logs of the sitting are local only (not committed).

**Lead decision 2027-01-02 ([record](../decisions/2027-01-02/the-leads-decisions-of-2027-01-02.md)):** one serialised drain pass per wake (D) is designed only if the Mi 9T burst reading still does not complete after #5643; take that reading first (more than 10 refused groups, no `reportAdmissionRefused` HTTP 429, count the admitted groups and time them).
