## P2 - a comment's edit or delete tapped offline is refused; it must be an owed write on the comment's client id (2026-12-08)

target: 1.10.3

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) row 21). The CREATE half is built:
a comment of text tapped offline, or that got no answer, is queued under its client id by the publish
queue and a picture comment always was ([posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)).
What remains is the comment's EDIT and DELETE, which still act on the server at once: offline they are
told ("unable to edit/delete the comment") and the tap is discarded.

**What a fix has to say**: both are SET-like writes on a comment that now has a durable client id, so
they ride the durable base of [owedWrites](../../../frontend/src/lib/utils/chat/owedWrites.ts) (one
kind each, `comment-edit` latest-wins per comment, `comment-delete` idempotent, handlers in
`owedWriteHandlers.ts`, as the report is), not a new queue. The row shows the edit as pending; a replay
the server refuses (the comment is gone, moderation removed it) says so and the server's answer wins.
A queued comment that has not landed is not editable (its controls are withheld); deleting it is the
queue's own Delete.

_2026-12-13: not built in the P2 batch G; it needs a new comment-edit and comment-delete kind in `owedWrites` plus the row pending state, a slice of its own. Still 1.10.2._
