# The browser-wide MLS worker: pull request 3, the socket and the persister

Split from [mls-shared-worker](mls-shared-worker.md#the-slices) to stay under the page budget; the design, the owner decisions and the other slices are there.

## Pull request 3: the socket and the persister in the worker (2026-12-17)

The service already owns its gateway socket (`WebMlsService`) and its checkpoints (`persistCheckpoint`,
the persister of the inbound pipeline), so "moving them" is not a transplant: it is what a worker that
HOLDS them must do, and what the page's lifecycle did for them from a document. Built here:

- **The close order** (`mlsHostService.ts`, `close(reason)`): refuse every new call, drain the members
  in flight, PAUSE THE GATEWAY SOCKET (the fence stops pulls, not live frames, so a frame arriving
  mid-close would queue behind the wait for ever), FENCE THE SERVICE'S COMMITS (`fenceCommits`, below), wait
  for the service's own pull and drain (`whenWritesSettled`), WAIT FOR THE COMMITS THE SERVICE STARTED ITSELF (`replanOwedInvitations`,
  `settleUnresolvedCommits`, `startCommitBatch` take a lead hold, not an `mls` call, so the member drain
  never saw them: the same barrier the tab model waits on before it gives the lead up,
  `leadHoldsInFlight`, `settleWorkerLeadHolds`), AWAIT THE FINAL CHECKPOINT, then `destroy()`, then forget
  the service's persister (unconditionally: the worker runs one service at a time and no owner is passed). `destroy()` latches the writes, so a checkpoint still owed afterwards would
  resolve `ended` and its state be lost: the flush comes first and the destroy, the phase and both locks
  wait for it (test: a deferred flush keeps `retiring`, both locks held, no destroy). A failed flush is
  accused at error and the close goes on (the disk keeps the last landed checkpoint, the server every
  frame no checkpoint covers). A flush that finds NO persister registered is a typed refusal
  (`MlsHostNoPersisterError`) accused at error, never a logged success; a runner built with no flusher
  says so at error at every close. **Not paused before the member drain** (decided, reversible): no member waits on the socket, so
  pausing early would not hang the drain. The real cost is the other way round: while the socket stays
  open, sustained traffic keeps feeding the scheduler and can PROLONG the drain; a live frame arriving
  during it is processed and settled by `whenWritesSettled`. Left as is because the drain is raced
  with the lock loss, so a long one costs time, never correctness, and the pause that follows it is what
  stops the traffic for the waits that need an end.
