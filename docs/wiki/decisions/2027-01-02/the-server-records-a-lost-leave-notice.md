# A leave whose notice may be lost is recorded by the server (2027-01-02)

Decided by the owner. Charter principle 2, the essential is never lost; principle 1 holds because the
server learns nothing new, since it already ends the membership ([Nos principes](../../../principes.md)).

## The defect (RM-8)

A member who leaves with no network cannot send `memberLeft`: the frame is encrypted with MLS state
the leave drops at once. The others saw the roster change and never an "X left" line.

## The decision

The server records a durable "left by themselves" fact, and each member draws the line from it. It
works for any conversation size. **The line rests on the server's word, not on a signed message.**

## Mechanism

1. `exitGroupAndCleanup` mints the notice's message id and stores it with the owed exit
   (`PendingGroupExit.noticeId`).
2. The leave sends `memberLeft` under that id. Only if that send fails does the `DELETE` of the
   membership carry `?leftNotice=<id>`; the replay of an owed exit always carries it.
3. The delivery service writes `dm_group_departures` (migration 279) for a self-removal that ended an
   admitted seat, under the seat lock.
4. `POST mls/group-rosters` answers `departed`: the departures of each group since the caller's own
   seat was created.
5. The connection's stray pass draws each line the device does not hold
   (`utils/chat/departureNotices.ts`). The row id is the notice's id, so a signed notice that did
   arrive and the drawn line are one row.

A member who stays connected sees the line at the next connection, when the stray pass runs. No push
was added for it. A client or server predating the field ignores it.
