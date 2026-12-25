## P2 - The self re-confirm leans on the server's label (left from the review of #5283)

target: 1.12.4

_2026-12-25: the Welcome half is built: a DM Welcome adopts or creates a DM row only when the joined MLS tree is this account plus one peer, the peer read from the tree (`directTreeVerdict`, [lifecycle](../frontend/modules/chat-group-lifecycle.md))._

The discovery re-confirm of a typed-self row (`serverGroupConversation.ts`, the `known && group.kind === 'self'` branch) only runs for a group the server still labels `self`, so a foreign group relabelled by the server later is not demoted by it. Today the Welcome path, `confirmSelfRow` before every write, and the new device's join as a new person cover that. When `FURTHER_DEVICE_SELF_JOIN_OPEN` is lifted (the D1 self-join opens, [no-holder](../protocols/mls-availability-no-holder.md)), re-check that every route into a self row still ends on a tree read, not on the label.

**Done when** the self re-confirm is read again against the opened D1 self-join; then delete this entry.
