# Outbound delivery: the drain, barriers, repair and history exchange

The mailbox drain pulls frames the server queued for this device, decrypts them in order and acknowledges them; around it sit barriers (waits that keep two flows from overtaking each other), repair triggers that ask other members for missing history, and a ledger of frames already read. Read this page before you add a wait, a retry, a repair trigger, a page size or a "who is looking at the screen" check.

## Where the code is

- `frontend/src/lib/services/BaseMlsService.ts` (`onDrainEnd`, `refetchFramesLeftBehind`, `ackInFlight`), `frontend/src/lib/mls-client/ackRetry.ts` (`ackMessagesWithRetry`), `mlsPerGroupScheduler.ts`, `mlsDeliveryApi.ts`.
- `frontend/src/lib/mls-client/messagePipeline/setupMessageHandler.ts` and `systemMessageHandler.ts` (history legs, `history_cannot_repair`), `frontend/src/lib/utils/chat/historyDigestRendezvous.ts` (`DIGEST_TTL_MS`), `historyWindow.ts` (`deviceWindowStart`), `frameDelivery.ts` (`DELIVERY`).
- `frontend/src/lib/composables/useConversations.svelte.ts` (`toConversationMeta`, `loadExistingConversations`, `drainPendingGroupExits`), `session/sessionConnection.ts` (`discoverMissingGroups`).
- `frontend/src/lib/utils/appForeground.ts` (`isAppInForeground`, `window.__canariForeground`, event `canari:foreground`).

## Rules

### Barriers, locks and awaiting

