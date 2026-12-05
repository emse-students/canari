## P2 - a comment, and its edit or delete, tapped offline is refused and its text handed back; it must be a queued row with a client id (2026-11-30)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 20, 21 and the comments of 25).
The comment box keeps its text as a draft and hands it back on a failure, so nothing typed is lost,
but the comment is not SENT later: the member must come back online and press send again. A GIF or
an image in the comment is not in the draft at all.

**What a fix has to say**: a comment is a CREATE write, so it needs a client-minted id the server stores
(the post's `post-client-id.ts` and the salon's migration 090 are the models) so that a replay is one row;
a durable row, ordered inside its thread, shown as pending, retried at `connectivity.onReconnect`. Its
edit and delete follow once the comment has a durable client id. Media in a comment ride the existing
blob store of the outbox, as a DM's media do. Built on the durable owed-write base of
[p2-set-writes-are-owed-durably-so-a-tap-offline-is-not-discarded](p2-set-writes-are-owed-durably-so-a-tap-offline-is-not-discarded.md).
