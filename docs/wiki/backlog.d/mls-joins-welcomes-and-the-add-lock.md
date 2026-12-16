## P2 - MLS joins, Welcomes and the add lock

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A foreground Add stores its Welcome in the same transaction as its commit


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

#### The window this closes

The commit gate refuses an Add of a device whose seat already holds the answer (`admit_redundant`,
[no-holder availability](../protocols/mls-availability-no-holder.md#2-who-answers-a-further-devices-ask)).
It lets through an admitted `pending` seat with NO Welcome queued, because that is the genuine lost
Welcome (spent without a join, or never stored). A foreground Add (`addMember`, `replaceMember`,
`addMembersBulk`) stores its Welcome by a SECOND call after the commit is accepted (`sendWelcome`). For
that one round trip the admitted seat has no Welcome queued and reads as a lost one. A stale stored
ask drained to a member in that round trip, and answered with `replaceMember`, passes the gate and
replaces the leaf the first Add just wrote. The background Add (`POST mls/push/send-welcome-and-commit`)
has no such window: its Welcome is written in the advance's own transaction (`ValidateCommitBody.welcome`).

#### Why the pending sweep is safe meanwhile

A member's pending-invitation sweep (`processPendingInvitations`) never replaces a leaf. Built on the
epoch before the first Add, its commit is refused `epoch_mismatch`; after the catch-up its tree holds
the device's leaf, so it vouches for the invitation instead of adding (`alreadyALeaf`,
`ALREADY_MEMBER`). Only an ask's answer (`handleWelcomeRequest`, which replaces a leaf it finds) is
exposed. A live ask is also answered by the server before any member sees it (`askAlreadyAnswered`),
so the exposure is a copy stored earlier and drained in that round trip.

#### What it needs

- **The engine exports the staged tree.** The foreground commit's ratchet tree is exported only after
  the merge (`exportTree`, `BaseMlsService.ts`), and an inline Welcome needs it when the commit is
  submitted. The staged commit already holds the post-commit tree. The WASM stage
  (`stageAddMembers`, `stageReplaceDevice`) returns it beside the commit, the Welcome and the
  GroupInfo. This is an Opus-reviewed engine change.
- **The foreground route takes the Welcome.** `foregroundCommitBody` strips `welcome` today
  (`messaging.controller.ts`, and its spec `messaging.controller.commit-fields.spec.ts`). One target
  only, as the background route. A bulk Add's single Welcome for several devices needs a shape per
  target, or stays two calls for bulk Adds, which are member gestures and never an ask's answer.
- **The dedupe must not swallow the later `sendWelcome`.** `findQueuedWelcome` matches on the payload
  alone. A client that still sends the Welcome after the commit (an older build, or the durable
  owed-Welcome resend) must find the inline row and get the same answer, and an inline row must never
  lack the tree that a later copy carries. Either the inline row always carries the tree, or a
  matching copy completes it.
- **No migration**: the lead decided against recording "Welcome stored for this admission" on the
  seat (2026-12-02); the window is closed by ordering, not by a new column.

### P2 - A cut holder's add lock ends only by its TTL, and a refused waiter sleeps to it (design after the stable, OFF-3, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Two clocks carry normal-path work in the group add lock:

1. **The server's lock TTL** (`ADD_LOCK_TTL_SEC = 30`, `apps/chat-delivery-service/src/utils/add-lock.ts`,
   set with `SET NX EX`). The normal path releases explicitly, by token. But a holder that is CUT
   rather than dead has no way to release, and its owed release (`addLockMarkers.ts`) is sent only
   before ITS OWN next acquire. So for every other member the lock ends by the TTL alone.
2. **The waiter's wake** (`wakeAtAddLockExpiry`, `frontend/src/lib/services/BaseMlsService.ts`). A
   refused acquire with a lost invitation waiting re-plans at the server-stated `PTTL` (bounded by
   `ADD_LOCK_WAIT_BOUND_MS`, `mlsDeliveryApi.ts`), because the holder's release publishes nothing.
   Even when the holder releases after 2 s, the waiter sleeps until about 30 s.
   (Re-read 2026-11-11: `ADD_LOCK_TTL_SEC` is still 30 and the wake unchanged.)

Not clocks on the normal path: the commit lock (`mls:commitlock`, 5 s, released explicitly on
every commit; its TTL is a crash backstop), and the pending pass, which skips a refused lock and
retries at its next pass, event-driven.

