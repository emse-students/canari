# The restore replay's barrier is scoped to its group (2026-12-31)

The archive replay of a conversation (`replayConversationHistory`, `utils/chat/history.ts`) decrypts the
rows of ONE MLS group under that group's receive ratchet. It used to wait, before the first page that
carries a row, for the whole mailbox (`waitForMessageQueueIdle`): every other conversation's frames
applied first. On a 189-conversation account that is the `queue` column of `[RESTORE] replay breakdown`
([cold-start](cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).
It takes `waitForGroupReplayBarrier(caller, groupId, catchUpGroupId)` now (`BaseMlsService.ts`), which is
the whole-mailbox barrier minus the other groups' frames and NOTHING else taken away.

## What it waits for, in order

1. **The group's own open catch-up sessions, and only those.** `decryptPage` dispatches straight at the
   engine, past the scheduler, so an empty bucket says nothing about a session on the same group (the
   2026-09-08 `SecretReuseError`, generations 43 and 44). A session on another group spends another ratchet.
2. **A listing of the mailbox on THIS link**, when none stands: a reopened socket has listed nothing
   (`noteSocketOpened`), so frames the server queued while the link was down sit in no bucket, and a bucket
   wait alone resolves on an empty scheduler and lets the replay decrypt rows live delivery is about to hand
   over. It waits for the LISTING (`askPull(...).listed`), never for the drain that ends a pull. A follower
   tab pulls nothing; a link known down leaves the pull to the reconnect, as `settleBarrier` does.
3. **The group's bucket, the untagged bucket, and every Welcome anywhere** (`isGroupIdle(id, true)`), a Welcome
   counting until the END of the drain that applied it (`welcomedInDrain`, held only for a group that Welcome named, an untagged Welcome, or a group with an `unknown-group` entry in the ledger: the ledger is a filter, the drain's end is the bound): the client asks, in that
   drain's `onDrainEnd`, for the frames left unacknowledged for the group while it was unknown
   (`refetchFramesLeftBehind('unknown-group')`), so a waiter released on the Welcome frame would pass before
   that ask existed. Those frames are in `unackedFrames`' work list, but the barrier does NOT wait on the
   list itself: its entries are discharged by events (a stale `unknown-group` entry of a group joined by
   external commit would hang the boot), so the wait is tied to the event that is certain to come.
4. **Back to 2 while the listing moved.** A wait that ends with a pull in flight or owed that step 2 did not
   stand on, or with a new link generation (socket reopened, a held live key-group frame owing a pull), lists
   again: a pull in flight that is not the one stood on, an ask owed since (`owedAskSerial`, bumped by every
   `owePull` so an ask that JOINS an owed pull counts), or a new link generation. Never a clock; a pull owed that
   nobody may issue adds no ask and is read once. The refetch and the barrier share ONE link-down rule
   (`linkKnownDown`: socket closed AND server unreachable): a socket still connecting with the network up owes
   its pull, which the single-flight folds into the reconnect's.

It keeps the two refusals of the whole-mailbox barrier: called from inside a session on the same group it
says so at `error` and returns (the drain needs the mutex that session holds), and with no inbound pipeline
registered it says so at `error` and returns before pulling (the 2026-08-15 hang). A key group or a salon id
takes the whole-mailbox barrier, at `warn` (nothing replays either: the restore filters channel ids).

## Every path by which a frame of group Y can change group X

Written before the scope was cut, and the reason the three waits above are the ones they are.

| Path | Changes X? | Handling |
| --- | --- | --- |
| A frame tagged X | yes | X's bucket |
| A frame with no group (`MLS_QUEUE_ORPHAN_KEY`) | unknowable | counted against every group by `isGroupIdle` |
| A Welcome routed under envelope group W whose installed group (`processWelcome`'s result) is X, or a re-admission that drops the envelope group's state first | yes | every Welcome, in any bucket, in flight or holding a buffering window, is waited for (`welcomesToo`) |
| Frames parked behind a Welcome of X (`pendingWelcomeGroups`) | yes | same, and X's own `isGroupIdle` term |
| A key-group (Graine) frame K: seeds kept, commits stepped, a seed answer sent INTO K, K's external rejoin, salon rows written | only K and salon rows, never another MLS conversation's ratchet | salons and key groups are not replayed; asked for one, the barrier is the whole-mailbox one |
| The pulls K's frames owe (`fetchPendingMessages([K])`, `collectFramesLeftForKeyGroup`, `holdLiveKeyGroupFrame`) | they LIST X's frames too | an owed or running pull makes `mailboxListedOnThisLink()` false, so the barrier waits for it |
| A Welcome processed, the restore seeded, a conversation now exists (`refetchFramesLeftBehind`) | new pulls for groups left unacked | same: the pull in flight or owed is awaited before the bucket wait |
| A system event in Y (`channel_invitation`, `groupDeleted`, `memberRemoved`, `history_bundle`...) | writes Y's rows and state (`convoKey`) only | none needed |
| A `group_reset` control frame | acknowledged and ignored | none needed |
| Another session's swap on web (snapshot of the whole client) | can discard X's advance | sessions on X are waited for; the swap itself is `installUnlessOvertaken`'s, unchanged |

## What stays as it was

A pull asked after the last iteration's check, between it and the first decrypted page, can still list X's
frames while the replay walks: the same tail the whole-mailbox barrier has, closed by the pinned `walkHead`
and the shared-fingerprint ledger. **On a device rejoining many groups the all-Welcomes wait saves nothing**:
each Welcome holds the waiter to the end of its drain, so the scope pays off on the ordinary boot, not on a
mass re-admission. `queue` in the replay breakdown is what the scope should lower; what it saves on a real
large account is read on the next web log of one.

A tab promoted to leader during its follower wait lists on promotion (the pass repeats). A follower never asks for
the Welcome's re-fetch (`refetchFramesLeftBehind` is gated on leadership like `settleBarrier`). An untagged
Welcome is noted under the INSTALLED group's id by `handleWelcome` and read by the drain for an untagged Welcome
alone, so that group's left-behind frames are asked for too. With a socket that never opens but HTTP working,
the barrier lists once per link generation and then repeats only on a new pull or ask: the extra passes are
bounded by those events, never by time.

Tests: `BaseMlsService.groupReplayBarrier.test.ts` (each guarantee fails without its line),
`mlsPerGroupScheduler.test.ts` (`welcomesToo`: a Welcome under another group, a second Welcome after the window closed, the drain end), `history.queueBarrier.test.ts`.
