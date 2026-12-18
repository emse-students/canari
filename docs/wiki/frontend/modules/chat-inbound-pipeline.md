# Chat inbound pipeline: the drain, the pull, delivery identity and adds

Purpose: how an encrypted frame travels from the socket or the pending-queue pull to a rendered message: one serialized queue, one
drain, one identity per delivery, one pull at a time, and adds that render onto the row as it is now. It is not the
durability order of decrypt, rows and ratchet (see [chat-rows-before-ratchet.md](chat-rows-before-ratchet.md)) nor the
envelope format (see [chat-envelope-and-events.md](chat-envelope-and-events.md)).

## What this is / where the code is

The inbound path is `enqueueMessage` -> `MlsPerGroupScheduler` drain -> frame handler; the table below names each file.

## Where it lives

| What | Where |
| --- | --- |
| Queue, buckets, drain loop, `guarded`, Welcome buffer | `frontend/src/lib/mls-client/mlsPerGroupScheduler.ts` (`MlsPerGroupScheduler`) |
| `enqueueMessage`, `processQueue`, `admitDelivery`, `settleDelivery`, `fetchPendingMessages`, `owePull`, `issueOwedPull`, `announceAck`, `refetchFramesLeftBehind` | `frontend/src/lib/services/BaseMlsService.ts` |
| Delivery channel and arrival types (`DeliveryArrival`, `listedAfterAck`) | `frontend/src/lib/mls-client/incomingDelivery.ts` |
| Frame handler (Welcome, known group, unknown group, `startRecovery`) | `frontend/src/lib/mls-client/messagePipeline/setupMessageHandler.ts` |
| The yield used inside the drain | `frontend/src/lib/utils/scheduling/yieldToMainThread.ts` |
| Server page of the pull (`fetchMessages`) | `apps/chat-delivery-service/src/services/messaging.service.ts` |
| Chat adds, batch path, `forwardMessage` | `frontend/src/lib/composables/useMessaging.svelte.ts` |
| Row-write registry (adds versus removal) | `frontend/src/lib/utils/chat/conversationRowWrites.ts` |

## How it works today

### Frame flow

A frame reaches the client by two routes: the gateway pushes it live over the WebSocket (channel `live`), and the pending-queue
pull (`/pending`, channel `pull`) lists everything not yet acknowledged. Then:

1. Both routes call `enqueueMessage`, which first asks `admitDelivery`, then puts the frame in its group's bucket.
2. The scheduler drains buckets round-robin, one message at a time, into the frame handler.
3. A Welcome creates the conversation and replays history.
4. A frame for a known ready group is decrypted and dispatched.
5. A frame for an unknown group is recorded against that group and re-fetched when a Welcome lands
   (`refetchFramesLeftBehind('unknown-group', ...)`).

Protocol details: [mls-protocol](../../protocols/mls-protocol.md).

### The drain: one way to await, and why it terminates

- `isDraining` is lowered only when the whole drain returns: the loop, then the closing flush (`onDrainEnd`) behind a `finally`.
- `enqueue` starts a drain only if none runs, and says nothing when it does not.
- So one stuck await freezes all inbound traffic of the tab with no log line.
- Hence the only way to await inside `drain()` is `MlsPerGroupScheduler.guarded(label, work)`; four awaits go through it, each
  labelled with the group and the queued message id:

| Guarded await | Label |
| --- | --- |
| the MLS lock acquisition (separate from the work it protects, never nested) | `mlsLock (...)` |
| `processMessage` (Welcome and non-Welcome) | `processMessage (...)` |
| the yield to the main thread | `yieldToMainThread` |
| the closing flush | `onDrainEnd` |

`guarded` arms a repeating check (every 5 s, `STUCK_CHECK_MS`) and reports at `console.error` with `[QUEUE] STUCK in <label> for Ns
on screen` every 60 s (`PHASE_STUCK_MS`), with the pending and held counts. The clock is on-screen time: a hidden tab runs
nothing, so it is not "stuck" for the time it was away. It repeats because the elapsed time is the diagnosis.

`guarded` reports and never cancels. The UI render buffer (`beginBulkIngest({ bufferUi: true })`, released by `endBulkIngest`)
is ONE buffer, not one per window; abandoning `onDrainEnd` would let a second drain begin a window across a live flush and clear a
buffer unflushed. A freeze loses nothing durable; a lost buffer does.

**Why the loop itself terminates** (the proof `guarded` is the complement of):

- Every iteration removes exactly one message from a bucket and nothing in the loop puts it back.
- The one in-loop addition is `releaseWelcomeBuffer`: it moves a finite buffer at most once per Welcome, because it deletes the
  entry BEFORE moving the frames.
- It pushes frames straight into `bucket.messages`, past `enqueue`, so it cannot re-enter admission or manufacture work.
- So elapsed time is not evidence: only a phase that never returns tells a busy drain from a frozen one.

