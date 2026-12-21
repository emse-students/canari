# Chat message envelope and control events

Purpose: how a chat message is shaped once decrypted (the envelope and its kinds), how system events and visible notices are identified and dated, and how a mutation (edit, delete, reaction) is authorised, ordered and applied on every device. It is not the send path ([chat-outbox-sending](chat-outbox-sending.md)) and not the order of decrypt, rows and ratchet ([chat-rows-before-ratchet](chat-rows-before-ratchet.md)).

## Where it lives

| Concern | File / symbol |
| --- | --- |
| Envelope kinds, parse and serialize, edit body helpers | `frontend/src/lib/envelope.ts` (`MessageEnvelope`, `applyEditToBody`, `editFitsBody`, `envelopeBodyText`) |
| Wire message to envelope | `frontend/src/lib/utils/chat/messageUtils.ts` (`appMsgToEnvelope`, `appMsgToChannelSystemEnvelope`) |
| Wire builders | `frontend/src/lib/proto/codec.ts` (`mkSystem`, `mkVisibleSystem`, `mkReaction`) |
| Live control events (DM and group) | `frontend/src/lib/mls-client/messagePipeline/systemMessageHandler.ts` (`handleSystemEvent`, `applyDeletion`, `applyEdit`, `mutationIsAuthorised`) |
| Reactions | `messagePipeline/reactionFrame.ts`, `utils/chat/messageReactions.ts`, `utils/chat/reactionsByConversation.ts`, `stores/reactionStore.svelte.ts` |
| Archive replay of the same events | `utils/chat/historySystemEvents.ts`, `utils/chat/history.ts` (`replayedRowBody`) |
| Bundle merge | `utils/chat/bundleVetting.ts` (`mergeVettedRow`) |
| Edit order | `utils/chat/editPrecedence.ts` (`editSupersedes`) |
| Visible notices | `utils/chat/visibleNotices.ts`, `utils/chat/channelNotice.ts`, `utils/chat/noticeText.ts` |
| A mutation whose target is not here yet | `utils/chat/pendingMutations.ts`, `utils/chat/pendingMutationStore.ts` |
| Sender side of mutations | `utils/chat/messaging.ts` (`deleteMessage`, `setMessagePinned`, reaction senders), `composables/useMessaging.svelte.ts` (`persistLocalMutation`, `applyDeleteLocally`) |
| Voice notes | `utils/chat/voiceNote.ts`, `utils/audio/scrub.ts`, `components/messages/VoiceMessagePlayer.svelte`, `frontend/src-tauri/src/mobile/push_text.rs` |

All paths are under `frontend/src/lib/` unless written in full.

## How it works today

### The envelope

Every stored `ChatMessage.content` is a serialized `MessageEnvelope`, a union discriminated by `kind`: `text` (text, optional `replyTo`), `media` (a `MediaRef`, optional caption and `replyTo`), `poll` (a channel poll definition) and `system` (a notice row). A reaction, an edit and a delete are NOT envelope kinds: they are wire messages (`ReactionMsg`, or a `system` AppMessage whose `event` is `edit_message` or `delete_message`) that mutate an existing row.

`appMsgToEnvelope` is the one decoder for displayable messages (text, reply, media, poll) and returns `null` for everything else.

### Voice notes

A recording and an imported audio file are the same bytes with the same mime type, so the SENDER declares it: `sendVoiceNote` stamps `voiceNote: true`. It travels as `MediaRef.voiceNote` in the envelope, `MediaMsg.voice_note` (field 11) on the wire and `OutboxMediaPayload.voiceNote` through the queue. `kind` stays audio: the flag says how the audio was produced, not what it is.

