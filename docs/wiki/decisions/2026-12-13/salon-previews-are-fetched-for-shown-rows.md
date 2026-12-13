# A salon with no provable preview gets one, fetched for the rows shown (owner, 2026-12-13)

Follows the 2026-12-09 rule ([decisions](../owner-decisions-of-2026-12-09.md), item 3: never a deleted or stale text, an empty line more often). Charter principle 1 (your messages are yours, [principes](../../../principes.md)): a deleted message never lives on in a preview, and the line the reader sees is the one the salon holds now.

The owner's decisions:

1. **A salon row with no provable preview fetches one, for the rows ACTUALLY SHOWN only.** The app asks the server for that salon's newest message, decrypts it on the device, and shows the line only if it is PROVEN current by a proof as strict as today's (`lastId` -> `serverLastMessageId`). The existing rule is reused and never weakened: an in-memory message, then a stored copy with its `serverLastMessageId` proof, still win and cost no request.
2. **A lively salon shows the CURRENT text.** A reaction or an edit after the last message (the server names no `lastId`) must show the edited text, never a deleted or stale one.
3. Target `1.10.2`.

## The design (no server change)

`GET /api/channels/:id/messages?limit=1` already answers the exact TAIL of a salon: the newest visible message plus EVERY silent row (edit, reaction, notice) written after it (`ChannelService.listMessages`). It is read-only (apart from the idempotent lazy auto-unpin of an expired poll that every salon open also does): no read mark, no unread change, no "seen". Salon rows are sealed with per-session seeds (Graine), not a ratchet, so decrypting a page is stateless: it needs no group open and advances no MLS state. Nothing is written for a key, and a row whose seed is missing is skipped without asking anybody for it (`deferMissingSeed`).

The client (`utils/chat/salonTailPreview.ts`, state in `utils/chat/salonTailLedger.svelte.ts`) decrypts the whole tail, applies the edits that target the newest message in `editedAt` order (author only, by the app's own rule, `applyChannelEdits`), and shows the result. A deleted message is hard-deleted server-side, so it is never in the page.

## Exactly what is proven

The line shown is the CURRENT text of the salon's newest visible message when ALL hold:

- the request was SENT while the live stream was up;
- no stream drop and no live event on that salon (a delete, an edit, a new visible message, or a frame that could not be opened, which may be an edit) happened between the request and its answer (a per-salon revision ticket, no clock);
- EVERY row of the tail was decrypted: "I decrypted every row after the message up to the server's newest row". One unreadable row means NO line, because it could be the edit;
- the newest row of the answer is a real message, not a notice.

After it lands the line stands until a live delete or edit of that row, a new live visible message of the salon, or a stream drop (which clears every line, like the existing proof). The next fetch happens only when the stream is back; the dedupe stamp is `salonRevision.streamCycle.session`: at most ONE request per shown salon per proof cycle, a failed or empty answer is not asked again until something changes. A failure leaves the line EMPTY, never a fallback text. No timer decides anything.

## What it costs, and what it does not prove

- Only rows shown (the card's 20 rows), with no in-memory message, whose stored copy was already read and has no proven line: requests go one after the other.
- At boot a fetch can precede the first `unread-counts` proof, so a salon whose stored line is proven a moment later cost one redundant request. Accepted: the stored line then wins.
- A salon whose tail holds an unreadable row stays empty (more empty lines, never a wrong one).

Mechanism and the rule in context: [chat](../../frontend/modules/chat.md) (the last-message preview rule). Reading owed on the Mi 9T: the Discussions card of a dev alpha.
