# Chat outbox: sending

Purpose: how a message or file leaves this device once the member taps Send - the single flusher, the lanes that keep order, what holds and resumes an entry, how failures are classified, and how a community salon (channel) send is drawn and delivered. It is not the leader-tab election ([chat-outbox-leader.md](chat-outbox-leader.md)), the composer ([chat-composer.md](chat-composer.md)) or the envelope and events ([chat-envelope-and-events.md](chat-envelope-and-events.md)).

## What this is / where the code is

Under `frontend/src/lib/`:

- `utils/chat/outbox.ts`: the DM / group outbox (`createOutbox`, `runFlush`, lanes, holds, `failPermanently`, `flushOutbox`, `resumeOutboxGroup`, `enqueueOutboxMessage`); `utils/chat/retryLadder.ts` (the ladder, `MAX_UNAVAILABLE_ANSWERS`); `utils/chat/uploadProgress.svelte.ts` (`TextWait`, `UnsentReason`).
- `utils/unavailableAnswer.ts` (502/503/504 predicate), `utils/apiJson.ts` and `utils/refusalCodes.ts` (who answered), `utils/mediaErrors.ts` (`uploadRefusalCause`).
- `utils/chat/groupReadyAnnouncer.ts` and `composables/session/sessionAuth.ts` (`announceGroupReady`).
- `composables/useMessaging.svelte.ts` (file queued at the tap), `utils/chat/ownPickedFile.ts`, `utils/chat/pickCopyState.svelte.ts`, `db/messageWrites.ts`, Android `src-tauri/gen/android/app/src/main/java/fr/emse/canari/PickedFiles.kt` (wry patch in `src-tauri/patches/wry`).
- Salon: `utils/chat/messaging.ts` (`deliverSalonSend`, `runInSalonTurn`), `salon*.ts` and `draftRestore.ts` beside it, and `utils/graine/salonSendGate.ts`.

## How it works today

### One flusher, nine raise sites

Every trigger reaches `runFlush`; every gate lives there and nowhere else: tab election, leader gate, `connectivity.isOffline`, `canFlush`, and the lane claim. Five sites are internal wake-ups, each the seam of one condition: `connectivity.onReconnect`, `visibilitychange`, a follower tab's `outbox_flush_request`, the backoff timer, and `enqueue`. Four are external moments nothing inside the module can observe:

| Site | The moment |
| --- | --- |
| `promoteOfflineSession` step 4 | an offline-unlocked session now has a token AND a socket |
| `sessionAuth` `onGroupReady` (`announceGroupReady` -> `resumeOutboxGroup`) | one group became sendable; the network never changed |
| `sessionAuth` after `initializeConnection` | login finished (not a reconnection: a reconnect goes through `attemptReconnectImpl`) |
| `MainChatPage` leaving delivery, under `holdWhileLeaving` | the iOS background task must last until the owed read marks' send settles |

A gate answers "may I send"; a trigger answers "now". A flush bound to `canFlush` opening would fire at `promoteOfflineSession` step 1 (token set), three steps before the socket exists, burning an attempt per entry.

### Lanes

`runFlush` claims one lane per conversation (`lanes: Map<conversationId, Promise>`, checked and set with no `await` between). Each lane drains its entries oldest first.

- An entry that must retry or is backing off holds its successors; `sent`, `gone` and `error` let the next go.
- A wake-up while a lane runs sets `laneRerun`, so an entry enqueued mid-send is picked up.
- `MAX_CONCURRENT_SENDS = 3` frames on the wire across lanes; a slot is handed to the next waiter, never freed and re-raced.
- An attachment's upload runs outside the lane and holds no slot; only its small MLS post takes the lane.
- The send POST has a `write` deadline: a stalled lane ends as `DeliveryUnreachableError` and backs off.

### Resume and held groups

