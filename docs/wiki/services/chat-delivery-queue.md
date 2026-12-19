# chat-delivery-service: the send path, the queue and the history stream

## Purpose

How a frame sent by one device becomes a queued row per recipient device, a live publish or a push,
and an entry in the group's shared history stream; how a device pulls its queue back. It does not
cover MLS commit validation, Welcomes or push payloads (see the [index](chat-delivery.md)).

## Where it lives

| What | Where |
| --- | --- |
| Routes `POST mls/send`, `POST mls/welcome`, `GET mls/messages/:userId/:deviceId`, `POST mls/messages/ack`, `GET mls/history/:groupId`, `POST mls/history/batch` | `apps/chat-delivery-service/src/controllers/messaging.controller.ts` |
| `sendMessage`, `sendFrame`, `deliverQueuedFrame`, `enqueueForLiveGroup`, `fetchMessages`, `appendToHistory`, `purgeOrphanGroups` | `src/services/messaging.service.ts` |
| Sent-frame receipts (advisory lock, claim, settle) | `src/utils/sent-frame-receipt.ts`, entity `dm_sent_frame_receipt`, migration `048_sent_frame_receipt.sql` |
| Shared ciphertext of a key-group fan-out | entity `queued_payload` (`QueuedMessage.payloadId`), migration `034_queued_payload.sql` |
| Epoch rule for a seat admitted later | `src/utils/mls-frame-epoch.ts` (`mlsFrameEpoch`, `sealedBeforeAdmission`) |
| Constants | `src/retention.constants.ts` |
| Tables | `queued_message`, `queued_payload`, `dm_device_group_memberships`, `dm_sent_frame_receipt`, `dm_group_last_message` |
| Redis | `chat:messages` (pub/sub to the gateway), `group:members:{groupId}` (gateway routing set), `history:{groupId}` (stream) |

## How it works today

### One way a frame is delivered

`POST mls/send` and `POST mls/welcome` both end in `deliverQueuedFrame`, the only function that hands
a persisted row to a device. It builds the envelope from the ROW (not from the request body), then:

- device online (its presence key exists): publish the envelope on `chat:messages` for the gateway;
- device offline: push over FCM when `pushable` (fire and forget, errors logged at warn);
- online or not, the deferred push fallback is armed, because an online Android app can be frozen
  while its socket stays open.

`pushable` is false for one class only: a transport frame (`durable: false`), whose rendezvous
expires after `DIGEST_TTL_MS` (60 s). `silent` is true for every handshake frame (commit, Welcome).
An addressed row is published through `publishIfAddressable`, which checks the declared sessions
and publishes in one script ([history-answer-addressing](../protocols/history-answer-addressing.md)).
`queuedDelivery.onePolicy.spec.ts` drives both routes over one table and asserts the same envelope
keys, the same fallback and the same FCM visibility.

### The send, step by step (`sendFrame`)

1. `proto` is required (`400 proto_required`; there is no content-only path).
2. A frame naming a `messageId` takes a Postgres advisory lock first (see "A message sent twice").
3. **The sender is checked before any recipient is resolved.** For an application frame, the sender's
   own `dm_device_group_memberships` row must exist (`403 sender_not_member`; a deleted group answers
   `410 group_deleted` instead) and be `active` (`403 sender_not_active`, carrying the status).
   Commits and Welcomes are exempt: they are the way out of `pending`.
4. **Recipients** are resolved from the membership table, always: active seats, plus `pending` seats
   whose recorded `admittedAtEpoch` is at or below the frame's clear epoch. `SendMessageBody.recipients`
   is not read.
5. Filters: the sender's own device and `excludeDeviceIds`; a device with no `key_package` row
   (`SKIPPED_NO_KEY_PACKAGE`, warn); and, for an application frame, every seat for which
   `sealedBeforeAdmission` holds (`SEALED_BEFORE_ADMISSION`, log). A commit also reaches the devices
   it removes (declared `parting` entries, consumed once queued).
6. **Addressed frames.** `recipientDevices` (`userId:deviceId` keys) can only narrow the set
   (`ADDRESSED matched=N`, warn `ADDRESSED_NOBODY` when none match). On a conversation an addressed
   frame must be `durable: false` (`400 addressed_durable`) and every target session must declare it
   refuses unsolicited addressed frames; the rows carry `addressed = true`.
7. **Durability.** The sender declares `durable` (default `!silent`); the server sees only ciphertext.
   A non-durable (transport) frame is queued only for devices online right now.
8. The rows are inserted in one transaction with the receipt claim and the group liveness check
   (`enqueueForLiveGroup`). A group deleted meanwhile refuses the send.
9. A durable, non-handshake, non-addressed application frame is appended to `history:{groupId}`
   (`historyEligible`); a non-silent one also updates the group's newest-visible-frame time
   (`dm_group_last_message`).
