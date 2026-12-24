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

When `send-welcome-and-commit` is refused `epoch_mismatch` (the stale base the catch-up above does not
prevent: a commit landed between the read and the Add), the route also calls
`renotifyCurrentMembersOfStaleAdd`, not awaited and never rejecting, which re-sends the
`welcome_request_pending` wake to OTHER devices of the group so one of them answers the same request now
instead of waiting for the stale phone's app (charter principle 2).
- **Who.** Active seats of `dm_device_group_memberships`, minus the refusing device and the requester,
  minus every device with an undelivered commit of the group in its queue (a commit leaves the queue only
  when the device acknowledges it, so none queued means it applied the log up to `activeEpoch`; the server
  keeps no other per-device epoch). Android only, as the first wake. Sorted by `userId:deviceId` and capped at 8
  (`RENOTIFY_MAX_DEVICES`); every exclusion count is on one `[WELCOME_RENOTIFY]` line.
- **Once, from durable state.** One Redis key per (group, requester), `welcome_renotify:<group>:<requester>`,
  holds the server epoch it last woke at; an atomic Lua compare-and-set wakes only when the refused epoch is
  HIGHER. A repeated refusal at the same epoch, from any device, wakes nobody (debug line `already answered`);
  the wake comes back only when the group moved. The key's 30-day expiry is garbage collection, not logic.
  No migration (reversible: delete the method and the call).
- **Left out, deliberately.** (b), draining the stale phone's queue from the background, stays refused (a
  second reader of the queue). `catch-up-too-far` and `queued-frame-would-strand` are decided ON the phone
  and the server is told nothing, so they do not wake anyone yet: that needs a phone-to-server report, kept
  in [the entry](../backlog.d/mls-epoch-mismatch-renotifies-a-current-member.md).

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