- **A barrier may not be awaited from inside the thing that holds what it waits for; it refuses rather than hangs.** Because the waiter would then wait on itself (for example the drain, which holds the MLS mutex).
- **A barrier that also acts must not be reachable before the thing that answers for its action.**
- **`void` is not deferral: a trigger raised from inside a region runs inside it.**
- **A global depth cannot name an owner, so the report must name the caller.**
- **A repair whose result nobody reads is started, never awaited.** Because an await inside the drain freezes all inbound traffic.
- **A mutual-exclusion window has one entry point for awaiting; report the freeze, never trade it for a loss.**
- **A lock held across a network wait holds every queue that takes it, so lend it across the wait to work that provably cannot touch what the holder resumes; never shorten the wait.** Because one group's unanswered commit otherwise held every conversation's frames and acks. A loan adds an invariant: the borrower never awaits what the lender's caller holds outside the lock, nor anything that needs the lender to finish, and the reclaim wait is reported like every other drain wait. See [mls-protocol](protocols/mls-protocol.md#a-commit-waiting-on-the-network-lends-the-mls-lock-to-other-groups-frames).
- **Coalescing placed after a gate cannot reach the waiting on it: a gate many callers await is awaited once through a shared promise and logged by that one wait.** Because twenty callers otherwise log twenty resolutions of one event.
- **A termination proof covers the structure it is written over, and a window is closed by what opened it, through one exit.**
- **`requestAnimationFrame` never fires in a hidden document, so it is never the only resolver of anything.**
- **Making one thing wait on another inherits its termination properties: a retry count is not a deadline.** Because four attempts can be four unbounded waits. `ackMessagesWithRetry` bounds each attempt (`ACK_ATTEMPT_TIMEOUT_MS`) now that a pull waits behind the ack chain. When you add a barrier, re-read what is behind it and ask whether each thing is guaranteed to conclude, not whether it usually does. Enforced by: `frontend/src/lib/mls-client/ackRetry.test.ts`.
- **Fire-and-forget is a latency decision, not an ordering one: ask of every `void`ed call what must not overtake it, and if the answer is not "nothing" it owes a promise somebody awaits.** Because `onDrainEnd` acknowledged rows with `void` and `refetchFramesLeftBehind` pulled in the same tick, so the server returned rows it had not yet recorded as acked and the device met its own frames again. The fix is that promise (`ackInFlight`), never an await at the call site, which would trade the defect for the stall the `void` avoids. Enforced by: `BaseMlsService.ackBarrier.test.ts`.
- **Read your own mail before asking anyone for news, and before answering anybody.**
- **A frame's last precondition at a cold start is its conversation row, not MLS.** The boot pull and held socket frames wait for the restore's seeding, and the login that awaits the pull does so after the restore, or it waits on itself. See [auth](frontend/modules/auth.md#and-since-2026-11-06-nothing-is-handled-before-the-conversation-rows-exist).

### Becoming addressable, and acting on partial sequences

- **Never let a device become addressable for something it is not yet ready to be addressed about; when one act is written by two sweeps, the order between them is the contract.** Because `externalJoin` publishes this device's leaf immediately, while the conversation row came from a separate sweep (`discoverMissingGroups`), so a member's answer was refused `absent-conversation` and left queued. Do both under one lock (as the Welcome path does); do not add a trigger that repairs the gap afterwards.
- **A buffer's discharge is the event that makes its condition false, not a larger event that usually contains it.** Because `absent-conversation` frames were collected only by the one-shot boot restore, which cannot produce a conversation the store never held; a global trigger for a per-group condition is wrong exactly when the condition is new.
- **A repair that rebuilds part of a sequence first asks whether the whole sequence is already on its way.** Because replaying the commits of a gap is destructive when this device refused the messages between them a second earlier and they are still queued. And "the map holds no row" is not "this device has no row" before the restore has seeded it: ask storage before writing one. See [mls-recovery-ladder](protocols/mls-recovery-ladder.md).
- **A record that exists only to be removed (a `removed` conversation tombstone) must not refuse its own replacement.** Because two de-duplication sites keyed on the peer alone declined to create the replacement, and the login merge absorbed a just-started conversation and deleted its group for the other party. Both sites ask one named predicate; a guard that switched de-duplication off entirely would pass every tombstone case while resurrecting the duplicate-DM defect, so test both halves.
- **A path that stays quiet because another path will speak must name the condition under which the other runs, and something must assert the two cover everything.** Because `notifyInbound` stayed silent on native mobile assuming the push handler posts, yet the server pushes only an unacknowledged message and a backgrounded app that keeps its socket acks it, so nobody spoke. Cheap version: a log line on each side naming the case it took; honest version: a test that drives both.
- **On a phone, `document.visibilityState` and `document.hasFocus()` are constant true in a backgrounded Android Tauri webview, so use `isAppInForeground()` for every "is the user looking" decision.** Because both read the same as foreground while JS keeps running; they made a backgrounded phone skip a notification and send a read receipt for an unseen message. `MainActivity.isInForeground` is the one honest fact: the activity pushes it as `window.__canariForeground` plus a `canari:foreground` event, and `isAppInForeground()` returns true wherever nothing states it, so web and desktop keep their own API. Enforced by: `frontend/src/lib/utils/appForeground.test.ts`. See [mobile](frontend/mobile.md).
- **A response header is invisible cross-origin unless it is exposed** (mobile only; it compiles and deploys green).

### Handshakes, deadlines and escalation

- **A handshake whose responder waits a fixed duration while its asker answers after unbounded work is a race, lost by the device that just woke.** Because the digest leg waits `DIGEST_TTL_MS` (60 s) and the asker answers only after `answerAfterMailboxDrained`. A deadline is not a termination proof, and a leg that needs no remembered state to answer must not require a live waiter.
- **Coalescing is a promise that the in-flight ask covers the trigger it swallows; where that cannot be shown, the swallowed trigger is remembered and re-asked when the window closes.** Because a session that stays up has no "next connection" to re-ask on.
- **When a component's comment names the behaviour it depends on from its counterpart, that is an unchecked assertion.** Because the server elects a random responder on the assumption that the client retries, and the client asked a sleeping phone once and stopped. The escalation is gated on local evidence (a frame this device holds and cannot read), since silence means both "we agree" and "nobody answered".
- **A per-frame trigger cannot conclude silence, and an escalation is safe only where its trigger is paced by the work it reports on (the end of a replay, once) or where silence is established by an event the responder owes.** Because a per-frame trigger re-fires faster than any answer arrives, so the "silent member" it sees is a latency it created, and it walks past the only device that holds the messages.
- **Two peers agreeing on one history key is not a termination while the asker holds frames it cannot read: elect another member.** The HEAL-repair coin flip is arithmetic (the server elects a random online member and only one holds the frames); the checkpoint-bound history marks and the 30 s coalescing window are refuted causes, not to be reopened without new evidence. The asker says it holds such frames, an agreeing member answers `history_cannot_repair`, and that answer excludes it until a repair lands. See [history-reconciliation](protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17).
- **A test that dispatches events in the convenient order proves the guard, not the ordering.** Because a `pagehide` guard on the WebSocket close was tested by firing `pagehide` first while the browser closed the socket before it; measure the real order once and deliver the close before the event the guard relies on (the fix listens to `beforeunload`). See [auth](frontend/modules/auth.md#and-what-is-not-a-reconnect-the-page-leaving).

### Repair and what makes it stop

- **Idempotence comes from durable state, termination from a proof, never from a clock.**
- **Durable state answers only the question it was written for: "is it broken" and "have I already asked" differ in lifetime.** See [history-reconciliation](protocols/history-reconciliation.md#the-marker-carried-something-is-missing-and-i-still-owe-an-ask).
- **When durable state is hard to discharge, check whether the thing it rations still needs rationing.**
- **A trigger that arrives before its mechanism is held, not logged and dropped: defer by blocker and discharge on the act.** See [history-reconciliation](protocols/history-reconciliation.md#a-group-that-could-not-heal).
- **An accidental repair hides the fault that needs it.**
- **A fix that holds a raised trigger does not reach backwards: damaged state needs a reason to compare, not a cleanup.** See [history-reconciliation](protocols/history-reconciliation.md#and-the-fix-does-not-reach-backwards---hence-the-audit).
- **A retry terminates on the event that changes the answer,** which is usually already named somewhere.
- **A repair that records its own output as new input has no fixed point.**
- **A repair ladder is ordered by what each rung can fix; a rung that can fix nothing is deleted, not demoted.**
- **A repair addressed by time is a broadcast, because a window cannot name its target.**

### The shared ledger of frames read

- **A frame read by one path is marked read for every other path: keyed by the ciphertext, in one object, advancing by walking.**
- **"Every other path" means both directions; which ledger is settled by the question's lifetime, and marks go on the success path only.** See [history-reconciliation](protocols/history-reconciliation.md#the-ledger-was-one-way-and-the-false-loss-moved-to-the-head-of-the-stream).
- **A ledger is written where the thing it records happens, not where it is convenient to iterate, and read where the verdict is formed.** Because an answer obtained before an await describes a world that has moved.
- **A ledger that reconciles an overlap is not an order and must not carry the ordinary case.**
- **A name that lies makes two key spaces read as one: rename on sight.**

### What travels

- **An answer states the range it vouches for, and is sent even when the state keys match.** Because agreement is not completeness. See [history-reconciliation](protocols/history-reconciliation.md#the-fourth-trigger-an-answer-that-does-not-reach-far-enough-back).
- **State that outlives the event that created it travels as state, not only as that event.**
- **A mutation that carries no clock cannot be merged: date both legs, give ties a rule, and make tombstones travel.**
- **An event falling through a handler chain unhandled is an accident until it is named.**
- **`historyWindow.ts` is the only place either history boundary is decided, and `deviceWindowStart` rounds down to the day.** Enforced by: `historyWindow.test.ts`.
- **`since` is stated by the asker, the digest is not clipped, the clip is on the answer, and each leg states its own window.**
- **`toConversationMeta` and the seed in `loadExistingConversations` are mirrors and are edited together.** See [history-reconciliation](protocols/history-reconciliation.md#the-two-hydration-paths-are-mirrors-and-must-be-edited-together).
- **`DELIVERY` in `frameDelivery.ts` is the only classification of a frame, and the server gate reads `body.durable`.**
- **A prospective fix cannot be verified by the first measurement after its deploy: build the run that discriminates, and assert the build id, never the deploy.** See [testing-methodology](testing-methodology.md).

### Paging and deadlines

- **Bound a page in the unit that decides how long the transfer takes, and never below one row.**
- **End a paged pull on an empty page, never on a short one.**
- **A pagination cursor is a total order, or a page boundary deletes a row.**
- **A deadline's scope is part of its meaning: per page, acked as it lands, so partial progress is kept.**
- **A deadline over a transfer measures silence, not elapsed time, and carries "did the head arrive" out as a type.**
- **A lookup inside a per-item loop costs more with the wrong thing; an index replacing a `find` keeps first-wins.**
- **Concurrency needs a bound, never a bare `Promise.all`.**

### What is on screen

- **A page read is evidence about a window of the past, never a statement that nothing else exists: it is merged, never assigned.**
- **MLS gives no echo of your own message: apply the optimistic update in memory and persist it.**
- **A UI buffer placed in front of a persistence call is a persistence bug.**
- **A count taken before decryption cannot classify what it counts, and one flag must not carry two questions.**
- **A cause is not a label: two causes under one string is a wrong answer, not a vague one.**
- **A tab is "read-only" only where something checks, and whoever inherits the role reloads its state.**

## See also

[chat](frontend/modules/chat.md), [chat-conversation-list](frontend/modules/chat-conversation-list.md), [chat-history-pooling](frontend/modules/chat-history-pooling.md), [history-reconciliation](protocols/history-reconciliation.md), [mls-recovery-ladder](protocols/mls-recovery-ladder.md), [chat-delivery](services/chat-delivery.md), [mobile](frontend/mobile.md).
