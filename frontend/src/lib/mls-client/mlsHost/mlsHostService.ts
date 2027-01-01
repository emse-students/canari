import type { IMlsService } from '$lib/mls-client/IMlsService';
import { MLS_HOST_MEMBERS } from './mlsHostInPage';
import { typedRefusalOf, type MlsHostMlsCall, type MlsHostOutcome } from './mlsHostProtocol';

/**
 * The members that are `async` by type yet cannot cross a port, each for a reason the type does not
 * show: they take a CALLBACK (a function does not survive structured clone, and the lock or the
 * hold it lends spans the callback's own awaits), return a live OBJECT (a decrypt session is
 * methods, not data), or need a fact the tab cannot read in the same turn (`connect` takes the
 * socket FENCE the caller read before its token fetch, and a tab cannot read the worker's fence
 * synchronously: pull request 4 mirrors it, with the token hand-over). Each is answered
 * `not-crossable` without running; pull request 4 gives each its port shape.
 */
export const MLS_HOST_NOT_CROSSABLE: ReadonlySet<string> = new Set([
  'runUnderMlsLock',
  'runUnderGroupHold',
  'createDecryptSession',
  'connect',
]);

/**
 * The hand-off pair, which the hold's fail-closed rule is about (entry
 * `hand-off-hold-failure-stops-the-ratchet`): `holdForHandOff` can reject across a port, and then
 * nothing may advance the ratchet until the hold is ended.
 */
export const HAND_OFF_MEMBER = 'holdForHandOff';
/** Ends the hold. `sync` by type (it answers in the same turn in process), a one-way call over a port. */
export const HAND_OFF_RELEASE_MEMBER = 'releaseHandOff';
/** The members a failed hold still lets through: they end the hold, they never advance a ratchet. */
export const HAND_OFF_ENDING_MEMBERS: ReadonlySet<string> = new Set([
  HAND_OFF_MEMBER,
  HAND_OFF_RELEASE_MEMBER,
  'reloadStateFromDisk',
]);

/**
 * The members that only WAIT for a condition and write nothing, and that START nothing: a call parked
 * on them is released by `destroy()` (or never, when the condition can no longer come), so draining
 * them would hold the drain - and both locks - for a wait nobody can end (gate 2, review of
 * 2026-12-16). `waitForMessageQueueIdle`, `waitForGroupQueueIdle` and `waitForGroupReplayBarrier` are NOT here: they start or join
 * a PULL and wait for a drain that decrypts and writes, so they are drained like any writer (and the
 * service's own pull and scheduler are waited for too, see `close()`). At close they
 * are answered `not-owner` at once and are not part of the drain; the tab's own wait ends and it
 * asks the new owner again. A member missing here is DRAINED, the safe side: it may keep the
 * locks, visibly, and never writes after the successor took them.
 */
const MLS_HOST_PURE_WAITERS: ReadonlySet<string> = new Set([
  'whenInitialDrainSettled',
  'whenDistributionEpochSettled',
  'whenGroupDrained',
  'whenGroupFrameApplied',
  'whenBulkIngestsClosed',
]);

/** Whether `member` crosses a port in this slice (pull request 2): the async ones, and the release. */
export function crossesPort(member: string): boolean {
  if (MLS_HOST_NOT_CROSSABLE.has(member)) return false;
  if (member === HAND_OFF_RELEASE_MEMBER) return true;
  return (MLS_HOST_MEMBERS as Record<string, string>)[member] === 'async';
}

/** Why a service is closed; see {@link MlsHostServiceRunner.close}. */
export type MlsHostCloseReason = 'handed-over' | 'writer-ended' | 'lost';