- `connectivity.onReconnect` moves every `transportHeld` entry into `resuming` (skipping its backoff once), clears its stale label and flushes; refusals keep their clock. Safe because receivers deduplicate on the inner `messageId` ([offline-and-weak-network](../offline-and-weak-network.md)).
- A send to a group this device cannot use yet is held (`holdForGroup`, a re-add asked) and recorded in `repairHeld` (memory). `resumeGroup(conversationId)` moves that group's ids, and only those, into `resuming` and drains; a plain flush skips an entry whose `nextAttemptAt` is in the future.
- A group that becomes ready inside the attempt that holds it is caught by a per-group count of announcements read at the gate and after the hold (an event count, not a clock); when it moved, the hold resumes itself.
- Every Welcome and every landed external join raises `onGroupReady` (required on `RecoveryDeps`). `announceGroupReady` is the one implementation (resume, statuses, deferred welcome requests, debounced invitation sweep). The session registers it in `groupReadyAnnouncer.ts`; every `onGroupReady` is `captureGroupReadyAnnouncer()`, so work from one session never announces into the next.
- Re-admission (Remove then Add, seconds apart): `retireIfEvicted`'s `reAddInFlight` branch drops the evicted group state, then marks the row awaiting re-admission. A send in the window is held, not failed. The wait ends on an answer: after its `requestReAdd` the outbox reads the row and fails a held entry on `removed` (`failPermanently(..., 'removed')`).
- After a kill any (row, state) pair may exist: `reconcileRestoredLifecycles` (`admissionState.ts`) reads membership for every row over a group with no usable state (`true` promotes a `pending` row; `false` drops the evicted state and leaves it `pending`; `null` changes nothing), so an unrecorded eviction waits for the server instead of retiring locally.

### A DM / group file is queued at the tap

`handleSendChat` claims the staged files before its first await, reads each, then writes the `mediaId: ''` placeholder and its outbox entry (`fileBytes` included) in one write (`saveMessageWithOutboxEntry`).

| At the write | Behaviour |
| --- | --- |
| pair write failed (`MessagePairWriteError`) | the queue writes its own row |
| SQLite wrote the entry then tore (`OutboxEntryWrittenAloneError`, carried as `entryWritten`) | the queue is told the row is durable; no second write |
| conversation left the map (`ConversationGoneError`) | nothing written; a DM re-keyed by a merge is followed (`findDirectConversationByPeer`); a gone one drops the file, says `chat_media_conversation_gone`, and the caption returns to its draft |
| enqueue refused (`OutboxEnqueueError`) | placeholder withdrawn, file re-staged |
| row on disk, live queue refused (`MessageWrittenError`) | both kept; the next flush sends it |
| refusal after the member moved on | file dropped, said on the banner now on screen (`chat_media_dropped_other_conversation`) |

The pair is atomic on IndexedDB only. The account is asked before each write (`signOutGeneration`); after a sign-out the file is dropped with a log line.

The group's questions belong to the flush, asked per entry before the upload is paid:

1. the queue-idle barrier (`outbox flush`);
2. `isGroupHealthy` (a re-admission is held, bubble `repairing`);
3. the deleted-group read;
4. `isGroupActive`.

For an uploaded file the barrier runs again BEFORE those gates (`outbox media seal`), so they read the state it drained.

- A file the group will never take is retired with an `UnsentReason` (`group-deleted`, `evicted`, `evicted-late`, `removed`), written to the stored row (`StoredMessage.unsentReason`) before the entry is deleted and read back.
- The bubble shows `upload_unsent_group_deleted` or `upload_unsent_not_a_member`; a follower tab hears `outbox_entry_retired`.
- `addMessageToChat`'s orphan buffer strips `outboxEntry`, `onPairWritten` and tap-time `pending`, so a replay never sends twice.
- An uploaded file retired unsent stays on the server until its retention sweep; its `mediaId` is logged at warn.

### A picked file is read at the pick

On Android the composer's pickers are `<input type="file">`; the `File` is a view of another app's `content://` URI, sized by what the provider states, and reads back empty (without throwing) when that is 0.

