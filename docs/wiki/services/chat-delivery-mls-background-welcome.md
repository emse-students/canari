# chat-delivery: the background Welcome and how a Welcome travels

## Purpose

How a killed Android phone answers a `welcome_request_pending` push by adding a newcomer without the
app open, what the server answers it, and how a Welcome reaches the newcomer. It is not the
foreground add (see [mls-protocol](../protocols/mls-protocol.md)) and not the push transport
([chat-delivery](chat-delivery.md)).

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
through the allowlist `foregroundCommitBody`, so a foreground body carrying a `welcome` stores nothing.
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

**Cause.** A cold phone's `mls.bin` stays at the epoch of its last foreground write while the group moves
(other members commit, nobody opens the app). The prepare built the Add on that epoch, the gate answered
`409 epoch_mismatch` ("built on base N, the group is at N+4"), the stage was cleared and memoised, and the
request was left to an app that may not be opened for days (Mi 9T, 42 groups: 6 admitted).

**Fix.** Before the prepare the service reads the phone's epoch for the group (`nativeGroupEpochWithKey`)
and asks the server for the group's commits since it, with the queue of THIS device
(`POST mls/push/commits`: `commits`, `belowFloor`, `gapAt`, `queuedFrames = {count, epochs, unreadable}`,
read by `AdmissionCatchUp`). `catch_up_bounded` applies the commits to the loaded manager in memory,
BEFORE the leaf verdict and the epoch the Add is built on, so the Add is built on the group's current epoch
and the stage written by the same compare-and-swap carries the caught-up state.

**The bound is derived from the queue, not from a constant.** The state written is at `E + k` (the phone's
epoch plus the `k` commits applied); the Add merges on `accepted` (`settle_background_welcome`), so the
state the app loads next is at `F = E + k + 1`. A state keeps the message secrets of its last two epochs
(`max_past_epochs(2)`, pinned against openmls by `past_epochs_is_what_openmls_keeps`), so a frame sealed
at `e` is unreadable from then on when `e + 2 < F`. Frames still queued for the app are exactly what a
write must not strand, and only the server knows them: it reads the clear header of each undelivered
application frame of this device in this group (`mlsFrameEpoch`, commits and Welcomes excluded) and names
the distinct epochs. **The catch-up runs only if no epoch `e` the CURRENT state still reads
(`e + 2 >= E`) has `e + 2 < F`**; a frame already out of the current window is lost and blocks nothing.
With nothing queued the whole list applies, however long. The same check runs with `k = 0`: the Add's own
merge is an advance. A frame at `E - 1` queued behind the commit that moved `mls.bin` to `E` is still readable at `F = E + 1` (the Add alone) but not at `E + 2`, so it allows NO commit to be applied - which is why a count of commits
could not be the bound. A refusal is `catch-up-too-far` (debug, expected) when commits were to be applied and `queued-frame-would-strand` when the Add alone would strand a frame, nothing written; the
foreground's commit replay drains its queue in order and owns that gap.

**Unknown is never "none".** A queue the server did not report (an older server), could not read
(`unreadable > 0`, named by row on the server) or found longer than 128 frames is unknown: the phone
prepares nothing on it, with commits or without, because the Add's own merge is an advance
(`catch-up-unchecked`; the service keeps the request for a replay before the prepare). A commit log that cannot
supply the commits (`belowFloor`, `gapAt`) ends the request typed, left to the foreground. A refusal of
this device by the log (403, not a member) ends it; no network, a 5xx or a body that cannot be read keeps
it for a replay. A list that does not apply is `catch-up-failed` (warn). A Remove of this device in the
list is `evicted-in-catch-up` (debug): the phone left the group, there is nothing to add to. Nothing is
written on any refusal.

**The stale memo is no longer a proof on its own.** `welcome_request_known_stale_at` answers
`stale-epoch-known` only while the commits the phone knows (`E + k`) do not reach the server epoch the
memo recorded (`serverEpoch`): the same bytes plus newer commits are a newer base. The pre-lock read
takes the reached epoch from the plan (the service fetches it only when the memo is what would refuse).

