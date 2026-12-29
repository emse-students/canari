// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));

// THE ROLE OF THE TAB WHOSE CODE IS RUNNING: both tabs share this one module, so the role is set
// before each tab acts - exactly the fact each real document reads from its own election.
const role = vi.hoisted(() => ({ now: 'undecided' as 'leader' | 'follower' | 'undecided' }));
vi.mock('$lib/mls-client/tabLeader', () => ({
  getTabLeadership: () => role.now,
  leaderLockReleasedForUnload: () => false,
}));

import { BaseMlsService } from './BaseMlsService';
import { CheckpointTurns } from '$lib/mls-client/checkpointTurns';
import { RowsOwedLedger } from '$lib/mls-client/rowsOwed';
import { FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { noteMlsStateLoaded, resetStateAuthorityForTests } from '$lib/mls-client/stateAuthority';

/**
 * TWO TABS CAN NEVER BOTH CREATE A COMMIT FOR THE SAME GROUP (docs/wiki/frontend/mls-shared-worker.md,
 * the gesture host). The central guard is `runCommitTransaction`: every service method that stages a
 * commit goes through it (the external join and the leaf refresh refuse at their own entry too).
 * A tab that is not the leader, or leads on a copy it loaded as a follower, refuses with the typed
 * {@link FollowerTabCommitError} BEFORE a lock, a stage or a request.
 *
 * "REACHED THE COMMIT" is observed at the two doors a commit enters through after the guard: the
 * mutex-held attempt loop and the batch queue.
 */
type Gesture = readonly [name: string, run: (svc: BaseMlsService) => Promise<unknown>];

const device = { keyPackage: new Uint8Array([1]), userId: 'u2', deviceId: 'd2' };

const GESTURES: readonly Gesture[] = [
  ['addMember (one device add)', (s) => s.addMember('g', device)],
  ['replaceMember (kick and re-add)', (s) => s.replaceMember('g', device)],
  ['addMembersBulk (invite)', (s) => s.addMembersBulk('g', [device])],
  ['removeMember', (s) => s.removeMember('g', ['u2'])],
  ['removeMemberDevice (revoked leaf)', (s) => s.removeMemberDevice('g', ['u2:d2'])],
  ['removeDepartedMembers (leave sweep)', (s) => s.removeDepartedMembers('g', ['u2'])],
  ['refreshOwnLeaf (key update)', (s) => s.refreshOwnLeaf('g')],
];

function tab() {
  const reached = { commits: 0 };
  const svc = Object.create(BaseMlsService.prototype) as BaseMlsService;
  const stop = new Error('test stops here: the commit was reached');
  Object.assign(svc, {
    vetKeyPackage: async () => 'pinned',
    refuseKeyPackageLackingKind: async () => undefined,
    assertOnPublishedBranch: async () => async () => {},
    isDistributionGroup: () => false,
    messageScheduler: { stampArrival: () => 0 },
    commitBatches: {
      enqueue: (entry: { reject(e: unknown): void }) => {
        reached.commits++;
        entry.reject(stop);
        return false;
      },
    },
    runCommitUnderMlsLock: async (_g: string, run: () => Promise<unknown>) => run(),
    commitAttemptsLocked: async () => {
      reached.commits++;
      throw stop;
    },
  });
  return { svc, reached, stop };
}

beforeEach(() => {
  resetStateAuthorityForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  role.now = 'undecided';
});

describe('a tab that does not own the MLS state creates no commit, whatever the gesture', () => {
  const NOT_OWNERS = [
    ['a follower', 'follower', false],
    ['a leader promoted in place, its reload owed', 'leader', false],
  ] as const;

  for (const [who, leadership, loadedAsLeader] of NOT_OWNERS) {
    it.each(GESTURES)(`${who}: %s is refused, typed, before any commit`, async (_n, run) => {
      role.now = leadership;
      noteMlsStateLoaded(loadedAsLeader);
      const { svc, reached } = tab();
      await expect(run(svc)).rejects.toBeInstanceOf(FollowerTabCommitError);
      expect(reached.commits).toBe(0);
    });
  }

  it('the external join is a commit too, and refuses at its own entry', async () => {
    role.now = 'follower';
    noteMlsStateLoaded(false);
    const { svc, reached } = tab();
    await expect(svc.externalJoin('g')).rejects.toBeInstanceOf(FollowerTabCommitError);
    expect(reached.commits).toBe(0);
  });
});

describe('two tabs, one group: only the one that owns the state reaches a commit', () => {
  it.each(GESTURES)('%s: the leader reaches it, the follower never does', async (_n, run) => {
    const leaderTab = tab();
    const followerTab = tab();

    role.now = 'leader';
    noteMlsStateLoaded(true);
    await expect(run(leaderTab.svc)).rejects.toBe(leaderTab.stop);

    // The second tab of the same account: the same gesture on the same group.
    role.now = 'follower';
    noteMlsStateLoaded(false);
    await expect(run(followerTab.svc)).rejects.toBeInstanceOf(FollowerTabCommitError);

    expect(leaderTab.reached.commits).toBe(1);
    expect(followerTab.reached.commits).toBe(0);
  });

  it('a leader that lost the lead after it loaded stops creating commits at the next one', async () => {
    const t = tab();
    role.now = 'leader';
    noteMlsStateLoaded(true);
    await expect(t.svc.removeMember('g', ['u2'])).rejects.toBe(t.stop);
    role.now = 'follower'; // the lead was handed to a visible tab
    await expect(t.svc.removeMember('g', ['u2'])).rejects.toBeInstanceOf(FollowerTabCommitError);
    expect(t.reached.commits).toBe(1);
  });
});

/**
 * THE GUARD IS READ WHEN A COMMIT ASKS FOR THE LOCK (`runCommitTransaction`), and the lead can leave
 * between that and the request: a freeze releases the lock, the lead goes to a visible tab. What
 * stops the commit then is the checkpoint every commit awaits BEFORE its first request
 * (`checkpointStageBeforeSend`): `checkpointBody` refuses it as a follower's, the stage is cleared
 * as unsaved (`CommitStageNotSavedError`) and `submitRecorded` is never called. Driven through the
 * real attempt loop, the real checkpoint and the real refusal of an unsaved stage; only the stage,
 * the lock and the transport are stubbed. The production path flushes through the active persister,
 * whose put is refused by the write latch's `holdsNoLead` (`BaseMlsService.followerTabCheckpoint`).
 */
describe('a lead lost between asking for the lock and the request sends no commit', () => {
  function lockedTab(flipAt: 'before-the-lock-is-granted' | 'during-the-stage' | 'never') {
    const sent: string[] = [];
    const writes: string[] = [];
    const svc = Object.create(BaseMlsService.prototype) as BaseMlsService;
    const flip = () => {
      if (flipAt !== 'never') role.now = 'follower';
    };
    Object.assign(svc, {
      userId: 'u',
      currentDeviceKeyB64: 'k',
      messageScheduler: { stampArrival: () => 0 },
      commitBatches: { enqueue: () => false },
      checkpointTurns: new CheckpointTurns(),
      rowsOwed: new RowsOwedLedger(),
      bulkIngestObservers: [],
      owedSendBurns: new Map(),
      unprovenSendRatchets: new Set(),
      stateWritesEnded: false,
      initSettled: true,
      writeCheckpoint: async () => void writes.push('checkpoint'),
      clearPendingCommit: async () => {},
      runCommitUnderMlsLock: async (_g: string, run: () => Promise<unknown>) => {
        if (flipAt === 'before-the-lock-is-granted') flip();
        return run();
      },
      stageCommitAttemptLocked: async () => {
        if (flipAt === 'during-the-stage') flip();
        return { submission: { groupId: 'g', baseEpoch: 3 } };
      },
      refuseUnsentStage: BaseMlsService.prototype['refuseUnsentStage'],
      checkpointStageBeforeSend: BaseMlsService.prototype['checkpointStageBeforeSend'],
      checkpointStagesBeforeSend: BaseMlsService.prototype['checkpointStagesBeforeSend'],
      persistCheckpoint: BaseMlsService.prototype.persistCheckpoint,
      checkpointBody: BaseMlsService.prototype['checkpointBody'],
      clearStageOf: BaseMlsService.prototype['clearStageOf'],
      sayAdmits: () => {},
      submitRecorded: async () => {
        sent.push('request');
        return { status: 'accepted' };
      },
      resolveFirstRequest: async () => 'accepted',
      finishAcceptedCommit: async () => ({ ok: true }),
    });
    return { svc, sent, writes };
  }

  it('control: a tab that keeps the lead checkpoints, then sends exactly one request', async () => {
    role.now = 'leader';
    noteMlsStateLoaded(true);
    const { svc, sent, writes } = lockedTab('never');
    await svc.removeMember('g', ['u2']);
    expect(writes).toEqual(['checkpoint']);
    expect(sent).toEqual(['request']);
  });

  it.each(['before-the-lock-is-granted', 'during-the-stage'] as const)(
    'the lead is lost %s: the stage is cleared as unsaved and no request leaves',
    async (flipAt) => {
      role.now = 'leader';
      noteMlsStateLoaded(true);
      const { svc, sent, writes } = lockedTab(flipAt);
      await expect(svc.removeMember('g', ['u2'])).rejects.toMatchObject({
        name: 'CommitStageNotSavedError',
      });
      expect(sent).toEqual([]);
      expect(writes).toEqual([]);
    }
  );
});