**Evidence: OFF-3 on dev, `1.4.1-alpha.4`, times from the server log:**

- `t0`: the committer takes the lock (`acquired=true ttl=30s`) and is cut. No release follows.
- `t0+30 s`: the key expires. Nothing logs it; the test rig sees the key gone after 29.9 s.
- `t0+45 s`: the other member takes the lock, then adds a member and makes two leaf refreshes.
- `t0+64 s`: the committer returns; its kept commit is refused (`epoch_mismatch`).
- `t0+65 s`: its owed release answers `released=false … owed=true`. The lock was long gone.

**Candidate redesign, to design after the stable** (server lock protocol; no new protocol in this
release). The release - explicit, or made by the gateway when the holder's socket closes -
PUBLISHES an event to waiters. The waiter re-plans on that event, and the `PTTL` wake stays only as
a dead-holder backstop.

What the design must keep is the H1 hazard (the original 10 s TTL expired mid-Add and two devices
committed on one epoch). A socket blip mid-Add must not free the lock under a commit still in
flight. The fence that makes a wrongly freed lock harmless is the commit path's epoch check: a
second committer on the same base is refused (`epoch_mismatch` / `concurrent_commit`), never
merged. The design has to show that this fence covers every way a socket-close release can race
an in-flight Add, including the Welcome loop after the accept. Needs an Opus design and security
review.

### P2 - a device that accuses frames falsely walks the whole online membership at every cold start (#3762)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17, scope cut: KEPT in `1.7.0` - a regression of `1.7.0`: the walk it describes is #3762's, merged 2026-11-17, after `v1.6.12` ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

_2026-11-18, sitting S4: moved to `1.8.0` on the measurement below (the walk is #3762's, but the false
accusation that would start it did not fire in 17 hard-killed cold starts); the lead confirms or puts it back._

