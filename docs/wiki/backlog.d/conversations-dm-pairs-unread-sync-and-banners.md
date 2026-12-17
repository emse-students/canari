## P2 - Conversations: DM pairs, mark-all-read sync, banners and list previews

target: 1.11.1

### P2 - "Tout marquer comme lu" on Discussions does not reach the member's other devices

#4653 clears a DM, group or self thread by raising the device-local, count-only `localReadSeed`: nothing is sent, so the member's other devices keep their old badges. Communautes already sync (`clearedMarks`, `channel.unread.cleared`).

**Decided by the owner, 2026-12-13 ([decisions](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md)): a SELF-ADDRESSED MLS FRAME** carrying `{conversation, upTo}` on the account's self thread, applied by each device as a `localReadSeed` raise; no server marker (principle 1, [read-receipt-privacy](../read-receipt-privacy.md)). The receipt ("Vu") must keep moving only where the reader saw the message. Build is MEDIUM: a frame kind, its apply path, a test per device pair. Mechanism today: [chat](../frontend/modules/chat.md#mark-all-as-read-on-the-discussions-and-communities-lists-owner-2026-12-09).

### P2 - a crossed 1:1 pair: what the 1.6.11 fix left (owner's decision of 2026-11-12)

A device folds only into the lowest group id and decides nothing otherwise ([history-reconciliation](../protocols/history-reconciliation.md#a-crossed-11-pair-the-lower-id-is-never-deleted-2026-11-12)). Left, in order:

1. **The cross-creator race**: both people start a DM with each other at the same instant. The 2026-12-09 server rule (`409 DIRECT_CONVERSATION_EXISTS`, [chat-delivery](../services/chat-delivery-conversations.md#one-live-11-per-creator-and-peer)) is scoped to the caller's own groups, so it does not close this. Test: two concurrent creations for one pair end on one group id. Measure before building.
2. **One thread for the pairs that already exist (b).** Both rows and both MLS groups kept, shown as one thread keyed to the lowest id; sends go to the survivor, nothing is moved, no client deletes the other group (its end is proven by the server, never by a clock). Every reader by conversation id becomes alias-aware.
3. **Accepted until then:** two rows for one person when both peers' recency keeps the higher id; in a mixed pair, the new client keeping the lower id while an old one keeps the higher still loses both (closes when the floors pass 1.6.11).
4. **One rig reading on dev:** a crossed pair, both peers rebooted with opposite recencies, ends with the lower group alive and no `absent-conversation` refusal.

### P2 - One 1:1 per person: the one locked-out pair, the unseated-creator rows and the duplicates

The duplicate-start fix is in ([chat-delivery](../services/chat-delivery-conversations.md#one-live-11-per-creator-and-peer)). Still owed:

- **Duplicates already in production** are untouched on purpose (the server rule is a lock, not a unique index). Measure with one `GROUP BY` over live `dm_groups` (`isGroup = false`, `kind = 'conversation'`, grouped by unordered pair) how many pairs hold two live rows (0 on 2026-12-09), then decide per the repair conditions of the 2026-11-18 decisions.
- **One locked-out pair** (measured 2026-12-09): a row whose creator is seated and peer is NOT; that creator starting again answers `409` toward a room the peer is not in. Recommended: ignore, in the server count and the client lookup, a group whose peer holds no seat, so a new start creates a seated room.
- **228 unseated-creator rows** will produce a second thread when that creator starts again; measure first, then consider opening the peer-seated existing group instead.
- **Known limit**: if the first start hangs, later taps join it until reload (single-flight, no timer); out of scope.

### P3 - A banner of a conversation gone before the app could watch it stays until swiped away

A banner goes with its conversation through the page's watcher (`endedConversations.ts`), which only sees a conversation that was in the list and then ended while the app ran. Two cases keep their banner until swiped (a stale notice is the safer error, principle 2): a conversation already `removed` or absent at boot, and a first DM from a new correspondent deleted before it was ever stored.

**What would lift it:** a positive server signal at the catch-up (the deleted or excluded groups since the last session, not the absence of a row in a list incomplete at boot), consumed once per catch-up. Test: a closed-app deletion followed by a boot that takes the banner down, and a Welcome re-admission that does not.
