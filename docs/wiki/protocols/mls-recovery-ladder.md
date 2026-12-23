# MLS recovery ladder

This document describes how the **client** recovers from MLS and delivery-queue issues, and where to look when debugging.

**See also:** [`mls-desync-prevention.md`](mls-desync-prevention.md) - tactics that _prevent_ client/server state drift before recovery runs,
and [`mls-graine-state-machine.md`](mls-graine-state-machine.md) - the same ladder as a diagram, with the `file:line` of every transition.

## Ordered recovery steps

1. **Queue processing** - Pending encrypted payloads are fetched (`fetchMessages`), decrypted in WASM, then **acked** only when policy allows (see below). If decryption fails or the handler returns `false`, the message may stay queued for retry.

2. **Welcome / commit distinction** - **Welcomes** are only acked after successful processing. **Commits** are acked on success or on certain errors (web vs Tauri rules differ slightly; shared rules live in `frontend/src/lib/services/mlsQueueAckPolicy.ts`).

3. **Epoch alignment** - On **Tauri**, epoch is cached in `_epochByGroupId` and refreshed via `refreshEpochCache()` after each successful queue item (including persisted **`group_reset`** rows), after `processWelcome`, and when sending commits (`sendCommit` also seeds the cache from `obtenir_epoch`). **`getEpoch()`** reads the cache; **`forgetGroup`** clears it. On **Web**, `getEpoch()` reads the WASM client directly - no separate cache.