_2026-11-18 (lead, under the 1.7.0 scope cut's criteria): measured 0 false accusations in 17 cold starts (KILL-3 and the S4 sitting), so not a proven regression - a P2 that is not a regression goes to 1.7.1 ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

**What changed.** Since #3762, an ask raised by a frame this device cannot read carries
`incomplete: true`. Every member that holds nothing the asker lacks answers
`history_cannot_repair`, and the asker elects another member at once, until the server answers
`no_peer_online` ([the fix](../protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)).
That is right for a device that really lacks messages. A device that accuses frames it has
already read (the TAB-3b shape:
[the cold-start re-accusation](../device-readings-1-10-1-web-b3.md))
has a complete store, so EVERY member agrees and the walk visits all of them.

**The figures, from the code (review of #3762, 2026-11-17; not measured).** Per hard-killed cold
start of the accusing device, per group holding a re-accused frame, with N_online members online and
M devices in the group:

| | before #3762 | after #3762 |
| --- | --- | --- |
| elections (`history_request`) | 1 | up to N_online |
| group broadcasts | 1 (`history_state`) | up to 2·N_online (`history_state` + `history_cannot_repair` per step) |
| decrypts across the group | about M | about 2·N_online·M |

For a salon with 100 devices, all online, that is about 20 000 decrypts for one cold start, instead of
about 100. The bound holds because the set lives in memory and only grows within a session. But the
cost grows with the square of group size, and TAB-3b adds re-accused frames at every hard kill.

**The measurement owed.** The cross-client harness on a large salon (the largest the rig can seat,
noted with M and N_online), a device hard-killed and cold-started five times, on a build before #3762
and on one after it. For each cold start, count the `[HISTORY_RECONCILE]` elections, the
`history_state` and `history_cannot_repair` frames, and the decrypts summed over every seat. The
result fills the table above with measured numbers, or shows the TAB-3b accusation does not reach
this path.

**Measured 2026-11-18 on dev, `1.7.0-alpha.11` (after #3762), sitting S4 ([readings](../device-verification.md#the-web-rig-readings-of-2026-11-18-s4-170-alpha11-the-false-accusers-cost-and-the-web-rows)): the false accusation did not reach this path, so the walk cost nothing.**
The largest group the rig holds: a four-account group with **M = 38** active device memberships
(`dm_device_group_memberships`), with W2, W3, W4 and W5 online beside the killed seat (and the Mi 9T's
app open on `/chat`), so N_online is 5 to 6. W1 (the owner's web seat) had its whole browser killed
(`killSeat(..., 'browser')`) the instant it SHOWED a frame of a four-message burst from W2 (the first
frame on odd runs, the last on even ones), then was relaunched, unlocked and left 75 s with the group
open. Five valid cold starts (a sixth killed before any frame showed is not counted):

| per cold start | before #3762 | after #3762, measured (5 runs) |
| --- | --- | --- |
| loss accusations (`frame never read here and unreadable for good`) | - | 0, 0, 0, 0, 0 |
| `LOST frame` lines | - | 0 each |
| elections: server `[HISTORY_REQ] FORWARDED` / `NO_PEER_ONLINE` for the group | 1 by the code | 0 each |
| `history_cannot_repair` answers / walk ends on the revived seat | - | 0 each |
| the group's history stream reads by the revived seat (`[HISTORY] user=... group=...`) | - | 1 to 3, its own catch-up of the 5-6 new entries |

Every revived W1 logged `[HISTORY_RECONCILE] no sweep - away 0 d, inside what the server keeps; every
group already audited` and drew its stored page; no ask was raised. With KILL-3's twelve runs on
`1.7.0-alpha.9` (also after #3762, "the revived seat accused no frame it had read (0)"), that is 17
hard-killed cold starts on builds carrying #3762 without one false accusation. **"Before #3762" could
not be measured on dev**: every build dev has served since `1.7.0-alpha.8` carries it, and the
"before" column is the code's single election. **Verdict: not a `1.7.0` blocker** - the cost in the
table above is real only when the TAB-3b accusation fires, which the bench no longer reproduces; the
entry moves to `1.8.0` beside [its cause](../device-readings-1-10-1-web-b3.md),
and answer 1 (one write for the advance and its mark) remains the one that removes both. **What would
reopen it:** one `frame never read here and unreadable for good` on a revived seat (the KILL rows assert
it), after which option 2 needs a durable walk record keyed by group, the accused fingerprints and the
roster that answered, with its migration of the client store and an adversarial review.

**Candidate architectural answers. A cap on the walk and a timer are NOT among them**, because either
would also stop the walk of a device that really is incomplete.
1. **Remove the false evidence at its source.** Make the ratchet advance and its seen-mark one
   atomic write, so a frame read before a kill is never accused again
   ([the TAB-3b entry](../device-readings-1-10-1-web-b3.md)).
   With no false accusation, there is no false proof to walk on.
2. **Make the end of a walk final for its roster and its evidence.** This copies the shape of
   WP-HOLD-NOTHING ([channel-encryption section 24](../protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18)).
   A walk that ended on `no_peer_online` is recorded durably against the fingerprints it was about and
   the roster that answered. A cold start that re-accuses the SAME fingerprints to the SAME roster
   walks nothing. A new fingerprint or a changed roster opens a new walk. This record answers "is this
   evidence already walked", not "have I already asked", so it stays clear of the durable-marker
   trap the reconciliation page records.
3. **Ask the holder first.** The `LOST frame` line already names the frame's sender, which is the
   member most likely to hold the message. If the election could prefer that device, the common case
   becomes one election, and the walk becomes the exception.
4. **Address the walk instead of broadcasting it.** `history_state` and `history_cannot_repair` are
   group broadcasts that every device decrypts in order to discard. An addressed leg would bring the
   M factor down to one per step.

### P2 - A forked holder's republished base can send honest members to rung 2 (review of #2269, 2026-10-24, not built)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The commits no person asks for (the leaf refresh, the revoked-leaf removal) are staged only on the
branch the server publishes (`assertOnPublishedBranch`, `publishedBranch.ts`), and a `diverged`
answer - same epoch number, another group context - is read as a FORK of THIS device: the group is
marked in the epoch-gap registry and handed to rung 2 (forget + re-Welcome). That reading trusts the
base. A base minted by the commit gate is trustworthy (stored in the transaction that accepted the
commit), but the holder republish (`putGroupInfo`, `republishStaleBase`) checks only that the epoch
RISES - not that the GroupInfo is on the branch the commit log holds. Scenario: the published base is
stale (a legacy commit, a failed write), a device that forked at epoch E republishes ITS GroupInfo
for E, and the server takes it because E is above the stale epoch. Every honest member at E then
reads `diverged`, accuses itself, and forgets the group for a re-Welcome - while the forked device,
the one actually off the branch, matches the base and keeps going. Owed, in order: a count of
`[FORK]` lines per group on production after #2269 ships (more than one member per group at the same
epoch accuses the base, not the members); then either the server checks a republished base against
the commit log's row for that epoch (its confirmed transcript hash), or a `diverged` is read as
`unproven` (nothing staged, nothing escalated) unless the base was minted by the gate. Code unchanged
in #2269 by decision of the review. Re-read 2026-11-11: unchanged in code; re-read again 2026-12-11. The `[FORK]` count is a production log read, not taken by the triage.

**WIDENED 2026-10-27:** the departed-member removal of a roster diff now goes through the same check
(#2580), and for a KEY GROUP too - its base read from social-service, where a holder also publishes
it. So `diverged` now reaches community and salon key groups, and a forked holder's republished
key-group base would send that key group's honest members to rung 2 the same way. The count owed
above counts `[FORK]` lines on key groups as well.

### P2 - before D1 opens: a further device's self-join and a member's Add of it are not exclusive on the server


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_Opened 2026-11-07._

The first condition of lifting `FURTHER_DEVICE_SELF_JOIN_OPEN`
([the gate](../protocols/mls-availability-no-holder.md#the-gate-d1-waits-for-d2-and-d3-on-every-member-client),
review of #2832). Not reachable while the door is shut.

When a further device's `welcome_request` carries `selfJoinIfNobody` and the server answers that no
member device is online, the server withdraws the stored ask from Redis
(`withdrawStoredWelcomeRequest`). It does not touch the device's `pending` row in
`dm_device_group_memberships`, which `GET mls/invitations/pending` (`getPendingInvitations`) keeps
serving. A member device that connects in that window runs `processPendingInvitations` and builds an
Add of the device, while the device builds its own external commit. Both sit on epoch E; the strict
epoch gate takes one and the loser rebuilds (`mls-core/tests/further_device_door.rs`, both orders).
That converges, and it is a race that heals - a defect by the rules.

**The fix makes the two doors exclusive where the server decides**, one of:

- a durable state on the device's row (the `status` enum is `pending | active`, so this is a
  migration: a third value, or a column) set when a `selfJoinIfNobody` ask is answered
  `no_peer_online` with the door open; `getPendingInvitations` leaves it out; the accepted external
  commit clears it (it activates the row), and so does the next plain ask;
- or the commit gate refuses an Add whose target device is in that state.

**Its test:** both orders over the real gate - the self-join answered first, then a member's pending
read (nothing served) and its Add (refused, or never built); and a member's Add accepted first, then
the device's join (`welcome_owed` on the seat served with the base, never built).

### P3 - A commit that has its answer waits for a history bundle applied under its loan (DEV-6, `1.4.1-alpha.6`, 2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

The cause is to be read. On the second minted device (W6), two stray-leaf removals of the revoked
first device each got the server's answer while a frame of ANOTHER group held the loan of the MLS
mutex. Both times the borrower was a `history_bundle` system event:

```
info [21:30:12.853] [MLS_LOCK] a frame of a1c4da59… is applied while the commit of b1ecb448… awaits its answer
info [21:30:12.854] [MLS] System event 'history_bundle' from <member> in a1c4da59…
info [21:30:12.856] [MLS_LOCK] the commit of b1ecb448… has its answer - waiting for the frame applied under its loan
info [21:30:12.951] [STRAY] b1ecb448... is now at epoch 74 - the revoked leaves are gone from the tree

info [21:30:13.589] [MLS_LOCK] a frame of 10ddf2b7… is applied while the commit of 1589de4c… awaits its answer
info [21:30:13.615] [MLS_LOCK] the commit of 1589de4c… has its answer - waiting for the frame applied under its loan
info [21:30:13.674] [STRAY] 1589de4c... is now at epoch 57 - the revoked leaves are gone from the tree
```

Each merge was held for about 95 ms and 59 ms (`lendMlsLockWhile` in `mlsPerGroupScheduler.ts`).
Each wait ended without a cut or an error. A bundle's application (store, authorship check, encrypted
checkpoint) is longer than a commit's round trip, so a commit that lends to one waits for it.

Questions:

- should a frame whose application persists a checkpoint be allowed to borrow at all;
- or should the loan be bounded to frames whose cost is known.

The reclaim wait counts against the commit's lock-hold budget (`mayStartCommitRequest`). On a slow
device or a large bundle, this wait could turn a commit's outcome into "unknown".

**Seen again on `1.5.1-alpha.7`** (dev.a062d13, KICK-COMMIT, 2026-10-29): the owner seat (W1) logged
`[MLS_LOCK] the commit of cc3dc2a7… has its answer - waiting for the frame applied under its loan`
at 11:58:00. It is the kick's own commit, so it is not tied to a minted device. The cause is still
unread. Until it is read, the line stays dirt in the removal rows: it is not added to the rig's
classifier.

**Plan (batch 14, 2026-11-12) - a decision first, then MLS scheduler work.** Recommended: a frame lends nothing while its application persists an encrypted checkpoint - known only after decryption, so the loan is returned before a `history_bundle` system event is APPLIED (the store and the checkpoint run after the commit merges), rather than bounded by a clock. Built in `lendMlsLockWhile` (`mlsPerGroupScheduler.ts`) with a test that a bundle under a loan never delays the lender's merge. MLS locking: an agent of its own, with an adversarial review.

### P3 - A re-fetch after a late Welcome re-reads frames the live socket already delivered (DUP-2, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

After a late Welcome (a joiner reached by a member's commit before it, [mls-protocol](../protocols/mls-protocol.md#a-joiner-whose-first-frame-beats-its-welcome-waits-for-it-dup-2-2026-10-25)),
the client re-fetches the frames it left behind as `unknown-group`. That re-fetch pulls every row the
server still holds for the group, including an epoch-4 application frame live delivery had read a
moment earlier and not yet acknowledged. MLS refuses the second read (`SecretReuseError`) and the
frame ledger ACKs it as `Duplicate delivery … silent ACK (SecretReuseError, already read by live
delivery)`. Read on `1.4.1-alpha.4` (dev.f49f499). Nothing is lost, but the duplicate comes from the
client itself, not from a lost ACK, so it is a defect, not a normal path: a decrypt spent to learn
what the client already knew. The mislabel the second read used to carry (`[FORK] not a fork … the
frame itself is damaged` at WARN) is fixed - classified as a spent generation in `messaging.rs` (#2466).
The re-read itself is not: the re-fetch should not ask for, or should not hand to MLS, a row the live
socket already delivered in this session. Not yet read: whether the re-fetch and the live drain share
any per-row identity (`queuedMessageId`) the re-fetch could skip on.

Re-read 2026-11-11 (batch 12): still real - the re-fetch still hands MLS rows the live socket delivered; the shared per-row identity is still unread. Re-read again 2026-12-11.

_2026-11-29, owner's 1.8.3 Android log:_ the BACKGROUND FCM decrypt meets the same refusal - `CanariFCM: decryptProto: MLS refused it at an epoch this device holds kind=SecretReuse` twice (conv prefixes `a96cad87`, `3ca20e77`), each shown as a generic fallback notification whose `[PUSH_SHOW]` outcome is `suppressed-foreground` or `refused-covered`. Read as the foreground having read the frame first (no message lost, only a fallback notification suppressed), not as a lost frame; the line is WARN with "no catch-up or retry can read it", which over-states a duplicate.

### P3 - A refused Welcome's leaf stays in a private salon's tree, and the next Add reads it as "already holds a leaf" (RM-5, `1.4.1-alpha.6`, 2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

RM-5 cycle 1: the grant landed before the kick. The granter's Add put the subject's two devices in the
salon's distribution group, and the server refused both Welcomes:

```
[COMMIT] 357b4af8... the gate did not record the admit of <subject>:<device> (not_entitled) - its Welcome is sent and answered as before
[WELCOME] 357b4af8... Welcome REFUSED for <subject>...: the roster does not name its owner - terminal, no longer owed; the leaf it admitted has no seat and the stray sweep collects it
```

That much is designed. But 25 s later (cycle 2) and 2.5 min later (cycle 5), the granter's next grant
to the same subject decided:

```
[21:56:26.961] [GRAINE] ADMIT <subject> into salon 114d3327 of c2886ebf: all 2 device(s) already hold a leaf - no commit
```

The leaves the Welcome never reached were still in the tree, and the Add treated them as members
that need nothing.

**What each person sees, read from this run's consoles:**

- **The granter: nothing.** The panel shows the grant as made (`200`). The refused Welcome is an
  `error` in the console only. The later `already hold a leaf - no commit` is silent.
- **The subject, in this run: the salon appears, then is refused.** Each time the grant reached them
  live, their client logged `Joined channel 114d3327…` and `[CHANNEL] #114d3327… updated -
  canWrite=true`, so the salon shows as writable. The next read of its distribution group answered
  `403`, logged as `this user is NOT entitled to its distribution group (403) - no join is owed and
  no retry can help`, at 21:56:01, 21:56:26 and 21:58:40. Every cycle ended with the kick, so the
  subject was never entitled and nothing was withheld from a member.
- **The case this run did not reach: a grant that stands after a refused Welcome.** Reading
  `ensureJoined` (`graine/distributionGroup.ts`): the subject's device does not hold the group. Its
  seat was never written (the Welcome was refused), so no Welcome is owed to it. Its own door is
  therefore an external commit. Nothing waits on the admitter, so by the code it should self-heal.
  What is unobserved is the outcome of that external commit when the tree already holds a leaf for
  the same device (the duplicate-leaf case that GRP-4 closed for conversations). If the gate refuses
  it, the member has the salon in their list and can never read it: a **P2**.

**The row that decides it: RM-5 with a closing uncontested grant.** After the race cycles, with at
least one cycle where the grant landed first (a refused Welcome), rejoin the subject and grant them
without a kick. Then assert three things within the bound:

- the subject's device is `active` in the salon's distribution group;
- a message sent in the salon is readable on the subject's seat;
- the stale leaf is gone or reused, not duplicated.

**Read on `1.5.0-alpha.2` (2026-10-27): no duplicate.** All five cycles had the grant land first; the closing grant seated both of the subject's devices (`active`, one row each), a salon message reached the subject's seat, and the subject's own roster check counted 8 leaves for 8 active devices. The stale leaf is gone or reused, so the P2 does not arise; this stays a P3 for the two reads below.

To read:

- when the stray sweep runs for a salon group;
- whether `ADMIT ... already hold a leaf` should check the seat (`active`) rather than the leaf.

**Plan (batch 14, 2026-11-12) - the P2 is refuted (the 2026-10-27 reading), two reads left, one change proposed.** (1) Read where the stray sweep runs for a salon's distribution group (`graine/`), and write it beside the seat rule in [channel-encryption](../protocols/channel-encryption.md). (2) Proposed: `ADMIT ... already hold a leaf` decides from the device's seat (`active`) rather than from the leaf, so a leaf no seat holds is re-added and the stale one removed in the same commit. MLS client work: an agent of its own.

### P3 - The add lock is not renewed through a long rebuild chain (review of #2416, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

An Add takes the server's add lock (`ADD_LOCK_TTL_SEC`, `apps/chat-delivery-service/src/utils/add-lock.ts`)
once, and nothing renews it while `rebuildOnRace` rebuilds. Each rebuild now adds round trips (the
confirmed tree, the premise re-reads), so a long chain can outlive the TTL, and a second Add could
take the lock while the first is still staging. Candidate fixes: renew the lock in each attempt, or
bound the chain by the TTL and surface `add-lock-busy`. Not built.

Re-read 2026-11-11 (batch 12): still real - no renewal exists and `ADD_LOCK_TTL_SEC` is 30. Re-read again 2026-12-11.

_2026-12-13, examined and left open (MEDIUM, not a P3 batch item): the server does not check the lock
at commit time, so renewing it needs a new route plus its push-controller twin. Bounding the chain
client-side by the TTL needs a clock (the 30 s is a server number), which the no-timer rule refuses.
The honest options are the server route (renew per rebuild attempt) or having the server answer
`add-lock-busy` on the commit itself._

### P3 - The edges of the lost-invitation re-plan and its add lock (reviews of #2426, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

What the re-plan of a kept invitation leaves open ([mls-protocol](../protocols/mls-protocol.md#an-invitation-whose-kept-commit-did-not-land-is-re-planned-or-the-member-is-told-2026-10-25)). None is built.

- **A kept commit is settled only by a connection.** It is resubmitted when the socket opens again. If the socket stayed open through a lost HTTP answer, nothing settles it until the next reconnect, yet the `outcome-unknown` toast promises "once it is back". The candidate is to settle on the next commit or send in that group.
- **A 1:1 creation and a group's own-device Add carry no invitation.** If such a commit is kept and then lost, it is cleared silently. This reading comes from the code and was not measured:
  - The own devices are covered. The creator's user row is written BEFORE the commit (`registerMember` in `createNewGroup` and `startNewConversation`), so each own device recovers through its own `welcome_request`.
  - The 1:1 contact is NOT covered. It is registered only AFTER the merge (`performDirectAdd`), so no server row re-derives a lost Add, and the conversation is left with its creator alone.
- **The add-lock marker store keeps one marker per group, and a put-back overwrites** (`markAddLock` in `addLockMarkers.ts`; round-4 review of #2426). If an owed release goes unanswered, its put-back of `t1` can land after a concurrent acquire has marked `t2`. Then `t2`'s marker is lost, and if `t2`'s release is also lost, that lock waits out its 30 s TTL. The cost is a bounded delay with no safety impact. The candidate fix is one marker per token.
- **The markers live in the per-account store the tabs share, and on the heartbeat fallback two tabs can lead at once** (the same review). The leader-tab gate keeps a follower from acquiring. But where Web Locks are missing (WebKitGTK), the heartbeat election can briefly have two leaders. One tab's `claimAddLockMarker` could then send a release, naming the other tab's token, that frees that tab's LIVE lock mid-Add. This is the H1 class. It was read from the code and never observed. The candidate fix is to key each marker by page as well as by group.
- **The authorization audit of the group routes** found a pre-existing remainder on the add-lock door; it is tracked privately.
- **A re-plan that dies between its merge and its Welcomes sends no Welcome.** Its entry stays, and the next re-plan finds every device `already-in-tree`, so it concludes and sends none. The invitee then depends on their own `welcome_request`. The owed-Welcome record (`owed_welcome.rs`) covers only a settled merge, not this path.

Re-read 2026-11-11 (batch 12): still real - `markAddLock` still keeps one marker per group (`addLockMarkers.ts`); none of the six edges is built. Re-read again 2026-12-11.

### P3 - Three Welcome paths still end in a conversation row or skip a key-group step (2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

What wrote and then probed a key group's conversation row is fixed
([channel-encryption](../protocols/channel-encryption.md#a-key-groups-welcome-wrote-a-conversation-row-and-discovery-asked-its-roster---fixed-2026-10-25)).
Three paths are left, none built:

- **A key-group Welcome whose row is unreadable AND whose group this session does not name.**
  `handleWelcome` (`setupMessageHandler.ts`) classifies from `getGroupMeta` when it answers, and from
  `isDistributionGroup` when it does not (a throw on a network failure or any non-2xx is logged and
  read as no row; `null` only means the server said the group does not exist). With neither -
  typically a first Welcome before any community load - it takes the CONVERSATION path:
  `processWelcome`, a placeholder row, `upsertConversation`, and the drain announces it. Discovery
  purges that row at the next boot, but until then a seed carrier sits in the sidebar store. A
  policy choice, not a reorder: a Welcome is always acknowledged (its KeyPackage is consumed), so
  "could not read the kind" needs a decision - hold the Welcome unacknowledged until the row is
  readable, or install it without a row and classify it afterwards. Unmeasured: how often the meta
  read fails on a Welcome.
- **A Welcome owed while `ensureDistributionGroupFor` (`utils/graine/distributionGroup.ts`)
  answered `false`** leaves `askForHistory` /
  `reconcileRoster` unrun once that Welcome installs: `handleDistributionWelcome` installs and
  promotes, and nothing re-runs the steps the ensure skipped. Found by reading (review of #2408);
  the steps' owner should be the install, not the ensure.
- **A Welcome for a group deleted server-side, or one refused `CannotDecryptOwnMessage`, is still
  announced.** `handleWelcome` returns `true` (ACK) on both, and `processQueue` fires
  `onWelcomeProcessed` on any non-throwing Welcome, whose listener writes an `active` row for a group
  that has none. The drain needs the handler's verdict ("installed a conversation"), not "did not
  throw". Found by reading (review of #2408).

Re-read 2026-11-11 (batch 12): still real - none of the three paths is built. Re-read again 2026-12-11.

### P3 - Two devices of one account joining a community at once: one exhausts its external-join attempts and loses a frame (LIST-RACE-1-W, 2026-10-27)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Seen on dev `1.5.0-alpha.1`. W4 and W8 are two devices of ONE account, which a user with two devices
can produce by joining from both. They external-joined the community's key group in the same second.

- W8 was refused `concurrent_commit` twice, then joined at base 2.
- W4 was refused `epoch_mismatch` three times: base 0 at group 1, base 1 at group 2, base 2 at group 3.
  It reached `EXTERNAL_JOIN_MAX_ATTEMPTS` and logged
  `[GRAINE] could not join the distribution group of community ... (refused)`.
- 0.9 s later another path joined it at base 4. An application frame of epoch 4 then reached it at
  epoch 5: `[GRAINE] frame on ... is unreadable for good (past-epoch-application) - acknowledged; its
  seed comes back through a history request`.

The row still passed, but this is a heal after a race on the normal path, which the rules count as
a defect: the bounded retry lost to its own sibling's commits, and a frame was lost and had to be
recovered. The give-up line had appeared in no row since 2026-08-27
([cross-client-campaign](../cross-client-campaign.md)). Evidence: the run's W4 and W8 consoles
(`logs/consoles/LIST-RACE-1-W-2026-10-26T23-45-59-975Z-*`, W4 lines 123-171, in the rig's state
directory). Owed: say what serialises two joins of one account into one key group. That fact
deletes the overlap; a larger retry bound only widens it. Then re-measure with LIST-RACE-1-W, which
reproduces the pair. Not narrated: it stays dirt until fixed.

**Brief for an agent (batch 15, 2026-11-12; MLS and native - opus, adversarial review before each merge, every PR born `--draft`).** Answer first, in the wiki, what serialises two external joins of ONE account into one key group: read the key-group join path (`graine/distributionGroup.ts` `ensureJoined`, the native `mobile/key_group_join.rs`, and the server gate of WP-KEYGROUP-JOIN-GATE in social-service). Expected shape of the fix: the second device of an account does not external-join while a sibling's join of the same group is in flight - it waits for that commit and joins from its base, or is added by the sibling - decided from a fact the server already holds (the sibling's claim), never a larger retry bound. Then re-run LIST-RACE-1-W on the rig and read no give-up line and no past-epoch application frame.

### P3 - an accepted but unannounced Add: audit the adder paths, then one rig row


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

A joiner decides its door from its membership row (`readWelcomeOwedFromRow`). An Add the server
ACCEPTED whose answer the adder lost leaves the seat with `admittedAtEpoch` and the joiner's leaf in
the tree, the Welcome owed state on the adder (`owed_welcome.rs`). If the adder no longer holds the add
lock before it settles and no Welcome is queued, both facts are false: the reading is
`unhonoured-seat` and the joiner joins by external commit. **That is NOT the GRP-4 duplicate-leaf
shape**: the external commit carries the same signature key as the leaf the Add wrote, and OpenMLS
removes that leaf in the same commit - the routine rejoin of an active device that lost its state.
Pinned by `mls-core/tests/external_join.rs` (`an_admitted_joiner_joining_externally_leaves_exactly_one_leaf_for_its_key`)
and `recovery.test.ts` ("joins externally on a seat a commit admitted when neither fact holds").
What is owed is a VERIFICATION, not a decision: whether any adder path releases the lock before its
settlement (DUP-2 read `owed`, so the lock was held there), and then what the adder's late Welcome
does when it meets a joiner already in by its own commit (it should be refused as a spent key package
and taken as a redelivery). `getDeviceMemberships` carries `admittedAtEpoch` (it spreads the entity),
typed on `DeviceMembershipRow` since the review of #2466 and named in the recovery's
`unhonoured-seat` line, so a reading of the log tells an admitted seat from a stranded one. It is not
read as owed: a seat whose adder died would then wait for ever, and the join over it is safe.

**Plan (batch 13, 2026-11-11) - not a small fix, an audit plus one rig row.** (1) Read every adder path (`groupCreation.ts`, `actions.ts`, the Android background answer) for a release of the add lock before its settlement; any found is a fix of its own. (2) One rig row: an Add accepted with its answer dropped, the lock expired, the joiner in by its own external commit, then the adder's late Welcome - expected refused as a spent KeyPackage and read as a redelivery, one leaf for the key. MLS work: an agent of its own if you want it run.