- **THE COMMIT FENCE (N1 and N2 of the delta review, closed here).** The barrier on lead holds waits for
  a first zero, and nothing stopped the NEXT commit: `drainOwedInvitationsOnce` re-plans several, so a
  second commit was granted while the final checkpoint was written, `destroy()` latched, and the
  successor loaded a state without that epoch (reproduced). `BaseMlsService.fenceCommits()` refuses
  every NEW commit transaction (`runCommitTransaction`, so each add, remove, replace and leaf refresh,
  batched or not), external join and group creation, with the typed `CommitsFencedError` - NOT
  `FollowerTabCommitError`, whose consumer tells the user to use the main tab. The checkpoints of
  commits already running are NOT refused, so what a started commit owes still lands. The close raises
  it right after the pause and BEFORE the waits, so the count the barrier reads cannot be raised
  again: the wait terminates by construction, like `whenWritesSettled` for pulls (a service with no
  fence is accused at error). The runner fences before EVERY destroy it performs (`destroyNow`), which closes N2: after `lost` a member already
  running used to post its second commit, because the entry read `refusesCommitsHere()`, never true in
  the worker. **It is the runner that fences, NOT `destroy()` itself** (tried first, refused by the suite:
  `BaseMlsService.joinAfterRegistration.test.ts` runs an external join after a `destroy()`, and a tab's
  own destroy must behave as it always did). **With the switch off nothing changes:** the field is
  false for the life of a client nothing fences, and `fenceCommits` has one caller family (the worker's
  runner); the whole frontend suite and the `twoTabCommit` gestures run unchanged, and a test pins that
  a commit after `destroy()` still reaches the commit. A commit batch queued BEFORE the fence needs no reading, it is PROVEN
  clean for `handed-over` (deep review of `7787ec60d5`): from its entry check to the commit-lock
  waiters queue `runCommitTransaction` is synchronous, so a batch past the entry is already queued, and
  the lock grants the next waiter BEFORE the hold of the previous one drops - the lead-hold count never
  reads zero between two queued batches, so the barrier waits through all of them. **An external join
  is the one commit that parks BEFORE the lock with no hold**: it reads the fence again under the lock
  just before `joinByExternalCommit` and again before `submitCommit`, on every attempt (an instance
  built and not yet sent is dropped in memory, never posted), and `settleEach` stops its loop once
  fenced; a join fenced there leaves as `CommitsFencedError`, never as `build_failed`. Tests: `BaseMlsService.commitFence.test.ts` (each
  gesture, an external join, a creation, a commit already running is not cut, `destroy()` alone does not fence; a join parked on its fetch and fenced, handed-over and lost; the
  runner fencing a member that is running when the lock is lost; `settleEach`), and the
  close order `fence, holds, flush, destroy` in `mlsHostWorkerSocket.test.ts`.
  **OPEN GATE, belongs to pull request 4a/4b:** the worker has NO persister today - the persister is
  created by `setupMessageHandler`, which runs where the pipeline runs - so until the pipeline (or an
  equivalent registration) runs in the worker, every final checkpoint is accused at error and none is
  taken. That is correct accusation of a real durability hole, and it must be closed before the
  switch goes on: no switch without a persister in the worker (4a/4b).
  **OPEN GATES BEFORE THE SWITCH GOES ON, from the deep review of `7787ec60d5` (4a/4b; none is closed
  by this pull request, and each names its mechanism):**
  - **B2, `CommitsFencedError` has no consumer by type.** `processBulkAddition` (`groupCreation.ts`) answers
    `'failed'` to it, so `drainOwedInvitationsOnce` DELETES the owed invitations and announces a failure.
    It must mean "waiting": the loop stops, the entry survives for the successor. Recovery
    (`recovery.ts`) must return instead of asking for a Welcome. The tab mapping of the refusal is
    "not-owner". Enumerate every consumer of the three entries, never just the ones that mention it.
  - **N3, a destroyed client must post nothing.** After `lost` then a re-election,
    `persistMlsStructuralCheckpoint` uses the MODULE-GLOBAL persister, so the old client's queued batch
    can be posted with its stage on no disk. Either a destroyed client posts nothing, or the persister
    is bound to its service (the unconditional `forgetWorkerPersister` is the stopgap, not the fix).
  - **`await building` in `closeService` is not raced against the loss.** A build that never settles
    keeps a close past `lost`; race it against `lostSignal` like every other step.
  - **`retired` after `writer-ended` must behave like `lost` when the served build is unreadable**
    (`mlsHostCore.ts`, the null guard of `reelect`): the null guard keeps a `retired` worker out, but a
    writer-ended retirement is not a statement about the served build.
  - **Re-election on `online`**, or a tested 4b contract that says which member act re-elects when the
    only open tab never calls again.
- **Three reasons to close, three closes.** `handed-over` (a waiter of the served build): all of the
  above. `writer-ended` (the service's own write was refused as stale): the same without the flush,
  its writes being latched already. `lost` (the owner lock was STOLEN, so another writer may exist):
  NO drain, NO pause, NO flush, and the built service is destroyed SYNCHRONOUSLY in the very call
  (`close('lost')`), whatever step a close in progress is at - a flag read at the next await would
  leave the old service writing, or its put landing, until then. Every wait of a close is raced against
  the theft; a call parked on the service's build is refused `not-owner` after the build (checked
  again, per generation), and a service whose build resolves after the theft is destroyed on arrival.
- **A worker out of the race re-elects ITSELF at a member's act** (`MlsHostCore.reelect`). `retired`
  (to the served build, or because its writer ended), `lost` and `superseded` used to be terminal while
  the worker kept living for as long as a tab kept it (a `SharedWorker` with clients is never
  re-created, so a tab cannot start a same-build successor). Their causes can end: the thief tab
  closed, the server was rolled back to this build, the stale writer left. So a tab ATTACHING (`hello`)
  or a tab's `mls` CALL on a worker that is not the owner (a single open tab sends no hello: its view
  is kept, so its call is the event; that call is refused `not-owner`, nothing ran) makes the worker
  read the served build FRESH (unreadable decides nothing; a build that is still not served stays out),
  and, once its previous service is destroyed (the runner refuses while a close runs), go back to
  `waiting-for-lock`, queue behind whoever still holds the locks, and build a FRESH service from disk
  when it owns them (`reopen()` starts a new GENERATION: a late `writer-ended` of the old service is
  ignored). Never a timer: a worker that re-queued by itself would loop on a cause that persists; a
  cause that persists costs one attempt per member act. Terminal for good now: nothing.

Continued in [the persister, the gateway signals and the gates](mls-shared-worker-socket-and-persister-gates.md).
