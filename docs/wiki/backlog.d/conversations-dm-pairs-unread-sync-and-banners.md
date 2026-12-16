## P2 - Conversations: DM pairs, mark-all-read sync, banners and list previews

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - "Tout marquer comme lu" on Discussions does not reach the member's other devices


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

### P2 - a crossed 1:1 pair: what the 1.6.11 fix left (owner's decision of 2026-11-12)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Found in the review of #3406 as a P1: the boot merge kept the newest `updatedAt` on each side, so
two peers could each delete the other's choice on the server - both groups gone. **Fixed for
1.6.11 by (c):** a device folds only into the lowest group id, and decides nothing otherwise
([history-reconciliation](../protocols/history-reconciliation.md#a-crossed-11-pair-the-lower-id-is-never-deleted-2026-11-12), tests in
`conversations.crossedPair.test.ts`). The owner chose on 2026-11-12: (c) now, then the chantier
below, **server prevention first**.

**What is left, in order:**

1. **Server prevention.** The chat-delivery `createGroup` creates a DM without checking for a live
   1:1 between the same two people. Creation always goes through the server, so it can serialise it
   and answer the existing group, and no new crossed pair appears. Open before building: how the
   pair is known at creation (today the peer is registered after it), and what an old client does
   when it is answered an existing group it does not hold. Test: two concurrent creations for one
   pair end on one group id.
2. **One thread for the pairs that already exist (b).** Both rows and both MLS groups kept,
   presented as one thread keyed to the lowest id; each frame lands on its own row, sends go to the
   survivor, nothing is moved. No client deletes the other group on the server - its end is proven
   by the server (no member device holds undelivered frames for it, nobody has posted in it since a
   post in the survivor), never by a clock. Every reader by conversation id must become alias-aware.
3. **What (c) accepts until then:** two rows for one person when both peers' recency keeps the
   higher id (until a message in the lower group); and in a mixed pair, the new client keeping the
   lower id while the old one keeps the higher still loses both - it closes when the dev and
   production floors pass 1.6.11.
4. **One rig reading on dev:** a crossed pair, both peers rebooted with opposite recencies, ends with
   the lower group alive and no `absent-conversation` refusal for either group.

### P2 - One 1:1 per person: the one locked-out pair, the unseated-creator rows and the duplicates


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner's Mi 9T, app 1.9.2, 2026-12-09: opening a conversation from a profile created two live 1:1s with the same person. The fix is in ([chat-delivery](../services/chat-delivery-conversations.md#one-live-11-per-creator-and-peer)): client single-flight per peer, a server answer `409 DIRECT_CONVERSATION_EXISTS`, and `createGroup` parked during the MLS hand-off.

Still owed, in this order:

- **The duplicates already in production** are untouched on purpose (the server rule is a lock, not a unique index, because a unique index cannot be built over them, and nothing is deleted without a decision). Measure with one `GROUP BY` over live `dm_groups` (`isGroup = false`, `kind = 'conversation'`, names grouped by unordered pair) how many pairs hold two live rows, then decide per the repair conditions of the 2026-11-18 decisions.
- **The cross-creator race** (both people start a DM with each other at the same instant) is not closed by the server rule, which is scoped to the caller's own groups; measure whether it happens before building anything for it.
- **Measured 2026-12-09** (production, read-only): 421 live 1:1 rows carry an `a::b` key; 228 have an unseated creator; 0 have no member; 0 pairs hold two or more live rows. ONE row has its creator seated and its peer NOT seated: that creator starting again answers `409` toward a room the peer is not in. Not a regression (the client lookup opened that room before #4683), but "no pair is locked out" is false by one. **Decide, then build** (recommended: ignore, in the server count and the client lookup, a group whose peer holds no seat, so a new start creates a seated room; re-admitting the peer is a write to a room the peer never accepted). **Second case to measure first:** the 228 unseated-creator rows will produce a second thread when that creator starts again; consider opening the peer-seated existing group instead (one read-only `GROUP BY`, then decide).
- **Known limit**: if the first start hangs, later taps join it until reload (single-flight, no timer); a request timeout is out of scope here.

_2026-12-10: the Mi 9T reading was TAKEN on `1.10.0-alpha.2` to `alpha.4` (profile "Message" twice, background and resume: one 1:1 reopened, no `epoch-regression`)._

### P3 - A banner of a conversation gone before the app could watch it stays until swiped away


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Today.** Opening the app clears no banner (owner, 2026-11-21), and a banner goes with its
conversation through the page's watcher (`endedConversations.ts`), which only sees a conversation
that was in the list and then ended while the app ran. Two narrow cases are outside it and keep their
banner until it is swiped away, a stale notice being the safer error (principle 2):

- a conversation already `removed`, or absent, at boot (it ended while the app was closed), and
- a first DM from a new correspondent, posted by FCM and deleted before it was ever stored.

**What would lift it.** A positive signal from the server at the catch-up (the list of deleted or
excluded groups since the last session, not the absence of a row in a list that is incomplete at
boot), consumed once per catch-up; the test is a closed-app deletion followed by a boot that takes
the banner down, and a Welcome re-admission that does not.

**Mi 9T sitting, `1.7.3-alpha.6` (2026-11-22): the owner's rule (#3951) PASSES on Android.** App backgrounded, two senders' DMs raised two
banners; a warm open and a COLD start (process killed, relaunched) kept both. Reading one conversation on another seat of the same
account took only its banner down (the other stayed). A group text raised a banner; the group deleted by its creator while the app
was in front took that banner down, the unread DM's banner staying. The two narrow cases this entry names are unchanged.

### Watch - a chat list row showed a stale preview while newer messages existed (Mi 9T, 2026-12-14)

Not open work until it recurs (owner, 2026-12-15: an isolated observation that was never reproduced is watched inside its chantier, not listed apart).

Seen once during the readings of `1.10.3-alpha.1` ([readings](../device-verification.md)): on the Mi 9T a conversation row showed an old preview ("Canal E2E établi.") while newer messages were in the conversation. An observation, not yet a defect: not reproduced and no cause known. What the next occurrence needs: the row's conversation id, whether the preview refreshed on opening the conversation or after a restart, and the app log around the newer messages' arrival (the preview update path of the list).
