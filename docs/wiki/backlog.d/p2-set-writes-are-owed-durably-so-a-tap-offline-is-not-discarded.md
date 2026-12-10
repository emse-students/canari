## P2 - a comment like, a follow, a block, a preference or a join tapped offline is discarded; it must be an owed write that survives a kill (2026-11-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 18, 19, 21 (like), 22, 25, 41,
44, 55 and the join of 36). Today each is attempted at once; on a transport failure the optimistic row
is ROLLED BACK ("could not reach the server") and the tap is thrown away. The owner's rule says these
are queued, not refused.

**One mechanism fixes them all**: they are SET writes (state per account and target: a post like or
reaction, a poll vote, a follow or follow request, a comment like, a block or mute, the notification
preferences, joining an association, marking a bell row read). Make `salonOwed.ts` (latest-wins per
`<kind>:<target>`, fired by `connectivity.onReconnect`) DURABLE and generic - an IndexedDB table
beside the outbox, per account, wiped by `accountLocalWipe` - instead of a queue per feature. The
sibling pull request of the same date builds that base for the salon's edit, reaction and
attachment, the moderation report and the agenda delete; this entry moves the SET writes of the
other screens onto it.

**What a fix has to say**: the screen keeps the optimistic state and shows it as pending; a replay the
server refuses (the poll closed meanwhile, the post is gone) says so ("your vote was not applied"),
the server's answer winning. A block that cannot reach the server is told, never silent: it is a safety
act. This reverses "no offline queue is added" of 2026-10-15 in [posts](../frontend/modules/posts.md),
superseded by decision 12 of [owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md).

### Done and what remains (2026-12-08)

The durable base exists (`owedWrites.ts`, #4334). **Shipped on it:** the post reaction (rows 18, 25 for the reel double tap) and the poll vote (row 19), kinds `post-reaction` and `post-vote` in `posts/postSetWritesOwed.ts` ([offline-and-weak-network](../frontend/offline-and-weak-network.md#post-reactions-and-poll-votes-are-owed-2026-12-08)). **Remains, one kind and one handler each:** comment like (21; the comment ADD is the sibling entry), follow, unfollow and follow request (22), block, mute and unblock (55; a block that cannot reach the server must be TOLD, a safety act), notification preferences (41), joining an association (36), bell mark-read (44).
