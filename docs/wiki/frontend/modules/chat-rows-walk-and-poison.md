# Chat rows before ratchet: the archive walk and poison rows

Purpose: how the archive replay keeps the order "row on disk before the key state is durable" while it decrypts many old messages in place, and what happens to a message that can never be stored. It continues [rows before ratchet](chat-rows-before-ratchet.md), which states the invariant and the other paths.

## What this is / where the code is

- Code: `frontend/src/lib/utils/chat/history.ts` (the walk), the decrypt session in `frontend/src/lib/mls-client/mlsDecryptSession.ts`, `frontend/src/lib/db/rowWriteFailure.ts` (refusal classes).
- Background on the key state that moves forward with each message: [MLS protocol](../../protocols/mls-protocol.md).

## How it works today

### The archive walk

In plain words: when a device replays an old archive of a conversation, it decrypts many messages in a row, and each decrypted message moves the MLS key state forward (the ratchet; see the [MLS protocol](../../protocols/mls-protocol.md)). The rule stays the same as everywhere on this page: a message's row must be on disk before the key state that decrypted it is made durable. The details below are how the walk keeps that promise.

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

## See also

[Rows before ratchet](chat-rows-before-ratchet.md), [inbound pipeline](chat-inbound-pipeline.md), [history pooling](chat-history-pooling.md).
