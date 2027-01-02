## P2 - Private conversations: duplicate one-to-one pairs (none today, so not built) and one stuck pair

target: 1.12.7

### P2 - a crossed 1:1 pair: what the 1.6.11 fix left (owner's decision of 2026-11-12)

A device folds only into the lowest group id and decides nothing otherwise ([history-reconciliation](../protocols/history-reconciliation.md#a-crossed-11-pair-the-lower-id-is-never-deleted-2026-11-12)). Left, in order:

1. **The cross-creator race**: both people start a DM with each other at the same instant. The 2026-12-09 server rule (`409 DIRECT_CONVERSATION_EXISTS`, [chat-delivery](../services/chat-delivery-conversations.md#one-live-11-per-creator-and-peer)) is scoped to the caller's own groups, so it does not close this; the window is the time between the creator's row and the peer's seat, which no server answer can hand back. **Measured 2026-12-20: 0 crossed pairs (below), so not built**. Test when built: two concurrent creations for one pair end on one group id.
2. **One thread for the pairs that already exist (b).** DESIGNED 2026-12-20, NOT BUILT: [the design](../protocols/history-reconciliation.md#the-design-of-the-one-thread-2026-12-20-not-built) (a message carries its source group id; one pure alias map, lowest id wins; the 43 reader files migrated in six groups, each a slice with tests; a source-reading guard). The first slice is the pure map plus the presentation group.

### The production measure is TAKEN, and the decision it carries (2026-12-20)

Taken read-only by the lead on 2026-12-20, over live `dm_groups` (`isGroup = false`, `kind = 'conversation'`, `deletedAt IS NULL`): 457 live 1:1 groups (456 with two members, 1 with another member count), 456 distinct pairs, **0 pairs holding two or more live rows** (also 0 on 2026-12-09).

**Decision, a reversible default taken by the lead (2026-12-20):** the cross-creator race and the one-thread build stay DESIGNED and UNBUILT while the count stays 0, so the entry leaves 1.12.1 (target moved). **Re-measure at each stable** (one `GROUP BY` over live `dm_groups`, `isGroup = false`, `kind = 'conversation'`, by unordered pair: pairs holding two live rows; 0 on 2026-12-09 and 2026-12-20); a count above 0 retargets the first slice (the pure map plus the presentation group) to the next version. The single group with another member count is the locked-out pair below.

### What no code closes

- **One rig reading on dev**, after the first thread slice: a crossed pair, both peers rebooted with opposite recencies, ends with the lower group alive, one thread on each side and no `absent-conversation` refusal (the design page lists the full reading).
- The server feed of the groups ended since the last session shipped: [banners](../services/notification-banners-read-elsewhere.md#a-conversation-that-ended-while-the-app-was-closed-the-endings-feed).

### P2 - One 1:1 per person: the one locked-out pair, the unseated-creator rows and the duplicates

**Checked against the code 2026-12-17, nothing built** ([decision](../decisions/2026-12-17/one-1to1-per-person-locked-out-pair-needs-a-measure.md)): the recommended fix below reopens the duplicate window the 2026-12-09 rule closes (the creator is seated before the peer) and the client list carries no roster to tell a peer-unseated group; build it only with a repair that completes the peer's invitation, read on the rig.

The duplicate-start fix is in ([chat-delivery](../services/chat-delivery-conversations.md#one-live-11-per-creator-and-peer)). Still owed:

- **One locked-out pair** (measured 2026-12-09; the lone 1:1 with another member count in the 2026-12-20 measure above is this case): a row whose creator is seated and peer is NOT; that creator starting again answers `409` toward a room the peer is not in. Recommended: ignore, in the server count and the client lookup, a group whose peer holds no seat, so a new start creates a seated room.
- **228 unseated-creator rows** will produce a second thread when that creator starts again; measure first, then consider opening the peer-seated existing group instead.

### P3 - a chat deep link naming nothing lands on the Discussions list without a word (read 2027-01-02)

A salon tap is `fr.emse.canari://chat/channel_<channels.id>` (`CanariFirebaseMessagingService.kt`). A bare `chat/<channelId>` lands on Discussions silently. **Check:** whether the router should log an accusing line for an unknown target (noise rule: expected and necessary, or the visible end of something upstream).
