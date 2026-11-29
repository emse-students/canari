// @vitest-environment happy-dom
// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
const persistMlsStructuralCheckpoint = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  persistMlsStructuralCheckpoint: (...a: unknown[]) => persistMlsStructuralCheckpoint(...a),
  scheduleOutboundMlsPersist: () => undefined,
}));

import { BaseMlsService } from './BaseMlsService';
import {
  CommitStageNotSavedError,
  type PendingSubmissionRead,
} from '$lib/mls-client/commitSubmission';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import type { MlsPerGroupScheduler } from '$lib/mls-client/mlsPerGroupScheduler';
import { MlsCheckpointNotWrittenError } from '$lib/utils/hex';

/**
 * A NEW DEVICE'S RESTORE WAS PACED BY ONE MEMBER DEVICE ADDING IT GROUP BY GROUP (measured
 * 2026-11-24: 153 Adds, ~2 Welcomes a second, each Add alone under the MLS mutex with its own
 * checkpoint of the whole state). The one-device Adds now share holds (`commitBatch.ts`): every
 * commit that waited for the mutex is staged, ONE checkpoint covers every stage, the first requests
 * leave together, and each answer is read alone.
 *
 * These cases run the REAL `runCommitTransaction` and the REAL scheduler; only the platform
 * primitives and the network are stand-ins, the network's answers are promises the test settles by
 * hand, and every assertion is an order or a count, never a duration.
 */

/** @see BaseMlsService.mailboxBarrier.test.ts - same reason the cast is what instantiates the base. */
abstract class Harness extends BaseMlsService {}

type Answer = { accepted: boolean; duplicate?: boolean; reason?: string; currentEpoch?: number };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setup() {
  const svc = new (Harness as unknown as new (platform: 'web' | 'tauri') => BaseMlsService)('web');
  const order: string[] = [];
  const state = new Map<string, PendingSubmissionRead>();
  /** group -> the answer its request gets, settled by the test. */
  const answers = new Map<string, ReturnType<typeof deferred<Answer>>>();
  const submitCommit = vi.fn(async (groupId: string) => {
    order.push(`request ${groupId}`);
    const d = deferred<Answer>();
    answers.set(groupId, d);
    return d.promise;
  });
  Object.assign(svc, {
    userId: 'user-a',
    deviceId: 'web-a',
    delivery: { submitCommit },
    unresolvedGroups: new Set<string>(),
    freshEpoch: vi.fn().mockResolvedValue(5),
    getEpoch: vi.fn(() => 5),
    catchUpOnRefusedCommit: vi.fn().mockResolvedValue(undefined),
    pendingSubmission: vi.fn(async (g: string) => state.get(g) ?? { status: 'none' }),
    groupsWithPendingCommit: vi.fn(async () => [...state.keys()]),
    mergePendingCommit: vi.fn(async (g: string) => {
      order.push(`merge ${g}`);
      state.delete(g);
    }),
    clearPendingCommit: vi.fn(async (g: string) => {
      order.push(`clear ${g}`);
      state.delete(g);
    }),
  });
  const inner = svc as unknown as {
    messageScheduler: MlsPerGroupScheduler;
    runCommitTransaction(
      g: string,
      stage: (intent: Uint8Array) => Promise<{ commit: Uint8Array; groupInfo: Uint8Array }>,
      opts?: { batchable?: boolean }
    ): Promise<unknown>;
  };
  /** A batchable commit of `groupId`, staged as the crate does: ONE call stages and records. */
  const add = (groupId: string) =>
    inner.runCommitTransaction(
      groupId,
      async (intent) => {
        if (state.has(groupId))
          throw new Error(`a second stage in ${groupId} while one is pending`);
        order.push(`stage ${groupId}`);
        state.set(groupId, {
          status: 'recorded',
          record: {
            intent,
            baseEpoch: 5,
            commit: new Uint8Array([1]),
            groupInfo: new Uint8Array([2]),
            addedIndices: [],
          },
        });
        return { commit: new Uint8Array([1]), groupInfo: new Uint8Array([2]) };
      },
      { batchable: true }
    );
  /** Holds the mutex until the returned function is called, so commits queue behind it. */
  const holdMutex = () => {
    const d = deferred<void>();
    const held = svc.runUnderMlsLock(() => d.promise);
    return async () => {
      d.resolve();
      await held;
    };
  };
  const answer = (groupId: string, a: Answer) => answers.get(groupId)!.resolve(a);
  return { svc, order, state, submitCommit, add, holdMutex, answer, inner };
}

