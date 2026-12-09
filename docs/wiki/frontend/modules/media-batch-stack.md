# Media batch stack - the photos of one send, drawn as one item

Owner, 2026-12-09 ([one stack](../../decisions/2026-12-09/media-of-one-send-show-as-one-stack.md), [no thumbnail download button](../../decisions/2026-12-09/thumbnail-download-button-removed.md)).
Principle 2 of the [charter](../../../principes.md): nothing is lost, the grouping is display only.

## How a multi-media send travels (the finding)

A media message is ONE MLS application message holding ONE file (`MediaMsg`, one `mediaId`, one key).
Several files picked together are SEVERAL messages, enqueued by `handleSendChat` one millisecond
apart (`sentAt = tappedAt + index`), the caption and the reply on the first only. Nothing in the
payload said "same send", and the encryption, the keys and the MLS layer are untouched by this
feature.

## What was added

- `MediaMsg.batch_id` (19, a random id per send) and `batch_count` (20, at least 2), both optional
  (`libs/proto/canari.proto`). `assignMediaBatch` (`mediaBatch.ts`) gives every photo and video of a
  send the same pair, at the tap; audio and documents stay out, and a lone photo gets nothing.
- The pair rides the outbox payload (`OutboxMediaPayload`), the placeholder envelope (so the stack
  forms at the tap, not at delivery), `buildMediaMessage` (outbox and salon paths), the stored
  envelope and the received decode (`mediaBatchFromProto`). A half-declared pair (no id, count under
  2) reads as a media sent alone.
- A reader groups by the SHARED ID, never by a clock: `collapseMediaBatches`
  (`utils/chat/mediaBatchGrouping.ts`) merges consecutive rows with the same sender and the same id.
  A date or hour separator, another member's message or a row that cannot be stacked ends the run.
- `ChatMessageGroups` draws the lead (the first message) with the stack; the other members are not
  rows. The sheets and the pill are in `MessageMediaRenderer`; a tap opens `ConversationMediaViewer`
  on the send's own items (not the conversation gallery).

## Edge cases and what was chosen

- **One media:** an ordinary media, no stack. A run of one is no stack.
- **Mixed photo and video:** stacked together. Audio, a document and a CanaReel never stack.
- **Pending or sending member:** stacked; the pill pulses while a member is queued, sending or has no
  blob yet, and the viewer leaves out members with no blob. Progress, cancel and retry keep their
  place on the front sheet for the lead.
- **Failed (`error`, `unconfirmed`) member:** keeps its OWN bubble, so its retry and discard stay
  reachable as today; it ends the run, so the others stack around it.
- **Deleted member:** a tombstone belongs to one message, so it keeps its own row and ends the run.
- **Reactions, replies, forward, edit, pin (owner, 2026-12-09):** a send behaves like ONE message.
  A long-press on the stack acts on the whole batch, addressed to the lead (the first message of
  the send). The full-screen viewer reacts to the lead too, whichever photo is on screen
  (`onReactSend`, bound to the lead by the bubble). The stack SHOWS the aggregate of every member's
  reactions (`stackReactions`, the same convergent merge), so a reaction an old client put on any
  member stays visible. The caption and the reply quote are the lead's. Read receipts ("seen by")
  of any member are drawn once, under the stack.
- **Delete:** deleting the stack (its author, or a moderator) deletes EVERY member, so no N-1
  photos stay re-stacked under a new lead. There is no batch deletion in the server or MLS, so it
  is one deletion per member through the existing path, in one loop in thread order that AWAITS each
  member and logs per member (`deleteStackMembers`); a member whose deletion throws or rejects does
  not stop the others. It is withheld while a member still awaits its server id. Cancelling one
  in-flight upload never takes this route: it deletes that message alone (`onDeleteOne`).
  **Tombstones:** the deleted stack leaves N "deleted" rows, one per member. A tombstone replaces the
  message body, so the batch id is gone, and keeping it through every tombstone path and the stored
  row is not a small change; folding them by a time gap is a clock heuristic and is refused (owner
  rule: identity from durable state, never a clock). N rows is accepted.
- **Stability:** the grouping never depends on the visible slice: the render window is widened to
  whole runs (`sliceAlignedToBatchRuns`), and the row key is the batch id, so a member arriving
  late changes neither the key nor the reactions. The pill shows
  `max(members seen, batch_count)` (`stackCount`).
- **Download:** the round button on every thumbnail is gone. Per-photo download lives in the
  viewer's bar (the photo on screen); the long-press sheet and the hover menu download the lead's
  photo or video, once decrypted; never a reel.

## Old clients

An older client skips fields 19 and 20 as unknown and shows the same photos as separate messages, as
before: nothing breaks and nothing is retired ([legacy-compatibility](../../legacy-compatibility.md#media-batch-fields-19-and-20-2026-12-09)).

## Tests

`mediaBatch.test.ts`, `proto/codec.mediaBatch.test.ts` (round trip and an old reader),
`utils/chat/mediaBatchGrouping.test.ts`, `utils/chat/buildMediaMessage.batch.test.ts`,
`components/chat/ChatMessageGroups.mediaStack.svelte.test.ts`,
`components/messages/MessageMediaRenderer.stack.svelte.test.ts` (pill, viewer on the batch, no
thumbnail download, download in the viewer, the long-press sheet and the hover menu).
