# The locked-out 1:1 pair and the crossed pair: what was NOT built, and why (2026-12-17)

Charter: principle 2 (the essential is never lost), principle 7 (simplicity). Entry:
`conversations-dm-pairs-unread-sync-and-banners`.

## The recommended fix for the locked-out pair has a cost the entry did not name

The entry recommends ignoring, in the server count and the client lookup, a group whose peer holds no
seat. Read against the code:

- **Server** (`utils/direct-pair.ts`): the lock counts a group the CALLER created and is seated in. A
  creation seats the creator first (`registerMember`) and the peer after (the Welcome step). Requiring the
  peer's seat too would let a second start, replayed in the window between the two, create a SECOND live
  1:1: exactly the duplicate the 2026-12-09 rule exists to stop (a phone resumed mid-creation).
- **Client** (`findActiveDirectGroupForPeer`): the list a device gets (`GET mls/users/:userId/groups`)
  carries no roster, so the client cannot know whether the peer is seated. The lookup would need a new
  field on the ONE endpoint every device reads on every connection.

So the fix is a protocol change (a seat fact on the list) plus a window that reopens the duplicate. A
repair that completes the peer's invitation into the existing room instead of abandoning it avoids the
window, but it is a MLS add flow that needs the rig, not a unit test.

## What the other items still need

- Cross-creator race, the 228 unseated-creator rows, the duplicates already in production: the entry
  itself says "measure first" (one `GROUP BY` on production, the repair conditions of the 2026-11-18
  decisions). A worker has no production access.
- One thread keyed to the lowest id (alias-aware readers): every reader by conversation id changes, and
  its reading is a rig reading on dev (two peers rebooted with opposite recencies).

Nothing here is lost: the entry keeps them, now with this finding.

## The stale banner needs a server feed that does not exist

`GET mls/users/:userId/groups` returns only live groups (`activeGroups`); a deleted group is absent, so
a boot that finds a conversation gone has no positive signal to end its banner on. The signal the entry
asks for (the deleted or excluded groups since the last session) is a new read on the server, and a
member excluded from a group probably holds no seat to be told by (to confirm when it is built). Left in the entry with that finding.