10. `deliverQueuedRows` delivers each row (above). Non-silent sends count towards the usage counter.
11. The gateway routing set is reconciled: any active, key-packaged member missing from
    `group:members:{groupId}` is re-added under the seat lock (`restoreRoutes`) and the send logs
    `MEMBERS_CACHE_REPAIRED` at warn.

The routing set is owned by `activateDeviceMembership`, which writes it at the pending to active
transition; step 11 only detects an owner that did not write.

### A message sent twice under one id is stored once

A native background sender (notification quick reply, outbox drain) can lose the answer and resend
the same `messageId`; each resend re-encrypts, so the copy is a new ciphertext. The server therefore
dedupes on the id:

- `readSentMessageId` accepts 1-128 chars of `[A-Za-z0-9_-]`, else `400 message_id_invalid`.
- `claimSentFrameReceipt` inserts `(groupId, senderId, senderDeviceId, messageId, receivedAt,
  protoSha256)` into `dm_sent_frame_receipt` in the same transaction as the queued copies,
  `ON CONFLICT DO NOTHING`. A repeat throws `FrameAlreadyReceived`, writes nothing and answers
  `queued: 0` with the first copy's `receivedAt` (warn `REPEATED_MESSAGE_ID`).
- A refused first send leaves no receipt, so its retry is queued. The key includes the device: the
  same id from another device is not a repeat.
- The receipt has `settled`, set by `markSentFrameSettled` after history append, delivery and push.
  An unsettled receipt does NOT mean the first send died: proof of death is the session advisory
  lock (`takeSentFrameLock`, key = first 8 bytes of SHA-256 of `group|sender|device|messageId`, held
  on one dedicated connection from before the claim to after settlement).
  A repeat that cannot take the lock answers as a repeat, or `503 send_in_flight` when no receipt is
  committed yet. A repeat that takes the lock and finds an unsettled receipt finishes the first copy
  (`finishFirstCopy`, warn `REPEAT_FINISHED_FIRST_COPY`): it takes the settlement atomically, delivers
  the copies still queued (matched by `protoSha256`), and appends to history only when
  `historyHoldsFirstCopy` finds no entry.
- An unlock failure destroys the connection (`SENT_FRAME_UNLOCK_FAILED`, error). A conflict whose row
  vanished answers `503` (`RECEIPT_VANISHED`).
- Receipts older than `RETENTION_WINDOW_MS` go with the hourly queue sweep; the table is in
  `GROUP_OWNED_TABLES` and in the account erasure.

### The queue and its bounds

A device's queue is its `queued_message` rows; a key-group fan-out stores the ciphertext once in
`queued_payload` and each record points at it (the delivery record, its id, is what a device ACKs).
`cleanupExpiredQueuedMessages` (hourly) deletes records older than `RETENTION_WINDOW_MS` (90 days),
the receipts and last-message times of that age, then every payload no record references
(`collectUnreferencedPayloads`, the only payload collector).

There is no size cap. `reportQueueDepth` (hourly, deletes nothing) logs the total and the five
heaviest device queues ranked by BYTES, and warns once per episode (ledger `report_accusations`)
when a device holds `QUEUE_DEPTH_WARN_PER_DEVICE` (2000) rows or `QUEUE_BYTES_WARN_PER_DEVICE`
(32 MiB). The warning carries the device's last key package time: recent means a live device falling
behind, stale means debris for the GC.

### Pulling the queue

