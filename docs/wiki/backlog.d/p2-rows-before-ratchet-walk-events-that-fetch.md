## P2 - rows before ratchet: the archive walk's events that fetch are applied outside the page's mark (review of #4505, 2026-12-06)

target: 1.9.0

Left by #4505 ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-walk-decrypting-in-place-2026-12-06)).
A walk decrypting IN PLACE (Tauri, the web fallback) marks each page owed and applies, under that
mark, the replayed events that are purely local (`REPLAY_EVENTS_UNDER_THE_MARK` in
`utils/chat/history.ts`). The events whose replay awaits the network are applied AFTER the mark
settled, so a mark never spans a request: the notices (`groupRenamed`, `groupNamed`, `memberAdded`,
`memberRemoved`, `memberLeft`, `groupImageChanged`, `historyGranted`, `groupDeleted` resolve display
names), `nickname` (reads the roster), `history_bundle` (reads the group's exclusions, may check an
author proof), and `channel_invitation`. A checkpoint between the page's settle and the end of that
event's dispatch exports the frame's advance while its row is not in the walk's buffers yet; a kill
there loses that notice or bundle row on this device, and the reconcile re-asks it. The live handler
pays the same cost for the same events (`SYSTEM_EVENTS_OWING_THEIR_ROW`).

**What closing it needs.** Take the network out of the dispatch: draw a notice with its ids and name
them after the row is stored (the hex-id pass already names a stored row,
`retroactivelyResolveHexIds`), and split a bundle into its decode (under the mark, into the buffers)
and its vetting. Then the events move onto the list. **The test:** a notice whose name lookup hangs is
in the store at a checkpoint taken during the hang (`history.inPlaceRowsBeforeRatchet.test.ts`, today
it lands only at the walk's end). **Size: 1 day**, Opus review.