- `PickedFiles.kt` hands the page a copy: each stream is read to its end into `cache/picked_inbox/` and returned as this app's FileProvider URI. A non-`content://` pick, our own authority, a grant not given to Canari, or a non-video over `ShareRules.pickCeiling` is handed over empty. A video has no ceiling. Copies are swept by the next process.
- `ownPickedFile` reads every non-video whole once and returns a `File` backed by those bytes. A throwing or empty read is `PickedFileUnreadableError` (`unreadable` or `empty`): `chat_media_unreadable` on the composer banner, a `[MEDIA] refused a picked ...` line, never staged.
- A size refusal is said by name: the native side dispatches `canari-pick-copy` (`start`, whole-percent `progress`, `end`, `refused` + `too-large`), `pickCopyState.svelte.ts` keeps it by file name, and the refusal reads `chat_media_pick_too_large`.
- The outbox fails an empty attachment for good: `OutboxAttachmentEmptyError`, `failPermanently(..., 'empty-attachment')`, thread line `outbox_attachment_empty`, an accusing log (an enqueue path skipped the proof).
- iOS picks: [mobile](../mobile.md).

### Failure classification

Made at the throw, from a type carrying status and origin, never from a message.

| Answer | Reading |
| --- | --- |
| 502 / 503 / 504 (`isUnavailableAnswer`) | "not now": a deploy, not a refusal (below) |
| any other 5xx | counted toward `MAX_CONSECUTIVE_SERVER_ERRORS` (5), held `SERVER_ERROR_HOLD_MS` (60 s), then `error` with Retry |
| 410 | `failPermanently(..., 'group-deleted')` |
| 403 from the gateway | entry kept, parked until the next sign-in |
| 403 from the edge | accused, backs off |
| upload 413 (`uploadRefusalCause` = `too-large`) | `failPermanently(..., 'too-large')`: bubble `error`, entry deleted, thread line `outbox_upload_too_large`, metric cause `too-large`, no banner, no eviction |
| upload refused by the app, over budget or the daily bound (`refused`, `over-budget`, `over-daily-limit`) | permanent |
| upload 403 from the edge (`blocked`), or three no-answer attempts with no progress (`UploadGaveUpError`) | parked; Retry and delete |
| no answer, reset, or a non-API 2xx | transport failure: `transportHeld`, resumed by the reconnect |

An upload request carries at most `MEDIA_REQUEST_BODY_BUDGET_BYTES` (8 MiB).

**A deploy's "not now".** The delivery API raises `SendUnavailableError` (still a `SendServerError`); the salon reads `isUnavailableAnswer` on the `ChannelApiError`.

| | DM / group | Salon text |
| --- | --- | --- |
| "not now" | held on the plain ladder (`BACKOFF_MS` 2, 5, 15, 30, 60 s, or `Retry-After`), neither counting toward nor resetting a run of real 5xx; in `transportHeld`; counted in `unavailableAnswers` | `pending`, held for the server (`holdForServer`): owed to the reconnect AND one ladder step, whichever first |
| ends on | the 2xx, a refusal, or the 12th "not now" in a row (`MAX_UNAVAILABLE_ANSWERS`): `error` + Retry | the row, a refusal (`error`), or the 12th: `unconfirmed` (Retry, Discard, Restore) |

- Only the send's own 2xx proves the route alive; a websocket reconnect resets nothing.
- `unavailableRunStart` never sets the DM count below a multiple of 12, so a Retry owes twelve fresh answers.
- The park writes `MAX_CONSECUTIVE_SERVER_ERRORS` into `serverErrors`, so `isServerFailureTerminal` and the one Retry read it unchanged.
- Every repeat carries the first attempt's client id (receivers drop a second `messageId`; social-service answers a salon repeat with its stored row).
- A salon frame ends the send (`forgetDeliveredSalonSend`, from `channelEventHandler.ts`): hold, ladder step and reconnect debt go.

**A 2xx a captive portal answered is no answer.** `readApiJson` / `assertAnsweredByApi` read who answered before what:

| A 2xx with... | Read as |
| --- | --- |
| no JSON content type, or an unparseable body | `NotFromApiError` (a `TransportFailureError`) |
| the API's JSON of an unexpected shape | the API's answer |
| the send's JSON without `receivedAt` | accepted, undated |

