// Break the app-wide import cycle (see BaseMlsService.removes.test.ts).
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('$lib/mls-client/mlsStatePersisterRegistry', () => ({
  persistMlsStructuralCheckpoint: vi.fn().mockResolvedValue(true),
  scheduleOutboundMlsPersist: vi.fn(),
}));

import { BaseMlsService } from './BaseMlsService';
import { recordingStage } from '../../test/recordingStage';
import { plainCommitLock } from '$lib/mls-client/test/fixtures/plainCommitLock';
import baseTrees from '$lib/mls-client/test/fixtures/staged-base-trees.json';
import { toBase64 } from '$lib/utils/hex';
import { inlineWelcomeGate } from '$lib/mls-client/commitSubmission';

const unhex = (h: string): Uint8Array =>
  Uint8Array.from(h.match(/../g)!.map((b) => Number.parseInt(b, 16)));

/**
 * AN ADD OF ONE DEVICE HANDS THE GATE ITS WELCOME WITH THE COMMIT, so the server stores the Welcome
 * in the transaction that admits the device: there is no moment where the admitted seat is `pending`
 * with no Welcome queued (backlog: a foreground Add stores its Welcome in the same transaction).
 * The request is composed from the stage's record, and the merge that follows witnesses the tree.
 */
describe('BaseMlsService - an Add of one device carries its Welcome in the commit request', () => {
  const real = baseTrees['add-1'];
  const welcome = new Uint8Array([9, 8, 7]);
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    inlineWelcomeGate.on = true;
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    inlineWelcomeGate.on = false;
    vi.restoreAllMocks();
  });

  async function run(opts: {
    exportedTree: Uint8Array;
    excludeDeviceIds: string[];
    groupInfo?: Uint8Array;
  }) {
    const submitCommit = vi.fn().mockResolvedValue({ accepted: true, newEpoch: 6 });
    // The fixture is the base of epoch 1: the commit is staged on epoch 0.
    const recorder = recordingStage(() => 0);
    const ctx = {
      pendingSubmission: recorder.pendingSubmission,
      userId: 'user-a',
      deviceId: 'web-a',
      delivery: { submitCommit },
      ...plainCommitLock,
      runUnderMlsLock: <T>(fn: () => Promise<T>) => fn(),
      freshEpoch: vi.fn().mockResolvedValue(0),
      ownLeafKey: vi.fn(async () => 'k-leaf'),
      mergePendingCommit: vi.fn().mockResolvedValue(undefined),
      mergePendingCommitOwingWelcome: vi.fn().mockResolvedValue(undefined),
      exportRatchetTree: vi.fn().mockResolvedValue(opts.exportedTree),
      groupsWithPendingCommit: vi.fn(async () => []),
      ...Object.fromEntries(
        [
          'settleUnresolvedLocked',
          'checkpointStageBeforeSend',
          'submitRecorded',
          'requestRecorded',
          'checkpointStagesBeforeSend',
          'commitAttemptsLocked',
          'clearStageOf',
          'stageCommitAttemptLocked',
          'refuseUnsentStage',
          'sayAdmits',
          'resolveFirstRequest',
          'finishAcceptedCommit',
          'mergeAccepted',
          'noteOwnLeafReplaced',
        ].map((name) => [
          name,
          (BaseMlsService.prototype as unknown as Record<string, unknown>)[name],
        ])
      ),
    };
    const transaction = (
      BaseMlsService.prototype as unknown as {
        runCommitTransaction(
          g: string,
          stage: (intent: Uint8Array) => Promise<unknown>,
          opts: unknown
        ): Promise<unknown>;
      }
    ).runCommitTransaction;
    await transaction.call(
      ctx,
      'g-1',
      recorder.wrap(async () => ({
        commit: new Uint8Array([1]),
        groupInfo: opts.groupInfo ?? unhex(real.base),
        welcome,
        addedIndices: [0],
      })),
      { excludeDeviceIds: opts.excludeDeviceIds, exportTree: true }
    );
    return submitCommit;
  }

  it('sends the Welcome and the staged-base tree as the 10th argument, for the device it admits', async () => {
    const submitCommit = await run({
      exportedTree: unhex(real.tree),
      excludeDeviceIds: ['user-a:web-a', 'user-b:web-b'],
    });

    const args = submitCommit.mock.calls[0];
    expect(args[5]).toEqual([{ userId: 'user-b', deviceId: 'web-b' }]);
    expect(args[8]).toBe(false);
    expect(args[9]).toEqual({
      userId: 'user-b',
      deviceId: 'web-b',
      payload: toBase64(welcome),
      ratchetTree: toBase64(unhex(real.tree)),
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('says a defect at ERROR when the merged tree is not the one stored with the Welcome', async () => {
    await run({
      exportedTree: new Uint8Array([0xde, 0xad]),
      excludeDeviceIds: ['user-a:web-a', 'user-b:web-b'],
    });

    expect(String(error.mock.calls[0][0])).toContain('NOT the tree the merge exported');
  });

  it('sends no Welcome for a bulk Add: it keeps its own request', async () => {
    const submitCommit = await run({
      exportedTree: unhex(real.tree),
      excludeDeviceIds: ['user-a:web-a', 'user-b:web-b', 'user-c:web-c'],
    });

    expect(submitCommit.mock.calls[0]).toHaveLength(6 + 2 /* removes, seat generation */);
    expect(submitCommit.mock.calls[0][9]).toBeUndefined();
  });
});
