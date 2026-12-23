# The MLS and Graine state machine, drawn from the code

**STATUS 2026-09-12. THE SOURCE IS THE CODE, NOT THIS PAGE - and where the two disagreed, the wiki
was corrected rather than the diagram softened.** Five such disagreements were found drawing it and
they are in `CHANGELOG.md` under `[Unreleased]`; three mechanisms this wiki described had been
deleted outright.

Every transition below names the file and line that performs it. A transition with no `file:line` is
not in this page, because a state machine nobody can check against the source becomes the next stale
document. Line numbers drift; the function names do not, so a stale number is repaired by grepping
the name beside it.

**What this page is FOR, beyond documenting.** Two questions the diagrams are drawn to answer:

1. **Where are there SEVERAL paths to one outcome?** Section 8. A second path is a second place a
   fix has to land, and every duplicate here has already cost at least one defect.
2. **Where does a path DEAD-END?** Section 9. A state with no outgoing edge is a user stuck, and
   the triage in section 10 says which ones are worth a pull request.

**Perimeter** (chosen with the user, 2026-09-12): the MLS and Graine protocols, client and server,
**plus the transport state that actually decides** - the Redis routing sets, the add and commit
locks, the queued Welcomes, the FCM wakes. Device identity, key packages, the PIN and the factory
reset are OUT: they have their own lifecycle and their own pages.

**Related pages.** [mls-protocol](mls-protocol.md) is the reference for the entities and the wire;
[mls-recovery-ladder](mls-recovery-ladder.md) is the prose account of section 4;
[mls-desync-prevention](mls-desync-prevention.md) is the tactic list;
[channel-encryption](channel-encryption.md) is Graine's protocol page. This page is the only one
that draws them together, and the only one with diagrams.

---

## 1. The master diagram - what a conversation IS, at any instant

A conversation is in exactly one of these from THIS DEVICE's point of view. Two devices in the same
group are routinely in different states, which is the whole reason the recovery ladder exists.

```mermaid
stateDiagram-v2
    state "ABSENT - no local MLS state, no row" as ABSENT
    state "NOT_READY - server knows the group, this device holds no tree" as NOT_READY
    state "HEALTHY - tree held, epoch current, outbox drains" as HEALTHY
    state "EPOCH_GAP - tree held but behind, outbox FROZEN" as EPOCH_GAP
    state "NO_REPAIRER - base stale AND nobody reachable to republish" as NO_REPAIRER
    state "EVICTED - a Remove commit retired our leaf" as EVICTED
    state "RETIRED - tombstoned, or proven not a member" as RETIRED

    [*] --> ABSENT

    ABSENT --> HEALTHY: createGroup, we are the founder
    ABSENT --> HEALTHY: processWelcome, somebody Added us
    ABSENT --> NOT_READY: a frame arrives for a group we do not hold
    ABSENT --> NOT_READY: connection sweep lists a server group we lack

    NOT_READY --> HEALTHY: externalJoin accepted
    NOT_READY --> HEALTHY: welcome_request honoured, Welcome arrives
    NOT_READY --> NO_REPAIRER: stale_base AND server answers no_peer_online
    NOT_READY --> RETIRED: NotAGroupMemberError, deletedAt, or confirmed absent
    NOT_READY --> NOT_READY: throttled, meta unreadable, membership unreadable

    HEALTHY --> EPOCH_GAP: undecryptable frame from a higher epoch
    HEALTHY --> EPOCH_GAP: our commit refused, epoch_mismatch
    HEALTHY --> EVICTED: decrypt fails with the evicted kind
    HEALTHY --> RETIRED: group deleted server-side
    HEALTHY --> NOT_READY: connection sweep finds no membership left

    EPOCH_GAP --> HEALTHY: rung 1, commit replay applied
    EPOCH_GAP --> NOT_READY: rung 2, forget plus re-add
    EPOCH_GAP --> EPOCH_GAP: replay failed, clock not yet expired

    NO_REPAIRER --> NOT_READY: either epoch moved
    NO_REPAIRER --> NO_REPAIRER: same pair, no network call made

    EVICTED --> RETIRED: recordEviction, from any of six evidences
    RETIRED --> [*]
```

**`NO_REPAIRER` is the one terminal state nobody decided on**, and it is the state the 2026-09-12
production incident sat in. It is reachable, it is correctly detected, it is correctly logged, and
nothing in the product can leave it except somebody else coming online. Section 9 says what that
costs.

---

## 2. Getting IN - the four doors, and which one is yours

There are exactly four ways a device comes to hold a tree, and which one it takes is not the
caller's choice: the server's own membership row decides, read at
[recovery.ts:625-655](../../../frontend/src/lib/utils/chat/recovery.ts).

```mermaid
stateDiagram-v2
    state "Deciding - requestReAdd, recovery.ts:212" as Deciding
    state "FOUNDER - createGroup then publish the base" as FOUNDER
    state "WELCOME - a member Adds us, Welcome delivered" as WELCOME
    state "EXTERNAL - self-service commit against the published base" as EXTERNAL
    state "DISTRIBUTION - first publisher wins, else external" as DISTRIBUTION
    state "Held - the tree is in WASM" as Held
    state "Refused - no door opened this pass" as Refused

    [*] --> FOUNDER: createNewGroup / startNewConversation, groupCreation.ts:104 / :503
    [*] --> DISTRIBUTION: ensureDistributionGroup, BaseMlsService.ts:3201
    [*] --> Deciding: any of the nine recovery triggers

    Deciding --> WELCOME: row pending AND (welcomeQueued OR addInFlight), recovery.ts:625
    Deciding --> EXTERNAL: row active, or a seat nobody is honouring, recovery.ts:640
    Deciding --> Refused: row absent, NotAGroupMemberError, recovery.ts:471
    Deciding --> Deciding: row unreadable, null, skip this round, recovery.ts:648

    FOUNDER --> Held: createGroup, exportGroupInfo, publish
    WELCOME --> Held: processWelcome, TauriMlsService.ts:902 / WebMlsService.ts:982
    EXTERNAL --> Held: joinByExternalCommit, gate accepted, BaseMlsService.ts:3010
    EXTERNAL --> Refused: stale_base / no_base_published / build_failed / unreachable
    DISTRIBUTION --> Held: published.stored is true, BaseMlsService.ts:3246
    DISTRIBUTION --> EXTERNAL: lost the first-publish race, BaseMlsService.ts:3252

    Held --> [*]
    Refused --> [*]
```

**`pending` alone used to BE the answer, and it is a state read as an event.** The row says a member
was TOLD to Add this device; it says nothing about anyone doing it. The two extra facts -
`welcomeQueued` and `addInFlight` - are what separate "in flight for 200 ms" from "registered
yesterday and never honoured". Measured on production 2026-09-03: eleven groups, ten hours, 552
requests, zero queued Welcomes. **A server carrying neither field falls back to the old reading**,
because a native client ships its own frontend and an old APK talks to a new server
([recovery.ts:631-637](../../../frontend/src/lib/utils/chat/recovery.ts)).

**The external join builds its own successor base in the same breath**
([BaseMlsService.ts:3048-3068](../../../frontend/src/lib/services/BaseMlsService.ts)): an external
commit is applied to the returned instance at once, so for one moment only this device can export the
GroupInfo for the epoch its own commit produces. That base travels inside the submission, which is
what stops an external joiner locking the NEXT one out.

---

## 3. The commit gate - one number, one writer, one direction

Everything about epochs reduces to this. `dm_groups.activeEpoch` has exactly ONE writer.

```mermaid
stateDiagram-v2
    state "Submitted - POST mls/commit, validateCommit, messaging.service.ts:1170" as Submitted
    state "Validated - baseEpoch equals activeEpoch, and nothing else" as Validated
    state "Advanced - activeEpoch becomes baseEpoch + 1" as Advanced
    state "Rejected" as Rejected

    [*] --> Submitted

    Submitted --> Rejected: proto absent, 400, messaging.service.ts:1199
    Submitted --> Rejected: baseEpoch not a non-negative integer, messaging.service.ts:1183
    Submitted --> Rejected: commit lock held by another device, messaging.service.ts:1217
    Submitted --> Rejected: baseEpoch differs from activeEpoch, epoch_mismatch, messaging.service.ts:1245
    Submitted --> Validated: equality
    Validated --> Advanced: ONE transaction, messaging.service.ts:1291-1310

    state Advanced {
        state "epoch - Group.activeEpoch := baseEpoch + 1" as e1
        state "base - putGroupInfo, only when the commit CARRIES one" as e2
        state "log - MlsCommitLog insert, UNIQUE on groupId and baseEpoch" as e3
        [*] --> e1
        e1 --> e2
        e2 --> e3
    }

    Rejected --> [*]
    Advanced --> [*]
```

**The three writes are in ONE transaction and the priority is deliberate**: the base row that makes
this advance survivable for every other device is not optional, and failing to write it fails the
commit. The cost is one retry by the committer, which `submitCommit` is already built for - against
a loss no later call can repair
([messaging.service.ts:1286-1290](../../../apps/chat-delivery-service/src/services/messaging.service.ts)).

**There is no path back.** Nothing writes `activeEpoch` to anything but `baseEpoch + 1`, so no group
can return to epoch 0. The `reset-epoch` route that once did is deleted, and the only
client that still called it - `bootstrap_dead_conversation` - is deleted with it (2026-09-12).

**The base is MONOTONIC**: `putGroupInfo` refuses a regression with `existing.baseEpoch >= baseEpoch`

- note `>=`, not `>` - and returns `{ stored: false }` rather than throwing
  (`putGroupInfo`, [messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts)).
  That returned boolean is what the distribution-group first-publish race reads as its verdict.

---

## 4. The recovery ladder - two rungs, and where each is entered