The yield: `yieldToMainThread()` resolves from whichever comes first, a `requestAnimationFrame` or a `MessageChannel` round
trip. A browser never fires animation frames for a hidden document, and a tab can
be hidden after the callback is queued, so branching on visibility would still hang.

### The Welcome buffering window

The scheduler also holds frames outside the buckets. When a Welcome for a group is enqueued,
`pendingWelcomeGroups` opens a window for that group: every non-Welcome frame for the group is parked, so it is applied AFTER the Welcome that makes it readable. The
window belongs to its Welcome from end to end:

- A second Welcome for the group keeps the buffer; it is closed by whichever Welcome completes first.
- Exactly one exit exists: `releaseWelcomeBuffer(groupId, reason)`. It re-queues the frames at the front of the group's bucket in
  arrival order, for both a completed and a failed Welcome, and names the reason in the log. Re-queuing is free when the group is
  still unknown: the handler records the frame and `refetchFramesLeftBehind` discharges it when a Welcome lands.
- `isIdle()` counts the buffer (`getHeldCount()`), because the mailbox barrier claims "nothing left to apply" and a parked frame is
  something left to apply.
- The drain's closing invariant `releaseStrandedWelcomeBuffers`: "the buckets are empty and a buffer survives" cannot be true of
  a healthy drain at any speed. It logs an `error` naming the groups and the count, re-queues the frames, and `processQueue`'s
  restart guard picks them up. It is the one freeze `guarded` cannot see, because nothing is awaiting.

Which frames are at risk if a window is closed wrongly: those carrying no `queuedMessageId`, since nothing can re-fetch them. That
is a property of the frame and not of the route it arrived on: a live frame often carries the id the gateway took from the queue
row. Read the field; never infer it from the arrival path.

### One delivery, one identity, across two routes

