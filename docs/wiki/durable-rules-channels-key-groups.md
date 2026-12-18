# Community channels: key-distribution groups, departures, audiences

A community salon is encrypted with a scheme called Graine: each sender mints a session seed and seals it
to the community's key-distribution group (an MLS group that carries seeds, never conversation
messages). That group is not a conversation, so code that treats every group as a conversation destroys
or mis-handles it. Read this page before touching the key group's load or drain, a member's departure, who
an event is addressed to, or the Graine reader checks. The creation, listing and governance rules are on
the sibling page of this area.

## Where the code is

- Client key-group state: `frontend/src/lib/services/BaseMlsService.ts` (`distributionEpochFor`,
  `catchUpDistributionGroup`, `whenGroupDrained`, `MailboxListingIncompleteError`),
  `frontend/src/lib/utils/graine/salonReadGate.ts` (`salonKeysNow`, `openSalonFrameAfterItsKeys`).
- Client exit path: `frontend/src/lib/composables/useConversations.svelte.ts` (`exitGroupAndCleanup`,
  `deleteGroupAndBroadcast`, `leaveGroupAndBroadcast`), `frontend/src/lib/utils/chat/pendingGroupExits.ts`.
- Server: `apps/social-service/src/channels/channel.service.ts` (`channelAudience`,
  `getGraineHistoryFloors`, `advanceChannelReadMark`, `CHANNEL_MESSAGE_KEY_REUSED`),
  `apps/chat-delivery-service/src/controllers/members.controller.ts` (`getUserGroups`).
- MLS removal: `remove_members_for_users` in `frontend/mls-core/src/members.rs`.
- Protocol: [channel-encryption](protocols/channel-encryption.md) (sections 4.5, 9, 10, 11, 21).

## Rules

### The key group is not a conversation

- **A list is authoritative only for the population it was written to enumerate; absence from it is a
  reason to ASK, never to destroy.** Because `getUserGroups` excludes key-distribution groups on purpose
  (it tests both scope columns, `distributionWorkspaceId` and `distributionChannelId`), two reconcilers
  that read it as "every group this device may hold" destroyed the community's key group on every
  connection.
- **The sweep that would have destroyed a thing is where it learns what the thing is.** Read the one row,
  register the discriminator, and later sweeps answer locally; that removes the race, an ordering between
  two async paths does not.
- **What a frame is must be known before the first frame is read.** Because a key group not yet registered
  when its backlog drained took the conversation path and was refused as `absent-conversation`, a reason
  only a conversation's appearance discharges. The classification is device state, stored with what it
  describes, restored before the drain, allowlisted by the local MLS state; the event that makes a refused
  frame readable must collect it.
- **A salon row is called "missing seed" only after its key group's drain, and only that row waits.**
  Because the seed may be in the queue still draining. While it drains (`salonKeysNow`), a row whose seed
  is held is drawn at once and a row whose seed is missing is deferred, unwarned and unasked, then decoded
  after `whenGroupDrained`. Holding the whole page is refused (offline it shows less). Every state in which
  the wait cannot end is decided from state or by its event and said in the log; a pull that ends without
  emptying the mailbox settles the wait with `MailboxListingIncompleteError` (`pull-incomplete`). A live
  socket frame obeys the same rule through `openSalonFrameAfterItsKeys`. Enforced by:
  `frontend/src/lib/utils/graine/salonReadGate.test.ts`,
  `frontend/src/lib/services/BaseMlsService.groupDrained.test.ts`.
- **Held is not current: a gap closes at the server's epoch, not at the next commit.** Because a held key
  group never compared with the server's `activeEpoch` sealed seeds and requests at an epoch every member
  had left. Compare after the drain settles, catch up one commit at a time, refuse to seal while behind
  (`distributionEpochFor` answers null while the gap is armed), and re-ask what went out at a stale epoch.
- **Held is not usable: a tree on disk is not a seat in it.** Because OpenMLS removes every leaf carrying
  the joiner's signature key inside an external commit, so a device that joined twice evicted its own leaf.
  Ask `isGroupActive` wherever "held" decides something, ask it before "reached the target", and treat an
  evicted key group whose roster still names the device as a re-join owed, unless a Welcome is.
