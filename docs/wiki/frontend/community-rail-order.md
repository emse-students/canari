# The community rail's order belongs to the account (2026-12-07)

The owner asked (2026-12-07) whether the order of the community rail could follow the account
instead of living on one device. **It already lived on the server** (`channel_members.sortOrder`,
migration 024, written by `PATCH /api/channels/workspaces/reorder`, read by
`GET /api/channels/workspaces/user/me`): there is no local-only order store to migrate, and the rail
snapshot ([workspaceSnapshot](modules/chat.md)) is only a copy of the last answer. What
made it feel local were four defects, fixed together.

Charter ([principes](../../principes.md)) principle 1: the server already knows the membership, so a
position on that row reveals nothing new.

## The defects, and the rule that replaced each

| Defect | Rule now |
| --- | --- |
| A device only ever drew the server order the FIRST time: `upsertWorkspaceFromDto` keeps an entry's position and the Sidebar kept its own copy while membership was unchanged, so a reorder made on another device never showed until a restart or a join | Every listing (app open, foreground, reconnect) adopts the server order (`adoptServerOrder`, [communityOrder.ts](../../../frontend/src/lib/utils/chat/communityOrder.ts)); the Sidebar follows the prop except during a drag |
| A listing asked before a local reorder answered with the old order and would undo it | `railOrderEpoch` plus a reorders-in-flight count: the answer's order is adopted only if no reorder happened on this device since the question went out AND none is still being written (the server holds the old order until the PATCH commits); the epoch is bumped again when the PATCH settles, success or failure. The server write locks the member's rows in id order first, so two devices reordering at once serialise |
| A reorder wrote only the ids it was given: omitted rows kept old values that collided with the new indexes | ONE whole-order write in one transaction (`rankMemberCommunities`): unknown ids ignored, repeats counted once, omitted communities after the named ones, every row rewritten 0..n-1 (dense only right after a reorder: a join takes max + 1 and ties break by id), so the same request twice is the same state |
| A joined community took `sortOrder` 0, tying with the first (a join landed at the top for a member who had reordered) and ties had no tie-break | A join takes max + 1 for that member (`nextMemberSortOrder`, at both places a membership row is created), and the listing sorts by position then id (`compareRailOrder`) |

A community the stored order does not name sits at the END; a stale id is ignored. Nothing is
migrated: existing rows are already the account's order.

## Live update

Not live. Another device sees the new order at its next listing (open, foreground, reconnect). No
per-member event channel exists for a personal setting, and a timer would be the wrong tool; the
listing already runs on each of those moments.

## Tests

`channel-order.spec.ts` (`rankMemberCommunities`: idempotent, ignores unknown ids, omitted at the
end), `channel.service.spec.ts` (listing order and tie-break, whole-order write, malformed body
refused), `communityOrder.test.ts`, and `useChannelWorkspaces.svelte.test.ts` (a later listing
reorders the rail; a reorder made while a listing was in flight is kept).
