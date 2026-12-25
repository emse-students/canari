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
  rows. The photo fan and the pill are in `MessageMediaRenderer`; a tap opens `ConversationMediaViewer`
  on the send's own items (not the conversation gallery).

## The photo fan (a stack with no caption)

Owner, 2026-12-10 (validated on a mockup; replaces the three flat sheets of 1.10.0). A stack WITHOUT
a caption is drawn as a uniform fan, by `stackSheets` / `stackFanPadding` (`mediaBatchGrouping.ts`)
and `MessageMediaRenderer`. A stack WITH a caption (`bleed`) draws the folder tabs of [the decision](../../decisions/2026-12-10/a-captioned-multi-media-message-is-a-folder-pile.md); since 2026-12-16 (owner report: blank grey tabs) each tab holds a `StackBackCard` too (member `depth`, same enabled/distance rules, `overflow-hidden` on the tab), so the photos peek above the front one and rise further on hover. At most two tabs are drawn (`FOLDER_TAB_MAX`). **The bubble's fill starts below the tabs (2026-12-25, owner report: the bubble showed behind them in a run of messages):** the tabs sit in a strip reserved inside the bubble's box, and the bubble's own background painted behind and beside them. `MessageBubble` now gives a captioned stack (no reply quote) the `.bubble-pile` layer (`app.css`): the fill is a `::before` starting at `--pile-reserve` (the strip's height, from `stackFolder`) and inheriting the bubble's group-shaped radii; `MessageBubble.captionedStack.svelte.test.ts` holds each group position. The fill's top corners are the photo's, always `--radius-bubble` (`before:rounded-t-bubble`); only its bottom corners follow the group shape. **A VIDEO back card (2026-12-25, owner report: an empty outline behind the fan, log `state not-drawable`):** `StackBackCard` never downloads a video; it paints the sender's ThumbHash (`media.placeholder`, via `placeholderDataUrl`, the front frame's own decode) with the video glyph, and a ref with no placeholder stays plain and logs `no placeholder` once at info. The front card of a video fan already shows that placeholder until its blob is there.

- **Angles (owner, 2026-12-13: 14 degrees was too wide for a pair):** the half-opening M follows the
  count, `stackFanMaxAngle(count)` = min(14, 4 * n - 2) with n = min(count, 4): 6 for two photos, 10
  for three, 14 from four. With n cards, card j sits at -M + j * 2M / (n - 1): n=2 gives -6, +6; n=3
  gives -10, 0, +10; n=4 gives -14, -4.667, +4.667, +14. Photo 1 is the front card at +M, photo k
  the card `depth` k behind it, in order. The pill (the count of the send) stays on the front card.
- **Thumbnails on the back cards (2026-12-13):** they were empty decoration; each card now draws its
  own photo (`StackBackCard.svelte`: member `depth`'s decrypted blob through the ordinary pool, an
  `<img>`). It asks only once the front card has its blob (so only a row near the screen pays), in the foreground lane ranked by the row's distance like the front photo (2026-12-14: the background lane is SUSPECTED of having left a visible card empty behind a busy thread; an iPhone run with nine fans of 2.5 MiB screenshots reproduced only a transient empty sheet at +1 s of a cold start), and
  only for the at most three cards drawn, never for all ten of a send. A video member or a failed
  load leaves its card plain (logged). A failure that is not a lost link is not retried while the card stays on screen, exactly like the front photo (its answer is the manual Retry, which a decorative card has none of). A healthy card logs nothing. A card that unmounts without having painted logs ONCE at info, which the in-app ring records: "left without painting, state <never-enabled|requested|loaded|failed (cause)|not-drawable>" when it unmounts first; "loaded" (the img onload never fired) separates a decode/paint defect from a starved or failed fetch. The cards keep `overflow-hidden` so the photo follows the corner.
- **Pivot:** every card turns about its bottom centre (`transform-origin: 50% 100%`), no scale-down.
  The card is 192 px wide (`w-48`) and at most 224 px tall (`max-h-56`), so a fan fits a 351 px
  phone bubble.
- **Spread:** each transform is `rotate(calc(<a>deg * var(--s, 1)))`. On desktop hover the wrapper's
  CSS sets `--s: 1.7`; on touch the wrapper sets it while a finger is DOWN (pointerdown to
  pointerup/cancel/leave, mouse excluded). A `.25s` transition animates it; under
  `prefers-reduced-motion` there is no transition and no spread. A tap still opens the viewer.
- **Hit area:** the wrapper (a grid whose side columns are the rest padding) is what is hovered or
  pressed, and the back cards take no pointer events. There is NO overhang element: an invisible
  span past the box caught taps, long-presses and reply swipes meant for the neighbouring message.
  A finger lifted anywhere (window `pointerup`/`pointercancel`) or a lost pointer capture closes a
  press spread, so it cannot stay open. Reduced motion: no spread, no log per press.
- **Layout box:** `stackFanPadding(width, height, count)` is the room the cards turned by 14 degrees
  need around the front card; `stackCardHeight` takes the declared shape, else the measured one,
  else the tallest card (224 px), so an old undeclared media is never padded too little. The wrapper
  is a grid `minmax(0, x) 192px minmax(0, x)`: in a bubble narrower than the fan the side room
  shrinks first and the card stays centred at 192 px. A test turns every card of 2, 3 and 4 and
  asserts no corner leaves the padded box at rest. The SPREAD (23.8 degrees) overflows the box
  transiently, so neither the wrapper nor the media wrapper above it has `overflow-hidden`.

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
`components/messages/MessageMediaRenderer.stack.svelte.test.ts` (back thumbnails requested and drawn, angle by count, pill, viewer on the batch, no
thumbnail download, download in the viewer, the long-press sheet and the hover menu).

## The reaction bar closes on any touch outside it (owner, 2026-12-22)

The viewer of a stack draws a quick-reaction bar over the picture. It stayed there for the whole
viewing ("la section des reactions ne se cache jamais"), and the long-press sheet's bar was never
closed by the app going to the background (the sheet and the viewer's bar live inside the Canari
window; no native overlay exists, nothing was drawn over another app). `utils/chat/reactionBar.ts` is
now the ONE owner: each surface registers while its bar is open, and a capture `pointerdown` outside
an element marked `data-reaction-bar`, `visibilitychange` to hidden, Escape, or another bar opening closes
it (a scrim activated by keyboard asks through `closeReactionBar`, so the close runs once). The
viewer's bar is CLOSED on entry (owner, 2026-12-22) and a smiley button opens it; after a reaction or
Escape, focus returns to that smiley.