- **Not acknowledging a frame is right only while redelivery can still help.** Because a frame already
  classified unreadable for good (a past epoch, a spent generation, this device's own frame) comes back for
  ever under a blanket refusal. Classify at the throw and acknowledge the permanent ones; a lost seed is
  recovered by asking a peer, never by redelivery.
- **A classifier is installed only where the error is still travelling.** Because `exitGroupAndCleanup`
  classifies what its `serverAction` throws, but `deleteGroupAndBroadcast` and `leaveGroupAndBroadcast` caught
  the failure first, so nothing threw and the owed exit (written before the call, cleared only by an
  ANSWER, replayed on reconnect via `pendingGroupExits.ts`) was cleared on the happy path. Enumerate the
  frames between the throw and the reader; hold the failure, finish the unconditional local work, rethrow
  last. Enforced by: `frontend/src/lib/utils/chat/groupActions.exitPropagation.test.ts`.

### History visibility and agreed numbers

- **A rule read at two moments is gated at both.** Because `historyVisibility` was enforced on the join-time
  bundle while the seed-repair path handed the same past back. Enumerate every place the guarded thing
  LEAVES, and give the rule ONE module both callers read.
- **An invariant that holds "eventually" does not hold at the instant a guard reads it.** Because rotation
  is decided by the sender from the epoch it has processed, and a join is an external commit it learns of
  late; a boundary drawn across a window someone else closes must be drawn inside the window's units
  (`firstIndex`). When a rationale says "by construction", name the actor that constructs and ask when.
- **When two devices must agree on a number, the server computes it.** Because the history floor compares a
  member's arrival with each message's date, both server columns of one clock (`getGraineHistoryFloors`);
  a client comparison against a peer's device-stamped time is sharp only to that peer's skew.
- **Two windows meant to be one are derived from each other, never re-timed.** Because a second copy of the
  number cannot know the exceptions; the device asks which sessions still have messages and forgets the rest.
- **A derived answer must not conflate "gone", "not there yet" and "no answer".** The age check separates the
  first pair and failing closed separates the last. Both are tests.

### When somebody leaves

- **A premise stated in a doc-comment is not a mechanism.** Because rotation fired on an epoch that "every
  membership change advances" and nothing advanced it. Find the code that makes a security sentence true,
  or write it.
- **Revocation has two non-symmetric halves: do the server half FIRST and let it abort the removal.**
  Because routing is revoked server-side immediately with nobody online, while the cryptographic half is a
  commit only a remaining member can produce, so it is lazy; the lazy half self-heals on the next load, a
  routing row left behind never does.
- **"Lazy" must name its trigger, and the actor is the first one.** The actor runs the same diff right after
  the server accepts it, serialised per scope with every other pass.
- **A diff converges where an event races.** A departure notice reaches only who is online and only one may
  act; a diff between two authoritative lists gives the same answer whoever runs it. Prefer it to an elected
  committer or a durable "somebody left" marker.
- **The tree is the authority on who can read; a routing table answers who gets sent to.** Because they
  disagree (a fresh-started device empties its rows while its leaf stands) and a removal decision reading
  the routing table locks out members it should keep.
- **An identifier that is a prefix of another needs the separator in the comparison.** Because a bare user id
  compared with a `userId:deviceId` credential matched nothing and left a removal path inert. Compare
  against the shape the value has: `remove_members_for_users` now compares canonical user ids.

### Two messaging systems, one product

- **A channel and a DM must fail the same way.** Because a presentation difference teaches the user
  something false; the MLS DM shows no "unreadable, key on the way" placeholder (it logs, reconciles and
  never shows), and one added to either is added to both. Read what the other system does before writing a
  presentation rule for one.
- **A capability refused to one kind of conversation is owed a replacement or a decision.** Because a test
  asserting the absence pins the gap green. A refusal names where the capability lives instead, or says it
  was decided away (see [channels read marks](services/social-service-channels.md#read-marks-and-unread-counts)).
- **A receipt moves only where the reader saw the message: a focused, visible salon, or a banner that shows
  its text.** Because a salon's read mark is the "read by" every member sees; clearing a badge, selecting a
  community, loading history, reconnecting or "mark as read" on a blind banner moves nothing public (the
  private count has `clearedMarks`). There is one server writer, `advanceChannelReadMark`, and two doors
  (the focused receipt effect, the shade action); add any new path to that census first, see
  [read-receipt-privacy](read-receipt-privacy.md).

### Who an event is addressed to

- **An audience is derived from access, or it is not an access control.** Because a fan-out to
  `getWorkspaceMemberIds` answers a question about the container while `canAccessChannel` ran only on the
  actor, so a private salon's ciphertext, typing and pins went to members REST refuses. Ask of every fan-out
  which question its recipient list answers; events go to `channelAudience`.
- **The path that looks like plumbing gets read too.** Because push filtered correctly (written per
  recipient) while the WebSocket fan-out three lines away did not; one path being right is evidence about
  its author, not about the other.
- **Extract a rule with three implementations PURE, the expensive lookup passed in.** Because channel
  readability was hand-rolled in the guard, the roster listing and the push loop, and absent from the audience.
- **Deriving an audience from access makes order load-bearing.** Grant BEFORE announcing, or the invitation
  misses the invitee; revoke before announcing and add the subject back BY NAME, since losing access is the
  one event its subject must receive. Enforced by: `apps/social-service/src/channels/channel-audience.spec.ts`,
  `channel-access-announcement.spec.ts`.
- **Say whether a feature is server-enforced or end-to-end, and claim only the one it has.** Because a
  private salon's seed rides the community's key group, so every member holds the key; scoping the fan-out
  stops the server handing over the ciphertext and nothing more. Write which in the protocol page.

### Reader checks

- **A reader's refusal of a tampered row is proven only by a row the server altered, and every such refusal
  ACCUSES, never asks.** Because unit tests on rows the test built prove the check exists, not that a real
  client refuses a real writer's row. The harness row `GRAINE-AUTH` writes through the product, edits the
  stored row (`authorId`, `messageIndex`), reloads the peer and requires the log line (`author mismatch`,
  `bad signature`) at ERROR with the marker not rendered, undoing every edit in `finally`. A refusal never
  asks a peer for a seed (the seed is right); the version belongs to the session (a v2 session's unsigned
  row is refused, not read as v1); a replay is refused at the door (migration
  `065_channel_message_signature.sql` unique index, `409 CHANNEL_MESSAGE_KEY_REUSED`). A door that closes
  moves the arm, never deletes it: once the server refuses unsigned rows, the arm that POSTed one reads the
  400 and the row the reader must refuse is written in the database.

## See also

- [channel-encryption](protocols/channel-encryption.md) (sections 4.5, 9, 10, 11, 21)
- [chat](frontend/modules/chat.md), [chat-group-lifecycle](frontend/modules/chat-group-lifecycle.md)
- [social-service](services/social-service.md), [read-receipt-privacy](read-receipt-privacy.md)
- [cross-client-testing-archive-1-4-0](cross-client-testing-archive-1-4-0.md)