Nothing about the two routes makes them one event, and an MLS ratchet secret is single-use. Decrypting the same server row twice
raises `SecretReuseError`, which at the decrypt is indistinguishable from a corrupt message. So a delivery is identified by its
`queuedMessageId` (the server's queue id), and `admitDelivery` refuses a repeat inside `enqueueMessage`, before any bucket.
State lives in a per-tab map `deliveries`:

| Property | Behaviour |
| --- | --- |
| No id | always admitted: the server holds no row for it, so nothing can repeat it |
| `queued` versus `done` | kept apart: `queued` means the other route is mid-flight, `done` means settled and the repeat is acknowledged ONCE MORE (unless the repeat is a crossed live ack, below) |
| A delivery the drain left unacknowledged | FORGOTTEN (`settleDelivery(..., false, ...)`), so the server can hand it back |
| Memory | bounded to 512 ids (`DELIVERY_MEMORY`), oldest evicted |

Every repeat is logged as `[QUEUE] delivery <8 chars>... arrived twice - <meaning>` and counted per shape. A routine shape prints
once; an accusing shape is a `warn` carrying the counts:

| Shape | Meaning | Level |
| --- | --- | --- |
| `pull:queued`, `live:queued` | the routes crossed before the drain took the row | log, once |
| `pull:crossed-live-ack` | the pull listed a row the socket took in, and the pull's flush left before that row's ack | log, once; not acknowledged again, the pending ack covers it |
| `pull:done` after a failed ack (the row is still in `unacknowledged`) | the ack never got through, so the row is genuinely owed | log |
| `pull:done` otherwise | the pull listed a row whose ack had landed | `warn` |
| `live:done` | the server published a row twice; the socket never replays the queue | `warn` |

The discriminator is carried, not guessed: each ack request has a serial (`announceAck`), each delivery remembers its channel and
the serial of the ack naming it, and a pull records its flush's serial as `listedAfterAck`.

### The pull cursor

The current form is a keyset ([chat-pull-keyset-cursor](chat-pull-keyset-cursor.md)); the date form below serves the installed apps.

- `fetchMessages` pages with `after=<createdAt of the last row>`, a JSON date with MILLISECOND resolution; `queued_message.createdAt`
  has microseconds.
- The comparison is made at the resolution the cursor was handed out in: `date_trunc('milliseconds', q.createdAt) > :after`, with
  ORDER BY keeping microseconds and `q.id`.
- Known edge of this date form: a row committed into the cursor's own millisecond after the page was served waits for the next pull; nothing is lost.
  The keyset cursor removes it: [chat-pull-keyset-cursor](chat-pull-keyset-cursor.md).

### One pull at a time, and the one asked meanwhile is owed

`done` records that this device decided to acknowledge a row; the ack naming it leaves only when the whole drain ends
(`onDrainEnd`). A second pull listing meanwhile would meet `done` and be accused of an ack the server forgot. So
`fetchPendingMessages` (`askPull`) is single-flight with one owed re-run:

- Asked while a pull is fetching, the queue is draining, or a row a pull listed is still queued (`hasQueuedFrom('pull')`:
  held by a commit, or parked behind a Welcome), it sends no request. The pull is OWED (`owePull`): the caller's groups are added
  (an ask naming none makes it `'all'`) and the caller's promise settles when the owed pull has run.
- The owed pull is issued (`issueOwedPull`) in the tick `onDrainEnd` announces the drain's ack (its flush chains behind that ack),
  or at the end of a fetch or of `processQueue` when no drain runs; never while a pull's row is still queued (a commit-held row's
  drain starts at the commit's end, `resumeFramesHeldByCommit`, and its `onDrainEnd` issues it).
- The record is consumed when issued, so a burst of asks is one pull. The issue re-checks the gates of an ask (`mayPull`: resolved
  user, leader tab, client not destroyed). `destroy()` drops the record and releases its askers with nothing pulled.
- It is not chained into `pendingPullInFlight`, which would hold every barrier behind the whole drain.
  `waitForGroupQueueIdle` waits on the owed pull's listing only for a group it was asked for, or for every group when the ask named
  none. `mailboxListedOnThisLink`, and so `isGroupDrained`, reads false while a pull is owed. A held live key-group frame
  (`holdLiveKeyGroupFrame`) just asks for its group's pull.

### Adds are not serialized

In plain words: the pipeline applies incoming frames one at a time, but many other parts of the app also add messages to a conversation at the same moment. This section says how those adds stay correct without a lock. Background on the encrypted groups the messages come from: [MLS protocol](../../protocols/mls-protocol.md).

- The drain applies one frame at a time, so two frames never interleave.
- But many writers call `addMessageToChat` outside the drain: send paths and placeholders, own visible notices, the outbox's lines,
  the salon event handler.
- An inbound add awaits the store (`getMessagesByIds`, then `settleWithPending`) between reading the conversation and rendering.
- No lock exists; every add that awaits re-reads after its last await and renders onto the row as it stands.

After that re-read, the decisions the entry took are taken again when the gap changed what they read:

- **The id is now shown** by another writer (a push preview, a redelivery). The add is not a new arrival: the live path re-enters
  its entry-time duplicate or upgrade branch (a preview takes the body via `mergeMessageUpgrade`, a body or a tombstone is left)
  and none of the arrival's effects run (no second count, tone or banner). The re-entry cannot loop: both branches return, and
  nothing is awaited between the read that sent it back and the re-entry's own. The batch path reshows a preview upgraded with what
  waited for the body (`resettled`), writes it by compare-and-set (`mergeShownUpgrades`), and counts and announces only messages
  actually added.
- **The conversation left the map.** Storing its rows would resurrect a deleted conversation, so both paths hand the messages to
  the orphan buffer with a WARN. Every write that runs before that check goes through `writeBatchRows`, which asks the map once,
  after the merge's await and before every insert and `saveConversation`.

A removal is ordered after the writes that already asked, by construction (`conversationRowWrites.ts`): the writer asks the map and
registers its write (`beginConversationRowWrite`) in ONE synchronous step, releasing in a `finally`. `purgeConversation` and
`purgeLocalConversationRecord` take the conversation out of the map FIRST, wait (`conversationRowWritesSettled`) for the writes
registered under its key, and only then clear the store.

| Row writer | Ordering against a purge |
| --- | --- |
| `writeBatchRows` (live batch, stored-preview upgrade, kept write retried by a hold) | asks the map and registers in one step |
| the own-send pair `saveMessageWithOutboxEntry` | same; out of the map it is refused as a `ConversationGoneError` (WARN), neither row nor entry written, both send paths stop on that type and tell the member (`chat_send_conversation_gone`, `chat_media_conversation_gone`) |
| outbox write-back of a queued text's missing row, and the insert of a sent message whose compare-and-set found no row | re-asks the map after its store read and registers in one step |
| edits, deletions, pins, reactions, pending-mutation settlement, `updateMessage` | compare-and-set onto a row that stands: after the clear there is none and nothing is inserted |
| `saveConversation` | reads the map and writes nothing for a key not in it |

- On SQLite a message row carries a foreign key onto its conversation row; IndexedDB has none, so the ordering above is what holds
  there.
- Known limit: a conversation re-created under the same key during the purge's wait has its new writes waited for too, and the
  purge's clear then takes them. The window is one in-flight write long; closing it needs a per-conversation epoch on the stored row.
- How queued outbox entries follow a re-keyed or removed conversation: [chat-outbox-sending.md](chat-outbox-sending.md).

### Forwarding

`forwardMessage` crosses freely between the two worlds: a channel message can be forwarded into a direct conversation and the
reverse. Only the transport differs (MLS group versus the channel's epoch key); a media forward re-sends the same envelope, so no
blob is re-uploaded and the CEK travels with it. A reel message is never forwarded (`chat_forward_error_reel`).

## Rules in force

- **Await inside the drain only through `guarded`**, because an unguarded await is a silent freeze of all inbound traffic and the
  label is what names the stuck phase. Owner: `MlsPerGroupScheduler.guarded`. Test: `mlsPerGroupScheduler.test.ts` ("a frozen
  drain reports itself": all four labels plus the negative control, a healthy drain says nothing).
- **The deadline reports and never cancels, and the flush stays inside the window**, because the UI buffer is single and a
  cancelled flush would clear it unflushed.
- **A repair whose result nobody reads (re-add, Welcome, external join) is STARTED, never awaited, and logs how it settles**
  (`startRecovery`), because awaiting it under the drain re-acquires the MLS mutex the drain holds, a deadlock.
- **Never wait on `requestAnimationFrame` alone, never on a timer**, because hidden tabs never fire frames and clamp timers to
  about 1 Hz. Owner: `yieldToMainThread`.
- **A Welcome's window is closed only by that Welcome, through `releaseWelcomeBuffer`, which always re-queues**, because a dropped
  frame and a frame that never arrived look identical on screen and a frame with no `queuedMessageId` cannot be re-fetched. Tests:
  `mlsPerGroupScheduler.test.ts` (second Welcome, failed Welcome, stranded buffer with two negative controls) and
  `BaseMlsService.welcomeBuffer.test.ts` (the parked frame actually reaches `messageCallback`).
- **Admit a delivery once, at `enqueueMessage`**, because a second decrypt of one row fails with `SecretReuseError`, which is
  mistaken for a corrupt message and loses a good one. Test: `BaseMlsService.deliveryIdentity.test.ts` (the four properties plus
  the base case, through the real drain).
- **Never widen the `SecretReuseError` classifier to absorb duplicates**, because a duplicate by a route the identity check does
  not cover must still be a visible defect.
- **Compare the pull cursor at the resolution it was handed out in**, because a millisecond cursor against a microsecond column
  lists the last row of every capped page again. Tests: `messaging.pending-page.spec.ts` (the SQL issued) and
  `queued-payload.integration.spec.ts` (a real row at `.123456` is not listed after its own cursor).
- **Never run two pulls side by side**: ask through `fetchPendingMessages` and owe the second, because the second would list rows
  the first drain settled but has not acknowledged and be accused of a forgotten ack. Test: `BaseMlsService.singleFlightPull.test.ts`
  (two asks during a drain give exactly one second pull, after the drain's ack, with no repeat).
- **An add that awaits between reading the conversation and writing it back re-reads after its last await and takes the entry's
  decisions again**, because another writer may have shown the id or removed the conversation in the gap. Tests:
  `useMessaging.interleavedAdds.svelte.test.ts` (a second arrival, then an own send, both kept and counted),
  `useMessaging.shownDuringRead.svelte.test.ts` (preview of the same id, or removal, during the read, on both paths; the purge
  racing a write), `useMessaging.editRereads.svelte.test.ts` (an edit writes under the key it started on), each failing on the
  entry-copy code.
- **Never store rows into a removed conversation**: register the write with the same synchronous step as the map check, because the
  purge empties the map first and then waits for registered writes. Test: `conversationRowWrites.test.ts`.

## How to verify

- `cd frontend && bunx vitest run` on the files named above (`mlsPerGroupScheduler.test.ts`, `BaseMlsService.deliveryIdentity.test.ts`,
  `BaseMlsService.welcomeBuffer.test.ts`, `BaseMlsService.singleFlightPull.test.ts`, the three `useMessaging.*.svelte.test.ts`,
  `conversationRowWrites.test.ts`); the server pages with `messaging.pending-page.spec.ts` in `apps/chat-delivery-service`.
- Logs: `[QUEUE] STUCK in <label>` is a freeze; `[QUEUE] a Welcome buffering window survived a drain` is a defect; `[QUEUE] delivery
  ... arrived twice` with `warn` level is a defect whose shape says whose; the cumulative repeat counts are in `[repeats so far: ...]`;
  `[PENDING] pull asked while ... - owed` is routine.

## See also

- [chat.md](chat.md) (index of the chat area)
- [chat-rows-before-ratchet.md](chat-rows-before-ratchet.md) (decrypt, rows and ratchet durability order)
- [chat-outbox-sending.md](chat-outbox-sending.md), [chat-outbox-leader.md](chat-outbox-leader.md) (the send side, leader tab)
- [chat-channels-and-membership.md](chat-channels-and-membership.md) (removal of conversations)
- [mls-protocol](../../protocols/mls-protocol.md), [mls-wasm](../mls-wasm.md)