describe('one-device Adds waiting for the MLS mutex share one hold', () => {
  beforeEach(() => {
    persistMlsStructuralCheckpoint.mockReset().mockImplementation(async () => {
      // The checkpoint lands between every stage and every request: that is the invariant.
      orderRef?.push('checkpoint');
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    orderRef = null;
    vi.restoreAllMocks();
  });
  let orderRef: string[] | null = null;

  it('stages every waiting Add, writes ONE checkpoint, sends every first request before any answer, then merges each', async () => {
    const t = setup();
    orderRef = t.order;
    const release = await t.holdMutex();
    const commits = ['g-a', 'g-b', 'g-c'].map((g) => t.add(g));
    await release();

    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(3));
    // Every request left while none was answered: the requests run together, under one loan.
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'stage g-c',
      'checkpoint',
      'request g-a',
      'request g-b',
      'request g-c',
    ]);
    expect(persistMlsStructuralCheckpoint).toHaveBeenCalledTimes(1);
    expect(t.inner.messageScheduler.isCommittingIn('g-b')).toBe(true);

    // Answered out of order; read in the batch's order, each alone.
    t.answer('g-c', { accepted: true });
    t.answer('g-a', { accepted: true });
    t.answer('g-b', { accepted: true });
    await Promise.all(commits);
    expect(t.order.slice(7)).toEqual(['merge g-a', 'merge g-b', 'merge g-c']);
    expect(t.state.size).toBe(0);
    expect(t.inner.messageScheduler.commitHolds).toBe(false);
  });

  it('a refused member is cleared and refused ALONE; the others merge', async () => {
    const t = setup();
    orderRef = t.order;
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b').catch((e: unknown) => e);
    await release();
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(2));

    t.answer('g-b', { accepted: false, reason: 'epoch_mismatch', currentEpoch: 6 });
    t.answer('g-a', { accepted: true });
    await a;
    expect(await b).toBeInstanceOf(CommitRefusedError);
    expect(t.order).toContain('merge g-a');
    expect(t.order).toContain('clear g-b');
    expect(t.order).not.toContain('merge g-b');
  });

  it('a checkpoint that stored nothing sends nothing, and clears every stage it was to cover', async () => {
    const t = setup();
    orderRef = t.order;
    persistMlsStructuralCheckpoint.mockRejectedValueOnce(
      new MlsCheckpointNotWrittenError('store', new Error('QuotaExceeded'))
    );
    const release = await t.holdMutex();
    const results = ['g-a', 'g-b'].map((g) => t.add(g).catch((e: unknown) => e));
    await release();

    const errors = await Promise.all(results);
    for (const e of errors) expect(e).toBeInstanceOf(CommitStageNotSavedError);
    expect(t.submitCommit).not.toHaveBeenCalled();
    expect(t.order).toEqual(['stage g-a', 'stage g-b', 'clear g-a', 'clear g-b']);
  });

  it('never stages two commits of one group in one hold: the second waits for the next', async () => {
    const t = setup();
    orderRef = t.order;
    const release = await t.holdMutex();
    const first = t.add('g-a');
    const other = t.add('g-b');
    const second = t.add('g-a');
    await release();

    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(2));
    t.answer('g-a', { accepted: true });
    t.answer('g-b', { accepted: true });
    await Promise.all([first, other]);

    // The second Add of g-a is staged only after the first merged, in a hold of its own.
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(3));
    t.answer('g-a', { accepted: true });
    await second;
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'checkpoint',
      'request g-a',
      'request g-b',
      'merge g-a',
      'merge g-b',
      'stage g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
    ]);
  });

  it('a lone Add is a batch of one, granted at once: nothing waits for company', async () => {
    const t = setup();
    orderRef = t.order;
    const lone = t.add('g-a');
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(1));
    t.answer('g-a', { accepted: true });
    await lone;
    expect(t.order).toEqual(['stage g-a', 'checkpoint', 'request g-a', 'merge g-a']);
  });
});