/** Runs one `mls` call on the worker's MLS service. */
export interface MlsHostServiceRunner {
  /**
   * `tab` is the calling tab's port, an opaque key: the hand-off hold's fail-closed state is kept
   * PER TAB, as the port host keeps it (`mlsHostPort.ts`), so one tab's refused hold stops that
   * tab's ratchet and no other's.
   */
  run(call: MlsHostMlsCall, tab: object): Promise<MlsHostOutcome>;
  /**
   * Ends the service's life (a hand-over to the served build, a writer that ended, a lost lock;
   * gate 2 of docs/wiki/frontend/mls-shared-worker.md): refuses every new call, then, by `reason`:
   * - `handed-over` (the default): waits for the calls in flight (a commit is never cut in half),
   *   PAUSES the gateway socket (so a live frame cannot queue behind the wait), waits for the
   *   service's own pull and drain, FLUSHES the final checkpoint, then destroys the service;
   * - `writer-ended`: the same without the flush - the service's own writes are latched already (the
   *   disk refused one as stale), so a checkpoint could only be refused again;
   * - `lost`: the owner lock was STOLEN, so another writer may exist now: nothing is drained and
   *   nothing is flushed - the socket is released and the service destroyed at once, which latches
   *   every write. A `lost` close also cuts short a drain a retirement had started.
   * The successor never meets a second writer. Never rejects. A second call while one runs
   * returns the running one (and may only upgrade it to `lost`).
   */
  close(reason?: MlsHostCloseReason): Promise<void>;
  /**
   * Takes a checkpoint of whatever the service's persister holds dirty, now, when the worker is
   * still the owner and the service exists: the worker's counterpart of a page's `pagehide` flush,
   * asked at the fact that the last tab left. Never rejects (a failure is accused at error).
   */
  flush(why: string): Promise<void>;
  /**
   * Makes a closed runner usable again, for a worker that RE-ELECTS itself (its writer ended, its
   * lock was stolen and the thief left, the server serves its build again): the next call builds a
   * fresh service, which loads the state from disk as a new document would. A new GENERATION: a
   * call or a writer-ended signal of the previous service is refused or ignored. Returns `false`
   * (logged, no effect) while a close is still running - the service is not yet destroyed.
   */
  reopen(): boolean;
  /**
   * Registers the one listener told when the SERVICE ITSELF ends its own writing (a state write the
   * disk refused as stale: another writer exists). The host answers by giving up ownership, so the
   * state never has two writers. Optional on the service, so a service without the signal is simply
   * never heard.
   */
  onWriterEnded(listener: (reason: string) => void): void;
}

/** What a service that can end its own writing offers (`BaseMlsService.onWriterEnded`). */
interface WriterEndedSource {
  onWriterEnded?: (listener: (reason: string) => void) => void;
}

/**
 * What a service offers so close() can wait for ITS OWN writers: the pull it started and the
 * scheduler draining the frames (`BaseMlsService.whenWritesSettled`). They are not port members, so
 * the drain of the members alone does not see them.
 */
interface WritesSettledSource {
  whenWritesSettled?: () => Promise<void>;
}

/**
 * The commit fence (`BaseMlsService.fenceCommits`): refuses every NEW commit, external join and group
 * creation, but not the checkpoints of those already running. Raised BEFORE waiting for the service's
 * own commits, so the wait reads a zero that nothing can raise again (a loop such as
 * `drainOwedInvitationsOnce` re-plans several commits; without the fence the second was granted after
 * the barrier read zero, while the final checkpoint was written).
 */
interface CommitFenceSource {
  fenceCommits?: () => void;
}

export interface MlsHostServiceRunnerDeps {
  /**
   * Builds the worker's MLS service (it may import it lazily). Called at the FIRST call, which the
   * core only forwards once it owns the state: a worker that is waiting for the lock builds, loads
   * and touches nothing. Concurrent first calls share ONE build.
   */
  create: () => IMlsService | Promise<IMlsService>;
  log: (line: string) => void;
  /**
   * Writes the checkpoint the session's persister holds dirty and waits for it
   * (`flushActiveMlsStateEncrypted`: a no-op when nothing is dirty). The worker entry wires it; a
   * runner without one says so at each close, since a final checkpoint is then NOT taken.
   */
  flushCheckpoint?: () => Promise<void>;
  /**
   * Called after the service was destroyed (every reason): the worker forgets the persister that
   * belonged to it (`unregisterMlsStatePersister`), so a re-elected worker's checkpoint never goes
   * to a latched service.
   */
  afterDestroy?: () => void;
  /**
   * Resolves once no commit the SERVICE ITSELF started is in flight (`leadHoldsInFlight() === 0`:
   * `replanOwedInvitations`, `settleUnresolvedCommits`, `startCommitBatch` hold no `mls` call, so the
   * member drain does not see them). The tab model waits on the same barrier before it gives the
   * lead up (`tabLeader.ts`). Absent, nothing is waited for.
   */
  settleLeadHolds?: () => Promise<void>;
}

