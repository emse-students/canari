# Calls: the answer joins on its own group

Part of the [calls module](calls.md). After the tap on [the ring](calls-answer-from-ring.md), the call
screen shows at once and the join waits for ONE proof: the call's own MLS group is current.
Code: `services/callGroupCurrent.ts`, `CallService.answerFromSystemSurface`.

## What the join needs

The media keys are the call conversation's `exportSecret` at its current epoch and the "answered" notice
is sent in that group. No frame of another conversation changes either, so the join does NOT wait for the
session's whole catch-up (a 10.7 s wait for a pull of other conversations was the reading that made this).

- **The screen at once.** `pendingCallAccept.ts` hands the intent over as soon as the session registered
  its handler; `answerFromSystemSurface` sets the ring's facts (caller from the push, name and avatar from
  the local cache) and `acceptCall(..., { awaitCallGroup: true })` goes to `incall`, `connecting`, before
  anything is awaited. A hang-up from that screen ends the wait.
- **Only the keys and the "answered" notice wait for the proof.** The room token, the ICE servers and the
  microphone start once MLS is up (`wait.mlsReady`), in parallel. The notice leaves once the token is in
  hand AND the group is current.
- **The proof is `epoch-reached`**: once MLS is up (`whenMlsReady`) the server's `activeEpoch` for the group
  is read (`getGroupServerStatus`) and this device HOLDS the group (`getLocalGroups()`) at exactly that
  epoch. Every accepted commit advances `activeEpoch` under the server's lock (`baseEpoch == activeEpoch`),
  so a local epoch equal to it has no commit left to apply and `exportSecret` there is what every member
  at that epoch derives. Nothing else proves it:
  - a caught-up session is no proof (the call group can still be behind, a commit the push woke the app
    for not yet pulled);
  - "drained" is no proof (a commit the listing did not carry); the one exception is a server answering
    WITHOUT an epoch (a build predating the field): a held group drained on this link is accepted as
    `drained-no-server-epoch`;
  - **no proof while a commit of OURS stands**: `epoch-reached` and `drained-no-server-epoch` need
    `IMlsService.ownCommitState === 'none'`. `in-flight` (the scheduler's `isCommittingIn(group)`: staged,
    sent, being merged, alone or as a member of a batch of Adds until the WHOLE batch's hold ends) settles
    by itself and wakes the wait. `unresolved` (kept, outcome unknown) is settled by nothing before the
    next send or reconnect, so the wait asks `settleUnresolvedCommits([group])` once per state of the
    facts; still unresolved after it, the wait ends (`CallGroupCommitUnresolvedError`), deliberately:
    keys taken at an epoch an unresolved commit of ours may move are not proven.
  - **An external join of ours in flight** is held at `base + 1` before the gate answers (openmls merges
    it while building it), ABOVE the server: `ownCommitState` reads it `in-flight` while its verdict window
    is open (`externalCommitVerdict.ts`) and, for a group NOT held, while its flight runs; the window's
    close and the flight's end wake the group's `whenGroupFrameApplied` waiters
    (`MlsPerGroupScheduler.noteGroupCommitSettled`). Without it a complete pull would end the wait
    `CallGroupAheadError`.
  - **A server epoch read before the frames moved the group** reads as AHEAD: a state above the server
    with nothing of ours coming is read again at once, once per state; only one holding across that fresh
    read is said and judged.
- **One mapping of the status row**: `groupMetaOfRow` (`mlsDeliveryApi.ts`) serves `getGroupServerStatus`
  and `getGroupMeta`; its return type is `GroupMeta` with every field REQUIRED, so a field added does not
  compile until it is mapped. Epochs are numbers or `undefined`, never 0 for "not sent"; `baseEpoch: null`
  is "no base published". (Two mappings of one row had drifted, and every answer resolved
  `drained-no-server-epoch` on a server that sent the epoch.) Pinned by `mlsDeliveryApi.groupStatus.test.ts`.
  The other consumers (discovery sweep, absent-group reconcile, re-add seam, rename sweep) read
  `deletedAt`, the distribution ids and `serverNow` only.
- **The epoch line is logged only when the pair `local/server` changes.**

## The loop: arm, then check

Each round REGISTERS its waiters first - a frame of the group applied, or a commit of it settled
(`whenGroupFrameApplied`, woken by `runCommitUnderMlsLock` since our own accepted commit merges outside the
queue); a pull's end (`whenGroupDrained`, armed only on a group not drained now); a connection's catch-up
(`whenNextCatchUp`) - THEN reads the facts, every one after the round's last await, so no verdict stands on
a fact read before an await. None is a clock.

- **Offline is a wait, never a failure.** While the gateway socket is down (`isWsOpen`) the wait asks
  nothing, says `network`, and waits for the reconnect's catch-up. A step the link dropped under (a pull, a
  settlement, a commit-log read) is asked again when the reconnect comes, whatever that listing changed.