`GET mls/messages/:userId/:deviceId?limit&cursor` (limit clamped to 1-1000, default 500; `cursor=start`, then the `X-Pull-Cursor` token of each page, `X-Pull-End: 1` ends the pull; the installed apps' `after=<date>` still works; see [the keyset cursor](../frontend/modules/chat-pull-keyset-cursor.md)):

- Rows are ordered `createdAt, id`; the keyset `cursor` names the last row served. The legacy `after` date is compared at millisecond resolution.
- The page fills up to `PENDING_PAGE_MAX_BYTES` (1 MiB), reading `PENDING_FETCH_CHUNK_ROWS` (50)
  rows at a time. A page always carries at least one row; a page of the date form never ends inside a run of rows that
  share one `createdAt` (the keyset form may).
- `addressed` rows are returned only to a session whose `caps` declare it applies the addressed rule.
- Rows for a group absent from `dm_groups` or tombstoned are dropped from the page (next section).
- Only an EMPTY page proves the queue is drained; the client stops on that, not on a short page.

The client (`frontend/src/lib/mls-client/mlsDeliveryApi.ts`, `pullPendingMessagesJson`) ingests each
page as it lands, halves `limit` when a page does not arrive (down to 1), and bounds each request with
`fetchJsonUnderProgressDeadline` (`progressDeadline.ts`), whose `PENDING_PAGE_STALL_MS` (10 s) re-arms
on every chunk, so it measures silence and not elapsed time. `StalledRequestError` says whether the
response head had arrived.

### A group that cannot receive frames

`purgeOrphanGroups(ids)` answers two named sets for the groups in front of it: `deliverable` (present
and not tombstoned) and `tombstoned`. A group absent from `dm_groups` has its residue purged through
the shared list ([groups](chat-delivery-groups.md#what-a-group-owns)) and one warn `[ORPHAN_PURGE]`
with per-table counts. A tombstoned group's rows are dropped from the page but NOT swept; the fetch
warns `[MSG_FETCH] ... undeliverable` once per group per process (`accusedTombstones`, in-process on
purpose) naming the group, because queued rows for a tombstone mean a delete path leaked.
`getHistory` for such a group answers `{ rows: [] }` at log level without a Redis read.

### The shared history stream

`history:{groupId}` (Redis stream) is the only shared copy of a conversation: the per-device queue is
deleted on ACK. `appendToHistory` writes in one pipeline `XADD ... MAXLEN ~ HISTORY_STREAM_MAXLEN`
(8000) with `sender_id`, `sender_device_id`, `content`, `timestamp`; then an exact
`XTRIM MINID` at `RETENTION_WINDOW_MS`, then `EXPIRE` at the same window (refreshed per write).
A failed pipeline command is logged at warn. Reasoning and the client replay are in
[history-reconciliation](../protocols/history-reconciliation.md).

## Rules in force

- One function delivers a queued row, and the envelope is built from the row, because the two routes
  diverged whenever each built its own.
- The sender's seat is checked before recipients are resolved (application frames only), because a
  device holding no leaf produces ciphertext nobody can open.
- Handshake frames skip that check, because a Welcome or Commit is the path out of `pending`.
- The recipient set comes from `dm_device_group_memberships` only, never from the request, because
  no client may widen it.
- A frame may narrow the recipient set and never widen it, because an addressed key would otherwise
  reach a device outside the group.
- A seat is never queued an application frame sealed at or before its admission base, because it
  cannot hold that epoch's secrets (an inferred floor or a missing admission never withholds).
- `durable` and `silent` are declared by the client independently, because every control frame is
  silent yet reactions, edits, deletions and receipts must reach the shared history.
- Addressed frames, Welcomes and commits are never appended to history, because the stream is
  replayed to every member.
- A transport frame is queued only for online devices, because its rendezvous expires in 60 s.
- The queue is bounded by age only, never by size, because a cap would turn a disk problem into
  silent message loss; a runaway device is named, not trimmed.
- When a queue keeps refilling, revoke the device ([devices](chat-delivery-devices.md#revocation)),
  never delete its rows, because the device stays a valid fan-out target otherwise.
- A page is bounded in bytes and always holds at least one row, because an oversized frame must stay
  deliverable.
- A page never ends inside rows sharing one `createdAt`, because the client cursor is strict.
- Termination of a pull is an empty page, never a short one.
- A repeat of a named message is answered from its receipt, with the first receive time; the first
  send's death is proven by its advisory lock, never by a clock.
- A tombstoned group's residue is not swept from the fetch path, because a second collector would
  hide the delete route that leaked.
- Redis keys of a group are removed after the database transaction commits, because a rollback must
  not strip a live group's history.
- Every swallowed branch logs; accusations repeat once per episode, not once per fetch.

## How to verify

- `cd apps/chat-delivery-service && node --run test` (jest; see
  [nestjs-framework](nestjs-framework.md)). Key specs: `messaging.durability.spec.ts` (sender gate,
  addressed, seat withholding), `messaging.send-race.spec.ts`, `messaging.pending-page.spec.ts`,
  `messaging.history-bound.spec.ts`, `queuedDelivery.onePolicy.spec.ts`,
  `app.controller.queue-depth.spec.ts`, `migrations/048_sent_frame_receipt.integration.spec.ts` (PostgreSQL).
- Logs: `[SEND][trace] DONE queued=N realtime=M`, `REPEATED_MESSAGE_ID`, `MEMBERS_CACHE_REPAIRED`
  (should be absent), `[MSG_FETCH] page capped by bytes ...`, `[CRON] reportQueueDepth`.

## See also

- [chat-delivery index](chat-delivery.md), [groups and orphans](chat-delivery-groups.md),
  [devices](chat-delivery-devices.md), [background jobs](chat-delivery-jobs.md)
- [history-reconciliation](../protocols/history-reconciliation.md),
  [history-answer-addressing](../protocols/history-answer-addressing.md),
  [dm-vs-community-encryption](../protocols/dm-vs-community-encryption.md)
- Plain-language guide: [chiffrement et historique](../../user-guide/chiffrement-et-historique.md)