**Residual exposure.** A frame that reaches the queue AFTER the read, sealed by a member two epochs
behind, could still be stranded by the Add's merge: the commit gate now closes it
([below](#the-commit-gate-refuses-a-member-commit-that-strands-the-committers-own-queue-2026-12-24)). Events of the applied commits stay in the state
(`pending_device_events`) for the app; the background announces only the Add's own. The pre-lock
`newcomer` verdict still reads the loaded (possibly stale) tree. The pace of a burst of 42 is untouched
([entry](../backlog.d/mls-background-admission-of-a-stranded-new-device.md)).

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

**Why.** A device that commits at `G` moves its own state to `G + 1`, which opens frames sealed at
`G + 1`, `G` and `G - 1` only (`MLS_MAX_PAST_EPOCHS = 2`). A frame still queued for THAT device from
further back is lost by its own gesture, and no peer can repair it (principle 2). The background Add reads
the queue before it builds ([above](#a-stale-base-is-caught-up-in-memory-where-no-queued-frame-is-stranded-2026-12-24)),
but a peer two epochs behind can send inside the commit's round trip, and a foreground commit never read it.

**Mechanism.** `validateCommit` (every route: `POST mls/commit`, the background `send-welcome-and-commit`),
for a MEMBER commit only, after the strict epoch gate and still inside the `mls:commitlock:<group>` hold,
calls `refuseCommitThatStrandsQueue`: `queuedFrameEpochsOf(group, committer, device)` (one indexed read,
header only, capped at 128 rows) then `framesStrandedByCommit(queue, baseEpoch)`, which is
`isBeyondPastEpochWindow(e, baseEpoch + 1)` for each queued epoch - the window the send path already applies,
evaluated at the epoch the commit CREATES. A hit answers `{accepted: false, reason:
'queued_frame_would_strand', currentEpoch}` (409 `rejected` on the background route): nothing advanced, no
log row, no fan-out. An external commit is exempt (it joins as a fresh state that never held those frames).
A queue that cannot be read in full (an unreadable header, more than 128 rows) is refused the same way: the
drain that lifts a known bound lifts an unknown one. The server logs the stranded epochs and the unread count at
WARN with the group and device.

**Clients answer it deterministically.**
- Web and foreground native: `BaseMlsService.runCommitTransaction` reads the typed refusal
  (`isQueueStrandRefusal`, by `reason`, never the message), releases its hold, drains the queue
  (`fetchPendingMessages([group])`, then `waitForGroupQueueIdle`, then the ack chain `announceAck([])`: each an
  ordering, no clock) and builds the commit again ONCE, rebuilt on the tree the drain left. A second refusal
  is handed up as the typed `CommitRefusedError` (the drain left a frame it could not open): never a loop.
  A drain that fails hands the first refusal up. Every gesture (Add, Remove, key update, batched Adds) goes
  through this one door.
- Background Android: `BackgroundWelcomeAnswer.Refusal.QUEUED_FRAME_WOULD_STRAND` clears the stage with no
  record of a target or a stale base (neither is the cause); the app's open drains and admits.

**Tests.** `messaging.commit-log.spec.ts` (refuse at `e + 2 < G + 1`, accept at the edge and with an empty
queue, unknown queue refused, external exempt, asked after the epoch gate), `mls-frame-epoch.spec.ts`,
`push.controller.welcome-commit.spec.ts` (typed 409), `BaseMlsService.refusedCommit.test.ts` (drain order, one
retry, second refusal typed, failed drain, no drain for other refusals), `BackgroundWelcomeAnswerTest.kt`.

## Rules in force

- A Welcome is stored in the transaction that advances the epoch, because a commit without its Welcome
  leaves the newcomer in the tree unreachable and every holder answers `already-member`.
- Only the background route may carry a `welcome` with a commit, because `foregroundCommitBody` is an
  allowlist and an undeclared door would store Welcomes unchecked.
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