- **When the facts disagree and nothing is coming, the wait ASKS**: the server's epoch unreadable, or the
  group at another epoch (or not held) with nothing more coming from the mailbox (drained on this link, or
  `IMlsService.mailboxListing() === 'unlisted'`, a carried fact, never inferred from "not drained"). It asks
  a pull for the group (`pullForGroup`: `listed` or `incomplete`) and reads again. One ask per state of the
  facts. A pull that ended before the listing while another runs or is owed was SUPERSEDED: nothing counted,
  the ask waits for that pull's end. One that could not list with the link up and nothing pending FAILED:
  WARN, asked again at once, a second in a row ends the wait (`CallGroupUnlistedError`). One incomplete
  because the link went down counts for nothing.
- **The pull ends at its listing.** `pullForGroup` awaits the pull's `listed` end only, never the drain of
  EVERY conversation (`askPull` returns `listed` and `done`; at a cold start the boot pull the seeding hold
  owes has its own `listed`). The group's own idleness is the wait's next event (`whenGroupDrained`).
- **A group drained BELOW the server after a complete pull is caught up from the commit log first**
  (`IMlsService.catchUpFromCommitLog`, rung 1 under the MLS lock, the first step a refused commit takes
  too, with its own gap books): the post-commit fan-out is best effort and `GET /groups/:id` can read N+1
  before the fan-out row exists. Healed, the facts are read again; held, the wait pulls and replays once
  more; only a replay the log ANSWERED and could not heal (holed, pruned below its floor, a commit that will
  not apply) is `behind`. Failures are classified AT THE THROW, by type: no answer (`isTransportFailure`) or
  no verdict (5xx, 408, 429, an edge page: `isTransientAnswer`) is `unreachable` (takes the mark back, since
  a mark left on a failed fetch would have the sync watchdog forget the group 45 s later; a wait offline,
  `CallGroupLogUnreachableError` online); the gateway's refusal (403, 404, 410) or a local fault is an
  answer, `still-behind`, ERROR, the mark kept.
- **A state holding across a complete pull, nothing of ours coming, is an ANSWER**, typed
  (`CallGroupUnprovenError`, both epochs), and the call fails visibly (toast, server ring-end, call ended
  with no MLS frame):
  - **behind** (`CallGroupStuckError`), **ahead** (`CallGroupAheadError`), **not held**
    (`CallGroupNotHeldError`): ERROR, toast `call_group_not_current`. **The call path never marks a gap by
    hand and never repairs destructively** (nothing forgotten, re-added or rejoined from here), so no rekey
    happens mid-call because of it.
  - **epoch unknown** (`CallGroupEpochUnknownError`), **unlisted**, **commit unresolved**, **log unreadable
    with the link up**: WARN, toast `call_group_unreachable`. An unreadable epoch is never "stuck" and never
    reaches any repair.