4. **Epoch gap recovery (rung 1 → rung 2)** - When an incoming frame is at a higher epoch than the local group (`msg_epoch > group_epoch`), the device is behind. **Rung 1 (non-destructive)**: it fetches the ordered commits it missed from the server commit-log (**`GET /api/mls/commits/:groupId?sinceEpoch=N`**) and re-applies them via `processIncomingMessage` (`attemptCommitReplay` in `commitReplay.ts`), catching its epoch up with **no state loss and no re-Welcome**. **Rung 2 (destructive, fallback)**: `forgetGroup` + recover the state anew - reached two ways, and they are not the same claim. **The server said NEVER**: rung 1 came back with a pruned floor (`belowFloor`) or a NAMED HOLE (`gapAt`), which is a proof that no later attempt can produce the missing commits, so the escalation is immediate. **The attempt merely FAILED**: a commit would not apply, the request errored - the next frame may well succeed, so this keeps `EPOCH_GAP_ESCALATION_MS` rather than destroying local state on one bad answer. The commit-log is written atomically with the epoch advance in `validateCommit`: **`POST /api/mls/commit`** now carries the commit bytes and does validate + store + fan-out in one call. Retention is long (~1 year) so rung 1 covers almost every gap.

   **A HOLE IN THE COMMIT LOG WAS SURVIVED BY A CLOCK, AND THAT COST TWELVE MESSAGES.** `belowFloor`
   described the START of the requested range only, so a device at epoch 120 fetching a log that ran
   `[120, 122, 123, …]` applied 120, threw on 122, reported `healed=false` and sat frozen for the
   full `EPOCH_GAP_ESCALATION_MS` - with every frame arriving in those 30 s ACKed and dropped. The
   server held the answer in the response it was already writing. `getCommitsSince` now walks for
   contiguity and names the first epoch it cannot supply as **`gapAt`**, `attemptCommitReplay` treats
   that as terminating and applies none of the unreachable tail, and the handler escalates on the
   proof. Measured on prod 2026-09-02: DM `7da231f8` ran 0..129 with **121 absent** for two days,
   which is a hole nothing can ever fill - `(groupId, baseEpoch)` is UNIQUE - and every check on the
   campaign board passed throughout. The cause of the hole is on
   [`mls-desync-prevention.md`](mls-desync-prevention.md) §1.

   **THE LADDER HAS TWO ENTRANCES, AND UNTIL 2026-08-29 IT HAD ONE.** Everything above is the READ
   side: a frame arrives, it cannot be decrypted, the device learns it is behind. The WRITE side
   learns the same fact from a different place - `POST /api/mls/commit` refuses a staged commit with
   `epoch_mismatch` and answers with its own `activeEpoch` - and that fact reached no rung at all.
   The refusal is documented as retryable, and the retry is correct _provided the commit we missed
   arrives on its own_, which is what happens in the case it was written for: two devices commit at
   once, the loser is refused, the winner's commit reaches it through the fan-out, the retry lands.
   **Nothing established that premise.** On a conversation whose only remaining traffic was the
   refused commits themselves, no frame ever arrived, so no rung ever ran and the same commit was
   refused for ever - measured on production at 191 and 172 refusals in twenty-four hours, on two
   conversations that were stuck for good. A device in that state is also the only one that can admit
   anyone, so every peer asking to be re-added was stranded behind it, and their outboxes stayed
   frozen (`isInEpochGap`) - which is what the "messages en attente" nudge was reporting.
   `runCommitTransaction` now calls `catchUpOnRefusedCommit` before it throws: the epochs decide (a
   refusal that reports no server epoch ahead of ours is not a gap and touches nothing), rung 1
   replays under the same MLS lock the read side holds, and a gap it cannot close is left in the
   epoch-gap registry for the sync watchdog to escalate. **No rung, no cadence and no escalation was
   added** - the two rungs, their order and their single owner are unchanged.

   **WHICH RUNG ACTUALLY SERVES THIS, MEASURED: rung 2, always.** Both production groups healed within
   two minutes of the deploy, and rung 1 could not help either of them. It fetched the single commit
   each device was missing and OpenMLS refused to re-apply it (`same-epoch refusal`), because that
   commit was the device's OWN - the server accepted it and the local merge never happened, the
   crash-before-merge gap `runCommitTransaction` documents one comment above the submission. That is
   the shape a write-side refusal has by construction: a device refused at `baseEpoch` while the
   server sits at `baseEpoch + 1` is usually the author of the commit that made the difference. Rung 1
   still runs first, because nothing available at the refusal distinguishes it from a peer's commit we
   merely missed, and it is non-destructive when it is wrong. What the log then says is the
   difference: `replayed 0 commit(s) … healed=false` followed by `still behind after rung 1`.

   **Rung 2 recovery is self-service first.** The re-add seam `requestReAdd` tries **`externalJoin`** before any peer Welcome: it fetches the latest GroupInfo (**`GET /api/mls/group-info/:groupId`**, membership-gated), builds a native openmls external commit, and submits it under the standard epoch gate (**`POST /api/mls/commit`** at the GroupInfo's base epoch; on an epoch race it discards the group and retries with a fresher GroupInfo - no peer liveness required). Every commit carries the GroupInfo for the epoch it creates inside its own submission, so the stored base never trails an accepted commit; **`POST /api/mls/group-info/:groupId`** (monotonic) is now only the holder repair for a base that fell behind for another cause. Only when no GroupInfo is available does it fall back to a `welcome_request` (a reachable member re-adds us via a Welcome). The reboot/CAS/successor machinery was fully retired - external join is the self-service recovery; welcome_request is the thin fallback.

   **A joiner publishes the base its OWN commit created, inside the submission (2026-08-26).** An
   external commit advances the group by one epoch, so the base the joiner built on is stale the
   instant its commit is accepted - and until this change the new one was minted by a SECOND
   round-trip (`refreshGroupInfo`) made after the join returned. An external joiner reloads by
   construction, so that call was the one certain to be lost, and nothing else ever mints a base: the
   published one then trailed `activeEpoch` for good, the strict gate refused every later external
   commit, and a distribution group has no peer-Welcome fallback to take instead. COMM-22 measured it
   on production. Because an external commit is applied to the returned instance at once (unlike a
   staged add/remove), the joiner can `export_group_info` at `base + 1` before merging; that blob
   travels in **`POST /api/mls/commit`** as `groupInfo`, and `validateCommit` writes it with the epoch
   advance in one transaction. The client refuses to publish unless its instance is exactly at
   `base + 1` and abandons the join otherwise - a monotonic base stored under the wrong epoch cannot
   be walked back. **Ordinary staged commits carry theirs too (2026-10-04)**: their commit is
   unapplied at submit time, so `export_group_info` would describe the base the group is leaving -
   but OpenMLS already builds the post-commit GroupInfo while building the commit, and the
   add/remove paths now hand it back (see
   [mls-protocol](mls-protocol.md#the-base-travels-inside-every-commit-submission-comm-22)).

   **A refused GroupInfo read ENDS the ladder; it does not descend it.** "Or the device is not an authorized member" used to be in the sentence above, and it was a defect: the endpoint is gated on a `dm_group_members` row, so its **403 is the roster answering** that we hold no membership - which no retry and no peer can change. It now arrives as `NotAGroupMemberError`, thrown by `fetchGroupInfo`, propagated by `externalJoin`, and terminates the recovery through the same seam as a server-side tombstone (`stopRecovering`: cancel, `clearGroupNotReady`, retire the conversation). Until then it was flattened to `null`, read as _no base published yet_, and fell to the fallback - so a group we had LEFT was chased once a minute for as long as it existed, one 403 and one broadcast per pass, contained only by the `RECOVERY_TIMEOUT_MS` throttle. Any OTHER failure (a 5xx, a transport error) says nothing about membership and must still descend to the fallback, or a bad deploy retires live conversations.

   **The commit REPLAY of the epoch-gap arm is typed the same way** (`fetchCommitsSince` raises `NotAGroupMemberError` on the delivery service's own 403) but is only a QUESTION: `setupMessageHandler` hands it to `retireIfServerRecordsRemoval`, which retires the conversation only when the server's own removal record (`ownRemovalAt`, `kind: 'at'`) confirms the seat is gone and no re-admission is in flight. Any other answer keeps the gap clock running toward rung 2; a retirement also clears the gap, so the watchdog never escalates on a conversation that is gone, and the re-admission check is repeated after the server answered. **Known limit**: the arm matches `instanceof NotAGroupMemberError`, which will not cross the worker port once the MLS client moves to the shared worker (`mlsHostPort.ts`: an error class does not cross a port); the typed code is a backlog entry (target 1.10.2).

   **RUNG 1 DOES NOT RUN WHILE THE MISSING EPOCHS ARE STILL IN THE SERVER QUEUE (2026-10-17).** Rung 1
   replays COMMITS only, never the application frames between them. When this device refused a
   group's earlier frames `absent-conversation` (no conversation row yet), those frames - commits AND
   messages - are still queued on the server, in order; a replay jumps the group past them and every
   message of the jumped epochs then arrives as a `past epoch application frame`. Measured on a
   Pixel 6a, prod 1.2.7, 2026-10-14: a group joined in the background by the push service had no row
   at cold start, 150 frames were refused twice, a live frame at epoch 18 reached the healer at epoch
   1, and 47 messages were lost. So a LIVE frame (it carries a queue id, so it comes back) is left
   unacknowledged as `behind-refused-backlog` while `refusedBacklogIsQueued(groupId)` says so, and
   `notifyConversationAvailable` asks for the backlog; the pull hands the frame back as `pull`, which
   this hold never applies to. The mark is discharged by a pull that listed the WHOLE mailbox and
   whose rows the queue has HANDLED, for the refusals marked before that pull STARTED
   (`dischargeRefusedBacklog` in `unackedFrames.ts`) - not by the first pulled frame (a 500-row page
   can stop mid-backlog) and not by the end of the listing (a live frame queued ahead of the listed
   rows would then meet the healer first).

   **Every other replay honours the same mark, and asks for the same pull.** `replayAndRecord`
   (`commitReplay.ts`) is rung 1 for a refused commit's catch-up and a gesture's confirmed tree
   (`readConfirmedTree`); held behind the mark, it replays nothing and calls
   `notifyConversationAvailable` itself, since a quiet conversation has no next frame to start that
   pull, and without it the hold lasted until the stuck-gap escalation or a reconnect. **A pull that
   dies half-way re-arms its groups** (`rearmRefusedBacklog`): its start took them off the work list
   while only a WHOLE listing discharges the mark, so the next event asking for that backlog would
   otherwise take nothing and pull nothing; and a discharge removes the group's work-list entry with
   its mark, so overlapping pulls (one dead, one whole) leave no entry for a notify to pull for. No
   timer either way - and none behind it: the next pull rides the group's next event (a held frame or
   replay, a new row, a reconnect). Nothing re-attempts a refused commit on a clock - no outbox
   backoff, the stale-leaf refresh waits for the epoch to move - so a quiet group whose pull died
   waits for that event.

   The row itself is written by every path that can make it appear, and each one announces it: the
   redelivered Welcome of a held group with no row (`writeRowForHeldGroup` - from storage when
   storage holds one the restore has not seeded yet, so its watermarks are not overwritten), the
   push-cache merge on resume (`mergeFcmMessagesAndAnnounce`), and discovery. The restore's prune
   keeps a row written after it read the store, which that read could not have returned.

5. **Stale / kick flows** - Server metadata (`DeviceGroupMembership`, whose enum is exactly `pending` | `active` - `welcome_sent`, `welcome_received` and `stale` were retired by `001_device_group_status_enum.sql` and this page named them for a year afterwards) must match MLS reality. After remove commits, the client calls **`POST /api/mls/kick-stale-device`** (single device; used by `kickStaleDevice()` in MLS services).

6. **Last resort** - Full resync / re-login / clearing local MLS state is outside normal operation; prefer fixing the specific gap (queue item, epoch, membership row) first.

## The external-join base, and who repairs it when it falls behind

The base is a self-contained `GroupInfo` stored by the delivery service. It is the whole of what
lets a device with **no local MLS state** re-enter a group without asking anybody - rung 2,
`externalJoin` - and the commit gate accepts `baseEpoch == activeEpoch` and nothing else.

**Only a member holding the tree can mint one, and it is minted as a follow-up.** `runCommitTransaction`
ends with `void this.refreshGroupInfo(groupId)`: off the critical path, deliberately, because a
commit that the server accepted must not be reported as failed just because a follow-up did not
land. The cost was documented in that comment for months and was exactly as stated - lose the
follow-up and the group's epoch has advanced while the published base has not, **permanently**,
because for such a commit nothing else mints one.

**That is now only half of it, and this page already contradicted itself two sections down.** A
commit that CARRIES a `groupInfo` - every external join does - has its base written by
`validateCommit` inside the very transaction that advances the epoch, so that base cannot be lost
any more. The follow-up remains the only minter for an ordinary staged add or remove, which is
unapplied at submit time and therefore has nothing to export. So the permanent-staleness window is
closed for one kind of commit and open for the other, which is exactly what the measurement below
found in the field.

**Measured on production 2026-09-04**, and the shape of the number is the diagnosis:

| Groups with a base | Stale | Gap                           | Oldest     | Devices `pending` on a stale one |
| ------------------ | ----- | ----------------------------- | ---------- | -------------------------------- |
| 43                 | **4** | **exactly 1 epoch, all four** | 2026-08-30 | 3                                |

A uniform gap of one is one lost follow-up per group, not drift. Three of the four are
CONVERSATIONS, and the only repair that existed (`republishStaleBase`) ran for distribution groups.

**The repair, and why it is where it is.** `GET /mls/users/:userId/groups` is the one call every
device makes on every connection, and it now carries `activeEpoch` and `baseEpoch`. A device holding
the current tree republishes when they disagree - `republishBaseIfStale` in
`frontend/src/lib/utils/chat/staleBase.ts`, the single implementation, which the Graine repair
delegates to and decorates with its own `[GRAINE]` label.

Four properties, each a house rule rather than a preference:

1. **The durable state is the server's two columns**, and there is no second copy. A client-side
   owed-work queue (the `pendingGroupExits` shape) would duplicate a fact another member may already
   have fixed, and durable state answers only the question it was written for.
2. **The trigger is an event that already happens** - a connection - not a clock. Nothing polls, and
   a device that never connects owes nothing.
3. **Termination is a proof**: `baseEpoch == activeEpoch`. Never an attempt count or a deadline. A
   failed republish leaves the group exactly as stale, and the next holder's connection tries again.
4. **Idempotence is free**: the server's publish is monotonic, so two holders repairing at once, or
   one repairing twice, cannot make the base worse.

A holder whose OWN tree is behind cannot mint a usable base either. That is a distinct verdict and it
is logged, because a run in which every holder is behind is a group nobody can repair.

**The immediate arm is separate and is not a duplicate.** A device refused with `stale_base` right
now asks one online member to republish (`base_refresh_request`, `notifyBaseRefreshRequest`) instead
of falling into the shared `welcome_request` fallback - which asks for a Welcome, a tree MUTATION
that takes the group's add lock and replays the duplicate-leaf race, to obtain something the
requester did not need. The connect-time repair heals the steady state with nobody asking; this one
serves the party that is locked out. Neither is a retry: the requester re-asks on its own cadence and
each ask is forwarded to a randomly re-elected member.

## Every entrance is the same seam, and the two that were not

**`requestReAdd` is the ONLY action seam, `SYNC_WATCHDOG` the only cadence owner, and eight call
sites reach the seam rather than duplicating it** - the connection sync, the watchdog, the message
pipeline's out-of-sync path, the outbox's held-message path, the fork recovery, the conversation
verify, the group-creation reconciliation, and the pending-invitation pass. Reaching it every poll is
correct: it self-throttles to one attempt per `RECOVERY_TIMEOUT_MS` per group.

**Two paths used to reach `sendWelcomeRequest` DIRECTLY, and both were removed on 2026-09-04.** They
skipped everything the seam decides: the self-service external join (the primary path, and the only
one needing nobody online), `readWelcomeOwed` (so they could race a member's in-flight `addMember`
into the duplicate leaf GRP-4 named), the throttle, and the terminal reading of a 403.

| Where                       | What it was                                                                                                                               | What it is now                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `syncConnectionAfterWsOpen` | `onGroupMissing` was OPTIONAL, and its absence fell back to `sendWelcomeRequest` alone                                                    | the dep is REQUIRED - both call sites (`sessionAuth`, `sessionConnection`) always passed it, so the fallback existed only to be silently worse |
| `processPendingInvitations` | the pass that adds OTHER devices can find that THIS one holds no state, and answered with a bare `sendWelcomeRequest` on every connection | takes `requestReAdd` as a dep, the way the outbox does                                                                                         |

**No cadence, no rung and no throttle was added** - both now enter the ladder at its documented
entrance.

### What the timer map was, and why there is none

`requestReAdd` took a `Map<groupId, Timeout>` threaded through eight modules, and **nothing had
armed a timer in it since 2026-07-04**: the map existed to schedule the `reboot` step, `reboot` went
with the CAS/successor retirement (`e70300572`), and the only `timers.set` in the tree went with it.
What survived was a map that was created, read, cleared, deleted from and never written - plus a
comment promising "only one timer armed per group regardless of source", about a mechanism that was
gone. `cancelReAdd(groupId)` now clears the cooldown and nothing else, which is all it ever did.

**The pacing this seam has is the one it documents**: `RECOVERY_TIMEOUT_MS` between attempts, and
`SYNC_WATCHDOG`'s 5 s poll driving them. Nothing else.

### The marker is a set, and its instant is evidence

`notReadyRegistry` writes `mls_not_ready_since:<user>:<group>`. **Presence selects the group; the
stored instant terminates nothing** - termination is a proof (a join, a confirmed-absent group, a 403
from the roster), never a clock. The instant had no reader at all until 2026-09-04, which made it
indistinguishable from a `'1'` while the module's own doc described a wall-clock deadline that did
not exist. `readNotReadySince` now feeds the `[READD] ... attempt starting` line, so a group on its
first pass and one that has been waiting five days no longer read identically - the second is the
stranded population `reportStrandedDeviceMemberships` names hourly on the server, and nothing said it
client-side.

### A silent reader is handed to the roster repair by the groups list

`recoverRosterDisagreement` is entered by a refused send, so a device that holds the tree and never
sends was never repaired while every frame the group produced was sealed to a tree its leaf is absent
from (25 such seats on prod, 2026-09-04, oldest since 08-27). `syncConnectionAfterWsOpen` now reads it
off the groups list it already fetches: when `isStrandedSeat(row, holdsTree)` (`welcomeOwed.ts`) - the
group's `deviceMembership` is `pending` with `welcomeQueued`, `addInFlight` and `admitted` all
EXPLICITLY `false` - it calls `onStrandedSeat`, which is `recoverRosterDisagreement` itself (forget the
tree, `requestReAdd`, whose own `readWelcomeOwed` re-reads the same facts before serving itself).
No timer, no new trigger, no change to the sender-side seam. A missing or partial field is "the server
did not say", never stranded; a device without the tree stays on `onGroupMissing`; a device in its
first seconds after a legitimate add has a Welcome queued, the lock held, or `admitted` set. The one
residual window is a Welcome processed whose activation call has not landed and whose queue row is
already acked, on an adder that predates `admits`: the repair then costs one self-served external
join, which heals, never a corruption. Pinned by `welcomeOwed.test.ts` and
`initializeConnection.sync.test.ts`.

### A further device's request is answered by an automatic Add

A further device of a member (the join answers `further_device`) asks first: the seam sends a
`welcome_request`, and a member's device online ADDS it. On a `stored` answer - no member device
online - it joins by itself in the same pass (D1,
[mls-availability-no-holder](mls-availability-no-holder.md#decisions-taken-2026-10-31)). Nobody is
asked about a member's device since 2026-10-31
([mls-protocol](mls-protocol.md#a-device-of-a-member-is-added-never-asked-about-2026-10-31)).
On DEVREVOKE-KEYGROUP (`1.5.1-alpha.8`, 2026-10-29) a minted device sent one for each of its six
conversations, then all six again 20 s later: only `resetReAddCooldowns` clears every group's
throttle, and its one caller is the session setup (`setupMessageHandler`). The requester's console
was not kept, so this cause is read from the code and is not proven.

**The requester asks on its cadence, about once a minute per group, and records nothing.**
`sendWelcomeRequest` returns what the server did (`WelcomeRequestAnswer`) and `askAMemberToReAddUs`
logs it, but no answer makes the request durable:

- `forwarded` reaches one online member's device, which adds it.
- `stored` (`no_peer_online`) is kept for every member's next connection (`pending_welcome`,
  `pending_welcome_notify`, 24 h), then drained to a member's device - EXCEPT a further device's ask
  carrying `selfJoinIfNobody` on a current base, which the server neither stores nor wakes (and
  withdraws if an earlier pass stored it): its own join is the one door
  ([one door per answer](mls-availability-no-holder.md#decisions-taken-2026-10-31)).
- A record of "already asked against this epoch pair" was tried in review and REMOVED: in a quiet
  group the pair never moves, and the presence edge does not watch group members, so the device
  would wait for a reload. **A NEW PERSON'S ask on a `pending` row (`unhonoured-seat`) is the one
  exception** (slice 3,
  [admission-fix-forward](admission-fix-forward.md#slice-3---the-emission-side-built-2026-11-30)):
  that seat does not depend on its ask reaching anyone, because every member's own sweep reads the
  `pending` rows and raises the card for one with no leaf, so its answer IS recorded against the pair
  and the seat. On an `active` row or no row no sweep reads it, and the ask is put on every pass.

**What it costs.** A device with a `pending` seat is also added by every member's own
pending-invitation sweep from that durable row (`processPendingInvitations`). A device with NO seat
and no member's device online no longer waits for one: the `stored` answer is the trigger of its own
join (D1), so the server-row ask once planned for it is not needed and was closed on 2026-10-31. **Until
the server opens that door** (`FURTHER_DEVICE_SELF_JOIN_OPEN`, held shut until `minClientVersion`
carries D2/D3 - [the gate](mls-availability-no-holder.md#the-gate-d1-waits-for-d2-and-d3-on-every-member-client)),
the answer says `selfJoin: false` and the device waits for a member as before, without a second join.

**The history answerer says its withholding once and counts repeats.** `utils/graine/frameHandler.ts` says
`withholding N seed(s)` and `not answering ...'s history ask ...` once per asking device and key group
(`sayAnswerDecisionOnce`, `DecisionLog` in `utils/decisionLog.ts`, the client twin of the server's `RepeatCounter`), with repeats counted at 1, 10 and 100. Each line is
keyed on what it was decided on: which sessions were withheld and why. Pinned by `recovery.test.ts`,
`decisionLog.test.ts`, `actions.admission.test.ts` and `frameHandler.test.ts`.

### A group joined in the background before its row existed (PK2, 2026-10-14)

A Pixel 6a log of production `1.2.7` (2026-10-14, cold start): a group the user's own other device
created had been joined by the native push service while the app was killed, with no conversation
row; 47 of its 150 queued frames were lost past their epoch. Moved here from the backlog entry when it
closed into [the readings owed](../plan.md#readings-owed) (2026-11-11),
which holds the Mi 9T reading still owed.

**What the log shows, for group `513411dc` (a group the user's own other device created):**

1. The native push service joined it in the background (epoch 1) and cached 21 plaintexts; it wrote no conversation row.
2. 17:55:55.136: the server redelivers the Welcome. The handler finds the group held, takes the "already held - redelivered Welcome ignored" path, which promotes an EXISTING row and creates none. 150 frames parked behind it are re-queued.
3. They are refused `absent-conversation` twice: at 17:55:55.4 (before the restore seeded rows) and at 17:55:57.0 (the "conversation rows seeded" re-fetch; storage holds no row for it either). That is 306 of the 314 `Message for absent conversation` lines and the 306 matching `messageCallback -> false`; 149 frames were handled 3 times. The other 8 refusals are 3 groups whose frames arrived before the restore seeded rows, read 1.7 s later.
4. 17:55:58.3: the FCM-cache merge creates the row in memory (`mergeFcmMessagesIntoConversations`) and does NOT call `notifyConversationAvailable`, so nothing re-fetches the waiting frames.
5. 17:55:58.661: a live frame for the group finds the row, is at epoch 18, and the gap healer replays 17 commits from the archive (epoch 1 -> 18) without the application frames between them.
6. 17:55:59.883: the "conversations restored" re-fetch finally delivers the 150 frames; **47 are `LOST frame ... past epoch application frame`** and history reconciliation is asked to repair them (a 2-message bundle at 17:56:03, three more asks by 17:56:40).

The other high-count lines of that window are per event: 114 `read_watermark` frames each advanced a watermark (one dispatch line and one `[READ]` line each, 97 of them this group's backlog), and `[QUEUE] Processing` is one per frame, tripled for this group by the refusals above.

**Cost**: the frames arrive 6.5 s after cold start instead of ~1.5 s; two refusal passes take ~600 ms of drain on the main thread during the restore and first paint; 47 messages depend on a peer's history answer.

**The fix, as built (PK2, #1999, `v1.3.0`):**

- The "already held" Welcome branch writes the row when none exists and announces it - from storage when storage holds one the restore has not seeded yet, else the install path's derivation. The restore's prune keeps a row written after its storage read. **Residual, named:** on SQLite a row whose save was issued just BEFORE the restore's read is not proven visible to that read; it would be pruned and re-created by the push-cache merge or discovery - later, not lost (the gap hold below covers the loss).
- The FCM-cache merge on resume announces each row it creates. The login merge in `sessionAuth.ts` still calls the unannounced one (PK1/PK8 own that file); the restore's re-fetch covers it there.
- The gap healer holds a live frame while the group has refused frames still queued.

## Verification (tests + runtime)

| Step                                           | What must hold                                                                                                                                                                                                                                       | How we check                                                                                                                                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue ACK rules                                | Success acks only with `queuedMessageId` and `cbResult !== false`; Web exceptions ack commits only; Tauri welcomes / GAP / UNRECOVERABLE skip ack                                                                                                    | `mlsQueueAckPolicy.test.ts`                                                                                                                                   |
| Epoch (Tauri)                                  | After queue success (incl. persisted `group_reset`), welcome, and `sendCommit`, cache reflects `obtenir_epoch`                                                                                                                                       | Code: `refreshEpochCache` after `group_reset` and on success path; `sendCommit` seeds cache                                                                   |
| Metrics                                        | `logMlsMetric` is a no-op unless dev or `canari_mls_debug`                                                                                                                                                                                           | `mlsRecoveryMetrics.test.ts`                                                                                                                                  |
| Epoch gap replay (rung 1)                      | Missed commits are fetched + re-applied before any destructive rung-2 forget; `belowFloor` falls to rung 2                                                                                                                                           | `commitReplay.test.ts`, `setupMessageHandler.test.ts`, `messaging.commit-log.spec.ts`                                                                         |
| A terminating rung 1 escalates at ONCE         | `belowFloor` / `gapAt` forget + re-Welcome on the first frame, no timer advanced; a replay that merely failed still waits out the threshold                                                                                                          | `setupMessageHandler.test.ts`, `commitReplay.test.ts`                                                                                                         |
| The log's holes are named by the server        | Contiguity walk truncates the reply and reports `gapAt`; a pruned log reports `belowFloor` and no gap                                                                                                                                                | `messaging.commit-log.spec.ts`                                                                                                                                |
| The write side enters the ladder too           | A commit refused with a server epoch ahead of ours replays the missed commits before the refusal is thrown; one it cannot close stays in the epoch-gap registry for rung 2; a refusal reporting no such epoch, and an accepted commit, enter nothing | `BaseMlsService.refusedCommit.test.ts`                                                                                                                        |
| External-join self-recovery (rung 2)           | `requestReAdd` tries `externalJoin` first; welcome_request only as fallback; GroupInfo store is membership-gated + monotonic                                                                                                                         | `external_join.rs`, `BaseMlsService.externalJoin.test.ts`, `messaging.group-info.spec.ts`, `recovery.test.ts`                                                 |
| A join never leaves the base behind            | The joiner exports at `base + 1` before merging, the blob travels in the commit submission, and the server stores it in the same transaction as the advance; a wrong-epoch instance abandons the join                                                | `external_join.rs` (`a_joiner_exports_the_base_its_own_commit_created_before_merging`), `BaseMlsService.externalJoin.test.ts`, `messaging.commit-log.spec.ts` |
| A refused GroupInfo read terminates the ladder | 403 is typed at the throw, survives `externalJoin`, retires the conversation; 401/404/5xx and a `200`-with-`null` stay retryable                                                                                                                     | `mlsDeliveryApi.groupStatus.test.ts`, `BaseMlsService.externalJoin.test.ts`, `recovery.test.ts`                                                               |
| Every entrance is the seam                     | `processPendingInvitations` drives `requestReAdd` and never `sendWelcomeRequest`; a rejected seam is logged and the pass continues; a group the server says is gone reaches cleanup instead                                                          | `actions.pendingInvitations.test.ts`                                                                                                                          |
| The not-ready instant answers "since when"     | first mark wins, a second does not move it, cleared marker reads undefined, an unusable value loses only the age                                                                                                                                     | `notReadyRegistry.test.ts`                                                                                                                                    |
| Kick API                                       | Authenticated clients only                                                                                                                                                                                                                           | `HeaderAuthGuard` on `kick-stale-device`                                                                                                                      |

## Backend identity binding

Routes that take a **user id** in the path or body are checked against the **`x-user-id`** header set by the edge proxy after auth, except where another user's id is **intentionally** required (e.g. **`getUserDevices`** to fetch another user's key packages for invitations). **Global admins** bypass the path/body user-id match via **`x-global-admin: true`**.

## Observability

- **Metrics** - `logMlsMetric()` in `mlsRecoveryMetrics.ts` records recovery-related events. Extra console detail appears **only** in dev builds **or** when `localStorage['canari_mls_debug'] === '1'`.
- **Policy tests** - `mlsQueueAckPolicy.test.ts`; `mlsRecoveryMetrics.test.ts` for debug logging. Run `bun run test` in `frontend` (Vitest) after changing queue behavior.

## Related sources

- Nginx routing: [`infrastructure/local/Dockerfile.frontend`](../../../infrastructure/local/Dockerfile.frontend) (`/api/mls/*` → chat-delivery).
- Full MLS API surface: [`apps/chat-delivery-service/src/app.controller.ts`](../../../apps/chat-delivery-service/src/app.controller.ts).

## See also

- [`mls-desync-prevention.md`](mls-desync-prevention.md) - Prevention tactics to avoid entering recovery
- [`mls-protocol.md`](mls-protocol.md) - MLS protocol overview, invariants, data model
- [`services/chat-delivery.md`](../services/chat-delivery.md) - Backend commit-log and GroupInfo endpoints
