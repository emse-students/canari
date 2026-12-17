# Chat: rows before ratchet

Code: see the table under "Where it lives".

Purpose: this page states the one durability invariant of the chat receive path: a decrypted message row is durable (stored, or in a buffer that every checkpoint stores first) before the MLS ratchet advance that decrypted it can be made durable. It covers every path that decrypts or exports state; it does not cover how frames are drained and delivered ([chat-inbound-pipeline.md](chat-inbound-pipeline.md)) or how the MLS state itself is sealed ([../mls-wasm.md](../mls-wasm.md)).

Principle 2 of the [charter](../../../principes.md) (the essential is never lost) is the reason. Decrypting a frame spends its generation in the state; once an export makes that advance durable (and marks the frame seen), the frame can never be decrypted again. If the row only lived in memory at that moment, a kill (browser closed, crash, app swiped away) loses the message from the device.

## Where it lives

| Piece | File / symbol |
| --- | --- |
| Checkpoint body: holds, staging, export, write | `frontend/src/lib/services/BaseMlsService.ts` (`persistCheckpoint`, `checkpointBody`, `checkpointWithChange`, `changeDeviceKey`) |
| Owed-row ledger and decrypt gate | `frontend/src/lib/mls-client/rowsOwed.ts` (`RowsOwedLedger`, `IMlsService.oweRow`) |
| Exclusive turns for a re-seal | `frontend/src/lib/mls-client/checkpointTurns.ts` (`CheckpointTurns`) |
| Frame handler: marks, allowlist, framed writers | `frontend/src/lib/mls-client/messagePipeline/setupMessageHandler.ts` (`SYSTEM_EVENTS_OWING_THEIR_ROW`, `framedRowWriters`, `InboundDispatchError`) |
| UI row buffer, hold, kept writes, orphan buffer | `frontend/src/lib/composables/useMessaging.svelte.ts` (`holdRowsForCheckpoint`, `storeBufferedRows`, `unstoredRowWrites`, `unstoredBatches`, `framesLeftUnstored`, `framesBeingStored`, `settleFramedOrphans`, `ORPHAN_REMOVERS`, `writeOrKeep`) |
| Row failure classes | `frontend/src/lib/db/rowWriteFailure.ts` (`RowRefusedError`, `ConversationRefusedError`, `classifyRowWriteFailure`, `sqliteRefusalOf`, `saveMessagesIfAbsentIsolated`, `mergeMessagesIsolated`) |
| Deletion owning writers | `frontend/src/lib/db/conversationDeletion.ts` (`deleteConversationOwningWriters`) |
| Archive walk | `frontend/src/lib/utils/chat/history.ts` (`publishWalkMarks`, `writeWalkRows`, `REPLAY_EVENTS_UNDER_THE_MARK`, `retractFrameConsumed`), `frontend/src/lib/mls-client/mlsDecryptSession.ts` (`advancesLiveState`) |
| Rate report | `frontend/src/lib/mls-client/rowHealthReport.ts`, server `POST mls/row-health` (`apps/chat-delivery-service/src/controllers/messaging.controller.ts`) |
| Native key-package writers | `frontend/src-tauri/src/commands/mls.rs` (`last_resort_tenu`, the checkpoint-with-change commands) |

## How it works today

### The order of a checkpoint

Every write of the MLS state is a checkpoint and runs the same body, in this order:

1. **Hold the owed-row ledger.** From that instant no new mark is taken (a decrypt that has not marked waits at the gate, before it decrypts). It resolves when every earlier mark settled.
2. **Hold the row buffers.** Every `BulkIngestObserver` that holds rows (`holdRowsForCheckpoint`; the walk's buffers via `holdRowsForExport`) stores them. A row that cannot be stored refuses the checkpoint with `MlsCheckpointNotWrittenError` at step `rows`, and the persister keeps the state dirty.
3. **Stage the ledgers** (seen marks, send counts) into the same write, restaged if the write fails.
4. **Export and write.**
5. **Release.** The decrypt gate reopens at the export's capture where the platform captures at call (web, `checkpointCapturesAtCall`), and only once the write settled on native, where the export runs inside the command.

The same body runs for: the persister's checkpoints, commit and join checkpoints, a send's, the device-key re-seal (`changeDeviceKey`, in an exclusive `CheckpointTurns` turn so no checkpoint read the old key lands after it), the Tauri resume's live-ahead write (`TauriMlsService.reloadStateFromDisk`, hand-off released before the write), and the native key-package mint and forget (`checkpointWithChange`, one command that applies the ledgers, changes and writes).

### The owed-row ledger (decrypt to row)

A handler marks the row owed (`oweRow`) immediately before the decrypt, with nothing awaited between the two, and settles it once the row is stored, buffered, or kept as a failed write (or at once when the frame carries no row). Whether a frame is marked is the server's word, the delivery's `isCommit` flag (a commit takes no mark: no row, and it awaits checkpoints itself).

Marks settle on paths that never await a checkpoint:

| Frame kind | Mark settles |
| --- | --- |
| message | when `addMessageToChat` returned |
| reaction | when applied |
| `edit_message`, `delete_message` (the allowlist `SYSTEM_EVENTS_OWING_THEIR_ROW`) | once their dispatch returned (they await the store only) |
| call signal, every other system event (including `history_bundle`) | BEFORE their dispatch |
| decrypt throw, dispatch throw | first thing in the `catch` |

The allowlist is closed on purpose: an event added later settles early by default, and adding one to the list means reading its path for requests and checkpoints first. `history_bundle` stays off it because its messages are written after HTTP lookups; a kill between its advance's export and its rows loses them until the next history exchange.

### The row buffers (row to disk)

A live drain buffers rows until its window closes (`endBulkMessageIngest`).

- `useMessaging` hands the session ONE object (`bulkIngestObserver`, every hook required: open, close, hold).
- While a hold is taken, an inbound message does not enter the buffer: it takes the live path and stores its own row, so the wait ends after one store of what is held.
- Every store of the buffer (the hold's and the window's close) goes through one chain (`storeBufferedRows`), so a hold that meets a close already storing waits for it.

A failed write is kept whole, never only logged:

- **`unstoredRowWrites`**: a failed batch write, from any path (the hold's store, a close, a restore, the live add via `writeOrKeep`). The two push-preview upgrade writes are kept on failure too. A failed conversation-row save withholds too, since a write is stored only once `saveConversation` landed. A kept write is rewritten under the conversation that shows its rows now (including a 1:1 re-keyed onto a group at a Welcome) and dropped only when none does.
- **`unstoredBatches`**: a batch that threw before writing, rerun first by the next store of either kind, each on its own. A rerun decides "stored" from the store (`storeDecides`) and is silent.
- **Parked mutations**: a reaction, edit or tombstone whose write onto its stored row fails is parked as a pending mutation (durable), written onto the row at the next look.

A hold retries every kept write once and rejects with `BufferedRowsNotStoredError` while any stands; `persistCheckpoint` then refuses. One refusal per trigger, no timer: the next checkpoint's hold retries. A retried write that lands settles what arrived meanwhile (`settlePendingFor`).

### The ack (row to server)

An application frame is acknowledged only once its row is stored.

1. The ack chain waits on the window's close (`DrainAckHold.rowsStored`).
2. It asks the observers `framesLeftUnstored`: the queued ids of the failed writes', thrown batches' and framed orphans' rows, plus rows being stored right now (`framesBeingStored`, counted from the take to the outcome, so a re-ack read during a retry never releases a frame whose row then fails again).
3. Only those ids are withheld, said once per episode at `[ACK] N id(s) not acknowledged`. Each row carries its frame's queued id (`frameId`).
4. The repeat a later pull brings is re-acknowledged under the same rule (`reAckHold`).

- An observer that cannot answer withholds every application id.
- An id a landed checkpoint already holds is acknowledged whatever is left, because that checkpoint stored every row before it exported.

Every row a decrypted frame writes carries that frame's id: `framedRowWriters` wraps the row writers once per frame, so a visible notice, a bundle's restored messages and the Welcome replay's rows are stamped too. A community key frame's seed is kept in the decrypt's own mutation ([mls-desync-prevention](../../protocols/mls-desync-prevention.md)); archive frames are never acknowledged.

### The orphan buffer

A message whose conversation is not in the map waits in memory (`bufferOrphan`) until a Welcome drains it. A decrypted message reaches it only if its conversation LEFT the map while the handler ran, via a closed list of removers (`ORPHAN_REMOVERS`): the reader's local deletion or an admin's group deletion (`purgeConversation`), a server-stated removal or leave (`purgeLocalConversationRecord`), a rolled-back creation (`groupCreation`), a restore pruning a row the store no longer holds. Handling:

- A framed orphan (it carries a `frameId`) is settled by every store (hold, close, drain) in one pass first and again at the end of the step (`settleFramedOrphans`): conversation back in the map, it is stored through the batch path; otherwise it is dropped at WARN (`[ORPHAN] N decrypted orphan message(s) dropped`), never blocking the hold, because writing it back would resurrect what was removed. One arriving after the second settle refuses the hold.
- Its frame is withheld from the ack while it stands. The cap of 50 (`MAX_ORPHAN_MESSAGES_PER_CONVERSATION`) binds unframed orphans only.
- An unframed orphan keeps waiting for its Welcome: no export stands behind it. The drain is a step of the store chain and takes its entries inside the step.
- A backup import never clears the conversation map; it asks the session's own restore, which prunes and re-seeds in one synchronous loop, so a frame meeting the map never sees it empty.

### The redelivered dispatch

A frame that decrypted and whose dispatch threw is not acknowledged and asks no re-add: the dispatch has its own `try` that rethrows `InboundDispatchError`, classified by position.

- A message is safe: its add keeps the row with its `frameId` as an unstored batch (origin `dispatch`) and then rethrows.
- A frame carrying no message (reaction, system event, call signal) has nothing to keep it, so the handler takes back its consumption (`retractFrameConsumed`):
  1. the ring entry becomes a failed dispatch (`noteFrameDispatchFailed`);
  2. the durable mark leaves the seen set;
  3. a checkpoint is asked at once (`persistNow`) so a kill cannot bring the mark back.
- The next copy is judged a loss and raises the id-addressed reconcile.
- Handlers of `SYSTEM_EVENTS_OWING_THEIR_ROW` must be idempotent, because a side effect applied before the throw runs again.

The row is written or kept BEFORE any effect that may throw: the live add renders, writes (or keeps), then runs each effect (cross-tab announcement, salon read signal, tone, notification) on its own (`afterTheRow`), so a failed tone never costs the message. `tabMessageSync.post` never throws into its caller.

### The archive walk

The archive replay (`utils/chat/history.ts`) uses a decrypt session. A crypto-worker session advances the live client only at `finish`, after the rows; a sequential session (Tauri, web fallback) decrypts in place (`advancesLiveState` true) and advances the live ratchet at `decryptPage`. For an in-place session:

- One owed mark per page (`settlePage`), taken right before `decryptPage`, settled once every frame of the page has left its local effect in the walk's buffers; the `catch` and `finally` settle it too. A mark never spans a request.
- The walk's buffers are a row buffer of every checkpoint (`addRowBuffer`, no window): `holdRowsForExport` stores them after the owed rows and before the export. The write is `writeWalkRows`: queued rows, conversation-level state, post-save mutation pass, deferred mutations. It is idempotent, serialised with the walk's end and incremental.
- Every event the replay handles awaits no request and is applied under the mark (`REPLAY_EVENTS_UNDER_THE_MARK`, an allowlist; a test fails unless every event `historySystemEvents.ts` branches on is listed). Notices name people from what the device holds (`knownDisplayNameOrId`); a bundle's one request (`readOwnWithheldWindows`) is made once per in-place walk before the first page's mark, and the filter under the mark is pure (`keepOutsideOwnWindows`).
- A walk that throws after decrypting still writes its buffers; if that write fails the buffer stays registered and every checkpoint retries it first (refused at `rows` until it lands). The failure is said once (`walkWriteFailing`).
- Marks wait: the walk keeps its seen marks in its own set (`markSeen`) and `publishWalkMarks` adds them to the shared set only when every row write returned AND `finish()` resolved `true` (the advance is the live client's). Otherwise they are dropped, said once, and the next replay walks those rows again. A walk whose advance was not installed commits no stream cursor.
- A buffer is dropped only on a positive removal fact: `IStorage.wasConversationDeleted`. A merely absent conversation, or a DM moved under a joined group's key (`movedKeyOf`), writes under the group id.
- A deletion owns the walk's writes: the store gate runs `deleteConversation` through `deleteConversationOwningWriters`, which marks the conversation synchronously, waits for every write a registered writer already started, then commits. A walk write starting after the mark refuses itself with `ConversationBeingDeletedError` (transient, buffer kept) and its retry finds the deletion record and drops the rows.

### Poison rows

A kept write is retried by every checkpoint and refuses them while it fails. That is right for a transient failure and wrong for a row the store refuses for what it is. Classification is at the throw, by type (`rowWriteFailure.ts`):

- The store wraps the refusal of ONE message row's own request in `RowRefusedError` and aborts that write whole.
- `classifyRowWriteFailure` calls POISON only a `RowRefusedError` named `DataError` or `DataCloneError` on IndexedDB.
- SQLite (`db/sqlite.ts`) types a CONSTRAINT, MISMATCH or TOOBIG primary result code as a refusal (`sqliteRefusalOf`, never the prose).
- Everything else is transient and kept; a busy store or full disk stays transient.
- A conversation-row refusal is `ConversationRefusedError`.

A poison row owes:

- A single-row write is dropped; a multi-row write is isolated, each row once on its own (`writeRowsIsolatingRefused`, `saveMessagesIfAbsentIsolated`, `mergeMessagesIsolated`).
- The poison ones are dropped at ERROR (`[DB] POISON ROW ... DROPPED`, counted) and the rest stored.
- The row is then shown in memory only and its frame acknowledged, so it is lost from this device at the next reload (the sender and other devices keep it): accepted, because the alternative is no checkpoint for good.

### Server rate

Withheld-ack episodes and poison drops are reported to `POST mls/row-health` (`rowHealthReport.ts`). The endpoint stores nothing and logs one line: `[ROW_HEALTH] kind=acks-withheld ... phase=opened|closed` (WARN, `closed` at INFO; an `opened` with no `closed` is a failure that never clears) and `kind=poison-row ... count=N errorName=...` .

## Rules in force

- **Never export the MLS state while a decrypted row is only in memory**: because the export makes the generation durable and marks the frame seen, so the frame is never decrypted or replayed again. Owner: `persistCheckpoint` / `checkpointBody`; `BaseMlsService.rowsBeforeRatchet.test.ts`.
- **Hold the ledger first, then the buffers, then export**: because buffers may be filled by handlers that were mid-decrypt. Owner: `RowsOwedLedger`; `rowsOwed.test.ts`.
- **A row that cannot be stored refuses the checkpoint (`rows`)**: because a checkpoint that lands past it is the loss.
- **No timeout on a row hold**: because exporting past a row write that has not answered is the loss; a hung store is the defect and every other write to it hangs too. Consequence: while a hold stands no application frame decrypts (on native the gate stays closed for the whole write; on the web it reopens at the capture).
- **Never await a request or a checkpoint while holding a mark**: because a hung request would hold every checkpoint and every inbound decrypt. Owner: the allowlists `SYSTEM_EVENTS_OWING_THEIR_ROW`, `REPLAY_EVENTS_UNDER_THE_MARK`.
- **Never acknowledge an application frame before its row is stored**: because the ack removes the only server copy. Per frame, never per page: one unwritable row must not stall every conversation. Owner: `DrainAckHold`.
- **Never classify a row failure by a message string or by a name read off whatever reached the writer**: because an empty device key raises `DataError` from crypto and would have dropped healthy rows. Owner: `classifyRowWriteFailure`; `rowWriteFailure.test.ts`, `sqliteRowRefusal.test.ts`.
- **Never drop a buffer on "absent from memory"**: because absent also means moved under another key; only the store's deletion record drops it. Owner: `wasConversationDeleted`.
- **A parked mutation never refuses a checkpoint**: because the act is durable in the pending store before it is noted, so refusing protects nothing. It is retried at every hold and said once at ERROR per stall.
- **A decrypted orphan of a removed conversation is dropped, never written back**: because that would resurrect it.
- **A mint and its write stay one native command**: because a resume reload between them could install a state without the minted private halves. A failed write takes the mint back and publishes nothing (`KeyPackageRoundNotWrittenError`, classified at the throw: native code `MLS_STATE_NOT_WRITTEN`, web `MlsCheckpointNotWrittenError` at `export` or `store`).
- **A re-seal runs in an exclusive turn**: because a checkpoint holding the old key landing after it leaves `mls.bin` sealed under a key the vault no longer holds.
- **The walk publishes its seen marks only after rows are written and the install is confirmed**: because a checkpoint sealing marks ahead of either makes a reload skip frames never stored. Owner: `publishWalkMarks`.

## How to verify

| Test file | Asserts |
| --- | --- |
| `lib/composables/useMessaging.rowsBeforeRatchet.svelte.test.ts` | buffered rows stored when the hold resolves (window open); failed live write kept and refusing; per-frame withholding; poison dropped alone or isolated, with metric; both upgrade writes kept; orphan cases (dropped when removed, stored when back, cap does not refuse framed, write in flight stays withheld); parked mutations |
| `lib/services/BaseMlsService.rowsBeforeRatchet.test.ts` | owed row, then buffers, then export, then write, then release; refused checkpoint reopens the gate; `changeDeviceKey` and `addRowBuffer` cases |
| `lib/mls-client/rowsOwed.test.ts` | gate, wait, release reopens only with the last hold |
| `lib/mls-client/messagePipeline/setupMessageHandler.rowsOwed.test.ts` | mark before decrypt, settle points, allowlist, Welcome replay marks, frame id stamping |
| `lib/mls-client/messagePipeline/setupMessageHandler.lostFrame.test.ts` | redelivered copy after a dispatch throw |
| `lib/services/BaseMlsService.leadLostAck.test.ts` | ack waits for the close; withheld once per episode; observer that cannot answer |
| `lib/utils/chat/history.inPlaceRowsBeforeRatchet.test.ts`, `history.checkpointBoundMarks.test.ts` | walk marks, buffers, deletion race, allowlist completeness |
| `lib/db/rowWriteFailure.test.ts`, `sqliteRowRefusal.test.ts`, `conversationDeletion.test.ts` | classes, isolation, deletion ordering |
| `lib/services/BaseMlsService.checkpointLedgers.test.ts`, `checkpointTurns.test.ts`, `TauriMlsService.resumeReload.test.ts` | re-seal and resume write |
| `lib/services/WebMlsService.keyPackageRound.test.ts`, `TauriMlsService.keyPackageCheckpoint.test.ts`, Rust `key_package_checkpoint_tests` | key-package writers |
| `lib/components/messageIngestObserver.wiring.test.ts` | both pages and the session register the one observer |
| `apps/chat-delivery-service/src/controllers/messaging.controller.row-health.spec.ts` | the server report line |

Log tags: `[ROWS_OWED]` (a wait not followed by `Message decrypted` is a defect), `[ADD_MSG] Rows of applied frames cannot be stored` (every checkpoint refused until the write lands), `[ACK]`, `[ORPHAN]`, `[PENDING]`, `[DB] POISON ROW`, and `[ROW_HEALTH]` on the server.

## See also

[chat-inbound-pipeline.md](chat-inbound-pipeline.md), [chat-outbox-sending.md](chat-outbox-sending.md), [chat-history-pooling.md](chat-history-pooling.md), [chat-group-lifecycle.md](chat-group-lifecycle.md), [chat.md](chat.md), [../mls-wasm.md](../mls-wasm.md), [mls-desync-prevention](../../protocols/mls-desync-prevention.md), [history-reconciliation](../../protocols/history-reconciliation.md), [charter](../../../principes.md).