```mermaid
stateDiagram-v2
    state "Symptom" as Symptom
    state "GAP ARMED - markEpochGap, outbox frozen" as ARMED
    state "RUNG 1 - attemptCommitReplay, non-destructive" as R1
    state "RUNG 2 - forgetGroup then requestReAdd, destructive" as R2
    state "HEALTHY" as OK
    state "NOT_READY" as NR

    [*] --> Symptom

    Symptom --> ARMED: undecryptable frame, epoch-gap kind, setupMessageHandler.ts:932
    Symptom --> R2: our commit refused, epoch_mismatch, recovery.ts:697
    Symptom --> R2: generation-gap, the sender stream is broken, setupMessageHandler.ts:991
    Symptom --> R2: watchdog, gap stuck over 45 s, sessionWatchdogs.ts:134
    Symptom --> NR: roster disagreement, recovery.ts:746

    ARMED --> R1: always, first, setupMessageHandler.ts:942
    R1 --> OK: replay healed, clearEpochGap and persist, commitReplay.ts:99
    R1 --> R2: belowFloor, the commits are pruned, commitReplay.ts:50
    R1 --> R2: gapAt named, the log is HOLED, commitReplay.ts:63
    R1 --> ARMED: the attempt merely failed, keep the 30 s clock
    ARMED --> R2: over EPOCH_GAP_ESCALATION_MS, setupMessageHandler.ts:967

    R2 --> NR: forgetGroup, then the section-2 door chooser
    NR --> OK: a door opened
    OK --> [*]
```

**The two ways into rung 2 are NOT the same claim.** `belowFloor` or a named `gapAt` is a PROOF that
no amount of waiting produces the missing commits - escalating on the clock instead spends 30 s with
a frozen outbox while every arriving frame is ACKed and dropped, which is how twelve messages were
lost on production on 2026-09-02 (group `7da231f8`, epoch 121 absent from the commit log). A merely
failed attempt keeps the clock, because the next frame may well succeed.

**Four cadences, each answering a different question**
([sessionWatchdogs.ts](../../../frontend/src/lib/composables/session/sessionWatchdogs.ts),
`RECOVERY_TIMEOUT_MS` in [recovery.ts](../../../frontend/src/lib/utils/chat/recovery.ts)):

| Constant                  | Value | What it is for                                            |
| ------------------------- | ----- | --------------------------------------------------------- |
| `WATCHDOG_TICK_MS`        | 5 s   | The resolution the stuck-gap net needs, and nothing else  |
| `EPOCH_GAP_ESCALATION_MS` | 30 s  | The reactive escalation, which gets first chance          |
| `STUCK_EPOCH_GAP_MS`      | 45 s  | The net behind it, for a peer that then went quiet        |
| `RECOVERY_SWEEP_MS`       | 5 min | The safety net for a candidate no reactive trigger covers |
| `RECOVERY_TIMEOUT_MS`     | 60 s  | The per-group floor every caller of the seam is held to   |

`isReAddDue` exists so the sweep can decline to ask a question already answered, without silencing a
REACTIVE caller - which carries new information, and the rate that arrives at is worth measuring
(`askAMemberToReAddUs`, [recovery.ts](../../../frontend/src/lib/utils/chat/recovery.ts)).

---

## 5. The server's per-device membership - two values, and a marker

```mermaid
stateDiagram-v2
    state "pending - a seat, no leaf" as pending
    state "active - holds a leaf, routable, addressable" as active
    state "ABSENT ROW - there is no third state" as gone

    [*] --> pending: ENROLMENT - a seat for a device never in this tree
    [*] --> active: the founder's own device, via activateDeviceMembership

    pending --> active: activateDeviceMembership - the ONE writer, and it sadds
    active --> pending: deactivateDeviceMembership - the ONE writer, and it srems

    pending --> gone: 14 d stale, scheduled purge, app.controller.ts:802
    pending --> gone: DELETE mls/device-memberships, invitations.controller.ts:592
    active --> gone: member removed, group purged, or device deleted
    gone --> [*]
```

**TWO TRANSITIONS, TWO WRITERS, AND EACH OWNS ITS SIDE OF THE REDIS SET.** That is the shape since
2026-09-13; until then this diagram had nine transition edges, because nine call sites wrote the
column and no two of them agreed. What reaches each writer is a DOOR, and a door decides nothing
about the row - only what a refusal owes its caller, and what to answer for `removedFromTreeAt`:

| Transition          | The one writer                                       | Doors that reach it                                                                                                                                           |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending -> active` | `activateDeviceMembership`, `messaging.service.ts`   | the commit fan-out; `POST mls/invitations/status`; `POST mls/push/membership-active`; `createGroup`; the external-joiner promotion (`internal.controller.ts`) |
| `-> pending`        | `deactivateDeviceMembership`, `messaging.service.ts` | `mls/kick-stale-device`; `POST mls/invitations/status` demotion; `detectStaleDevices` (cron)                                                                  |

### Seat writes check membership (2026-10-25)

**Neither transition writer creates a seat.** A seat is created only by a writer that checks
membership first: the roster in a conversation; in a key-distribution group, social-service's
entitlement (`isEntitledToDistributionGroup`) asked against a claim re-read under the seat lock
(`utils/seat-eviction.ts`) - the accepted commit and its admits, the Welcome, the publisher.

- **The demotion is one conditional `UPDATE`, never an upsert.** Every caller demotes a row it read
  or its own device's seat. A caller that read the row names it (`seatId`), so a row deleted and
  written again since - a new admission - is left alone. With no such row the demotion writes
  nothing, returns `false` and warns `NOT DEMOTED ... reason=no_seat` under the caller's tag; the
  cron and both kicks count only what was demoted, and the status route answers 403 `NOT_A_MEMBER`
  `reason=no_seat`, as its promotion already did.
- **A report of `active` in a key-distribution group asks the entitlement** before promoting a
  `pending` seat (`claimEntitledReport`). Not entitled is 403 `NOT_A_MEMBER` `reason=not_entitled`;
  an unanswered question the usual retryable 503. **Only this person's departure in progress
  refuses it (`departed`)** - read before asking, and again under the lock. Another person's
  eviction moves the group's seat generation and must not: a report is one-shot on every client,
  and none is needed, because the statement is an `UPDATE` under the seat lock and an eviction of
  this person deletes their rows. An `active` seat reported again asks nobody, and the `UPDATE` then
  matches `status = 'active'` only. A conversation's report is unchanged: its roster is in the
  same statement.
- **A member commit from a `pending` key-group seat asks the entitlement too**
  (`memberCommitterHoldsSeat`): that first commit writes the seat `active`, so it is a seat writer
  like the others. Not entitled refuses the commit (403 `NOT_A_MEMBER`
  `error=committer_not_member`) before the epoch moves; an `active` committer asks nobody.

Proven against PostgreSQL by `seat-writes-membership.integration.spec.ts`, through the real doors.

**ENROLMENT IS NOT A DEMOTION AND DOES NOT GO THROUGH THAT WRITER.** `registerDevice`
(`devices.controller.ts`), `addGroupMember` (`members.controller.ts`) and `sendWelcome`
(`messaging.service.ts`) insert a `pending` row for a device that has never been in this group's
tree: there is nothing to remove from a routing set it was never in, and all three use
`ON CONFLICT` clauses that leave an existing `active` row alone. `sendWelcome` also clears
`kickedAt` - the Welcome is the proof the Add a kick promised actually landed - and it must never
write `status`, which it did unconditionally until 2026-09-12 (P1-2 below).

**THE ENUM HAS EXACTLY TWO VALUES** - `'pending' | 'active'`, since
`001_device_group_status_enum.sql`. There is no soft delete on this table, so a removal is an ABSENT
ROW, never a state. `kickedAt` is a MARKER on a `pending` row answering one question - _is this seat
waiting on a re-add a kick promised_ - and it is what `reportStrandedDeviceMemberships` partitions
on ([app.controller.ts:542-543](../../../apps/chat-delivery-service/src/app.controller.ts)).

**The row decides who gets the message.** `sendMessage` resolves recipients with
`WHERE status = 'active'`
([messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts)),
narrowed again by "has a static KeyPackage" - a device with none does not exist server-side, and
queueing for it is storage nothing will ever collect (WP-GHOST-1). The SENDER is checked too: a
`pending` sender is refused `sender_not_active`, because a device holding no leaf encrypts nothing
anyone can open
(the same `sendMessage`, [messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts)).

**Redis `group:members:<groupId>` is a SECOND roster**, written beside the SQL one by
`sendWelcome` and `sendMessage`, and OWNED by `activateDeviceMembership` - which is the code's own
comment, not a reading of it ([messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts)).
SQL decides the fan-out; Redis decides live routing. They can still
disagree - section 10 has the case where they provably do.

---

## 6. The base, and the things that mint one

```mermaid
stateDiagram-v2
    state "NO BASE - no mls_group_info row" as NONE
    state "CURRENT - baseEpoch equals activeEpoch" as CUR
    state "STALE - baseEpoch below activeEpoch, the group is shut to joiners" as STALE

    [*] --> NONE
    NONE --> CUR: the founder publishes after createGroup
    CUR --> STALE: any commit that does NOT carry a base
    CUR --> CUR: a commit CARRYING a base, messaging.service.ts:1293
    STALE --> CUR: refreshGroupInfo after a commit, BaseMlsService.ts:2615
    STALE --> CUR: republishBaseIfStale on connection, initializeConnection.ts:261
    STALE --> CUR: republishStaleBase, distribution groups only, distributionGroup.ts:248
    STALE --> CUR: base_refresh_request honoured by a holder, messaging.controller.ts:137
    STALE --> STALE: no holder online, NO_REPAIRER
