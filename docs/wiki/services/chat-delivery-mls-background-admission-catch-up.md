# chat-delivery: the background admission catches a stale phone up

## Purpose

How a cold Android phone behind its group still admits a stranded new device from the background:
the commit catch-up applied in memory before the Add, and the bound that keeps it from stranding a
frame still queued for the app. Split from [the background Welcome](chat-delivery-mls-background-welcome.md)
(which carries the route, the stage, the kept admission and the settlement) by the page budget.

## How it works today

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

**Residual exposure.** The commit gate now refuses an Add (or any member commit) that would strand a frame queued
before its advance took the row lock, and the foreground has the gate plus the drain
([the gate](chat-delivery-mls-background-welcome.md#the-commit-gate-refuses-a-member-commit-that-strands-the-committers-own-queue-2026-12-24)).
What remains is a frame arriving after the acceptance (the send side's `STALE_EPOCH_FRAME` case) and the frames a
commit accepted under `afterDrain` lets go. Events of the applied commits stay in the state
(`pending_device_events`) for the app; the background announces only the Add's own. The pre-lock
`newcomer` verdict still reads the loaded (possibly stale) tree. The pace of a burst of 42 is untouched
([entry](../backlog.d/mls-background-admission-of-a-stranded-new-device.md)).

### A refused stale Add wakes the current members (2026-12-24)

When `send-welcome-and-commit` is refused `epoch_mismatch` (a commit landed between the phone's read and its
Add), the route also calls `renotifyCurrentMembersOfStaleAdd`, not awaited and never rejecting, which re-sends
`welcome_request_pending` to OTHER devices so one answers the same request now instead of waiting for the
stale phone's app (charter principle 2).
- **Only while the ask is open.** The request must still be in `pending_welcome:<group>` AND
  `askAlreadyAnswered` must find neither an active seat nor a queued Welcome. A refusal caused by the very Add
  that admitted the requester wakes nobody, a withdrawn ask (a self-joiner) is never reopened, and a member
  forging wrong-epoch commits cannot trigger wakes for a request that is not open.
- **Who.** Active seats of `dm_device_group_memberships`, minus the refusing device (its SIBLING device is
  kept) and the requester, minus every device NOT KNOWN TO BE CURRENT: an undelivered commit or a Welcome of
  the group still queued for it (a commit leaves the queue on acknowledgement; the server keeps no per-device
  epoch, so this is evidence, not proof). Then only devices with an ANDROID push token, THEN sorted and capped
  at 8 (`RENOTIFY_MAX_DEVICES`; web and iOS seats never eat the cap). A candidate whose own Add would strand its
  queue at the server epoch (`framesStrandedByCommit`, the gate's rule since #5267) is skipped; at most 16
  queues are read (`RENOTIFY_MAX_READS`). One `[WELCOME_RENOTIFY]` line carries every exclusion count; `woken`
  is what the provider ACCEPTED.
- **Once, from durable state, and never burnt by a wake that reached nobody.** One Redis key per
  (group, CANONICAL requester), `welcome_renotify:<group>:<requester>`, holds the server epoch of the last wake.
  An atomic Lua compare-and-set TAKES it before the send (two concurrent refusals cannot both wake) and wakes
  only when the refused epoch is HIGHER; it is RELEASED (compare-and-delete at that epoch) when no device is
  current, a read failed, or no push was accepted, so a later refusal at the same epoch retries. A repeated
  refusal after an accepted wake wakes nobody. The 30-day expiry is garbage collection, not logic. No
  migration (reversible: delete the method and the call). The scripts were run once against `redis:7-alpine`
  (jest has no Lua engine; its double re-implements the contract).
- **The two refusals that were left out are in (2026-12-25).** (1) `queued_frame_would_strand`, refused by the
  gate on `send-welcome-and-commit` since #5267, is a second reason in the same trigger (the stranded device is
  the committer, so a current device is the right answer). (2) The phone's own `catch-up-too-far` and
  `queued-frame-would-strand` prepare refusals happen BEFORE any commit, so the server saw nothing: the service
  now reports them on `POST mls/push/admission-refused` (PushSecret, caller must be an admitted member, `refusal`
  an allowlist of four tokens, `PHONE_ADMISSION_REFUSALS` here and `BackgroundWelcomeAnswer.REPORTED_REFUSALS` there).
  The route calls `renotifyAfterPhoneRefusal`, which reads the server epoch from the group row (never from the
  phone, so the once-per-epoch claim cannot be forged open) and calls the same `renotifyCurrentMembersOfStaleAdd`.
  **The order is the guarantee.** The refusing phone holds the group's add-lock while it settles, and a woken
  device that asks for it meanwhile reads `acquired=false` and DROPS the request, with the claim already spent.
  So the phone reports ONLY AFTER its own release by token succeeded (`BackgroundWelcomeAnswer.releaseThenReport`,
  tested on the JVM); a failed release reports nothing (a non-2xx or `released:false` logs at warn, only an exception at error), and the request waits for the phone's
  app as before. `send-welcome-and-commit` itself wakes
  nobody on `epoch_mismatch` or `queued_frame_would_strand`: it records a durable marker
  `stale_refusal_pending:<group>:<refuser>:<device>`, a Redis SET with one member per requester (a second refusal
  for another requester adds its own entry, never overwrites the first; no epoch is stored, the service re-reads
  it; added in ONE atomic Lua step (SADD + EXPIRE), bounded at 8 requesters at add time with a warn for a dropped one; each add resets the 24 h TTL, which is garbage collection only, never the mechanism), and `release-add-lock` takes it atomically (Lua SMEMBERS + DEL) when the release TOOK
  EFFECT (the response BODY says `released:true`: the server answers 200 `{released:false}` when the hold lapsed and
  another device may hold the lock, and then the phone reports nothing and logs a warning) and calls the same `renotifyAfterPhoneRefusal`. That is how builds that predate the report (1.12.3
  lost the server wake with this change) are still re-notified, hanging on the release, not on a delay. A new
  phone does both (release, then report); the once-per-epoch claim wakes once. 409 without a release, a release
  without a marker, or a release that did not take effect wake nobody. A server-side release was tried and
  refused on review: it can only release by owner, which would delete a newer acquisition of the same device
  (a foreground's) in the middle of its Add. The only caller of `send-welcome-and-commit` is this Android path
  (web and iOS commit through the JWT route, which never woke). A contract spec pins the server allowlist to the
  Kotlin `REPORTED_REFUSALS` and the Android wiring's source shape.
  The route answers at once and wakes in the background; a wake that reached nobody releases its claim,
  so a later report at the same epoch may wake again, bounded by the throttler.
  The report is best effort and not retried: a lost one leaves the request to the phone's app, as before; the
  phone repeats it only when the ask is replayed, and the claim makes that at most one wake per epoch.
- **The report's rate limit is sized on a burst (2027-01-02).** `mls/push/admission-refused` takes
  `ADMISSION_REFUSED_LIMIT_PER_MINUTE` (64 per user). Until then it ran on the module default of 10, so a
  newcomer waiting in 42 groups had most of its reports answered `429`, never retried: for a prepare
  refusal that report is the only wake. Read from the code, not observed on a phone. Pinned by
  `push.controller.key-group-throttle.spec.ts`.
- **Left out, deliberately.** (b), draining the stale phone's queue from the background, stays refused (a
  second reader of the queue).

**Reading on the Mi 9T, 1.12.3-alpha.2 on dev, `push_mode = wake` (2026-12-23, PARTIAL, the entry stays).** The rig held the
API with `tools/cross-client-harness/devfault.mjs` (strict Private DNS, applied on the first `run start group=` line, so the
envelope fetch had already succeeded). A new device of the owner was minted on the web with every other seat of the
groups offline (a group with a seat online FORWARDS the ask and never wakes the phone).
- **(1) COLD, PASSED for the kept half:** `acquireAddLock: exception: UnknownHostException -> Unreachable`, then
  `add-lock not acquired for group=g:<id> (Unreachable(cause=UnknownHostException)) -> kept for a replay by the next event`,
  `hold: a kept admission -> held`, `UNREACHABLE for group=g:<id> -> kept for a replay by the next event`; never
  `left to the foreground`. Restoring the resolver gave `[PUSH_WAKE] replay pass source=network` (it stopped at
  `STILL_UNREACHABLE` on the resolver's negative cache, 1 s after), then `source=job ... kept=48`, 48 `replay ON_LANE`, and the
  runs. **NOT shown: the device admitted.** Every replayed run ended `sendWelcomeAndCommit: HTTP 409` /
  `REFUSED epoch_mismatch: built on base 70, the group is at 77` - the stale-base slice, and it happens with NO fault
  (the first, healthy-network mint of the session refused the same way), so it is not what this reading measures
  ([entry](../backlog.d/mls-background-admission-of-a-stranded-new-device.md)).
- **(2) WARM, PASSED:** app opened then sent to the background: 446 `processWelcomeRequestBackground: WARM_PROCESS for group=g:<id> -> kept for a replay by the next event`, then `replay COLD_ONLY ... a warm process refused it - kept for a process that is not warm` at DEBUG (43 lines, no envelope fetch per copy). The line "the app's own open admits the device" is NOT shown (same stale base).
- **(3) HERD, NOT PASSED (inconclusive):** no `excessive cpu` kill; claims held (`replay IN_FLIGHT` 10, `already on the lane in this process -> not queued again` 451 over the session); but in the two-minute burst of ~42 held copies 20 groups ran once and 3 ran twice. The lane is one thread so runs never overlap; whether the second run of those 3 came after the first ended (a later wake, legitimate) or was a duplicate claim is not separable from this log. To close it: a burst of exactly 3 pushes with the resident's re-ask paused.


## See also

- [The background Welcome](chat-delivery-mls-background-welcome.md): the route, the stage and its settlement, the kept admission.
- [Entry: a new device stranded in many groups](../backlog.d/mls-background-admission-of-a-stranded-new-device.md).

## A phone whose queue forbids the catch-up stays with the app's open (decided 2026-12-24)

A phone whose queue forbids the catch-up (the "N+4" of the sitting, or one frame at `E-1` queued) is refused by the background with `catch-up-too-far`, because writing the jump would strand a frame still queued for the app; the app's open admits it. Decided on review: leave it (nothing is lost, the delay is the cost); draining the queue from the background is refused (a second reader of the queue); the phone now reports the refusal and a current member's device answers sooner (see "A refused stale Add wakes the current members").
