## P2 - The self re-confirm leans on the server's label (left from the review of #5283)

target: 1.12.4

_2026-12-25: the Welcome half is built: a DM Welcome adopts or creates a DM row only when the joined MLS tree is this account plus one peer, the peer read from the tree (`directTreeVerdict`, [lifecycle](../frontend/modules/chat-group-lifecycle.md))._

The discovery re-confirm of a typed-self row (`serverGroupConversation.ts`, the `known && group.kind === 'self'` branch) only runs for a group the server still labels `self`, so a foreign group relabelled by the server later is not demoted by it. Today the Welcome path, `confirmSelfRow` before every write, and the new device's join as a new person cover that. When `FURTHER_DEVICE_SELF_JOIN_OPEN` is lifted (the D1 self-join opens, [no-holder](../protocols/mls-availability-no-holder.md)), re-check that every route into a self row still ends on a tree read, not on the label.

### Audit and design (2026-12-26) - nothing to build before D1 opens

Every route into a typed-self row today, read against the code: (1) a held group relabelled `self` by the server: `selfTreeState` must be `mine` (tree) before the row is re-typed; (2) a row already typed self: re-read, `foreign` re-types it as a group (`ensureConversationForServerGroup`); (3) every write: `confirmSelfRow` (a group not held is refused); (4) a Welcome: the joined tree. **The one route that still leans on the label** is a group NOT yet held: the pending "Mes notes" row is drawn from the server's `self` label plus the server's roster (`readGroupUserRoster`), and the `recovery.ts` join is then made on that row. Writes stay safe (route 3), but once D1 opens, a forged `self` label on a foreign group would make this device external-join it before any tree exists to read.

**Design (recommended, no protocol change, no wire change).** At the D1 self-join, read the tree of the GroupInfo the device is about to join (the `ratchet_tree` extension, signed by the member that issued it, the same bytes the join consumes) and refuse the join unless every leaf is this account's: the tree check moves BEFORE the commit instead of after it. A refusal logs, re-types the pending row as a group (`retypedAsGroup`) and does not retry on the label. Test: a GroupInfo whose tree holds another user is not joined, the row is re-typed; mutation: without the pre-join read the join is attempted. This also answers the first half of this entry for free, since the label then decides nothing. It cannot be built or tested end to end while the door is shut (`FURTHER_DEVICE_SELF_JOIN_OPEN = false`, [no-holder](../protocols/mls-availability-no-holder.md)); it ships in the pull request that lifts the gate, which must carry it.

**Done when** the self re-confirm is read again against the opened D1 self-join; then delete this entry.