```

**The strict gate turns a stale base into a lockout.** `externalJoin` refuses one BEFORE the round
trip (`externalJoin`, [BaseMlsService.ts](../../../frontend/src/lib/services/BaseMlsService.ts)): a base behind
the epoch is refused by the gate with certainty, and only a member holding the tree can mint a new
one. Never learn by failing what a fact could have told you.

**Two minters, not one.** `refreshGroupInfo` is the only minter for an ORDINARY staged add or
remove, which is unapplied at submit time and has nothing to export. A commit that CARRIES a
`groupInfo` - every external join does - has its base written by `validateCommit` inside the same
transaction. **That distinction is what decides whether a group can fall behind at all, and exactly
one place in the code draws it**:
[staleBase.ts](../../../frontend/src/lib/utils/chat/staleBase.ts), the repair's own docblock. The
two other comments on the subject -
[IMlsService.ts](../../../frontend/src/lib/mls-client/IMlsService.ts) beside `baseEpoch` and
[members.controller.ts](../../../apps/chat-delivery-service/src/controllers/members.controller.ts)
on the server - say only that the publish is a best-effort follow-up, which is true from where each
of them stands and is the half that matters there.

**This paragraph used to end "and a code comment still says otherwise", citing
`BaseMlsService.ts:2609` - and both halves had gone false.** The comment was corrected in #571, and
the line number moved with the file; a reader following it landed in `runCommitTransaction`'s
round-trip, which is not what was being discussed. **A `file:line` is only evidence while the file
holds still**, which is why this page's own P3-3 asks for one on every transition and why they are
re-read rather than trusted: the pointer that survives a refactor is the SYMBOL. That was the whole
of triage item P3-1, so it is closed here rather than carried.

**`classifyBase` is the one classifier**, with five verdicts - `no-base-published`, `current`,
`server-did-not-say`, `this-device-is-behind-too`, `republish`
([staleBase.ts](../../../frontend/src/lib/utils/chat/staleBase.ts)). The third and fourth exist so
a device whose OWN tree is behind does not publish a base worse than the one already there.

### `STALE --> STALE` was reached by three conversations, and the exit was a ONE-OFF (2026-09-14)

**THE SELF-LOOP IS REAL AND IT WAS OCCUPIED.** Three groups sat in `NO_REPAIRER` since 2026-08-29,
08-30 and 08-31: base exactly one epoch behind, and the commit at `activeEpoch - 1` ABSENT from
`mls_commit_log` - the pre-2026-09-04 defect, when the advance and the log row were not one
transaction. `IDX_mls_commit_log_group_epoch` is UNIQUE on `(groupId, baseEpoch)`, so nothing could
ever refill it, and no device lacking that commit could replay its way to the current epoch.

**WHO WAS ACTUALLY STUCK IS NOT WHO THE QUEUE DEPTH SAID.** 357 messages were queued across the
three, which read as 357 undelivered messages; 307 of them are protocol commits and 5 are Welcomes,
leaving 45 application messages. **Every device holding a queue was an abandoned `web-*` profile** -
no session, no push token, last enrolment in July or August - while the same people's live `tauri-*`
devices, seen 2026-09-10 to 09-14, held `active` seats with an EMPTY queue. Nobody was waiting for
those 45 messages. The real harm was the other end: on one group two devices that signed in THAT DAY
sat `pending` and could not enter, because the stored GroupInfo was perfectly usable and merely
LABELLED behind.

**So the exit was to realign the label, not to mint anything.** `activeEpoch` was lowered onto the
published `baseEpoch`, under a guard requiring all three of: a base behind `activeEpoch`, that base
sitting exactly on `activeEpoch - 1`, and no commit recorded at `activeEpoch - 1`. Run read-only
first: 3 groups matched and **0 stale groups escaped the guard**, so it covered the population in
both directions. Applied in one transaction that aborted itself unless exactly 3 rows matched.
Afterwards every one of the 57 live groups publishes a base naming its own current epoch. The
absent head commit also guarantees no collision with the UNIQUE index when a commit next builds on
that base.

**IT IS DELIBERATELY NOT A MECHANISM** (the user, 2026-09-14, choosing a one-off reconciliation
gated on proof over wiring the same guard into the hourly job). The cost is stated rather than
hidden: **if a group reaches this state again, nothing repairs it** - the hourly witness will say
so, and a human decides again. That is tenable only because the defect that produced it was fixed on
2026-09-04; a recurrence is evidence the fix is incomplete, and would be the argument for the
standing mechanism this decision declined.

---

## 7. Graine - a salon is not an MLS group

**The distinction the whole design rests on.** A salon's messages are sealed under a per-sender
SEED, and MLS is the courier that carries that seed to the people entitled to it - nothing more. The
server has never held a salon key. `isChannelConversationId` keeps the two apart and is checked at
every MLS seam ([channelCrypto.ts](../../../frontend/src/lib/utils/chat/channelCrypto.ts)).

```mermaid
stateDiagram-v2
    state "NO GROUP - the scope has no distribution group in hand" as NOGRP
    state "GROUP HELD - distributionGroupFor(scope) answers" as GRP
    state "SESSION LIVE - a seed this device minted and distributed" as LIVE
    state "SEALED - the message is on the wire" as SEALED
    state "MISSING SEED - a row names a session we do not hold" as MISS
    state "BELOW FLOOR - index under firstIndex, entitled to nothing" as FLOOR
    state "EXHAUSTED - every roster member declined" as DEAD

    [*] --> NOGRP
    NOGRP --> GRP: ensureDistributionGroup, BaseMlsService.ts:3201
    NOGRP --> NOGRP: GraineDistributionUnavailableError, seedDistribution.ts:19
    GRP --> NOGRP: this device's own leaf is gone (isGroupActive false), forget and re-join

    GRP --> LIVE: reserveOutboundSlot mints then distributes, sessionManager.ts:115
    LIVE --> LIVE: index is firstIndex plus sentCount
    LIVE --> GRP: rotate on roster, the distribution epoch moved, sessionManager.ts:89
    LIVE --> GRP: rotate on count, GRAINE_ROTATE_AFTER_MESSAGES is 100
    LIVE --> GRP: rotate on age, GRAINE_ROTATE_AFTER_MS is 7 days
    LIVE --> SEALED: sealWithGraine, graine.ts:146

    SEALED --> MISS: openWithGraine finds no seed, GraineSessionUnavailableError
    SEALED --> FLOOR: the index is below the handover floor, GraineBelowFirstIndexError
    MISS --> LIVE: a member answered with the seed, frameHandler.ts:35
    MISS --> MISS: the answerer declined, elect the next, repair.ts:70
    MISS --> DEAD: the roster is exhausted, and it is said out loud, repair.ts:396
    FLOOR --> [*]: TERMINAL BY DESIGN, a repair would return the same seed
    DEAD --> [*]
