import type { IMlsService } from '$lib/mls-client/IMlsService';
import { MLS_HOST_MEMBERS } from './mlsHostInPage';
import { typedRefusalOf, type MlsHostMlsCall, type MlsHostOutcome } from './mlsHostProtocol';

/**
 * The members that are `async` by type yet cannot cross a port, each for a reason the type does not
 * show: they take a CALLBACK (a function does not survive structured clone, and the lock or the
 * hold it lends spans the callback's own awaits), return a live OBJECT (a decrypt session is
 * methods, not data), or bind the page's own socket (`connect`, which pull request 3 moves). Each is
 * answered `not-crossable` without running; pull requests 3 and 4 give each its port shape.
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
 * 2026-12-16). `waitForMessageQueueIdle` and `waitForGroupQueueIdle` are NOT here: they start or join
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

/** Runs one `mls` call on the worker's MLS service. */
export interface MlsHostServiceRunner {
  /**
   * `tab` is the calling tab's port, an opaque key: the hand-off hold's fail-closed state is kept
   * PER TAB, as the port host keeps it (`mlsHostPort.ts`), so one tab's refused hold stops that
   * tab's ratchet and no other's.
   */
  run(call: MlsHostMlsCall, tab: object): Promise<MlsHostOutcome>;
  /**
   * Ends the service's life for good (a hand-over to the served build, gate 2 of
   * docs/wiki/frontend/mls-shared-worker.md): refuses every new call, waits for the ones in flight to
   * settle (a commit is never cut in half), then destroys the service - its socket released, no state
   * write landing after it - so the successor never meets a second writer. Never rejects.
   */
  close(): Promise<void>;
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

export interface MlsHostServiceRunnerDeps {
  /**
   * Builds the worker's MLS service (it may import it lazily). Called at the FIRST call, which the
   * core only forwards once it owns the state: a worker that is waiting for the lock builds, loads
   * and touches nothing. Concurrent first calls share ONE build.
   */
  create: () => IMlsService | Promise<IMlsService>;
  log: (line: string) => void;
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
    let service: IMlsService;
    try {
      building ??= Promise.resolve().then(deps.create);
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
    async close() {
      closed = true;
      const releasing = [...waiterReleases];
      for (const release of releasing) release();
      deps.log(
        `[MLS-HOST] closing the service: draining ${inflight.size} call(s) [${[...inflight.values()].join(', ')}], released ${releasing.length} waiter(s)`
      );
      // One line per settled call naming who is still running: a drain that never ends is read from
      // the last line, with no clock in the decision.
      await Promise.allSettled(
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
      let service: IMlsService | null = null;
      try {
        service = building ? await building : null;
      } catch {
        // A build that failed left nothing to destroy: it was accused where it failed.
        deps.log('[MLS-HOST] close: the service never built, nothing to destroy');
      }
      building = null;
      if (!service) return;
      // THE SERVICE'S OWN WRITERS: a pull a member started or joined keeps decrypting and persisting
      // after the member's call returned, and destroy() latches `ended` on those writes - frames
      // decrypted in memory and lost with the ratchet state, acked or not. Wait for them first.
      const settled = (service as unknown as WritesSettledSource).whenWritesSettled;
      if (typeof settled === 'function') {
        deps.log('[MLS-HOST] closing the service: waiting for its own pull and drain to settle');
        try {
          await settled.call(service);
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
      try {
        service.destroy();
        deps.log('[MLS-HOST] the service is destroyed');
      } catch (error) {
        deps.log(`[MLS-HOST] ERROR destroying the service threw: ${String(error)}`);
      }
    },
  };
}
