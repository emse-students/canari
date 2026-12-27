# chat-delivery: the background Welcome and how a Welcome travels

## Purpose

How a killed Android phone answers a `welcome_request_pending` push by adding a newcomer without the
app open, what the server answers it, and how a Welcome reaches the newcomer. The foreground add
is [mls-protocol](../protocols/mls-protocol.md) (see below); the push transport is [chat-delivery](chat-delivery.md).

## Where it lives

| What | Where |
| --- | --- |
| The background route | `POST mls/push/send-welcome-and-commit`, `apps/chat-delivery-service/src/controllers/push.controller.ts` (`BackgroundWelcomeAnswer`, `backgroundWelcomeRefusal`) |
| The commit gate and the Welcome store | `validateCommit`, `answerIfAlreadyAccepted`, `sendWelcome`, `lockWelcomeSeat` in `services/messaging.service.ts` |
| The foreground commit route | `POST mls/commit` in `controllers/messaging.controller.ts` (`foregroundCommitBody`) |
| Ending a membership | `endDeviceMemberships` in `utils/group-membership.ts` |
| Push carriage decision | `decideProtoCarriage`, `inlineProtoBudget` in `services/push-payload.ts` |
| The phone side | `CanariFirebaseMessagingService.kt` and `push/BackgroundWelcomeAnswer.kt` under `frontend/src-tauri/gen/android`, `commands/mls.rs` and `mobile/background.rs` under `frontend/src-tauri/src` |

## How it works today

**The route's answer is typed.** `201 {status: 'accepted', newEpoch}` after the commit gate accepted;
`409 {status: 'rejected', reason, currentEpoch?}` otherwise. Reasons: `epoch_mismatch`,
`concurrent_commit`, `not_a_member`, `awaiting_admission`, `welcome_target_unknown`,
`welcome_target_not_member`, `admit_redundant`. The phone branches on the token, never on prose.

**The commit and its Welcome are one transaction.** The route hands the Welcome to `validateCommit`
(`ValidateCommitBody.welcome`). The gate holds its target to the bar of `sendWelcome` (a registered
device, on the roster or entitled by social-service) before the epoch moves, writes the Welcome row in
the advance's own transaction and delivers from that row. A failed realtime delivery costs nothing:
the row is the delivery and the device takes it on its next pull. `POST mls/commit` passes its body
through the allowlist `foregroundCommitBody`, which passes a `welcome` only for the ONE device `admits` names.
The new epoch's base (`groupInfo`) travels with the commit and is published in the same transaction.
`validateCommit` fans an accepted commit out itself; the route does not broadcast it again.

**Two refusals come before the gate**: the membership guard (`not_a_member`) and the link ask
(`awaiting_admission`). Both first ask the commit log whether these exact bytes were already accepted
at this base from this device (`answerIfAlreadyAccepted`); if so the route answers `accepted`. Any
other re-add of a removed user, and any push answer to a link's ask, is still refused there.

**The phone stages, then settles.** The phone writes the Add as a staged commit in `mls.bin`
(`add_members_recorded`) before the commit leaves, then:

- `accepted` merges the stage; a typed `rejected` clears it (except `concurrent_commit`, left for the
  foreground, because the lock may be this commit's own first copy);
- a transport failure, a 5xx or an untyped 4xx other than 400 and 413 is `unknown`: nothing is settled
  and the stage is left for the foreground, which resubmits the recorded commit (the gate answers an
  accepted one `duplicate`), merges, then sends the Welcome its record owes
  (`settleUnresolvedCommits` in the frontend MLS client);
- only a COLD process stages or settles (owner, 2026-12-19: this stays,
  [decision](../decisions/2026-12-19/a-warm-phone-keeps-an-admission-for-the-next-open.md)). If the
  foreground manager is loaded in the process (`live_manager_in_process`) the prepare refuses
  `warm-process` and sends nothing, and the request is KEPT ([below](#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19));
  the newcomer also re-asks every 60 s while its app is open (`requestReAdd`);
- the KeyPackage is bound to the requester the push named; a package naming another device or an
  unpinned key is refused before anything is staged (`identity-mismatch`, `signature-key-changed`);
- **the background catches a stale group up only within the past-epoch window** ([below](#a-stale-base-is-caught-up-in-memory-within-the-past-epoch-window-2026-12-24));
  an `epoch_mismatch` the catch-up did not prevent, with the server ahead of the base, is memoised
  (`welcome_request_stale.json`, keyed by the digest of `mls.bin`), and so is a refused target; any
  write to `mls.bin` lifts the memo.

A group holding an unsettled stage is not answered again (`commit-pending`), and the native send
refuses it typed, so the foreground settles first.

### A request that could not run is kept, never dropped (2026-12-19)

Two refusals of `processWelcomeRequestBackground` say nothing about the request, only about this phone
right now, and used to end the wake ("left to the foreground", which a phone with no app to open never
reached: Mi 9T, 42 groups, 6 admitted in the best run). `AdmissionHold` (`push/AdmissionHold.kt`, JVM
tested by `AdmissionHoldTest`) classifies them where they are decided:

- `warm-process` from the pre-lock read, and a server NEVER REACHED (`AddLockAnswer.Unreachable` at the
  lock, `ServerFetch.Unreachable` at the key-package fetch, now typed at the throw like the lock's) keep
  the request. A held lock, an HTTP answer, an answer without a package and every other token still end it.
- A kept request is an ENVELOPE WAKE in the held store (`HeldFrames.wake`, silent, one per group and
  requester: the newcomer's minute-by-minute re-ask replaces the older copy). It is `HELD_FOR_EVENT`: no
  replay job, because a job would run at once and meet the same fact. Its replay is an EVENT: a push, the
  network recovering (an unreachable hold arms `watchRecovery`), the app leaving the front, the next process.
- A warm hold carries the process run that refused it (`_coldOnlyRun`): that run does not even fetch it
  again (`Replay.COLD_ONLY`, kept, never stops a pass), a new process does and admits it cold. Opening the app
  leaves it held, and its replay then finds the request already answered (`already-member` and the like).
- **Also kept:** the app opening between the pre-lock read and the prepare (the prepare answers `warm-process` or
  `foreground-active`), the MLS state lock not acquired, and a run that THREW. A throw is counted on the copy
  (`_failures`, durable) and bounded: after `MAX_FAILURES` (3) the copy stays held but is no longer replayed
  (`Replay.EXHAUSTED`, said once at ERROR), the app's open admits it, and the app's PROVEN session (`sessionProven`, the same proof as a drawn wake's) removes it - it is the one silent wake that proof clears. An exhausted copy starts no pass and keeps no job alive (`replayableWakesHeld`). The count is throws IN A ROW: a run that ended without throwing resets it. No clock anywhere.
- **One run per held copy (the herd guard).** Every push starts a pass that finds the same copies still held;
  a copy a run holds on the lane is claimed per process run (`AdmissionHold.InFlight`, taken where the request is
  handed to the lane, released in the run's `finally`) and skipped by the pass (`Replay.IN_FLIGHT`): 42 copies
  and a burst of pushes queue 42 runs, not 42 per push (the shape Android killed the process for,
  `runSerializedWithWakeLock`). A claim dies with its process run, like a draw's. A pass that skipped a claimed copy owes it one more pass when the run ends (`InFlight.release`), so a network recovery used up on a copy the lane still held is not lost. **Extra passes terminate by proof:** a pass of source `in-flight` (the one a release starts) never notes a skip, so it owes no further pass - extra passes <= event passes (two copies whose runs both end in a hold would otherwise feed each other for ever). The check and the note are ONE step under one lock (`skipIfClaimed`), so a release cannot land between them. A lane whose executor refuses the task gives the claim back through the same release (`onRefused`, caught only at the executor's `execute`).
- **The newer ask wins by arrival order, not by the order the runs end in** (`_askOrder`, the durable hold
  counter stamped where the envelope is dispatched and carried through a replay): an older run ending last cannot
  replace the newer copy, whose envelope may be the only one the server still holds.
- **"Never lost" covers replays.** A request whose run is killed before it holds (the process dies mid-run) or
  that came without an envelope (a full push) has no copy; it is re-asked by the newcomer's own cadence
  (`requestReAdd`) and by the pending list the app reads at its open. What this entry closes is the phone
  DECIDING to drop a request it could have kept.
- **The lane owns the end.** The dispatch of a welcome request settles nothing (`EnvelopeRun.HANDED_TO_LANE`,
  `Replay.ON_LANE`): the run settles the held copy when it is done and keeps it when it could not run, so a
  lane that dies mid-run leaves the request held. The envelope id rides with the map for this type only
  (`WakeAnswer.carriesEnvelopeId`); a full push has no envelope and nothing to keep (said at WARN).

### A stale base is caught up in memory, where no queued frame is stranded (2026-12-24)

A cold phone behind its group applies the missed commits in memory before the Add, only where no frame still queued for the app would be stranded, the bound read from the server's queue: [the catch-up page](chat-delivery-mls-background-admission-catch-up.md#a-stale-base-is-caught-up-in-memory-where-no-queued-frame-is-stranded-2026-12-24).

**Welcomes die with the membership.** Every path that ends a device's membership deletes the Welcomes
queued for it in the same transaction, through `endDeviceMemberships`: member removal or self-leave,
key-group eviction, account erasure, a deleted, revoked or collected device, `DELETE
mls/device-memberships/...` and `mls/groups/:groupId/force_leave`. Not on a kick back to `pending` and
not on the stale-pending purge: there the person stays on the roster and the queued Welcome is owed.

**A removal and a Welcome store serialise on the target's roster row.** `addGroupMember` and
`removeGroupMember` take the group seat lock, then `dm_group_members`, then the interval, queued
Welcomes and device rows, in that order. Both Welcome stores (`validateCommit` and `sendWelcome`'s
`enqueueForLiveGroup`) re-read the target's `dm_group_members` row `FOR SHARE` before writing
(`lockWelcomeSeat`): a removal that committed first refuses the store `welcome_target_not_member`, a
store that got there first has its Welcome deleted by the removal. A key-distribution group has no
roster row here, so its target is checked by the entitlement read.

**A Welcome is carried by reference.** `decideProtoCarriage` returns a typed `ProtoCarriage`:
`inlined` (fits the FCM 4096 B data map), `by-reference` (every Welcome, and key material over the
budget, reason `welcome` or `key-material`, debug line), `long-frame` (a message too long even beside
empty names, debug), `over-budget` (would have fit with empty names: the fixed fields grew, WARN),
`empty`. The Android reader fetches the whole bundle (ciphertext and ratchet tree) through
`/api/mls/push/fetch-proto` by `queuedMessageId` whatever the push inlined, and the iOS notification
extension processes no Welcome.

### The commit gate refuses a member commit that strands the committer's own queue (2026-12-24)

**Why.** The committer is at `G` and opens frames sealed at `G`, `G - 1`, `G - 2` (`MLS_MAX_PAST_EPOCHS = 2`);
after its commit it is at `G + 1` and opens `G + 1`, `G`, `G - 1`. A frame still queued for it at exactly
`G - 2` is readable now and lost by its own gesture, which no peer can repair (principle 2). A frame older
than that is already lost and no commit changes it, so it is not counted (the same condition as the
background Add's `strands_a_queued_frame`). The background Add reads the queue before it builds
([above](chat-delivery-mls-background-admission-catch-up.md)), but a peer can send inside the commit's round
trip, and a foreground commit never read it.

**Mechanism.** `validateCommit`, for a MEMBER commit only, calls `judgeQueueAgainstCommit` INSIDE the advance's
transaction, right after the statement that writes `activeEpoch`. That statement's row lock on `dm_groups`
conflicts with the `FOR SHARE` every send takes there (`enqueueForLiveGroup`): a send already past it has
committed and is visible to the read (a new statement, READ COMMITTED); one not yet there waits for this
transaction and then meets the new epoch. The Redis `mls:commitlock:<group>` is NOT what orders sends -
only `validateCommit` takes it. The read is `queuedFrameEpochsOf(group, committer, device, manager)` (header
only, capped at 128 rows, on the `(recipientId, deviceId)` index) and the pure `framesStrandedByCommit`.
A hit throws the typed `QueueWouldStrand`, which rolls the advance back and answers `{accepted: false,
reason: 'queued_frame_would_strand', currentEpoch}` (409 `rejected` on the background route): no epoch
moved, no log row, no fan-out. WARN names the stranded epochs and the unread count. An external commit is
exempt (fresh state). A queue that cannot be read in full (an unreadable header, more than 128 rows) is an
unknown bound and is refused like a known one.

**What it covers, exactly.** The frames queued when the advance takes the row lock. A frame of `G - 2` that
arrives AFTER the commit was accepted is the send side's `STALE_EPOCH_FRAME` case: reported to its sender,
never refused here.
A `G - 2` frame queued between the drain and the flagged retry is accepted away too, logged at WARN
(`ACCEPT after drain`).

**Refused once, accepted after a drain (liveness, principle 1 before 2).** A client that drained its queue
and builds the commit again sends `afterDrain: true`; the gate then ACCEPTS and logs the epochs it lets
go at WARN (`ACCEPT after drain`). What a drain cannot clear - a frame the client keeps unacknowledged on
purpose (an absent conversation, a failed dispatch, a full kept-frames store), a row that is never
served - must never hold a Remove, a device revocation or a key update hostage. The flag is safe to
trust: the gate only protects the committer's OWN frames, so it can only cost the device that sets it.
The unknown queue follows the same path.

**Clients.**
- Web and foreground native: `BaseMlsService.runCommitTransaction` (the one door of every Add, Remove,
  revocation, key update and batched commit) reads the typed refusal (`isQueueStrandRefusal`, by
  `reason`), releases its hold, drains (`fetchPendingMessages([group])`, `waitForGroupQueueIdle`, then the
  ack chain `announceAck([])`: orderings, no clock) and builds the commit again ONCE with
  `CommitTransactionOptions.afterDrain`, carried as `CommitSubmission.afterDrain` and the 9th argument of
  `submitCommit`, never written into a stage's record. A drain that fails hands the first refusal up; a
  second refusal (reachable only against an older or misbehaving server) is handed up typed, never looped on. A
  resubmission rebuilt from the stage's record (`settleUnresolvedLocked`, `settleUnresolvedCommitFromLog`) carries no
  `afterDrain`: it can be refused again, its stage is cleared and the gesture is lost, never a fork. A batched commit retries itself, per entry, once.
- Background Android: `BackgroundWelcomeAnswer.Refusal.QUEUED_FRAME_WOULD_STRAND` clears the stage with no
  record of a target or a stale base; the app's open drains and admits (no `afterDrain` from a push).

**Tests.** `messaging.commit-log.spec.ts` (refuse at `G - 2`, not at `G - 3` or `G - 1`, read after the
epoch write through the transaction manager, `afterDrain` accepts and warns, unknown queue refused then
accepted, external exempt, asked after the epoch gate), `mls-frame-epoch.spec.ts`,
`messaging.controller.commit-fields.spec.ts` (the flag passes only when exactly `true`),
`push.controller.welcome-commit.spec.ts`, `BaseMlsService.refusedCommit.test.ts` (drain order, flagged
rebuild, Remove through with an unackable frame, the real ack chain behind an in-flight drain ack, batched
retry, second refusal typed, failed drain, no drain for other refusals), `BackgroundWelcomeAnswerTest.kt`.
The read is served by `IDX_queued_message_queue_epoch` on `(recipientId, deviceId, groupId, createdAt)` (migration `242`, built `CONCURRENTLY`, additive, idempotent): one group's frames of one device are an index range scan already in order, whatever the length of the rest of the device's queue (before it the read walked the device's rows of every group through the `(recipientId, deviceId)` index). Proven by `messaging.queue-epoch-index.integration.spec.ts`, which EXPLAINs the read on a 25000-row queue and fails without the index. Kept on a measurement of production (read-only, 2026-12-24): `queued_message` holds 68,493 rows (1.4 GB) across 563 devices, the longest queue is 8,691 rows for one device and p99 is about 1,100, so the read really does walk thousands of other-group rows on a long queue, in every commit's transaction.

## The foreground Add rides the same door (1.12.6)

A foreground Add of ONE device sends its Welcome in a second request, so the `pending` seat has none
queued meanwhile (read as lost: `admit_redundant`). The SERVER accepts it inside the commit from 1.12.6;
the CLIENT sends it from the next stable (`INLINE_WELCOME_ENABLED`, off):

1. **Compose** (`composeSubmission`, from the record, so a resubmission is the same bytes): one
   admitted device and a Welcome give `welcome = { userId, deviceId, payload, ratchetTree }`; the tree
   is read from the staged base of epoch + 1 (`groupInfoRatchetTree.ts`, pinned equal to the merged
   tree by `mls-core/tests/staged_base_carries_the_welcome_tree.rs`). Other shapes send none.
2. **Gate**: a person this commit enrols is not on the roster yet, so the pre-check skips the roster
   and the seat is read right after the enrolment, in the transaction. A refusal first asks whether
   these bytes were already accepted (`duplicate`). One transaction writes the epoch, seat and row.
3. **Merge**: the client compares the exported tree with the stored one (ERROR on a difference). The
   later `sendWelcome` finds the row by payload, repairs a differing tree, and answers.
4. **Rollout, two stables**: an old server answers an untyped 400 to `welcome` and store builds reach
   users first, so the server ships first and the switch follows
   ([entry](../backlog.d/mls-inline-welcome-client-switch-on.md), pinned by a test).

## Rules in force

- A Welcome is stored in the transaction that advances the epoch, because a commit without its Welcome
  leaves the newcomer in the tree unreachable and every holder answers `already-member`.
- The phone merges a staged Add only on `accepted`, because guessing either way forks its state from
  the group.
- Only 400 and 413 clear a stage among untyped statuses, because they refuse the bytes and so every
  wire copy alike; Android silently retries a POST, so any other status may describe a copy.
- Only a cold process stages or settles, because a loaded foreground manager would overwrite the stage
  at its next checkpoint while the server holds the commit.
- A membership-ending path deletes the device's queued Welcomes in its own transaction, because a
  device pulls its queue whatever the roster says and would enter the epoch the Welcome was built for.
- The helper `endDeviceMemberships` refuses an empty `userId`, and an empty `deviceId` or `groupId`
  when the scope names one, because a criterion left out of a delete widens it to every row.
- A Welcome is never inlined, because the ratchet tree never rides in the push and the reader fetches
  anyway.

## How to verify

- `push.controller.welcome-commit.spec.ts`, `messaging.welcome-membership.spec.ts`,
  `messaging.welcome-wake.spec.ts`, `members.controller.lock-order.spec.ts` (reads the lock order off
  the generated SQL; it proves the order, not the wait), `push-payload.spec.ts`,
  `queuedDelivery.onePolicy.spec.ts`.
- Logs: `[BG_WELCOME][<trace>]` in the route; `[PUSH_WAKE] served queued=...` on a fetch.
- Phone side: the JVM tests of `BackgroundWelcomeAnswer` and the Rust tests under
  `frontend/src-tauri/src/commands/mls.rs`.

## See also

[chat-delivery](chat-delivery.md), [roster and invitations](chat-delivery-mls-roster.md),
[mls-protocol](../protocols/mls-protocol.md),
[mls-recovery-ladder](../protocols/mls-recovery-ladder.md).
