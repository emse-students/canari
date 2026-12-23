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
import type { MlsPerGroupScheduler, MlsQueuedMessage } from '$lib/mls-client/mlsPerGroupScheduler';
import type { DeliveryChannel } from '$lib/mls-client/incomingDelivery';
import { CommitOutcomeUnknownError } from '$lib/mls-client/commitSubmission';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { isEpochAdvanceInFlight } from '$lib/utils/chat/epochSendBarrier';
import { MlsCheckpointNotWrittenError } from '$lib/utils/hex';
import type { MlsServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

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

function setup(initial?: Map<string, PendingSubmissionRead>) {
  const svc = new (Harness as unknown as new (
    platform: 'web' | 'tauri',
    environment: MlsServiceEnvironment
  ) => BaseMlsService)('web', testServiceEnvironment());
  const order: string[] = [];
  const state = new Map<string, PendingSubmissionRead>(initial ?? []);
  /** group -> the answer its request gets, settled by the test. */
  const answers = new Map<string, ReturnType<typeof deferred<Answer>>>();
  /** group -> scripted answers for its next requests, in order; a deferred one when none is left. */
  const scripted = new Map<string, Array<() => Promise<Answer>>>();
  const submitCommit = vi.fn(async (groupId: string) => {
    order.push(`request ${groupId}`);
    const next = scripted.get(groupId)?.shift();
    if (next) return next();
    const d = deferred<Answer>();
    answers.set(groupId, d);
    return d.promise;
  });
  /** Groups whose stage throws, as a platform refusing to stage would. */
  const failStage = new Set<string>();
  /** Runs right after `groupId`'s stage - a slow stage, for the budget. */
  const afterStage = new Map<string, () => void>();
  /** Groups whose stage writes no record beside its commit, as a defective platform would. */
  const noRecord = new Set<string>();
  /** Groups whose clear throws. */
  const failClear = new Set<string>();
  const ackMessages = vi.fn(async (_ids: string[]) => undefined);
  Object.assign(svc, {
    userId: 'user-a',
    deviceId: 'web-a',
    delivery: {
      submitCommit,
      ackMessages,
      pullPendingMessagesJson: vi.fn().mockResolvedValue(undefined),
    },
    // The pipeline's decrypt: the frame is "applied" when this runs.
    messageCallback: vi.fn(async (_sender: string, _content: Uint8Array, groupId?: string) => {
      order.push(`decrypt ${groupId}`);
      return true;
    }),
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
      if (failClear.has(g)) throw new Error(`clear refused in ${g}`);
      order.push(`clear ${g}`);
      state.delete(g);
    }),
  });
  const inner = svc as unknown as {
    messageScheduler: MlsPerGroupScheduler;
    unresolvedGroups: Set<string>;
    enqueueMessage(msg: MlsQueuedMessage, channel: DeliveryChannel): void;
    runCommitTransaction(
      g: string,
      stage: (intent: Uint8Array) => Promise<{ commit: Uint8Array; groupInfo: Uint8Array }>,
      opts?: { batchable?: boolean }
    ): Promise<unknown>;
  };
  /** A commit of `groupId`, staged as the crate does: ONE call stages and records. */
  const commit = (groupId: string, label: string, batchable: boolean) =>
    inner.runCommitTransaction(
      groupId,
      async (intent) => {
        if (state.has(groupId))
          throw new Error(`a second stage in ${groupId} while one is pending`);
        if (failStage.has(groupId)) throw new Error(`stage refused in ${groupId}`);
        order.push(`${label} ${groupId}`);
        afterStage.get(groupId)?.();
        if (noRecord.has(groupId))
          return { commit: new Uint8Array([1]), groupInfo: new Uint8Array([2]) };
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
      { batchable }
    );
  /** A batchable commit of `groupId` - a one-device Add. */
  const add = (groupId: string) => commit(groupId, 'stage', true);
  /** A commit of `groupId` run ALONE - a Remove, a leaf refresh. */
  const lone = (groupId: string) => commit(groupId, 'stage-alone', false);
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
  const script = (groupId: string, ...next: Array<() => Promise<Answer>>) =>
    scripted.set(groupId, next);
  /** A live frame of `groupId` with a queue row, so the drain acknowledges it. */
  const deliver = (groupId: string, qId: string) =>
    inner.enqueueMessage(
      {
        senderId: 'user-b',
        ciphertext: new Uint8Array([1]),
        groupId,
        isWelcome: false,
        isCommit: false,
        queuedMessageId: qId,
      },
      'live'
    );
  return {
    svc,
    order,
    state,
    submitCommit,
    add,
    lone,
    holdMutex,
    answer,
    script,
    failStage,
    afterStage,
    noRecord,
    failClear,
    deliver,
    ackMessages,
    inner,
  };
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

/** What the review of #4269 asked to be pinned: every way one member of a batch can end. */
describe('each member of a batch ends as a lone commit would', () => {
  let orderRef: string[] | null = null;
  beforeEach(() => {
    persistMlsStructuralCheckpoint.mockReset().mockImplementation(async () => {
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

  const lost = () => Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
  const accepted = () => Promise.resolve({ accepted: true });
  const overtaken = () =>
    Promise.reject(
      new ApiRefusalError(409, 'SEAT_CLAIM_OVERTAKEN', 'Commit submission HTTP error (409)')
    );

  it('a member answered 409 SEAT_CLAIM_OVERTAKEN is re-staged INSIDE the hold, and no frame of its group is applied in between', async () => {
    const t = setup();
    orderRef = t.order;
    t.script('g-a', overtaken, accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b');
    await release();
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(2));
    // A frame of g-a - another member's Remove, say - arrives while the batch holds.
    t.deliver('g-a', 'q-a');
    t.answer('g-b', { accepted: true });
    await Promise.all([a, b]);
    await vi.waitFor(() => expect(t.order).toContain('decrypt g-a'));

    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'checkpoint',
      'request g-a',
      'request g-b',
      'clear g-a',
      // g-b's answer was in hand: resolved before g-a's rebuild.
      'merge g-b',
      'stage g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
      'decrypt g-a',
    ]);
  });

  it('a member whose first request AND resubmission get no answer is kept UNKNOWN and indexed, while the others merge', async () => {
    const t = setup();
    orderRef = t.order;
    t.script('g-a', lost, lost);
    t.script('g-b', accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a').catch((e: unknown) => e);
    const b = t.add('g-b');
    await release();

    expect(await a).toBeInstanceOf(CommitOutcomeUnknownError);
    await b;
    expect(t.inner.unresolvedGroups.has('g-a')).toBe(true);
    expect(t.state.get('g-a')).toMatchObject({ status: 'recorded' });
    expect(t.order).toContain('merge g-b');
    expect(t.order).not.toContain('clear g-a');
  });

  it('a checkpoint whose write may have landed sends nothing and keeps EVERY member unknown and indexed', async () => {
    const t = setup();
    orderRef = t.order;
    persistMlsStructuralCheckpoint.mockRejectedValueOnce(new Error('the write may have landed'));
    const release = await t.holdMutex();
    const results = ['g-a', 'g-b'].map((g) => t.add(g).catch((e: unknown) => e));
    await release();

    for (const e of await Promise.all(results)) {
      expect(e).toBeInstanceOf(CommitOutcomeUnknownError);
    }
    expect(t.submitCommit).not.toHaveBeenCalled();
    expect([...t.inner.unresolvedGroups].sort()).toEqual(['g-a', 'g-b']);
    expect([...t.state.keys()].sort()).toEqual(['g-a', 'g-b']);
  });

  it('a member refused at its stage is refused alone; the rest share the checkpoint and merge', async () => {
    const t = setup();
    orderRef = t.order;
    t.failStage.add('g-b');
    t.script('g-a', accepted);
    t.script('g-c', accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b').catch((e: unknown) => e);
    const c = t.add('g-c');
    await release();

    await Promise.all([a, c]);
    expect(String(await b)).toContain('stage refused in g-b');
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-c',
      'checkpoint',
      'request g-a',
      'request g-c',
      'merge g-a',
      'merge g-c',
    ]);
  });

  it('the shared budget running out mid-batch: later members are not staged, a staged one is cleared unsent', async () => {
    const t = setup();
    orderRef = t.order;
    let clock = 1_000_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    // g-a's stage is slow: 70 s of the 90 s hold budget, so no 30 s request may start after it.
    t.afterStage.set('g-a', () => {
      clock += 70_000;
    });
    const release = await t.holdMutex();
    const a = t.add('g-a').catch((e: unknown) => e);
    const b = t.add('g-b').catch((e: unknown) => e);
    await release();

    const [ea, eb] = await Promise.all([a, b]);
    expect(ea).toBeInstanceOf(CommitRefusedError);
    expect(eb).toBeInstanceOf(CommitRefusedError);
    expect(t.submitCommit).not.toHaveBeenCalled();
    // g-b was never staged; g-a was, checkpointed alone, and cleared before any request.
    expect(t.order).toEqual(['stage g-a', 'checkpoint', 'clear g-a']);
    expect(t.state.size).toBe(0);
  });

  it("during the loan, another group's frame is applied and ACKed; a batched group's only after the merges", async () => {
    const t = setup();
    orderRef = t.order;
    const release = await t.holdMutex();
    const commits = ['g-a', 'g-b'].map((g) => t.add(g));
    await release();
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(2));
    const acked = () => t.ackMessages.mock.calls.flatMap((c) => c[0] as string[]);

    t.deliver('g-c', 'q-c');
    t.deliver('g-a', 'q-a');
    await vi.waitFor(() => expect(acked()).toEqual(['q-c']));
    expect(t.order.filter((l) => l.startsWith('decrypt'))).toEqual(['decrypt g-c']);

    t.answer('g-a', { accepted: true });
    t.answer('g-b', { accepted: true });
    await Promise.all(commits);
    await vi.waitFor(() => expect(acked()).toEqual(['q-c', 'q-a']));
    expect(t.order.indexOf('decrypt g-a')).toBeGreaterThan(t.order.indexOf('merge g-b'));
  });

  it('a send barrier falls as soon as ITS member is resolved, not at the end of the hold', async () => {
    const t = setup();
    orderRef = t.order;
    t.script('g-a', accepted);
    // g-b: no answer, then a resubmission the test holds open.
    t.script('g-b', lost);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b');
    await release();

    // g-a merged; g-b's resubmission is still on the wire, inside the same hold. The callers'
    // promises settle only when the hold ends, so the order is what is read here.
    await vi.waitFor(() => expect(t.submitCommit).toHaveBeenCalledTimes(3));
    expect(t.order).toContain('merge g-a');
    expect(isEpochAdvanceInFlight('g-a')).toBe(false);
    expect(isEpochAdvanceInFlight('g-b')).toBe(true);
    t.answer('g-b', { accepted: true });
    await Promise.all([a, b]);
    expect(isEpochAdvanceInFlight('g-b')).toBe(false);
  });

  it('a loan that could not be opened is each member NO ANSWER: each is resubmitted alone, none left untracked', async () => {
    const t = setup();
    orderRef = t.order;
    const scheduler = t.inner.messageScheduler;
    const real = scheduler.lendMlsLockWhile.bind(scheduler);
    vi.spyOn(scheduler, 'lendMlsLockWhile').mockImplementation((groups, work) =>
      typeof groups === 'string'
        ? real(groups, work)
        : Promise.reject(new Error('MLS mutex loan refused for the batch'))
    );
    t.script('g-a', accepted);
    t.script('g-b', accepted);
    const release = await t.holdMutex();
    const commits = ['g-a', 'g-b'].map((g) => t.add(g));
    await release();

    await Promise.all(commits);
    // Only the resubmissions left; each merged.
    expect(t.submitCommit).toHaveBeenCalledTimes(2);
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'checkpoint',
      'request g-a',
      'merge g-a',
      'request g-b',
      'merge g-b',
    ]);
  });

  it('a restart from the shared checkpoint, one member merged and one kept, settles both from the record', async () => {
    const t = setup();
    orderRef = t.order;
    let snapshot = new Map<string, PendingSubmissionRead>();
    persistMlsStructuralCheckpoint.mockImplementationOnce(async () => {
      snapshot = new Map(t.state);
    });
    t.script('g-a', accepted);
    t.script('g-b', lost, lost);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b').catch((e: unknown) => e);
    await release();
    await a;
    expect(await b).toBeInstanceOf(CommitOutcomeUnknownError);
    expect([...snapshot.keys()].sort()).toEqual(['g-a', 'g-b']);

    // The process dies; the reload holds what the shared checkpoint wrote: BOTH stages.
    const after = setup(snapshot);
    orderRef = after.order;
    after.script('g-a', () => Promise.resolve({ accepted: true, duplicate: true }));
    after.script('g-b', accepted);
    await after.svc.settleUnresolvedCommits(['g-a', 'g-b']);
    expect(after.order.filter((l) => l.startsWith('merge')).sort()).toEqual([
      'merge g-a',
      'merge g-b',
    ]);
    expect(after.state.size).toBe(0);
  });

  it('every answer in hand is resolved before any rebuild: a rebuild never spends the budget a resubmission needed', async () => {
    const t = setup();
    orderRef = t.order;
    let clock = 1_000_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    // g-a's REBUILT stage is slow: 70 s of the 90 s budget, so no request may start after it.
    let stagesOfA = 0;
    t.afterStage.set('g-a', () => {
      if (++stagesOfA === 2) clock += 70_000;
    });
    t.script('g-a', overtaken, accepted);
    t.script('g-b', lost, accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a').catch((e: unknown) => e);
    const b = t.add('g-b');
    await release();

    // g-b's answer was in hand (none): its resubmission left before g-a's rebuild spent the budget.
    await b;
    expect(await a).toBeInstanceOf(CommitRefusedError);
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'checkpoint',
      'request g-a',
      'request g-b',
      'clear g-a',
      'request g-b',
      'merge g-b',
      'stage g-a',
      'checkpoint',
      'clear g-a',
    ]);
    expect(t.inner.unresolvedGroups.has('g-b')).toBe(false);
  });

  it("a group's commit run alone that asked first is not overtaken by a later Add of that group batched into an earlier hold", async () => {
    const t = setup();
    orderRef = t.order;
    t.script('g-b', accepted);
    t.script('g-a', accepted, accepted);
    const release = await t.holdMutex();
    const b = t.add('g-b'); // the batch asks for the mutex
    const removal = t.lone('g-a'); // a Remove of g-a asks alone, behind it
    const a = t.add('g-a'); // an Add of g-a joins the batch that asked first - after the Remove
    await release();
    await Promise.all([b, removal, a]);

    expect(t.order).toEqual([
      'stage g-b',
      'checkpoint',
      'request g-b',
      'merge g-b',
      'stage-alone g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
      'stage g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
    ]);
  });

  it('a commit run alone that asked AFTER a batched Add of its group keeps its place behind it', async () => {
    const t = setup();
    orderRef = t.order;
    t.script('g-a', accepted, accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const removal = t.lone('g-a');
    await release();
    await Promise.all([a, removal]);

    expect(t.order).toEqual([
      'stage g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
      'stage-alone g-a',
      'checkpoint',
      'request g-a',
      'merge g-a',
    ]);
  });

  it('a stage left with no record is cleared and said as a defect; the others merge', async () => {
    const t = setup();
    orderRef = t.order;
    t.noRecord.add('g-b');
    t.script('g-a', accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b').catch((e: unknown) => e);
    await release();

    await a;
    expect(String(await b)).toContain('has no usable record');
    expect(t.order).toEqual([
      'stage g-a',
      'stage g-b',
      'clear g-b',
      'checkpoint',
      'request g-a',
      'merge g-a',
    ]);
    expect(t.inner.unresolvedGroups.has('g-b')).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('cleared before sending anything')
    );
  });

  it('a stage left with no record whose clear FAILS is said as a defect and indexed for the next settlement', async () => {
    const t = setup();
    orderRef = t.order;
    t.noRecord.add('g-b');
    t.failClear.add('g-b');
    t.script('g-a', accepted);
    const release = await t.holdMutex();
    const a = t.add('g-a');
    const b = t.add('g-b').catch((e: unknown) => e);
    await release();

    await a;
    expect(String(await b)).toContain('has no usable record');
    // The shared checkpoint may have written the stray stage: the group is indexed, so the next
    // settlement reads it rather than nothing knowing it is there.
    expect(t.inner.unresolvedGroups.has('g-b')).toBe(true);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('its clear failed'));
    expect(t.order).toEqual(['stage g-a', 'stage g-b', 'checkpoint', 'request g-a', 'merge g-a']);
  });
});