/**
 * The worker side of the `mls` op: lazily builds the service, refuses what cannot cross, forwards
 * the rest, and FAILS CLOSED after a failed hand-off hold.
 *
 * The hold: in process it cannot reject, but across the port it can, and the page then stops its
 * ratchet (the port host, `mlsHostPort.ts`). The worker does the same on its side, so the two agree
 * without a message between them: a throwing `holdForHandOff` here, or one whose answer never
 * arrived, leaves every ratchet-moving member of THAT TAB refused `hold-failed` until a hold
 * succeeds, the hold is released, or the state is reloaded from disk (the return's reload, which
 * ends a hold). The guard is read twice: when the call arrives, and again just before the member
 * runs - a call that passed the first read while the service was still being built must not
 * outlive a hold that failed meanwhile.
 *
 * CLOSING (gate 2). Once `close()` ran, EVERY new call is refused `not-owner`, the hand-off pair
 * included: a hold taken while the worker drains would outlive the worker's ownership, and a tab
 * that asks for one meets its refusal like any other call. That is unreachable on web today - the
 * hand-off is a Tauri mechanism and Tauri never uses the shared worker - and is kept as the rule so
 * the day it is reachable the answer is already the safe one. Calls that WRITE are drained; the pure
 * waiters ({@link MLS_HOST_PURE_WAITERS}) are answered `not-owner` at close and not waited for,
 * since only `destroy()` can release them.
 */