- Absent means unknown. Protobuf decodes a missing bool as `false`, so both decoders write the key only when true (`...(x ? { voiceNote: true } : {})`); nothing arriving over the wire is ever `false`.
- `isVoiceNote` (`voiceNote.ts`) honours the flag when present and otherwise falls back to the recorder's own file name (`vocal_<digits>.<m4a|ogg|wav|webm>`) for an audio. `aggregateSharedContent` (`sharedContent.ts`) drops a voice note from the shared-content tab and keeps every other file; an imported audio named like a recording is hidden too.
- The waveform of `VoiceMessagePlayer` is a `role="slider"` on pointer events with arrow keys, Home and End (arithmetic in `audio/scrub.ts`). It carries `data-scrub`, and `MessageBubble.pressOwnedByScrub` arms neither the long-press nor the reply swipe for a press starting on it.
- `VoiceMessagePlayer` logs one `[voice] the audio element refused its source` warning on an `error` of its `<audio>`, with the `MediaError` code, the declared type and `canPlayType`: "no" means the engine lacks the format, "maybe"/"probably" with code 3 or 4 means the bytes are not what the message declares.
- The Rust push scanner (`mobile/proto_fields.rs`) reads `voice_note` beside the media kind. Every push sentence is written once, in both languages, in `mobile/push_text.rs` (`PushText::render`, an exhaustive enum); see [mobile](../mobile.md#the-language-a-notification-speaks).

### System events are executed, never displayed

`appMsgToEnvelope` returns `null` for a `system` AppMessage, and every receiving site is written `if (envelope) { display } else if (msg.system) { handle }` (the live handler, the Welcome buffer in `setupMessageHandler`, the replay in `history.ts`). A channel's notice is the exception and has its own converter, `appMsgToChannelSystemEnvelope`, kept out of `appMsgToEnvelope` for that reason.

`handleSystemEvent` handles: `memberAdded`, `memberRemoved`, `memberLeft`, `groupRenamed`, `groupImageChanged`, `groupDeleted`, `channel_invitation`, `delete_message`, `edit_message`, `pin`/`unpin`, `nickname`, `read_watermark`/`read_receipt`, the `history_*` family with `history_bundle`, and the legacy `remove_reaction`. An unknown event is acknowledged and ignored.

### Visible notices: identity and date come from the frame

A notice the members are meant to see (member added, removed or left, rename, new photo, deleted group, history granted) is written by several paths that never meet: live delivery (`systemMessageHandler.ts`), archive replay (`historySystemEvents.ts`), a peer's `history_bundle` (which copies the row with the id that peer stored) and the acting device itself (`sendVisibleNotice`, because MLS never hands a device its own frame). Every deduplication compares ids:

- **Identity.** `mkVisibleSystem` mints `messageId` and `sentAt` at the send site. Live delivery takes the id through `SystemEventContext.messageId`, the replay through `parsed.messageId`, and `sendVisibleNotice` writes its own row under the same id once the frame is accepted. A sender-minted id is the only one that converges across devices (a payload-derived id collides on a second add of the same person; a ciphertext-derived one differs per recipient). `channel_invitation` derives its id from `channelInviteMessageId(channelId, inviteeId)`, which both sides can compute; so does the notice of a silent `groupNamed` statement that changes the name shown (`groupNameNoticeId(group, sender, name, instant)`, the instant being the frame's `sentAt`, else the server's acceptance). A notice with neither an id nor a derivable one is refused (`writeNotice`), never given a random id.
- **Date.** `receivedNoticeTime(sentAt, queuedCreatedAt)` (`visibleNotices.ts`) dates the row like a received text row: `timestamp` is the frame's `sentAt` (the server acceptance for an older frame without one), `serverTimestamp` is the server acceptance and is the order key. In the live handler ONE writer, `writeNotice`, is used by every notice branch (membership, `groupDeleted`, both invitation cards). The acting device takes `serverTimestamp` from its send's answer (`SentFrame.receivedAt`); the replay uses the archive row's time.
- **No date, no row.** With neither time the notice is refused at error level (`[NOTICE] REFUSED to draw`, `[HISTORY_REPLAY] REFUSED to draw`), because the local clock says when this device learnt of an event, not when it happened.

A row this device DERIVES from someone else's event is dated by that event, with a named authority, and refused at error level when it has none:

| Row | Authority |
| --- | --- |
| Device line, uninvited-entry line (`deviceNotices.svelte.ts`) | The server's commit-log time of the commit that admitted the device, asked through `GET /api/mls/commits/:groupId/accepted-at` (members only; never a commit older than the one that admitted the requester). The floor is recorded per device seat by the commit gate (`admittedByBaseEpoch`). |
| Eviction notice (`recordEviction`) | The Remove commit's delivery time or the announcement's; every other evidence asks `GET /api/mls/groups/:groupId/own-removal`. The id is `evicted:<groupId>:<removedAt>`. An unanswered ask leaves the line owed durably (`removalNotice.ts`, `drainOwedRemovalNotices`). |
| Call record (`callSystemMessages.ts`) | A received signal: its frame time. This device's own act: the one instant the act is stamped with, plus the send's `receivedAt`. |

The server's answer is typed at the throw (`ServerInstant`, `mls-client/serverInstant.ts`):

- `at`: the instant.
- `none`: settled, undated.
- `refused` (403): settled.
- `unserved` (404): parked.
- A transport failure or 5xx leaves the line owed.

- A row recording this device's OWN act (an outbox failure line, an invitation it sent) is dated by that act.
- A call's end record is written at the act, never held for the hangup's send. Its duration is measured on ONE clock (`callDurationMs`); a duration that would mix two devices' clocks says so with `console.error`.

### Channel notices

A salon (community channel) has no per-event handler, so its notice is decoded where the message is (`channelEventHandler` live, `decodeChannelMessageRow` for history and search) through `channelSystemEnvelope` (`channelNotice.ts`). `system.data` is one of two shapes:

- The id shape `{ "newUsers": [id] }` (written by `channelMemberAddedData`, silent, never a ring), drawn by the one rendering `visibleNoticeContent` with the actor being the ROW's sender.
- A legacy pre-rendered sentence, wrapped by `appMsgToChannelSystemEnvelope`. Rows are never rewritten, so this branch stays while an archive holds one.

- Ids naming nobody draw nothing (said once per decode).
- Rows are attributed to `'system'` with `isSystem: true`.
- The server issues one id per channel row (`id: String(row.id)`).
- The salon's own `memberAdded` frame goes through `mkVisibleSystem`, so a replay or re-fetch can deduplicate it.

A `memberAdded` notice of a ready private group may carry a "send history" button (`canOfferHistoryTo`); see [history-reconciliation](../../protocols/history-reconciliation.md).

### A mutation is authorised on receipt, by the MLS sender

`delete_message` and `edit_message` name a target by `messageId`. `mutationIsAuthorised(target, senderNorm, kind, log)` applies one only when:

1. the target's canonical `senderId` equals `senderNorm`, the identity MLS authenticated for the frame (an empty owner never matches).
2. Otherwise it refuses: the frame is consumed, not re-queued, and logs `[MLS] Refused an edit|a delete of a message owned by ... - only the author may mutate it`.

A channel needs none: the server owns channel content and checks ownership itself. The replay's twin `replayMutationIsAuthorised` compares against the shared log's `sender_id` (bound by the server to the authenticated caller), a second line rather than the same proof.

The same principle covers `memberLeft`: only the leaver may announce it, so a frame whose `data.userId` differs from the MLS sender is refused, live and in the replay. One naming this account reaches only a sibling device that is about to lose the conversation (`verifyMembership` retires the row), so it draws nothing.

### Edits: ordered, and carrying text not a body

`edit_message` carries `{ messageId, newContent, editedAt }`. Four appliers write an edit, and each must hold the same invariants:

| Applier | Ordering | Tombstone |
| --- | --- | --- |
| live `applyEdit` | `editSupersedes` | refuses an edit of a deleted row |
| replay `historySystemEvents.ts` | `editSupersedes`, plus deletes seen earlier in the page | same |
| `history.ts` post-save pass | last edit in the page | deletion wins over edit |
| bundle merge (`mergeVettedRow`) | `editSupersedes` | a tombstone replaces the body |

- **Order.** `editSupersedes(next, held)`: strictly later `editedAt` wins, a tie goes to the greater body text (both read through `envelopeBodyText`), a held row with no `editedAt` is superseded by anything. A drop logs `[MLS] Dropped an edit of ... - the row already holds a later one`. A frame from a client too old to send `editedAt` is dated on arrival.
- **A delete outranks every edit**: an edit of a deleted row is dropped (`a tombstone is final`), since the tombstone lives in `content` and an edit would put the deleted text back.
- **An edit applies a text, never a body.** `applyEditToBody` parses the stored envelope and replaces its text (or a media message's caption, an empty caption meaning none), so the reply reference and the media reference survive. `editFitsBody` refuses an empty text for anything but a media message.
- **Bundle merge.** The edited BODY from a peer's bundle is taken only from the author's signed edit or from a relayer who IS the author and vouches for the row; `editSupersedes` decides which edit wins, never who may edit. A device handed an edit by a non-author keeps the pre-edit body.
- **Replay repair.** `replayedRowBody` splits a replayed edited row: the TEXT is this device's, the BODY (where the reply reference exists) is the archive's, so a row damaged by an older edit gets its quote back on the next replay.
- **A target that is not here yet** (a deletion and its message in one catch-up drain, or a body arriving later by bundle or replay) is kept as a pending mutation in its own store, never as a row, and settled against the body's author when the body arrives (`keepPendingMutation`, `settlePendingFor`; each side writes first and looks second, so an entry is always settled by one of the two).

### Reactions: two mechanisms

| | DM / group | Community channel |
| --- | --- | --- |
| Transport | `ReactionMsg` over MLS (legacy `remove_reaction` event only in old log entries) | encrypted channel message sealed under the sender's Graine session |
| State | `useMessaging`'s `ReactionsByConversation` (`messageReactions`), keyed by conversation and message id | `stores/reactionStore.svelte.ts`, not persisted |
| Server sees | nothing | nothing but `silent`, whether the row may ring a phone |

Both merge frames with `applyReaction`: last-write-wins per `(user, emoji)` pair on the sender's `at`, a removal beating a placement at an equal `at`, a replayed frame changing nothing. Taking a reaction back is the same frame with `removed` set. At most `MAX_DISTINCT_MESSAGE_REACTIONS` (15) distinct emoji stand on a message, enforced only where the user places one. Toggling is optimistic and its own inverse. See [channel-encryption](../../protocols/channel-encryption.md).

### A control event is applied twice, on two devices

Every mutation (reaction, edit, delete, pin, nickname, read mark) travels as a control event in the durable outbox (`enqueueControlEvent`) and lands on peers through `systemMessageHandler`. MLS gives a device no echo of its own message, so the issuing device has ONE path, the optimistic update in `useMessaging`, which owns both halves: memory AND the encrypted store.

- `persistLocalMutation` is the one writer of a locally applied mutation; if the row cannot take it, the act is kept as a pending mutation.
- The outbox entry is already durable, so a failed write costs a stale local row, never a lost mutation.
- One instant per act: the optimistic write and the frame carry the same `editedAt` / `at`, taken from the caller.

### A delete is a cancellation until the frame has left

`deleteMessage` asks the outbox first (`cancelOutboxMessage`, `OutboxController.cancelPending`), which answers whether the frame is still on this device. The result is a type, `DeleteOutcome`:

- `withdrawn`: the frame never left, nothing is sent, and `applyDeleteLocally` drops the row from memory and the store (a tombstone would stand for something no peer received).
- `broadcast`: the peers have it; a `delete_message` event is queued and the sender's row becomes a tombstone that survives a reload.
- `refused`: the queue refused the event; the row is NOT shown as deleted and a retry is offered (`ControlRefusedNotice`).

Three things make a withdrawal deterministic:

1. The durable row is deleted (stops future flushes, survives reload).
2. An in-memory `cancelled` map stops a flush already walking a snapshot.
3. The `outbox_entry_cancelled` tab event carries the fact to other tabs; it is not leader-gated because the delete may be pressed in a tab that is not the leader.

A frame in `inFlight` cannot be withdrawn, so `cancelPending` returns `false` for it and the event travels (claiming a cancellation there would skip the event and the peer would keep the message). The native mirror is refreshed so the background sender does not deliver what was cancelled.

### The sender's own copy is never deferred

`addMessageToChat` is the only writer of the sender's own row (no echo). While a bulk ingest window is open it buffers arrivals and returns before `saveMessage`; `bulkWindowHolds` (`utils/chat/bulkIngestAdmission.ts`) decides which: an own message composed on THIS device, or a `soleWriter` write (the acting device's own notice), is never held; an own message decrypted from a frame (another device of the account) is held like a peer's.

## Rules in force
- **Never replace the reactions of a stored row with an older snapshot**: a thread opened mid-drain merges the stored reactions into the ones memory holds (`mergeReactions`, the later state per pair wins; `renderStoredPage` in `useMessaging.svelte.ts`), because the stored row can be behind a frame already applied.

- **`appMsgToEnvelope` must return `null` for a `system` message**, because every handler branch is `if (envelope) ... else if (msg.system)`; an envelope there makes the event render as raw JSON and never apply. Owner: `messageUtils.ts`.
- **A flag absent on the wire is unknown, never "false"**, and the `vocal_<digits>` name fallback in `isVoiceNote` stays, because older recordings carry no other evidence (`voiceNote.test.ts`, `sharedContent.test.ts`).
- **An effect in a row component must not read a prop the list passes as a getter over the message object**, unless it means to re-run on every replacement, because a reaction replaces the object and re-ran a media effect, restarting a playing voice note (`ChatMessageGroups.voiceReaction.svelte.test.ts`).
- **A visible notice carries an id minted by its sender**, because every deduplication compares ids and no derived id agrees across devices (`systemMessageHandler.noticeIdentity.test.ts`, `useChannelWorkspaces.svelte.test.ts`).
- **A notice or derived row is dated by its frame or by a named server authority, never by the local clock; with none it is not drawn and is reported at error level**, because the time this device learnt of an event misorders the conversation (`systemMessageHandler.noticeTime.test.ts`, `setupMessageHandler.noticeTime.test.ts`, `visibleNotices.test.ts`, `deviceNotices.svelte.test.ts`, `serverInstant.test.ts`, `recordEviction.onePolicy.test.ts`, `callSystemMessages.outcome.test.ts`, `removalNotice.test.ts`; server `messaging.commit-log.spec.ts`, `commit-time.integration.spec.ts`).
- **A channel notice is classified at the source (`channelSystemEnvelope`) and attributed to the row's sender, never a payload field**, because a payload field is a claim (`channelNotice.readers.test.ts`).
- **A payload field is a claim, the MLS sender is a fact**: an edit or delete applies only for the target's author, and `memberLeft` only for the leaver, because the server cannot check DM and group content (`systemMessageHandler.mutationOwnership.test.ts`).
- **Two edits are ordered by `editSupersedes` in every applier**, because convergence needs the SAME winner everywhere, not the right one; a wall clock is acceptable here since skewed clocks change which edit wins but cannot make devices disagree (`editPrecedence.test.ts`, `systemMessageHandler.editPrecedence.test.ts`).
- **An edit is applied to the stored body, and the tie-break compares bodies through `envelopeBodyText`**, because a raw text against a serialized envelope makes both devices refuse (`envelope.editBody.test.ts`, `history.replayedBody.test.ts`).
- **A mutation whose target is absent is kept, not dropped** (`pendingMutations.test.ts`, `pendingMutationStore.test.ts`), because its frame is already consumed and the archive replay will skip it.
- **A delete asks the outbox before it sends, and the outcome travels as a type**, because only the queue knows whether the frame left and the caller must not re-derive it (`messagingDelete.test.ts`).
- **A control event's local half writes memory AND the store through `persistLocalMutation`**, because memory alone reverts on the next load (`useMessaging.mutationsReachTargets.svelte.test.ts`).
- **A UI buffer in front of a persistence call must not hold a message this device is the sole writer of**, because the buffer would be its only copy (`useMessaging.bulkIngest.svelte.test.ts`, `bulkIngestAdmission`).

## How to verify

- Unit tests named above (`cd frontend && bun run test <file>`).
- Log lines: `[MLS] Refused an edit|a delete`, `[MLS] Dropped an edit`, `[NOTICE] REFUSED to draw`, `[HISTORY_REPLAY] REFUSED`, `[DEVICE_NOTICE] line settled UNDATED`, `[COMMIT_AT]`, `[CallRecord]`, `[DELETE]`, `[EDIT]`, `[PENDING]`, `[voice]`.

## See also

[chat](chat.md) (index), [chat-inbound-pipeline](chat-inbound-pipeline.md), [chat-rows-before-ratchet](chat-rows-before-ratchet.md), [chat-outbox-sending](chat-outbox-sending.md), [chat-outbox-leader](chat-outbox-leader.md), [chat-channels-and-membership](chat-channels-and-membership.md), [chat-group-lifecycle](chat-group-lifecycle.md), [reels-in-chat](reels-in-chat.md), [history-reconciliation](../../protocols/history-reconciliation.md), [legacy-compatibility](../../legacy-compatibility.md).
