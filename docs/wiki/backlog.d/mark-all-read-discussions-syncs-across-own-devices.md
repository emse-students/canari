## P2 - "Tout marquer comme lu" on Discussions does not reach the member's other devices

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

The action shipped in #4653 clears a DM, group or self thread by raising the device-local, count-only
`localReadSeed`: nothing is sent, so the member's phone and PC keep their old badges until each reads
there. Communautes already sync (the private `clearedMarks` and the `channel.unread.cleared` event to
the member's own devices). The owner wants Discussions to sync too, with NO receipt to anyone
(principle 1; [read-receipt-privacy](../read-receipt-privacy.md)).

Design options, none chosen:
- a private per-account read marker per conversation, stored and relayed by the server to that
  account's own devices only, never to peers, merged as `max` like `clearedMarks`;
- a self-addressed MLS frame on the account's self thread carrying `{conversation, upTo}`, applied by
  each device as a `localReadSeed` raise (no server change, but only reaches devices that hold the
  thread and costs a frame per clear).

Whichever it is must keep the rule that the receipt ("Vu") moves only where the reader saw the message.
Mechanism today: [chat](../frontend/modules/chat.md#mark-all-as-read-on-the-discussions-and-communities-lists-owner-2026-12-09).

**Decided by the owner, 2026-12-13 ([decisions](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md)):
the SELF-ADDRESSED MLS FRAME, not a server marker** (principle 1, your messages are yours: the server
never learns what a member has read). Each device applies the frame as a `localReadSeed` raise; the
server-marker option above is refused. The entry stays open: the build is MEDIUM (a frame kind on the
self thread, its apply path, a test per device pair).