export function createMlsHostServiceRunner(deps: MlsHostServiceRunnerDeps): MlsHostServiceRunner {
  let building: Promise<IMlsService> | null = null;
  const holdFailedFor = new WeakSet<object>();
  /** The calls running now, by promise, with the member each one is (named when a drain is slow). */
  const inflight = new Map<Promise<unknown>, string>();
  /** Releases the pure waiters in flight, answered `not-owner`, at close. */
  const waiterReleases = new Set<() => void>();
  let closed = false;
  /** Bumped by `reopen`: what a previous service's call or signal does is refused or ignored. */
  let generation = 0;
  /** The service built in this generation, set the moment its build resolves; `null` before and after. */
  let built: IMlsService | null = null;
  const destroyed = new WeakSet<IMlsService>();
  const fenced = new WeakSet<IMlsService>();
  /** Fences a service's commits once (`CommitFenceSource`); false when it exposes no fence. */
  const fenceOnce = (service: IMlsService): boolean => {
    const fence = (service as unknown as CommitFenceSource).fenceCommits;
    if (typeof fence !== 'function') return false;
    if (fenced.has(service)) return true;
    fenced.add(service);
    try {
      fence.call(service);
      deps.log('[MLS-HOST] the commits of the service are fenced');
    } catch (error) {
      deps.log(`[MLS-HOST] ERROR fencing the commits of the service threw: ${String(error)}`);
    }
    return true;
  };
  let writerEndedWired = false;
  let writerEndedListener: ((reason: string) => void) | null = null;

  const refuse = (
    refusal: Extract<MlsHostOutcome, { ok: false }>['refusal'],
    detail: string
  ): MlsHostOutcome => {
    deps.log(`[MLS-HOST] mls call refused ${refusal}: ${detail}`);
    return { ok: false, refusal, detail };
  };

  const holdRefusal = (member: string, tab: object): MlsHostOutcome | null =>
    holdFailedFor.has(tab) && !HAND_OFF_ENDING_MEMBERS.has(member)
      ? refuse('hold-failed', `${member} refused: the hand-off hold failed, no reload yet`)
      : null;

  const runMember = async (call: MlsHostMlsCall, tab: object): Promise<MlsHostOutcome> => {
    const { member, args } = call;
    if (!(member in MLS_HOST_MEMBERS)) return refuse('unknown-op', `no member ${member}`);
    if (!crossesPort(member)) {
      return refuse('not-crossable', `${member} does not cross the port in this slice`);
    }
    if (args.some((a) => typeof a === 'function' || a instanceof AbortSignal)) {
      return refuse('not-crossable', `${member} was given a function or a signal`);
    }
    const early = holdRefusal(member, tab);
    if (early) return early;
    const gen = generation;
    let service: IMlsService;
    try {
      building ??= Promise.resolve()
        .then(deps.create)
        .then((created) => {
          built = created;
          // Built after the lock was stolen: it must never live.
          if (lostRequested) destroyNow(created, 'it was built after the lock was stolen');
          return created;
        });
      service = await building;
    } catch (error) {
      // A failed build is not cached: the next call tries again, and each failure is accused.
      building = null;
      deps.log(`[MLS-HOST] ERROR the worker's MLS service could not be built: ${String(error)}`);
      return {
        ok: false,
        refusal: 'no-service',
        detail: String(error),
        errorName: (error as Error)?.name,
      };
    }
    // THE OWNER IS READ AGAIN AFTER THE BUILD: the lock may have been stolen, or the worker closed, or
    // re-elected into a new generation, while this call was parked on it. Nothing runs on a service
    // the worker no longer owns, and nothing was run: the tab asks the new owner.
    if (gen !== generation || closed || lostRequested) {
      return refuse(
        'not-owner',
        `${member} refused: the worker stopped owning the state during the build`
      );
    }
    // The second read of the guard: a hold of this tab may have failed while the build was awaited.
    const late = holdRefusal(member, tab);
    if (late) return late;
    const fn = (service as unknown as Record<string, unknown>)[member];
    if (typeof fn !== 'function') {
      return refuse('unknown-op', `the service has no ${member}`);
    }
    deps.log(`[MLS-HOST] mls call ${member}`);
    if (!writerEndedWired) {
      writerEndedWired = true;
      (service as unknown as WriterEndedSource).onWriterEnded?.((reason) => {
        if (gen !== generation) {
          deps.log(`[MLS-HOST] a replaced service ended its writing (${reason}): ignored`);
          return;
        }
        deps.log(`[MLS-HOST] ERROR the service ended its own writing: ${reason}`);
        if (writerEndedListener) writerEndedListener(reason);
        else deps.log('[MLS-HOST] ERROR no host is listening: the worker keeps the state latched');
      });
    }
    try {
      const value = await (fn as (...a: unknown[]) => unknown).apply(service, args);
      if (HAND_OFF_ENDING_MEMBERS.has(member)) holdFailedFor.delete(tab);
      return { ok: true, value };
    } catch (error) {
      if (member === HAND_OFF_MEMBER) holdFailedFor.add(tab);
      deps.log(
        `[MLS-HOST] ERROR mls call ${member} threw ${(error as Error)?.name}: ${String(error)}${member === HAND_OFF_MEMBER ? ' - failing closed for this tab until the hold ends' : ''}`
      );
      return {
        ok: false,
        // A typed ANSWER the error carries itself (a 403 for this caller) keeps its code across the
        // port; every other throw is `failed`.
        refusal: typedRefusalOf(error) ?? 'failed',
        detail: String(error),
        errorName: error instanceof Error ? error.name : undefined,
      };
    }
  };

  /** Tracks one running call; a pure waiter also gets the way out that close() uses. */
  const track = (
    call: MlsHostMlsCall,
    running: Promise<MlsHostOutcome>
  ): Promise<MlsHostOutcome> => {
    let result = running;
    if (MLS_HOST_PURE_WAITERS.has(call.member)) {
      result = new Promise<MlsHostOutcome>((resolve, reject) => {
        const release = (): void => {
          waiterReleases.delete(release);
          resolve(
            refuse('not-owner', `${call.member} refused: the worker is handing the state over`)
          );
        };
        waiterReleases.add(release);
        running.then(
          (value) => {
            waiterReleases.delete(release);
            resolve(value);
          },
          (error) => {
            waiterReleases.delete(release);
            reject(error);
          }
        );
      });
    } else {
      inflight.set(running, call.member);
    }
    const done = (): void => {
      inflight.delete(running);
    };
    void running.then(done, done);
    return result;
  };

  /** The running close, shared by a second caller. */
  let closing: Promise<void> | null = null;
  /** The lock was stolen: set once, synchronously, by `close('lost')`; read at every step of a close. */
  let lostRequested = false;
  let signalLost: () => void = () => undefined;
  /** Settles when the lock is stolen: every wait of a close is raced against it. */
  let lostSignal: Promise<void> = new Promise<void>((resolve) => (signalLost = resolve));

  /**
   * Destroys the service NOW, once. `destroy()` latches every state write of the client, so after it
   * no checkpoint of that service lands - which is why a stolen lock calls it synchronously, whatever
   * step a close is at - and the persister bound to it is forgotten.
   */
  const destroyNow = (service: IMlsService, why: string): void => {
    if (destroyed.has(service)) return;
    destroyed.add(service);
    if (built === service) built = null;
    // THE COMMITS ARE FENCED BEFORE THE DESTROY, HERE AND NOT IN `destroy()` (N2): after `lost` a member
    // already running could post its second commit, since the entry read `refusesCommitsHere()`, never
    // true in the worker. Done by the runner so a tab's own `destroy()` (a sign-out, a failed login)
    // behaves exactly as it always did with the switch off.
    fenceOnce(service);
    try {
      service.destroy();
      deps.log(`[MLS-HOST] the service is destroyed (${why})`);
    } catch (error) {
      deps.log(`[MLS-HOST] ERROR destroying the service threw: ${String(error)}`);
    }
    try {
      deps.afterDestroy?.();
    } catch (error) {
      deps.log(`[MLS-HOST] ERROR forgetting the service's persister threw: ${String(error)}`);
    }
  };

  /** Takes the checkpoint the persister holds dirty; a failure is accused, never swallowed. */
  const flushCheckpoint = async (why: string): Promise<void> => {
    if (!deps.flushCheckpoint) {
      deps.log(`[MLS-HOST] ERROR no checkpoint flusher is wired: nothing flushed (${why})`);
      return;
    }
    try {
      await deps.flushCheckpoint();
      deps.log(`[MLS-HOST] checkpoint flushed (${why})`);
    } catch (error) {
      deps.log(
        `[MLS-HOST] ERROR the checkpoint flush failed (${why}): ${String(error)} - the disk holds the last landed checkpoint, the server keeps every frame no checkpoint covers`
      );
    }
  };

  const closeService = async (reason: MlsHostCloseReason): Promise<void> => {
    closed = true;
    const releasing = [...waiterReleases];
    for (const release of releasing) release();
    if (!lostRequested) {
      deps.log(
        `[MLS-HOST] closing the service (${reason}): draining ${inflight.size} call(s) [${[...inflight.values()].join(', ')}], released ${releasing.length} waiter(s)`
      );
      // One line per settled call naming who is still running: a drain that never ends is read from
      // the last line, with no clock in the decision. Only a stolen lock cuts it short.
      const drained = Promise.allSettled(
        [...inflight].map(([running, member]) =>
          running
            .then(
              () => undefined,
              () => undefined
            )
            .then(() => {
              inflight.delete(running);
              deps.log(
                `[MLS-HOST] drained ${member}; ${inflight.size} still running [${[...inflight.values()].join(', ')}]`
              );
            })
        )
      );
      await Promise.race([drained, lostSignal]);
    } else {
      deps.log(
        `[MLS-HOST] the lock was stolen: ${inflight.size} call(s) abandoned, no drain, no checkpoint`
      );
    }
    let service: IMlsService | null = null;
    try {
      service = building ? await building : null;
    } catch {
      // A build that failed left nothing to destroy: it was accused where it failed.
      deps.log('[MLS-HOST] close: the service never built, nothing to destroy');
    }
    building = null;
    if (!service) return;
    if (!lostRequested) {
      // THE GATEWAY SOCKET GOES FIRST: the fence below stops PULLS, not live frames, so a frame
      // arriving mid-close would queue behind the wait for ever. Paused, nothing new arrives. (It is
      // NOT paused before the member drain: a member waiting on the socket would never end.)
      try {
        service.pauseSocket();
        deps.log('[MLS-HOST] closing the service: the gateway socket is paused');
      } catch (error) {
        deps.log(`[MLS-HOST] ERROR pausing the gateway socket threw: ${String(error)}`);
      }
      // NO NEW COMMIT FROM HERE ON, set BEFORE any wait below: the commits the service starts itself
      // are waited for as a count (`settleLeadHolds`), and a count only terminates if nothing can
      // raise it again. The members are drained, so none still needs to commit. A service with no
      // fence is accused: the wait below would be a snapshot, not a proof.
      if (!fenceOnce(service)) {
        deps.log(
          '[MLS-HOST] ERROR the service exposes no commit fence: the wait for its commits is a snapshot'
        );
      }
      // THE SERVICE'S OWN WRITERS: a pull a member started or joined keeps decrypting and persisting
      // after the member's call returned, and destroy() latches `ended` on those writes - frames
      // decrypted in memory and lost with the ratchet state, acked or not. Wait for them first.
      const settled = (service as unknown as WritesSettledSource).whenWritesSettled;
      if (typeof settled === 'function') {
        deps.log('[MLS-HOST] closing the service: waiting for its own pull and drain to settle');
        try {
          await Promise.race([settled.call(service), lostSignal]);
        } catch (error) {
          deps.log(
            `[MLS-HOST] ERROR the service's own writers ended with an error: ${String(error)}`
          );
        }
      } else {
        deps.log(
          '[MLS-HOST] closing the service: it exposes no writer barrier, nothing more to wait for'
        );
      }
    }
    if (!lostRequested && deps.settleLeadHolds) {
      // THE COMMITS THE SERVICE STARTED ITSELF (an owed invitation replanned, unresolved commits
      // settled, a commit batch) take a lead hold, not an `mls` call, so the member drain never saw
      // them; a destroy now would latch the checkpoint their commit is owed (a ghost leaf, a fork).
      deps.log('[MLS-HOST] closing the service: waiting for the commits it started itself');
      try {
        await Promise.race([deps.settleLeadHolds(), lostSignal]);
      } catch (error) {
        deps.log(`[MLS-HOST] ERROR waiting for the service's own commits threw: ${String(error)}`);
      }
    }
    // THE FINAL CHECKPOINT, while the service still lives: destroy() latches the writes, so a
    // checkpoint still in flight or still owed would resolve `ended` and its state be lost. AWAITED:
    // the destroy and both locks wait for it. Skipped when the writes are already latched
    // (`writer-ended`) and when the lock was stolen (another writer may exist: a flush would race it).
    if (reason === 'handed-over' && !lostRequested) {
      await Promise.race([flushCheckpoint('final checkpoint'), lostSignal]);
    } else {
      deps.log(`[MLS-HOST] no final checkpoint (${lostRequested ? 'lost' : reason})`);
    }
    destroyNow(service, lostRequested ? 'lost' : reason);
  };

  return {
    run(call, tab) {
      if (closed) {
        return Promise.resolve(
          refuse('not-owner', `${call.member} refused: the worker is handing the state over`)
        );
      }
      return track(call, runMember(call, tab));
    },
    onWriterEnded(listener) {
      writerEndedListener = listener;
    },
    close(reason = 'handed-over') {
      if (reason === 'lost' && !lostRequested) {
        // SYNCHRONOUS, whatever step a close is at: a flag read at the next await would leave the old
        // service writing (or its put landing) until then. destroy() latches its writes at once.
        lostRequested = true;
        closed = true;
        deps.log('[MLS-HOST] the lock was stolen: the service is destroyed now');
        for (const release of waiterReleases) release();
        if (built) destroyNow(built, 'lost');
        signalLost();
      }
      if (closing) return closing;
      closing = closeService(reason).finally(() => {
        closing = null;
      });
      return closing;
    },
    async flush(why) {
      const gen = generation;
      if (closed || lostRequested || !building) return;
      try {
        await building;
      } catch {
        // A build that failed left nothing to flush: it was accused where it failed.
        return;
      }
      if (gen !== generation || closed || lostRequested) return;
      await flushCheckpoint(why);
    },
    reopen() {
      if (closing) {
        deps.log('[MLS-HOST] ERROR reopen asked while a close is still running: ignored');
        return false;
      }
      generation += 1;
      closed = false;
      building = null;
      built = null;
      writerEndedWired = false;
      lostRequested = false;
      lostSignal = new Promise<void>((resolve) => (signalLost = resolve));
      deps.log(
        `[MLS-HOST] the service runner is reopened (generation ${generation}): the next call builds a fresh service`
      );
      return true;
    },
  };
}