```

**DISTRIBUTE BEFORE PERSIST, NEVER THE REVERSE**
(`reserveOutboundSlot`, [sessionManager.ts](../../../frontend/src/lib/utils/graine/sessionManager.ts)). Persisting first
and failing to distribute leaves a seed in hand that will be reused - every message under it
unreadable by everyone including its own author, permanently. Distributing first means a failure
leaves the seed nowhere: the send fails, and the next attempt mints again.

**The index is burned before the message is sent, and stays burned if the send fails.** A gap in the
indices costs nothing, since every message carries its own index and the receiver derives that key
directly. Re-handing an index out, on a send that failed after the server had it, costs the whole
session - two messages under one AES-GCM key, which leaves no trace at either end. The chain is
serialised per (channel, sender) to make that unrepresentable rather than unlikely.

**Rotation on ROSTER is the structural one, and it is why the epoch is stored at all.** Every
membership change commits to the scope's distribution group and moves its epoch, so an epoch that no
longer matches means the set of people holding this seed is no longer the set entitled to it.
Compared with `!==` rather than `<`: any disagreement is a disagreement. An ADD rotates a session it
did not have to, deliberately - the cost is one O(1) distribution, against a durable "somebody LEFT"
marker that is silently wrong the once it is missed.

**The repair terminates on a PROOF, not a count or a clock.** The answerer is elected
deterministically from the roster, so without the `declined` set the same member would be elected
for ever. Each decline removes one member from a finite roster, so the walk ends - on the seed
arriving, or on the roster being exhausted
([repair.ts:60-70](../../../frontend/src/lib/utils/graine/repair.ts)).

**The roster asked is the roster that HOLDS the seed.** On a private salon that is the salon's own
members: asking the community's would elect an answerer who cannot even see the request, since it
travels on the salon's own group
(`resolveRepairTargets`, [repair.ts](../../../frontend/src/lib/utils/graine/repair.ts)).

**GROUP HELD IS NOT GROUP USABLE, and the gap between them had no exit (fixed 2026-09-29).** A
key group can be held on disk with this device's own leaf removed from it. Nobody removes a device
from a key group while its roster still names it, but OpenMLS does: an external join commits a
Remove of every leaf carrying the joiner's signature key, so a device that joined twice evicted its
first leaf. The state left on disk may be that first one. Every frame then answered `Evicted` and was
acknowledged as "no repair owed", and the loader took the group as held on every load
(production, 2026-09-28, for three days). `isGroupActive` is now read at both ends: the loader treats
a held but inactive group as stale and re-joins, unless a Welcome may be owed; the frame path and the
replay tell the `evicted` verdict once per group, and the listener re-joins through the same door as
`replay-exhausted` ([channel-encryption section 22.2](channel-encryption.md#222-a-key-group-held-with-its-own-leaf-removed-is-not-held---fixed-2026-09-29)).

**Graine has no wiki page of its own** and `channel-encryption.md` is the de-facto one for roughly
forty code files. That is section 10's P2-3.

---

## 8. Several paths to one thing - the duplicates

Ordered by what a second path costs. **A duplicate with a written justification is still a
duplicate**, and the justification is quoted so it can be argued with rather than assumed.

| #                                                                                                   | The one thing                    | The paths                                                                                                                                                                                        | Justified in writing? | Verdict                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1                                                                                                  | Promote a membership to `active` | `activateDeviceMembership` (the one writer), and four doors: `POST mls/groups`, `POST mls/invitations/status`, `POST mls/push/membership-active`, `POST .../group-info`; plus the commit fan-out | n/a since 2026-09-14  | **CLOSED 2026-09-14, AND NOT THE WAY THIS ROW PRESCRIBED** - see the paragraph under this table. The routes were never the duplication; the CHECK each door had to remember was. Two of four doors did not sanitize the identity and two of five dropped the writer's refusal, one of them answering `{status:'active'}` on it. |
| **D1 CLOSED BY MOVING THE INVARIANT, NOT BY MERGING THE DOORS (2026-09-14).** The row above asked   |
| for one route with three callers. Measuring the four doors first says that is wrong, and the reason |
| is the thing a file-count hides: they are not four spellings of one request.                        |

| Door                              | Authenticated by        | Reached from                                        | What it owes its caller on a refusal        |
| --------------------------------- | ----------------------- | --------------------------------------------------- | ------------------------------------------- |
| `POST mls/groups`                 | JWT session             | the app                                             | a 400: the group it just made is memberless |
| `POST mls/invitations/status`     | JWT session             | the app, foreground                                 | a 400: a user is waiting                    |
| `POST mls/push/membership-active` | PushSecret              | the NATIVE background handler, which has no session | a 400: the only reader logs the HTTP code   |
| `POST .../group-info`             | internal service secret | social-service                                      | not a 400 - its GroupInfo really was stored |

One route serving those would accept three authentication mechanisms and hand the internal publisher
a door it must not have. **The duplication was never the route. It was the CHECK each door had to
remember**, and this is the second time that lesson is paid for on this table (see P2-4).

**What the sweep actually found, four divergences across five callers:**

|                                   | identity checked                       | writer's refusal honoured                     | `tag`               |
| --------------------------------- | -------------------------------------- | --------------------------------------------- | ------------------- |
| `POST mls/groups`                 | yes                                    | throws                                        | `CREATE_GROUP`      |
| `POST mls/invitations/status`     | yes                                    | throws                                        | `INVITATION_STATUS` |
| `POST mls/push/membership-active` | **shape only**                         | **dropped, and answered `{status:'active'}`** | default             |
| `POST .../group-info`             | **not at all** - two truthiness checks | **dropped**                                   | default             |
| the commit fan-out                | n/a, sender is verified                | carries on, warn logged                       | default             |

The third row is the one that bites. `activateDeviceMembership` refuses a revoked or
key-package-less device (WP-GHOST-1) and returns the reason; that door returned success anyway, so a
device the server had just decided never to route to was told it was a member - and the Android and
iOS handlers, which log only the status code, saw `200`. **An ignored outcome is a gap; a false one
is a lie**, and no log line anywhere said otherwise.

The fourth row is the 2026-08-27 placeholder defect with a second road: `sanitizeIdentityValue`'s
own docblock claimed the check runs _"for every writing path"_, and that door handed both identity
fields to the writer without even the shape allowlist.

**The fix is that the one writer holds the check.** `activateDeviceMembership` and its mirror refuse
an unresolved-identity placeholder themselves, before the addressability gate - which cannot see it,
because a placeholder that registered a KeyPackage is addressable. `ActivationRefusal` gains
`unresolved_identity`, a typed member rather than prose. The doors keep `sanitizeIdentityValue`
where they can refuse the REQUEST, because a 400 naming the field beats an outcome a caller must
read. The publisher door carries `publisherActive` back to social-service instead of throwing, since
its GroupInfo really was stored - and social-service logs a line that ACCUSES when it is false,
because that publisher may be the only device able to serve the group's first Welcome.

| D2 | Mint an external-join base | the `refreshGroupInfo` follow-up, `validateCommit`'s in-transaction `putGroupInfo` (messaging.service.ts) | Yes, since S-D6 | **NOT A DUPLICATE, AND THE COMMENT THAT DENIED IT IS FIXED.** The two cover disjoint cases: staged commits export nothing, carried commits export their own successor. What WAS duplicated is who reads the (blob, epoch) pair - three client paths, one of them atomic - fused onto `publishCurrentBase`. |
| D3 | Repair a stale base | `republishBaseIfStale` on connection (initializeConnection.ts:261), `republishStaleBase` for distribution groups (distributionGroup.ts:248), `base_refresh_request` honoured by a holder (messaging.controller.ts:137) | Yes. staleBase.ts:8 says the shared classifier exists because the repair it was extracted from _"runs for DISTRIBUTION groups only"_ | **TENABLE.** One classifier, three trigger points, no second policy. Factorisation working as intended. |
| D4 | Decide a group needs recovery | nine call sites of `requestReAdd` - sessionAuth.ts:155/:183/:226, sessionConnection.ts:152, sessionWatchdogs.ts:155, useConversations.svelte.ts:1006, setupMessageHandler.ts:114, actions.ts:169, groupCreation.ts:582, outbox.ts:467 | Yes, by construction: the seam owns the throttle and the not-ready marker, so callers are triggers rather than policies | **TENABLE.** One seam, one cadence, nine reasons to ring it - the design the watchdog docblock argues for at length. |
| D5 | Sweep local groups against the server list | `readGroupSweepSnapshot` + `forgetGroupsAbsentFromServer` (`groupSweep.ts`), called by the connection sync and by `discoverMissingGroups` | n/a since 2026-09-14 | **FUSED 2026-09-14, and it was FOUR divergences rather than one duplicate.** Only the sync refused an empty list, only discovery de-duplicated the rows, only the sync logged a failed fetch, and only the sync printed the reason a group was forgotten. `reconcileAbsentLocalGroup` now has exactly one caller and neither sweep fetches the list itself. P2-2 done. |
| D6 | Enter rung 2 | setupMessageHandler.ts:967 (read side), `recoverForkedGroup` (recovery.ts:697, write side), the watchdog's stuck-gap net (sessionWatchdogs.ts:134), `generation-gap` (setupMessageHandler.ts:991) | Yes. BaseMlsService.ts:2620: _"THE LADDER HAD EXACTLY ONE ENTRANCE, AND IT WAS THE READ SIDE"_ - the write side was added deliberately | **TENABLE.** Four symptoms, one destructive action, and all four route through `forgetGroup` plus the section-2 door chooser. |
| D7 | Answer a `welcome_request` | foreground `handleWelcomeRequest` (actions.ts:750), background `POST mls/push/send-welcome-and-commit` (push.controller.ts:569) | Yes. push.controller.ts:604 calls the background path _"the single chokepoint for the background (push) re-add path - its foreground counterpart enforces the same check client-side in handleWelcomeRequest"_ | **NOT TENABLE AS SHIPPED.** The justification is sound and the implementation broke it: the background half has been returning 400 since `proto` became mandatory. P1-1. |
| D8 | Hold a message back | `!isGroupHealthy` returns retry (outbox.ts:462), `isInEpochGap` inside `canSendInGroup` (groupUsability.ts:61), `epochSendBarrier.ts` | Yes. groupUsability.ts:58: it _"was written inline in the session layer as `isGroupHealthy` and had exactly one caller; the second caller would have re-derived it, and two facts are easy to compose wrongly"_ | **TENABLE.** The extraction is the fix; what is left is the composed predicate and its two named halves. |
| D9 | Two rosters for one group | SQL `dm_device_group_memberships`, Redis `group:members:<groupId>` | `device-group-membership.entity.ts`, since 2026-09-12 | **TENABLE, AND NOW TRUE.** SQL decides the fan-out, Redis decides live routing - different questions, one writer each. Written down 2026-09-12 and **FALSE ON BOTH HALVES when written**: nine call sites moved `status` and only two of them wrote the matching Redis side. Enforced 2026-09-13 by the two fused writers, `activateDeviceMembership` (`sadd`) and `deactivateDeviceMembership` (`srem`). P2-4 done. |
| D10 | Forget a group | `forgetGroup` declared once (`IMlsService`), implemented per platform (Tauri/Web), and reached from **one** place in app code: `dropGroupState.ts` | No | **TENABLE, AND TIGHTER THAN THIS ROW EVER CLAIMED.** Re-measured 2026-09-14: the "six distinct sites" are gone - every reason to forget a group now goes through `dropGroupState`, which is the seam. One WASM primitive, one caller, two platform bodies. The duplicated CONCERN was D5's, and D5 shipped. |

### What closed the rest of the duplicate half (swept 2026-09-14)

The backlog's duplicate-paths table went from five rows to one on 2026-09-14. Two rows shipped; the
other three were artifacts, and an artifact that is merely deleted comes back, so each is recorded
here with what settled it.

**`D3`, `D4`, `D10` - TENABLE, and re-measured rather than re-quoted.** A verdict written against a
tree is a claim about that tree, so all three were run again against `main`:

|       | Claimed                                                               | Measured 2026-09-14                                                                                                                                         |
| ----- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `D3`  | one classifier, three trigger points                                  | holds - `republishStaleBase` (`distributionGroup.ts`) is a nine-line wrapper whose body is `republishBaseIfStale`, the one implementation in `staleBase.ts` |
| `D4`  | one seam, nine reasons to ring it                                     | holds - `requestReAdd` has exactly ONE definition (`recovery.ts:266`) behind its call sites, and it owns the throttle                                       |
| `D10` | six distinct sites in `BaseMlsService`, plus rung 2, plus both sweeps | **tighter than claimed** - `forgetGroup` is declared once, implemented per platform, and reached from ONE place in app code: `dropGroupState.ts`            |

`D9` closed separately as P2-4 on 2026-09-13.

**`D12` and `D13` name rows that do not exist.** This table is `D1`-`D10`. Nothing has ever carried
those two numbers.

**`D8`'s backlog row pointed at "the P1 above", and no P1 preceded it** - the section above it is the
user's own "owed to you" table. `D8` and `R-D8` are REFUTED (recorded here since 2026-10-22, in `CLAUDE.md` before): the send
ledger holds one invariant, and one `runFlush` holds the outbox's eight flush sites. Not to be
re-opened.

**`G-D2`-`G-D8`, `G-D10`, `G-D13`, `G-D14` HAVE NEVER BEEN DEFINED IN THIS REPOSITORY.** Searched
across every commit on every branch: the only line those eleven numbers have ever appeared on is the
backlog row that listed them. The audit that assigned them lived outside the repo and only its
numbering was carried in, so nobody holding the repo could act on them - which is exactly what
`CLAUDE.md`'s "this repository is the only reference" exists to prevent. The rule that cost is in
[durable-rules](../durable-rules-contracts-claims-and-gates.md).

Deleting eleven numbers is not the same as answering them, so the QUESTION they named - _"Graine
entry points, 2 each"_ - was measured instead, and it is closed:

- `enterPrivateSalonGroup` and `ensureCommunityDistributionGroup` are two moments, not two
  implementations: both delegate to the one `ensureDistributionGroupFor`. That convergence IS `G-D1`,
  which shipped 2026-09-13 - _"five call sites, one join, and three copies of the precondition"_.
- The three `forget*` paths work at three different scopes - a community purge
  (`forget.ts`), a workspace's in-memory maps and a session seed cache (`runtime.ts`) - and the
  counterpart relation is documented at each. `forgetGraineSeedCache` overlaps
  `forgetWorkspaceGraineState` by one loop, deliberately and with the reason written down.

What that does NOT establish is that Graine holds no other duplication; it establishes that the
entry points, which is what the row named, are one. A future claim about this module has to arrive
with its own measurement rather than with a number.

**`G-D9` - four rotation reasons for one outcome - CLOSED 2026-09-14 by DELETING the distinction,
not by fusing anything.** The row read "4 -> 1 outcome", which sounds like four code paths to
collapse. There were never four paths: `graineRotationReason` was one function with four returns,
and every caller did the same thing with all four - `if (!reason)` reuse, else mint. So the
question was not "which of these do we keep" but **"what reads the distinction at all"**, and the
answer measured across the tree was: one `console.info`, one docblock sentence, and six assertions
that existed only to pin the four names.

Nothing in this product captures a browser console into a durable log, a report or an upload, so
the reason reached no reader who was not already sitting in devtools when it fired. The docblock's
claim that the `roster` RATE is the alarm for a departure taking a seed out of circulation is
prose naming a mechanism that does not exist - which is the failure `CLAUDE.md` calls out directly:
_a claim that something is watched must name the mechanism that would honour it_. The user's
decision was _"si les 4 raisons ne changent aucun comportement et que personne ne les lira jamais,
on arrete de les porter"_, and both halves of that condition measured true.

`shouldRotateGraineSession` returned a boolean (replaced 2026-10-22 by `graineOutboundVerdict`,
[graine-removal-tracker](graine-removal-tracker.md)). The three triggers and what each one buys are
distinguished in
[channel-encryption section 4.2](channel-encryption.md#42-rotation-does-not-delete-anything), where
a human reads them and can act on them, and that page now also records what it would take to watch
the roster rate if anyone ever should: a counter reaching somewhere a human looks, of which the
return type was only the easy half.

---

## 9. Dead ends - a state with no way out

### What each one actually costs, measured (production, 2026-09-12)

The table below was written from the code. This one was read off production, read-only, on 58 live
groups and 361 accounts - because a dead end with no population is a hypothesis, and four of the
claims in the audit that produced this page did not survive the query.

| Claim                                                 | What production says                                                                                                                                                                                                                                                                            | Verdict                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| DE1/DE2 - a group nobody can repair                   | **0 of 58, re-read 2026-09-14.** The one group counted here on 2026-09-12 has **zero seats**, zero commits, no base and no queued frames: nobody is locked out of it because nobody was ever in it. Three more sit exactly ONE epoch behind, which is a commit that just landed, not a dead end | **REFUTED at this population - and the row was a DIFFERENT defect** |
| DE8 - a `pending` seat nobody honours                 | 91 pending rows, **30** past the one-hour window with no queued Welcome, **all 30 classified `never added`** (zero `kickedAt`), oldest 10 days, **0** past the 14-day purge                                                                                                                     | **REAL, and already reported hourly and swept**                     |
| DE9 - a commit-log hole                               | **18 holes across 11 of 58 groups**, and **every single one is exactly ONE epoch wide** - including epoch 121. Two groups have no commits logged at all                                                                                                                                         | **REAL, 19% of live groups**                                        |
| A tombstoned group still carrying live state          | 1432 tombstoned groups: **0** with an active membership, **0** with a queued message                                                                                                                                                                                                            | **REFUTED - tombstoning is clean**                                  |
| Legacy `queued_message.content` / `type` still in use | 5307 queued rows: **0** with legacy content, **0** without `proto`                                                                                                                                                                                                                              | **REFUTED - the columns are dead and droppable**                    |
| `revoked_device` rows outliving their device          | 240 rows, oldest 2026-06-14: **0** whose device still holds a key package                                                                                                                                                                                                                       | **REFUTED - revocation purges what it bans**                        |
| `keyVersion` / `latestKeyRotationPayload` at defaults | **Re-measured 2026-09-14 over ALL 1490 rows, tombstones included**: `latestKeyRotationPayload` NULL in 1490 of 1490, `keyVersion` at its default in 1490 of 1490. The first reading of the second column was INVERTED - it said "at its default nowhere"                                        | **BOTH COLUMNS DEAD, and DROPPED 2026-09-14**                       |
| `pending_welcome_notify:{userId}` leaking in Redis    | 5 keys, **every one carrying a TTL** (6 h to 22 h). 57 `group:members` sets for 58 live groups                                                                                                                                                                                                  | **REFUTED - in-flight state, not a leak**                           |

**AND THE ONE GROUP NOBODY COULD REPAIR WAS A GROUP NOBODY WAS IN.** Re-reading it two days later
answered a question the first pass never asked: how many MEMBERS does it have. None - no seats, no
commits, no published base, no queued frames, created 2026-09-11 and never updated since. It is a
`POST mls/groups` that wrote its row and then failed to enrol its creator, which is the outcome that
route's own docblock says it avoids by gating BEFORE the write; the gate is real, and two ways to
fail AFTER it were not covered. Made atomic 2026-09-14.

**Nothing would ever have collected it.** `findOrphanGroupIds` asks which groups still own rows while
their `dm_groups` row is GONE - the exact mirror of a group row with nothing under it, and therefore
structurally blind to it. So it was permanent, and it counted as a live group in every query that
counts them, which is how an empty artifact was reported as the product's one unrecoverable
conversation. **A population of one is a population worth opening rather than counting**: the
predicate was right about the columns it read and wrong about what the row was.

**The single-epoch width of every commit-log hole is the finding worth keeping.** Eighteen holes and
not one of them spans two epochs says these are individual commits that failed to be logged, not
ranges lost to an outage - which is a different defect with a different fix, and it is the shape a
count alone would have hidden.

**This page's DE1-DE9 are the Graine subsystem's own dead ends and carry their own numbering.** They
are nine of the items a four-subsystem audit produced, and that whole set was swept against `main`
on 2026-09-12 - eight of its counts came back LARGER than claimed, so **work to the swept numbers,
never to the audit's**: [backlog](../backlog.d/mls-commits-settlement-refusals-and-audit.md#the-mls-audit-items-that-are-still-real-with-their-verified-counts-swept-2026-09-12).
Two of this page's own entries moved in that sweep: the seed minted against an unsettled group can
no longer lose the publish race (`unsettledDistributionGroups` holds it across creation), and
`SCOPE_HAS_NO_DISTRIBUTION_GROUP` is now two codes, `WORKSPACE_`- and `CHANNEL_`-prefixed.

**AND `S-E5`'S PURGE WAS READING THE ONE COLUMN THIS TABLE HAD ALREADY FORBIDDEN IT** - the audit's
_"a `pending` seat nobody honours"_, re-measured and closed 2026-09-14.

The seat is bounded by design: `cleanupStalePendingInvitations` deletes a `pending` device-group row
fourteen days after it stopped moving, and deleting it blocks no recovery - the device keeps its
user-level `dm_group_members` row and rejoins through its queued Welcome or a `welcome_request`.

**The bound held for 90 of 91 seats and could never hold for the ninety-first.** Measured on
production 2026-09-14: 91 pending seats, none created after 09-12, the oldest `updatedAt` sitting
exactly on the fourteen-day boundary - and ONE row created 32 days earlier whose `updatedAt` was two
days old. The purge filtered on `updatedAt`, and `updatedAt` is a TypeORM `@UpdateDateColumn`: it
moves for every write, and the writers are other people's clients - a Welcome being queued, a peer
confirming an invitation, the commit-path activation. That seat's grace window restarted on somebody
else's write, and would have restarted again.

**THE RULE WAS ALREADY WRITTEN, TWENTY LINES ABOVE THE PURGE.** `detectStaleDevices` carries it
verbatim, won by WP-GHOST-1 on this same table when nine devices that no longer existed were kept
`active` for ever by a four-second sync burst that belonged to somebody else: _"a liveness clock must
be written by the thing whose liveness it measures"_. `kickedAt`'s own docblock opens with the same
distinction - _"IT IS NOT A SECOND `updatedAt`, AND THAT DISTINCTION IS THE WHOLE POINT"_. Both
clocks that ask how long a seat has waited read `updatedAt` anyway.

So the row now carries `pendingSince`, written by the transition and by nothing else: a `now()`
default on insert, so no creation path can forget it, and an explicit write in
`deactivateDeviceMembership`, which is what finally gives a demoted device the fresh window the
purge's docstring had been claiming for it. Backfilled from `createdAt`, which retires the
thirty-two-day seat on the next hourly run. The hourly stranded report reads it too - same question,
same seats, and it was making the same mistake.

**AND `S-E1`/`DE4` WAS AN ESCALATOR WALKING A LIST BUILT FOR A DIFFERENT QUESTION** - the audit's
_"a commit-log hole"_, re-measured and closed 2026-09-14.

**The hole itself is dormant and its two exits work.** Measured on production 2026-09-14: 18 holes
across 11 of 58 groups, every one exactly ONE epoch wide, the newest 2026-09-08 - with 638 commits
logged since that date and not one new hole, 3623 in total. The READ side already exits immediately:
`attemptCommitReplay` answers `gapAt`, `setupMessageHandler` reads that as _rung 1 can never finish_
and drops the state on the spot rather than after `EPOCH_GAP_ESCALATION_MS`, the fix the 2026-09-02
incident bought. The WRITE side marks the group in `epochGapRegistry` and leaves rung 2 to the sync
watchdog, deliberately: `catchUpOnRefusedCommit` runs inside `runUnderMlsLock`, which is
**explicitly non-reentrant**, so escalating there would deadlock the whole MLS client rather than
repair anything.

**THE DEAD END WAS IN THE DELEGATION, AND ONLY FOR ONE KIND OF GROUP.** The watchdog took its
stuck-gap decision inside its candidate loop, whose set is conversations plus the not-ready registry

- what a RE-ADD needs. A Graine key-distribution group is in neither, by construction: it is no
  conversation, and it is joined by external commit rather than by a Welcome. It also reaches no other
  exit, because the pipeline branches on `isDistributionGroup` BEFORE both of the sites that call
  `clearEpochGap`. So a refused commit - `reconcileDistributionGroupRoster` removing departed members
  is the ordinary way in - marked the group and nothing ever unmarked it: no clearer, no escalator,
  and `anyEpochGapArmed` true for the rest of the session, which is exactly the cost
  `dropGroupState`'s own docblock names ("keeps the sync watchdog on its fine tick").

Two changes, one statement. `routeDistributionFrame` clears the gap when a commit applies, the
symmetry `handleKnownGroup` has had all along - and only on a commit, since an application message
that decrypts proves nothing about the epoch. And the stuck-gap net now walks the REGISTRY, which is
the set that needs it, instead of a list assembled for re-adds.

**THE TWO KINDS DO NOT SHARE A LADDER, AND THAT IS WHY THE DISCRIMINATOR IS CARRIED RATHER THAN
DISCOVERED.** Handing a distribution group to `recoverForkedGroup` would be worse than doing
nothing: `requestReAdd` asks `getGroupMeta`, a distribution group has no `dm_groups` row, and the
CONFIRMED ABSENT that comes back purges it as a phantom - a community losing every seed it holds on
the strength of a question that was never about it. So the watchdog reads `isDistributionGroup`,
which the service already knows, and gives that group the ladder the Graine loader already uses for
a stale tree: drop the state, external-join at the current epoch, checkpoint. `stale_base` is named
in the log because it is the one outcome no device of ours can repair.

**THE DISCRIMINATOR IS DURABLE SINCE 2026-09-28, BECAUSE THE PIPELINE READ IT BEFORE IT EXISTED.**
`isDistributionGroup` was answered by an in-memory registry that the community loop filled AFTER the
boot drain had run, so every frame of a late community's key group took `handleKnownGroup` and was
parked as `absent-conversation` - a state whose only exit (a conversation appearing) a key group can
never take. Two edges now exist: `hydrateDistributionGroups` (BaseMlsService, called from
`sessionAuth` before `setIsLoggedIn`) restores the stored rows allowlisted by `holdsGroupState`, and
`registerDistributionGroup` / `noteDistributionGroup` exit `absent-conversation` and
`unscoped-distribution-group` for that group through `collectFramesLeftForKeyGroup`. The reason is on
[channel-encryption section 22](channel-encryption.md#22-a-key-groups-backlog-was-refused-on-every-load---the-classification-is-device-state---fixed-2026-09-28).

**A HELD KEY GROUP BEHIND ITS SERVER HAS AN EXIT SINCE 2026-09-28.** Three edges, one gap: the held
branch of `joinDistributionGroup` schedules `verifyDistributionEpoch` (after `whenInitialDrainSettled`);
`routeDistributionFrame` answers `epoch-gap` with `stepDistributionGroup` (one commit, re-try the frame);
both arm the gap and hold it to `distributionGapTarget`, and the commit branch lifts it only there. The
verdict (`caught-up` / `replay-exhausted` / `replay-failed`) reaches `distributionGapListener`: release
the held requests, or rung 2 through `rejoinBehindDistributionGroup` - the watchdog's door too when a
scope names the group ([channel-encryption 22.1](channel-encryption.md#221-a-key-group-behind-its-server-catches-itself-up-and-nothing-is-sealed-while-it-is-behind)).

**AND THAT SECOND PAIR OF CODES IS TWO CORRECT DISPOSITIONS, NOT A DEAD END** - the audit's
`G-E1`/`G-E2`/`DE11`, _"no distribution group for a scope; 403 on one: log and `return false`, no
retry"_, swept 2026-09-14.

A scope with no distribution group is UNREACHABLE BY CONSTRUCTION. `createWorkspace` mints the
community's group and DELETES the community row when the mint fails; `createChannel` does the same
for a private salon, rather than leaving one marked private with nowhere for its seeds to go. Both
unwinds are asserted in `distribution-group.spec.ts`. Measured on production 2026-09-14: **5 of 5
communities hold one, and 0 private salons exist.** If the state ever arose anyway, social-service
logs it at ERROR naming the workspace, which is what makes it findable.

So `return false` with no retry is right, and a retry would be wrong: no amount of re-asking mints a
group whose creation belongs to another path, and a client minting its own would be a FALLBACK - the
community's salons would then be encrypted under a group the server does not name.

The 403 half is the same shape one layer along, and `distributionGroup.ts` already says so at
length: the route authorizes on membership of the scope, so the refusal IS the answer to the
question the join asks. It is logged at a level that accuses - reaching it means the channel DTO
that selected the scope and this route disagree - and it deliberately does not drop the tree,
because dropping key material on one answer is a destructive repair needing its own evidence.

**AND THE AUDIT'S OWN `DE10` - "an undecodable payload is never ACK-able, and the 90-day retention
window is its only terminator" - IS FALSE AGAINST `main` (2026-09-14).** Every path that meets bytes
the decoder refuses acknowledges them: an app payload in `setupMessageHandler` returns `true`, a
distribution frame in `frameHandler` returns normally, which is how `BaseMlsService` is told to
acknowledge, and the channel-event decoder is on a live socket with no queue behind it at all.

**What was true is that nothing asserted any of it**, and the two dispositions are one `return` -
or one `throw` - apart. A future edit moving either would turn one bad frame into a permanent
redelivery loop whose only symptom is a backlog that never shrinks, which reads from the server
exactly like a device with nothing to do. Three tests now hold it, falsified by making each path
withhold the ACK.

**AND `S-E10` WAS TWO CORRECT DECISIONS THAT COMPOSED INTO NO EXIT AT ALL** - the audit's _"base
refresh answering `no_peer_online` persists nothing"_, closed 2026-09-14.

The server's `notifyBaseRefreshRequest` stores nothing for an offline member, and says why: _"a base
refresh is idempotent and cheap, the requester re-asks on its own cadence as long as it still cannot
join"_. That premise shipped 2026-09-04. On 2026-09-12 the client stopped re-asking: `noRepairerAt`
records the refusal against the `baseEpoch/activeEpoch` pair it was proved at and skips the whole
four-call pass while both stand. Each decision is right on its own; together they left the server
storing nothing for a requester that no longer asks.

**AND THE PAIR IS NOT EVIDENCE FOR THE QUESTION THE VERDICT ANSWERS.** The epochs say whether the
GROUP moved; `no_peer_online` says whether any member DEVICE was reachable, and a member connecting
changes that with neither number moving - this page's own rule, a column read for a question it was
not written to answer. The record's docblock knew it and named a second exit: the peer-return edge,
`forgetProvenDeadEnds`. **That edge cannot fire for the population measured.** It hangs off
`onPeersCameOnline`, whose watchlist is assembled by three chat components - `ConversationTile` and
`ChatHeader` subscribe only for a DIRECT conversation's peer, `ChannelMembersList` for an open
channel's members - and `unwatchUsers` stops the poll outright when the set empties. A GROUP
conversation puts nobody on that list, and the production case of 2026-09-12 was a group: `4f87267a`,
`NO_PEER_ONLINE members=1` to twenty-seven consecutive minutes of asks, with three more groups in the
same state since 2026-08-29, 08-30 and 08-31.

The fix keeps the saving and restores the exit. Three of the four calls - the memberships, the
conversation row and the join - really are decided by the pair and stay skipped; the fourth, the
election, is re-asked on the ordinary 60 s cadence, and an election that finds somebody discharges
the record so the next pass runs whole. One HTTP call per minute per locked-out group, against the
four the record was built to save and the zero exits it left. `initializeConnection`'s republish and
the presence edge are both faster when they fire and neither is what makes this terminate.

**AND `DE13` WAS THE SAME DEFECT ONE SCOPE OVER, WITH ITS REPAIR ALREADY WRITTEN** - the audit's
_"leaving a conversation stages no Remove for the leaver's own leaf"_, closed 2026-09-14.

`leaveGroupAndBroadcast` announces `memberLeft`, drops the server registry rows and forgets its own
state. It stages no Remove commit and it CANNOT: a departing member is exactly the party that may
not commit its own eviction. The leaf therefore stays in every remaining member's tree, holding key
material for a conversation its owner has walked out of, and nothing collected it. The only consumer
of `memberLeft` renders a system bubble.

**The mechanism existed, for communities only.** `reconcileDistributionGroupRoster` is exactly this
repair for a community's distribution group, and its docblock carries the whole design: why a
durable DIFF rather than a departure EVENT (_"a departure notice reaches only the devices that are
online when it fires, and only one of them may commit"_), why the roster is the authority on who MAY
read while the tree records who CAN, and why a fetch that threw is not an empty roster. The pure
half, `diffRosterAgainstTree`, was already exported. `strayLeaves.ts` imports it and writes only the
two reads that differ - `getGroupMemberIdentities` against `getGroupUserMembers` - so there is one
diff in the repository, not two.

It runs in `initializeConnection`'s held-group branch, beside `republishBaseIfStale`, which is the
same sentence: that repair _"existed for distribution groups only, and three of those four are
conversations"_. The cost is one roster read per held group per connection, paid deliberately - the
epochs the stale-base repair needs already travel on the group list, a roster does not, and no
weaker discriminator is honest: a member count matches for a group that lost one member and gained
another, which is precisely a tree with a stray in it. Nothing is broadcast, because the leaver
already said so.

| #   | The dead end                                                                            | How it is reached                                                                                                                             | Terminal by design?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DE1 | **`NO_REPAIRER`** - the published base is stale and the server answers `no_peer_online` | `externalJoin` returns `stale_base`, then `sendBaseRefreshRequest` answers `noPeerOnline` (recovery.ts:565-577)                               | **NO, AND IT IS NOW COUNTED.** It is left only when an epoch moves, which needs a holder online - the very thing that is absent. Correctly detected, correctly logged, no exit. `reportSingleHolderGroups` names the population one step from it, hourly (P1-3, 2026-09-12).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DE2 | **A group whose tree NO member holds any longer**                                       | every holder lost its state; the base is stale or absent                                                                                      | **YES WHILE THE BASE IS STALE OR ABSENT, AND IT CANNOT BE OTHERWISE** (corrected 2026-10-31, [mls-availability-no-holder](mls-availability-no-holder.md)). With a CURRENT base an external commit needs no holder - every commit since 2026-10-04 stores the base it creates - so a seated device gets back in (a further device too, since D1). With a stale or absent one, every entry - Welcome, external commit, ReInit, subgroup branching, external proposals - requires a party holding the group secrets. This server holds only ciphertext. A server-side resurrection would be a backdoor, which is why the spec has none. **No production population, and the one candidate was not one.** The group counted at zero holders on 2026-09-12 was re-read on 2026-09-14 and has zero MEMBERS - a creation that failed after writing its row, not a group whose tree was lost. `reportSingleHolderGroups` names any future one hourly at ERROR. |
| DE3 | ~~**`bootstrap_dead_conversation`**~~                                                   | ~~nothing reaches it~~                                                                                                                        | **DELETED 2026-09-12 (P2-1).** It POSTed to `claim-bootstrap` then `reset-epoch`, both routes long gone, and no frontend caller ever invoked it. It was also the last thing in the product claiming DE2 is recoverable, which is the reason it is gone rather than merely unregistered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| DE4 | ~~**The background re-add returns 400**~~                                               | ~~`POST mls/push/send-welcome-and-commit` called `validateCommit` with no `proto`, which the guard at messaging.service.ts refuses~~          | **FIXED 2026-09-12 (P1-1).** The route now hands `proto: body.commitPayload` to `validateCommit`, and `baseEpoch` is required rather than optional - the optional branch broadcast without validating, which is the hole the guard exists to close. Covered by `push.controller.welcome-commit.spec.ts`, which this route did not have.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| DE5 | **An outbox entry held for ever**                                                       | `!isGroupHealthy` holds the entry, and the two permanent dispositions (`group-deleted`, `evicted`) do not cover a group nobody can repair     | **NO, AND HALF OF IT IS FIXED (2026-09-14).** The hold had neither a clock nor a counter: it returned `'retry'` without writing `attempts` or `nextAttemptAt`, so the entry contributed nothing to `scheduleBackoff` and was retried only when something unrelated flushed. Both are written now, through the one `holdForRetry`. **What is still open is the terminal disposition**, and it is open on a QUESTION rather than on work: a group in `NO_REPAIRER` may become repairable the moment a holder comes online, so no count and no clock is a proof that it will not. P2-5.                                                                                                                                                                                                                                                                                                                                                                   |
| DE6 | **`GraineBelowFirstIndexError`**                                                        | a seed handed over mid-session, and messages that precede the floor                                                                           | **YES.** A repair would return the identical seed, so asking for one would loop for ever. The design says so (channelSeal.ts:60).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| DE7 | **The Graine roster is exhausted**                                                      | every member of the roster declined the seed                                                                                                  | **YES, AND IT TERMINATES ON A PROOF** rather than a count or a clock, and it is said out loud.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| DE8 | **A `pending` row nobody honours**                                                      | a seat written with no Welcome queued and no add in flight                                                                                    | **NO, AND THE EXIT IS RECENT.** `readWelcomeOwed` returns `false`, the device serves itself an external join, and the row is named hourly by `reportStrandedDeviceMemberships`. Listed because that report is the only witness.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| DE9 | **A commit-log hole**                                                                   | a commit advanced the epoch with no row; `IDX_mls_commit_log_group_epoch` is UNIQUE on `(groupId, baseEpoch)`, so no later call can refill it | **TERMINAL FOR RUNG 1, BY CONSTRUCTION.** `gapAt` names it and sends the device straight to rung 2 rather than waiting out the clock. The hole never heals; the DEVICE does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

---

## 10. Triage - what is worth a pull request

**The user arbitrates** (2026-09-12: _"Diagramme + triage, puis tu arbitres"_), and each P1 below
was verified by reading the code rather than by taking a search's word. Entries struck through have
since SHIPPED - the date is on each one, and the story is in `CHANGELOG.md`.

### P1 - a broken user-facing path

**P1-1. FIXED 2026-09-12. The background re-add was dead, and it is the path that rescues a
locked-out device.** `POST /mls/push/send-welcome-and-commit` called
`validateCommit({ groupId, deviceId, baseEpoch })` with **no `proto`**
([push.controller.ts](../../../apps/chat-delivery-service/src/controllers/push.controller.ts)), and
since `proto` became mandatory
([messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts))
every such call threw a 400 **before the Welcome was sent** - on the FCM-woken path by which a phone
rescues a device that cannot join by itself. The guard's own comment asserted _"the only caller,
`submitCommit` in `frontend/src/lib/mls-client/mlsDeliveryApi.ts`"_: it enumerated the consumers that
MENTION the seam, not the ones that reach it, which is exactly what the repo rule about auditing a
seam's consumers exists to prevent.

The route now passes the commit as `proto`, and **`baseEpoch` is required** rather than optional.
The optional branch meant _broadcast without validating_, which advances the real MLS epoch while the
commit log gains no row - the permanent hole DE9 describes. It was not a compatibility shim: the
native JNI has returned `baseEpoch` since 2026-06-26, before `v0.10.0`, and the client floor is
0.14.0, so no client that can reach MLS at all could omit it. **The route had no test**;
`push.controller.welcome-commit.spec.ts` is that test, and it fails against the code this fixed.

**P1-2. FIXED 2026-09-12. `sendWelcome` demoted an active membership while telling Redis to keep
routing to it.** [messaging.service.ts](../../../apps/chat-delivery-service/src/services/messaging.service.ts)
upserted `status: 'pending'` with `skipUpdateIfNoValuesChanged` - which does NOT protect an `active`
row, because the value CHANGES - and then `sadd`ed the device into `group:members:<groupId>`. SQL
said `pending`, Redis said routable, and the SQL fan-out (`WHERE status = 'active'`) dropped it. The
comment directly above the write said _"Upsert DeviceGroupMembership to active"_. Reachable through
the roster disagreement `recoverRosterDisagreement` exists for.

**Two writes, two fixes, and the second is the one that restores an invariant the code already
declared.** The conflict clause now overwrites `kickedAt` and nothing else, so a Welcome cannot
demote - only `activateDeviceMembership` moves that column. And the `sadd` is **deleted** rather
than corrected: `sendMessage` states that `group:members:` is OWNED by `activateDeviceMembership`,
which writes it at the pending->active transition, and that its own reconciliation firing at all
"means an owner did not write". `sendWelcome` was a second writer of that set, announcing a device
as routable one line after recording that it had not joined - and the gateway both broadcasts from
that set and ELECTS an answerer for `welcome_request` out of it, so a device holding no group state
could be picked to serve one. Nothing replaces it: a device the Welcome has not reached cannot
decrypt a broadcast; what it can open is queued for it from the epoch its admitting commit
recorded ([channel-encryption section 20](channel-encryption.md)), and `activateDeviceMembership`
adds it to the set once it has joined. `sendWelcome` had no test; it has one now.

**P1-3. MEASURED AND REPORTED 2026-09-12. `NO_REPAIRER` has no exit, and nothing counted how many
conversations were in it.** `reportStaleExternalJoinBases` (shipped in #526) finds stale BASES. It
does not find the population that decides availability, which is groups with **fewer than two
independent tree-holders**: a DM with one live leaf is one uninstall away from DE2. A predicate that
named the last incident is not the predicate that names the next one.

**The population was measured on production before the predicate was written**, because its shape
decided the predicate's shape. Of **58 live groups**:

| Holders (distinct users with an `active` device) | Groups |                                                                                                                        |
| ------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| 0                                                | 1      | **NOT DE2 - re-read 2026-09-14 and it has no members at all**, a failed creation rather than a locked-out conversation |
| 1                                                | 9      | one uninstall from DE2                                                                                                 |
| 2 or more                                        | 48     |                                                                                                                        |

**And the naive predicate was wrong, which only the measurement could have said.** Five of those ten
have fewer than two rows in `dm_group_members` - the authoritative answer to who is a member - so
they are one-person groups and orphans, not conversations. Reporting them would have made half of
every line noise. The shipped predicate requires `>= 2` user-level members, and it names **five real
conversations, one of them at epoch 284 with six devices sitting `pending` on it**.

`reportSingleHolderGroups` runs hourly beside the other three reports. It WARNs at one holder, where
there is still something to do, and ERRORs at zero, where there is not - each conversation once per
holder count since 2026-11-13 ([each item is accused once](../services/chat-delivery-mls-reports.md#accusation-ledger)). **It repairs nothing,
because nothing can**: DE2 - no holder while the base is stale or absent - is terminal by RFC 9420
construction, so the only useful moment is before it, and the only thing a server can contribute is to say which conversations are near it.

#### THE REPORT WAS READ, TEN DAYS ON (2026-09-22), AND IT SAYS THE LEVER WORKED

The entry that parked this said _"nothing here is to be built before the next report is read"_, and
named which lever to read first: **land the Welcomes that are already owed**, because the six
devices sitting `pending` on the epoch-284 DM would each become a second holder, and whether they
had been starved by the background re-add returning 400 (fixed 2026-09-12) was measurable rather
than arguable. Ten hourly reports were read on 2026-09-22 and the figure re-derived directly against
production with the report's own query:

|              | 2026-09-12                        | 2026-09-22 |
| ------------ | --------------------------------- | ---------- |
| live groups  | 58                                | **100**    |
| zero holders | 1 (refuted - not a group)         | **0**      |
| one holder   | 9 named, **5 real conversations** | **1**      |
| two or more  | 48                                | 88         |

**Five real one-holder conversations became one while the estate nearly doubled**, and the epoch-284
DM is not among them - its pending devices landed. The lever was the right one to read and it needed
nothing built. No ERROR line has been emitted at all: the zero-holder half has no population.

**AND THE ONE THAT REMAINS IS NOT THE SHAPE THIS SECTION ASSUMED.** It is a two-member group at
epoch 2, and its two `active` device rows are two BROWSERS OF THE SAME USER - which is what
"distinct users holding a tree" was written to catch, and does. The other member has a seat in
`dm_group_members` and **no MLS device anywhere on the estate**: no key package, no device
membership, no push token. Nobody lost a tree here. Somebody was added to a conversation they could
never receive a Welcome for.

**So the remaining population of this row is a DIFFERENT defect wearing its clothes**, which is the
second time that has happened to this row - the zero-holder candidate of 2026-09-12 was also
something else. A count of holders cannot tell "a member who left" from "a member who never
arrived", and both render as one holder.

**Decided by the user, 2026-10-04: nothing is built for the one-holder conversation.** One conversation on the whole of production (measured 2026-09-22) does not pay for a mechanism, and a destructive control gated on a server count would be a fallback path. The hourly report keeps naming the conversations and repairs nothing; **reopen only if its count rises**. DE2 (no holder, base stale or absent) stays terminal by RFC 9420 construction.\n

#### A SEAT WITH NO CLIENT BEHIND IT - THE FIRST REAL ONE, AND THE POPULATION IS TWO (2026-09-22)

The placeholder-seat question had never had production evidence: the three identities previously
cited as its instances were **this campaign's own mention fixtures**, named on 2026-09-07. Swept
estate-wide - every seat in `dm_group_members` of a live group whose user has no row in
`key_package` at all - the population is **2**, and they are not the same thing:

| Joined     | Group                                      | What it is                                                                                                                                                                  |
| ---------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-10 | 2 members, epoch 2, one other user holding | **A REAL LOCKED-OUT SEAT.** A member of a real two-person conversation who has never had an MLS device, so no Welcome could ever have been produced for them                |
| 2026-09-11 | 1 member, epoch 0, no devices at all       | **NOT ONE.** A brand-new account that created a group the same day and never enrolled a device - the failed-creation shape, and it predates the atomicity fix of 2026-09-14 |

**THE DATE ON THE REAL ONE IS THE POINT.** `userHasMlsDevices` - the guard whose entire job is to
refuse an invitation to a user with no MLS device - was a **constant `true`** until 2026-08-19,
because the call behind it 404'd and the failure read as success
([api-surface](api-surface.md#internal-cross-service-calls)). The seat was taken on **2026-08-10**,
inside that window. Not a proof, but the only candidate cause that fits, and it is checkable: the
sweep finds **no real case after the guard was fixed**. The 2026-09-11 row is self-inflicted and
locks nobody out.

So the guard holds, this is residue, and **the residue is one seat**. What it cannot say is whether
the MLS tree still carries a leaf for that member - only a holder's client can, and a server that
holds ciphertext never will. Removing it is a client action inside a real student's conversation and
is nobody's to take from here.

#### AND THE QUEUE IS NOT A BACKLOG OF THE DEAD, WHICH IS WORTH KNOWING BEFORE SOMEBODY SWEEPS IT

Measured the same day, because a month-old frame on the one-holder group invited the question:
`queued_message` holds **15 087 frames for 204 devices across 90 groups**, oldest 2026-07-28.

- **Every one of them targets a device that still holds a key package.** Not one frame is addressed
  to a device the estate has forgotten, so there is no retention debris to sweep.
- **73% of it was written in the last two weeks** - 9 058 in the week of 2026-09-14 and 2 014 in the
  week of 2026-09-21. Only **461 frames are older than 30 days**.
- The depth is concentrated rather than uniform: 97 devices carry fewer than ten frames, and 72
  carry a hundred or more, which is 90% of the total. 4 073 of the frames are commits.

That is what a store-and-forward queue for currently-offline devices looks like, not a stuck one.
**The worry is refuted, and `cleanup.mjs` continuing not to sweep `queued_message` is correct.**

### P2 - correctness

- ~~**P2-1. Delete `bootstrap_dead_conversation`**~~ **DONE 2026-09-12.** The command, its module, its `use` and its registration are gone; `ForegroundCritical` and `write_mls_state_blob` each keep other callers and stay. `force_create_group` did NOT - it kept a WASM export and an `MlsManager` method, but no production caller above them, and it was deleted with `drop_group` on 2026-09-12 ([mls-desync-prevention](mls-desync-prevention.md#6-client---there-is-one-way-to-create-a-group-and-it-recovers-orphans-itself)).
- ~~**P2-2. Collapse D5**, the two group sweeps, into one predicate with one implementation.~~
  **DONE 2026-09-14.** The row said "two copies of one predicate"; converting them found that the
  two had drifted apart on **four** axes, and the most important one was DESTRUCTIVE. The sync
  refuses to read absence off a list that came back EMPTY while the device holds trees - an account
  with live MLS state always has `dm_group_members` rows server-side, and leaving or deleting a
  group drops the local tree in the same breath, so "empty list, local trees" is a transient answer
  rather than a state a user can reach. **Discovery had no such guard**, and its own per-group
  answer is the destructive branch: `dm_groups row alive, naming no distribution scope, absent from
  our group list` - a reason citing a precondition the caller had not established. A single empty
  200 would have forgotten every tree the device held. `initializeConnection` asserted in a comment
  that its twin carried the same guard; it did not, and that sentence is how the divergence lasted.
  The other three: only discovery de-duplicated the server rows (and its comment said "keep first
  occurrence" while `new Map` kept the LAST), only the sync logged a failed fetch (`catch {}` on
  the other side), and only the sync printed the `reason` with the removal - the one sentence a
  reader reaches for when a group is gone and nobody knows why.
- **P2-3. Graine has no wiki page**, for roughly forty code files. `channel-encryption.md` is the protocol; the seeds, the sessions, the repair walk, the roster reconcile and the retention sweep have no reference page.
- ~~**P2-4. State the SQL/Redis roster invariant** (D9) where a reader will find it, and assert it in a test.~~ **DONE 2026-09-12, with P1-2** - the invariant is in the `DeviceGroupMembership` docblock (one writer for `status`, one for the routing set, and `sendWelcome` is neither) and asserted by `messaging.welcome-membership.spec.ts`. Two rosters with no written invariant is how P1-2 shipped. **AND WRITING IT DOWN DID NOT MAKE IT TRUE**: three paths wrote `active` and four wrote `pending`, half of them touching no routing set at all, for the day the sentence stood as an assertion. S-D1 and S-D2 fused them on 2026-09-13; `messaging.one-active-writer.spec.ts` and `messaging.one-pending-writer.spec.ts` are what now hold it. A stated invariant with no single writer behind it is a comment, and this is the second time that lesson was paid for on this table.
- **P2-5. Give the held outbox entry a terminal state** (DE5), or a report naming entries held beyond a threshold. A message held for ever looks, from the outside, exactly like one delivered.

### P3 - hygiene

- ~~**P3-2.** D1's four routes writing one column. One route, three callers.~~ **DONE 2026-09-14,
  BY REFUTING THE PRESCRIPTION.** Measured against `main` before touching anything, and "one route"
  is the wrong shape: the four doors differ in AUTHENTICATION - a JWT session, a PushSecret held by
  a native handler the WebView cannot reach, an internal service secret - and in what each owes its
  caller. One route accepting three authentication mechanisms is a fallback path with a different
  name, and it would hand the internal publisher a door it must not have. What WAS duplicated is
  the check every door had to remember, and remembering is not a mechanism. Detail below.
- ~~**P3-3.** This page is the first mermaid in `docs/`. If more follow, the convention is the one
  here: `stateDiagram-v2`, and a `file:line` on every transition.~~ **AMENDED 2026-09-14, BY
  MEASURING WHAT THE CONVENTION PRODUCED.** `stateDiagram-v2` stands. **The `file:line` half does
  not**: all eleven of this page's line numbers were re-read against `main`, and **four were wrong** -
  `messaging.service.ts:757` landed in `deliverQueuedFrame` while the sentence was about
  `sendMessage` (off by 1100 lines), `:742` landed in `presenceKey`, `:1507` in `getCommitsSince`
  while the `{ stored: false }` it described is in `putGroupInfo`, and `BaseMlsService.ts:3033`
  landed on `refreshGroupInfo` - the minter the section above it discusses - while its own sentence
  was about `externalJoin`. A fifth, P3-1's, had been fixed in #571 and its number moved with the
  file.
  **None of that fails anything.** A line number stays inside the file, so it keeps resolving and
  keeps looking right; it just stops pointing at what was meant, and the reader who follows it
  learns something false about code that is correct. **So the convention is now `file` plus the
  SYMBOL** - a name a rename has to touch every caller to change, and one a reader can search for
  when it does move. Every pointer on this page was converted.

## A bundle of pure declines goes out as key material (decided by the user, 2026-10-10)

It used to be `DELIVERY.transport` on the argument that a decline carries no seed and restates a fact the requester could derive. The argument was false for the one fact a decline carries: "I do not hold it" is what sends the requester to the NEXT member, and a decline dropped for a recipient presence reports offline (a cold start asks before it has a socket, the COMM-18 shape) stranded the session for good, because nothing re-asks. **Every answer to a seed request is now ONE message, `DELIVERY.keyMaterial`, whatever it carries** - same delivery, same retry, same heal as a seed; no fourth `DELIVERY` combination was needed, so the wire is unchanged.

- **Old clients need no shim, and no `legacy-compatibility` entry.** The flag is read by the server only; an old client decodes a `graineBundle` the same whichever way it arrived. A decline already in flight as transport is simply dropped as before. An OLD requester has no request-id check, so a decline replayed from the log after `forgetAskedSession` can DELAY it (one member struck early), never strand it.
- **A durable decline can be REPLAYED from the distribution group's log**, so the requester binds each decline to the request it answers: `askedRequest` in `repair.ts` holds the id of the ask in flight per session, and `noteSeedUnavailable(session, answerer, requestId)` ignores any other id (a past walk, a superseded ask after an epoch change) and any decline not from the member the ask was addressed to. Idempotence comes from that id and the per-member `declined` set, never a clock. The id is recorded BEFORE the send, because the answer can land before `sendMessage` resolves.
- **Cost accepted:** a few bytes per decline in the capped per-group log. Tests: `frameHandler.test.ts` (a pure decline is durable), `repair.test.ts` (`noteSeedUnavailable`: foreign request id, double delivery).
- **Unproven:** the full chain on a real cold-starting device (decline reaches a socketless requester, the walk moves on) was not run on a harness.
