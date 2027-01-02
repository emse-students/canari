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
   seat was created, filtered in SQL and capped at the 50 newest per group.
5. The connection's stray pass draws each line the device does not hold
   (`utils/chat/departureNotices.ts`). The row id is the notice's id, so a signed notice that did
   arrive and the drawn line are one row.
6. A drawn line is remembered per account on the device (`ACCOUNT_KEY.departuresDrawn`), so one
   removed by a history wipe or by retention does not come back at the next connection.

## What the server refuses

A `leftNotice` that another sender's message already bears in the group is refused
(`409 LEFT_NOTICE_ID_IN_USE`): drawn under it, the line would take that message's place on a device
not holding it yet. The leaver's own accepted send under the id records nothing, the signed notice
being on its way. The server knows message ids only through its send receipts, kept for the
retention window.

A signed notice arriving between the drawer's read and its write is cosmetic: both write the same
sentence under the same id, and only the instant shown may differ by the send delay.

A member who stays connected sees the line at the next connection, when the stray pass runs. No push
was added for it. A client or server predating the field ignores it.
