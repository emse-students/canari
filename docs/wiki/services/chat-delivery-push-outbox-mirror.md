# chat-delivery push: the outbox mirror

Purpose: `outbox_pending.ndjson`, the on-device file that lets a killed app send a quick reply or a
read receipt, and the rules that keep its two writers (the page and the native side) from losing or
duplicating a line. It is client-side state; the server's part is only the `messageId` dedup.

## Where it lives

| What | Where |
| --- | --- |
| Rust: merge, fold, journal, locks, durable write, JNI and C doors | `frontend/src-tauri/src/commands/outbox_mirror.rs` |
| Page: queue, mirror sync, adoption | `frontend/src/lib/utils/chat/outbox.ts`, `outboxMirror.ts`, `ChatBackgroundService.svelte` |
| Android native writers | `CanariFirebaseMessagingService.kt` (`OutboxMirrorEntry`, `OUTBOX_LOCK`, `drainOutboxBackground`), `CanariNotificationActionReceiver.kt` |
| iOS native writers | `canari_push.mm` (`CanariOutboxEntry`, `CanariWithOutboxMirrorLock`) |
| Files (app data dir) | `outbox_pending.ndjson`, `outbox_journal.ndjson`, `outbox_journal.folding.<n>.ndjson`, `outbox_pending.unreadable.<n>.ndjson` (`.reported` once told) |

## How it works today

- Each line says whose it is: the page's lines carry `owner: "page"`, stamped by the Rust command; a
  line with no owner is native. Native rewrites carry the stamp through.
- The page writes only its own lines (`merge_outbox_mirror`): every native line is kept, then its
  mirrored entries, unless the page HOLDS the native line's id (`held` is every id its queue holds,
  parked and failed included). A page line the queue no longer holds is dropped. A native verdict on a
  page id (`NATIVE_VERDICTS`, allowlist: `unsendable`) is carried onto the page's copy. An empty result
  deletes the file.
- Reads are lossy: bytes that are not UTF-8 spoil only their line. A file that cannot be read is moved
  aside to the first free `outbox_pending.unreadable.<n>.ndjson`, logged at ERROR, and the write starts
  from an empty mirror; only a file that can be neither read nor moved fails the write. Each holder of
  the lock folds the asides back (`fold_into_mirror`, by id, mirror line first) and deletes one only
  after the mirror holding its lines is written.
- What cannot be read is shown to the member once per fact: both page commands return what was lost in
  that call, and the page shows the toast `chat_outbox_lines_unreadable`.
- Every write survives power loss: temp file, sync, rename over the mirror, directory sync where the
  platform allows (`write_durably`, the one implementation for the page, the fold, iOS
  `canari_outbox_write_mirror` and Android `nativeWriteOutboxMirror`).
- A native append never waits behind a drain: the quick reply and read watermark append to
  `outbox_journal.ndjson` under `JOURNAL_LOCK` (a leaf lock over one synced write; `append_journal`,
  Kotlin `nativeAppendOutboxJournal`, iOS `canari_outbox_journal_append`). Every holder of the mirror
  lock folds the journal first. The fold renames the journal to `outbox_journal.folding.<n>.ndjson`,
  reads it and the asides, writes the mirror durably, then deletes them; a folding file left by a crash
  is folded again by id. A source that cannot be deleted fails the fold (ERROR): the page command fails
  and a native drain sends nothing on it. A drain reads the mirror alone after its fold; read-only
  checkers read mirror plus journal (`readOutboxQueuedOrNull`, `queued_count`).
- Locks. Android: Kotlin's `OUTBOX_LOCK` is a JVM monitor and the Rust command takes that same
  monitor over JNI (`outboxLock()`), because a file lock is per process and the page and the service
  are one process; order is `OUTBOX_LOCK`, then `AwaitedReplies` and `RingSequencer.lock`, then
  `JOURNAL_LOCK`; both page commands run on a blocking thread and the page sends its writes one at a
  time. No monitor, no write. iOS: `OUTBOX_MIRROR_LOCK`, process-local, taken by the page commands and
  by `canari_push.mm` around each whole drain (`canari_with_outbox_mirror_lock`), with `g_mlsStateLock`
  under it by `tryLock` and `JOURNAL_LOCK` for the fold; not reentrant; the ObjC block runs in
  `@try/@catch` so no exception unwinds through the Rust frame.
- A send never waits for the mirror write: the enqueue raises the flusher and writes the mirror
  without awaiting it; writes land in the order asked.
- Adoption. At login and on every return to the front (`adoptNativeOutboxEntries` ->
  `OutboxController.adoptNativeEntries`) every native line the queue does not hold is saved to it
  (`adoptOrphanedMirrorEntries`), shown (`applyPendingStatuses`: pending, or failed with Retry for an
  `unsendable` line) and the mirror is rewritten so those lines become the page's. The flusher sends an
  adopted entry only once its claim landed (`MirrorClaims.hold` before the entry is queued); a failed
  claim holds it and its successors and draws it failed with Retry.
- The start pass (`claimAtStart`, before a page life's first flush) rebuilds the unclaimed set from the
  file: it holds every line the mirror still names native under a queued id, adopts what the queue
  lacks, writes the mirror, draws statuses. An unreadable mirror or queue is a `MirrorAdoptionError`
  (side `mirror` or `queue`, told with `chat_outbox_native_queue_unreachable` or
  `chat_outbox_queue_unreadable`), never "nothing to adopt"; a failing pass holds only entries carrying
  the durable `adoptedFromMirror` mark, which the first landed mirror write clears, and the flush goes
  on with the page's own entries. No timer reruns it: the next real trigger does (enqueue, resume,
  `canari:foreground`, reconnect, a landed write, a Retry tap).
- A native line whose page copy was sent after the page's last write is checked against its stored row
  (`serverTimestamp`, `authorship`) before adoption; a dated row proves it was sent, so the next write
  drops it (`sentNativeLines`). Only a control frame, which has no row, can be adopted twice, and its
  receiver applies it idempotently.

## Rules in force

- The page never rewrites the whole file from its queue, because lines the native side wrote while the
  page slept would be erased (principle 2: the essential is never lost,
  [principes](../../principes.md)).
- One implementation of the durable write and one lock order, because a second implementation or a
  reversed order is a lost queue or a deadlock; Rust takes the JVM monitor rather than a file lock
  for the same reason.
- A native append goes to the journal, never waits for the drain, because a reply waiting in memory
  inside `goAsync` or a suspendable iOS app can be lost.
- A fold that cannot delete its source fails, because a line sent and dropped from the mirror must
  never come back from that source as native.
- A failed claim draws the entry failed with Retry, never a silent "pending", because the member must
  see that it is not leaving.
- The server's `messageId` dedup is a witness, never the mechanism that prevents a double send.
- A page line is never adopted: absent from the queue means the page settled it.

## How to verify

`cargo test` in `frontend/src-tauri` over `outbox_mirror.rs` (merge, lossy read, aside, journal
fold-once, durable write, queued count, the C doors); `outboxMirror.ownership.test.ts` and
`outboxMirror.adopt.test.ts` (adoption, start pass, claims, toast); the lock, stamp, journal-door and
`@try` assertions in `outboxMirrorOwnership.test.ts`.

## See also

[client](chat-delivery-push-client.md), [chat-delivery](chat-delivery.md),
[mobile](../frontend/mobile.md).