- **The ways out, and only these**: the proof; an answer above; the user's hang-up; the caller's hangup
  frame ending the call (`handleCallSignal`); the session ending. No timer, and no room-token `410` (the
  token is asked once, at MLS ready, and its refusal ends the call through the setup's failure).
- **The screen says what it waits for**: `call_connecting_waiting_network` while the socket is down,
  `call_connecting_waiting_conversation` while the group catches up (`CallService.connectingWaitsFor`,
  `callStatusText`), never a bare "connecting".
- **The invite and the ring's push carry no epoch**, so the callee cannot know which epoch the caller
  derived at; the server's `activeEpoch` is the only "current", and a commit landing between the caller's
  derivation and the callee's read is the race every join had (keys re-derived at the next epoch by both).
- **A group behind is served first**: once MLS is up the group LEADS the drain
  (`MlsPerGroupScheduler.leadGroup`): its frames, in their own and tier order, before any other bucket's; a
  frame a commit holds back stays held. The round-robin index FOLLOWS ITS BUCKET (`pruneEmptyKeys` shifts it
  down per emptied bucket below). The lead ends with the wait (`CallGroupWait.releaseLead`) or earlier.

## The client the answer joins on

- `CallService` reads its client at each use from the session's holder (`new CallService(() =>
  ensureMls(), () => userId || null)`); the wait reads it only once MLS is up, checked against
  `mlsReadyClient`. It is returned ONLY while the session holds the account the service was built for and
  until it is retired, else `CallServiceRetiredError`, so account A's hangup never leaves as account B.
  `initServices` RETIRES the replaced service (`CallService.retire`): its call ends locally, no notice, no
  record, no presence, held hangup notices dropped.
- **The service is ensured when a login goes live, not only on the shell's mount**: a sign-out then a
  sign-in as ANOTHER account left the session holding account A's service (a login run from `/login`
  rebuilds nothing). `ensureCallService` (`useChatSession`) is keyed on the (client, account) pair and runs
  from `initServices` AND `setIsLoggedIn(true)`; a service not yet bound to an account is kept (it may hold
  a ring). The native-answer handler reads the session's CURRENT service when it acts. 1:1 and group calls
  share the path (`callServiceAccountSwitch.test.ts`).
- **The native ring is the leader's**: only the leader tab drains the native answer file
  (`drainNativePendingCallAccept`; an undecided election is waited for); a follower leaves it for the
  leader (read on its next drain, the native event, or `onLeaderTabChanged`). A follower holding an answer
  anyway drops it at ERROR, toasts `call_answer_not_joinable_here` and ends the call's ring.
- **A hang-up during the wait**: screen and record are immediate; the MLS hangup notice is HELD behind the
  same proof and the group gives up its drain lead at once. It leaves at the proof, or is DROPPED
  (`dropHeldHangupOnEnd`) when a hangup frame that ENDED the call for everyone reaches this page (the 1:1
  caller's, or in a group call the caller's that ends the ring for all, `groupHangupEndsRecord`); another
  member leaving ends nothing and our notice stays. A notice whose proof failed is said `not sent` at ERROR
  (WARN for a session end). The server's `call_ring_end` is a native push that never reaches a page.
- **No ghost ring**: every call this service ended is remembered for the session (`endedCallIds`), and the
  invite of such a call still queued behind the answer is refused.
- **Nothing outlives the wait**: every waiter is removable through an `AbortSignal`, one controller per round
  (never `AbortSignal.any`, absent from WKWebView before iOS 17.4); `proof` and `mlsReady` carry a handler
  from birth (no unhandled rejection); a sign-out rejects the parked waiters. A session ending under the
  wait is `CallGroupSessionEndedError`: no toast, nothing sent through a client that is gone.

Measured by the `[CallAccept] timing:` lines (ms after the native tap: intent recorded, handed to the
session, screen asked for, screen shown once per shape `full screen` or `banner`, setup started, keys
allowed, room joined), `[Call] timing: group ... current (<proof>) after N ms`, and `E2E proven` carrying
the same suffix (`connect_ms` includes the wait).

## Production state this relies on

Of the live `dm_groups` rows every one with an epoch above 0 has its commit log's top row at
`activeEpoch - 1`, so a device one commit behind always finds the row rung 1 replays; tombstones are at
epoch 0 or have no log rows.

## How to verify

`callGroupCurrent.test.ts` (the proof; a caught-up session no proof; a pull asked when drained below, ahead,
unread or not held; the commit log replayed before any `behind`; each answer typed; own commit in flight
waits, unresolved settled once; arm then check; offline waits and says `network`; a pull cut by the link
counts for nothing; a log unreadable online never `behind`), `mlsPerGroupScheduler.leadGroup.test.ts`,
`BaseMlsService.groupDrained.test.ts` (with another conversation's frame queued `pullForGroup` answers
`listed` at once), `BaseMlsService.commitLogCatchUp.test.ts`, `mlsReadiness.test.ts`,
`pendingCallAccept*.test.ts`, `CallService.p2p.test.ts`, `mlsDeliveryApi.groupStatus.test.ts`,
`callServiceAccountSwitch.test.ts`. On a phone: with the call group behind the server the wait logs `the
server's is N`, `a pull is asked for it`, then `current (epoch-reached)`, and ends before `[QUEUE] Drain
complete` when other conversations have frames.
