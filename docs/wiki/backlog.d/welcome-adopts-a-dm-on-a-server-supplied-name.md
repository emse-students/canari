## P2 - A Welcome's server-supplied group name can make the real DM of a person adopt a foreign group (found in the review of #5283, 2026-12-24)

target: 1.12.4

`upsertConversation` (`setupMessageHandler.ts`, the `isDirect` branch) reads the peer from the server's group `name` (`parseDirectPeerFromName`). A server-supplied name `me::alice` makes `findDirectConversationByPeer` adopt the REAL conversation with Alice and re-key it onto the joined group, and no check of the joined tree confirms that Alice's leaf is in it. A malicious or buggy server can therefore graft an unrelated group onto a person's DM. The defect predates #5283, which only made one more path reach it.

**Fix.** Adoption (and the creation of a DM row from a name) requires the peer's leaf in the joined group's MLS tree, read with the same tree readers the self rows use (`getGroupMemberIdentities`, `treeIsOnlyUser`-style canonical comparison): a DM is a tree of exactly this account and that peer. A tree that does not confirm it is a group, never a DM, and no existing row is re-keyed. Test: a Welcome with a `me::alice` name onto a tree holding no leaf of Alice leaves Alice's DM row untouched.

**Also owed - the self re-confirm leans on the server's label.** The discovery re-confirm of a typed-self row (`serverGroupConversation.ts`, the `known && group.kind === 'self'` branch) only runs for a group the server still labels `self`, so a foreign group relabelled by the server later is not demoted by it. Today the Welcome path, `confirmSelfRow` before every write, and the new device's join as a new person cover that. When `FURTHER_DEVICE_SELF_JOIN_OPEN` is lifted (the D1 self-join opens, [no-holder](../protocols/mls-availability-no-holder.md)), re-check that every route into a self row still ends on a tree read, not on the label.

**Done when** the adoption test passes and the self re-confirm is read again against the opened D1 self-join; then delete this entry.