So the send throws `DeliveryUnreachableError` and the entry stays `pending` on the ladder. Where a reading destroys something (a purge, sign-out, membership retirement, owed exit) the header is not enough: `refusalOrigin` believes only Nest's error envelope or a coded refusal in the shared contract (`isContractRefusalCode`). `getGroupServerStatus` answers `absent` only from `{ found: false }`; `discoverMissingGroups` logs `[DISCOVERY] <n> group(s) kept ... nothing purged`.

### Salon send: shown at once, settled by the server

A salon text has two ids (the client UUID and the server's). The channel branch of `sendChatMessage` draws a local echo before the POST (`awaitingServerId`, memory only, `pending` then `sending`) on the same `ChatMessage.status` union as DMs.

- `salonEcho.ts` re-keys the echo to the server id in place (it keeps `renderKey`, so no remount) on whichever answer comes first: the POST reply or the `channel.message.created` frame matched on the client UUID. The frame re-keys only when its sender is this user. The row takes the server clock (`placeAt`); until then it moves no read mark.
- A 4xx (`ApiRefusalError`) or unsendable seal (`GraineSealUnavailableError`) is an answer: `error`, Retry and Delete. No status, or a 5xx, is an unknown outcome: `unconfirmed` (Delete, put back via `takeBackSalonSend`, Retry). A transport failure while offline is `pending`, sent again at the reconnect (`salonOwed.ts`). A Retry in flight refuses a second click (`retrying`).
- A follower tab learns the server row from the leader's `message_added` (`clientMessageId`), settles under it (`mergeAnnouncedMessage`) and forgets the send.
- The text survives a kill: written to the unsent ledger (`salonUnsent.ts`, localStorage per user) before the POST, removed on the answer, a discard, or proof the server holds it (`clearUnsentSalonTexts`). The next session sends again what a dead page life left, under the same id and `sentAt`; a leftover is taken only when its page life's Web Lock is gone.
- **Gate.** `deliverSalonSend` asks `salonSendGate` before sealing. `ready`: the salon was entered this session (`openSalonSendGate`). `wait` (a listing in flight, or none settled): row `pending`, nothing sealed, no banner. Refused (`not-listed`, `listing-failed`, `left`, `session-ended`): `error` + Retry and a banner (`salonGateRefusalMessage`). A listing that reached nobody (offline) refuses nothing; `retryFailedListing` runs on reconnect. a listing belongs to its session (`isCurrentSalonSession`).
- **One lane per salon** (`salonSendLane.ts`). Only the first unsent message of a salon may be on the wire.
  - One written behind it is drawn `pending`, logs `WAITS ITS TURN`, and shows `TextWait` `turn`.
  - Order is writing order: a fresh text takes its place in `queueSalonSend` before its first await; a past page life's leftovers are placed in ledger order (`reserveSalonLaneTurns`).
  - A message holds its place while the machine will send it itself (in flight, waiting for its salon, owed to the reconnect, held for the server) and leaves (`releaseSalonTurn`) when settled, deleted, refused, or handed to its author (`unconfirmed`).
  - A text typed behind a held head asks the head again at once (`askHeldTurnAgain`); a "not now" answered to a turn asked from behind is not counted toward the head's 12 (`askedFromBehind`).
  - A head that never answers holds the salon until the request deadline classifies it.
- A poll or forwarded file has no echo or ledger entry, so `runInSalonTurn` posts it once and never waits on a held message: it is refused with `SalonLaneHeldError` (the poll modal keeps its draft). A session ending during the wait rejects with `SalonTurnAbandonedError`, swallowed.
- A refused send with no row to draw gives the draft back: `handleSendChat` answers `false`, restores the reply target, and `MainChatPage` calls `restoreFailedDraft` (an empty composer gets the text; a composer typed in meanwhile gets it in front) into the draft of the conversation it was written in.

### Salon attachment

1. At the tap the echo is drawn with a placeholder envelope (`mediaId: ''`, caption, ThumbHash) and the send returns.
2. The file is kept in the outbox blob store and an entry naming it is written to the unsent ledger before the first upload (`salonAttachmentBlob.ts`); without room for the file it lives in memory.
3. After the gate, the upload writes its progress into the same upload view the DM outbox writes (`uploadProgress.svelte.ts`); one upload at a time per salon, in tap order.
4. The real envelope is swapped into the echo before the POST (`SalonEchoChange` `content`).
5. `deliverSalonAttachment` -> `deliverSalonSend` then owns hold, `unconfirmed`, Retry and Discard as for a text; before that, the module owns Retry and cancel (`setUploadOwner`).

Failures are classified at the throw:

- offline: `waiting`; online with no answer: `stalled`; a status: `refused`;
- a delivered body with no answer in time (`UploadAnswerTimeoutError`): `unanswered`, never a stall;
- anything else: a local `error`.

`signOutGeneration()` read at the tap is checked before the start, after the gate and after the upload.

### Swallowed branches are logged

The queue is best-effort at every step, so each swallowed branch logs `[OUTBOX]`: queue read failure (looks like an empty queue), the idle barrier (stale epoch), group not sendable, backoff skip, delete after send (a sent entry would be sent again), backoff not persisted, media ref not persisted. `enqueue` logs too; a loss is correlated through `[OUTBOX]` (sender) and `[QUEUE]` (recipient).

## Rules in force

- **Picked-file copies are swept by the next process (`PickedFiles.sweepOnce`, from `MainActivity.onCreate`), never under a page that may still read one**, because a video encoder reads its copy after the pick.
- **One flusher; add a trigger, never a flusher**, because every gate lives in `runFlush`; `outbox.test.ts` pins the four external sites so a fifth must be argued for.
- **Bind a retry to the condition that blocked it**, never a nearby event or timer, because a retry firing while the gate is shut is refused.
- **Order is per conversation, by construction**, because a failed message must not be overtaken.
- **A wait ends on an answer, never a clock**, because a wrong clock means more traffic or a lost message.
- **A re-admission window never fails a send** (the send is held), because the Welcome arrives seconds later.
- **An announcement goes only into the session that started it** (`captureGroupReadyAnnouncer`), because it reaches module state of the next account.
- **Queue a file at the tap; ask the group's questions at the flush**, because a composer barrier answers earlier and can go stale.
- **Check the account before each write** (`signOutGeneration`), because the active controller belongs to whoever is signed in now.
- **Read a picked file at the pick and refuse an empty one there**, because a content view reads back empty without throwing.
- **A permanent refusal ends the entry**, because retrying the same body cannot change the answer.
- **"Not now" (502/503/504) never counts as a failure of the message**, because it describes the service; other 5xx keep the 5-in-a-row park.
- **Who answered is read before what was answered; a purge is never read from a non-answer**, because a captive portal's 200 must not read as accepted.
- **A refused salon send is never silently destroyed**, because the emptied composer was the only copy.
- **A salon post with no echo refuses rather than waits behind a held message**, because it would sit unseen and a reload would lose it.
- **Every swallowed outbox branch logs**, because a lost message leaves only those traces.

## How to verify

- `outbox.test.ts`: the triggers over one table, `resumeGroup`, "a file queued at the tap", "a deploy outage is not a send failure", 413, empty attachment.
- `useMessaging.mediaEnqueue.svelte.test.ts`, `sqlitePairWrite.test.ts`, `ownPickedFile.test.ts`, `recovery.test.ts`, `groupReadyAnnouncer.test.ts`.
- `useMessaging.salon*.svelte.test.ts`, `salonSendLane.test.ts`, `salonUnsent.test.ts`, `salonEcho.test.ts`, `draftRestore.test.ts`, `apiJson.test.ts`, `unavailableAnswer.test.ts`.
- Log tags: `[OUTBOX]`, `[SEND]`, `[MEDIA]`.

## See also

[chat-outbox-leader.md](chat-outbox-leader.md), [chat-composer.md](chat-composer.md), [chat-inbound-pipeline.md](chat-inbound-pipeline.md), [chat-group-lifecycle.md](chat-group-lifecycle.md), [chat-channels-and-membership.md](chat-channels-and-membership.md), [offline-and-weak-network](../offline-and-weak-network.md), [sharing](../sharing.md), [mobile](../mobile.md).
