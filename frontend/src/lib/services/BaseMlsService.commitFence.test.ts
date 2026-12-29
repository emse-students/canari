// @vitest-environment happy-dom
// Same import-cycle break as the other BaseMlsService specs.
vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));

const role = vi.hoisted(() => ({ now: 'undecided' as 'leader' | 'follower' | 'undecided' }));
vi.mock('$lib/mls-client/tabLeader', () => ({
  getTabLeadership: () => role.now,
  leaderLockReleasedForUnload: () => false,
}));

import { BaseMlsService } from './BaseMlsService';
import { CommitsFencedError, FollowerTabCommitError } from '$lib/mls-client/commitSubmission';
import { createMlsHostServiceRunner } from '$lib/mls-client/mlsHost/mlsHostService';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { noteMlsStateLoaded, resetStateAuthorityForTests } from '$lib/mls-client/stateAuthority';

/**
 * THE COMMIT FENCE (`BaseMlsService.fenceCommits`, docs/wiki/frontend/mls-shared-worker.md, the close
 * of the worker). A client the worker fences grants NO NEW commit, external join or group creation - so a loop of the service's own commits
 * (`drainOwedInvitationsOnce`) cannot be granted its second commit while the final checkpoint is
 * written. The tab model never fences (`destroy()` does not set it): an unfenced client is unchanged
 * (the `twoTabCommit` specs run the same gestures unfenced and still reach the commit).
 */
const device = { keyPackage: new Uint8Array([1]), userId: 'u2', deviceId: 'd2' };

type Gesture = readonly [name: string, run: (svc: BaseMlsService) => Promise<unknown>];
const GESTURES: readonly Gesture[] = [
  ['addMember', (s) => s.addMember('g', device)],
  ['replaceMember', (s) => s.replaceMember('g', device)],
  ['addMembersBulk', (s) => s.addMembersBulk('g', [device])],
  ['removeMember', (s) => s.removeMember('g', ['u2'])],
  ['removeMemberDevice', (s) => s.removeMemberDevice('g', ['u2:d2'])],
  ['removeDepartedMembers', (s) => s.removeDepartedMembers('g', ['u2'])],
  ['refreshOwnLeaf', (s) => s.refreshOwnLeaf('g')],
  ['createGroup', (s) => s.createGroup('g')],
];

function client() {
  const reached = { commits: 0 };
  const svc = Object.create(BaseMlsService.prototype) as BaseMlsService;
  const stop = new Error('test stops here: the commit was reached');
  Object.assign(svc, {
    vetKeyPackage: async () => 'pinned',
    refuseKeyPackageLackingKind: async () => undefined,
    assertOnPublishedBranch: async () => async () => {},
    isDistributionGroup: () => false,
    messageScheduler: { stampArrival: () => 0, abandonGroupIdleWaiters: () => {} },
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
    withinHandOffGate: async () => {
      reached.commits++;
      throw stop;
    },
  });
  return { svc, reached, stop };
}

beforeEach(() => {
  resetStateAuthorityForTests();
  role.now = 'leader';
  noteMlsStateLoaded(true);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  role.now = 'undecided';
});

describe('a fenced client grants no new commit', () => {
  it.each(GESTURES)(
    '%s: reaches the commit unfenced, is refused (typed) once fenced',
    async (_n, run) => {
      const open = client();
      await expect(run(open.svc)).rejects.toBe(open.stop);
      expect(open.reached.commits).toBe(1);

      const fenced = client();
      fenced.svc.fenceCommits();
      await expect(run(fenced.svc)).rejects.toBeInstanceOf(CommitsFencedError);
      expect(fenced.reached.commits).toBe(0);
    }
  );

  it('an external join is refused once fenced, before it is in flight', async () => {
    const { svc, reached } = client();
    svc.fenceCommits();
    await expect(svc.externalJoin('g')).rejects.toBeInstanceOf(CommitsFencedError);
    expect(reached.commits).toBe(0);
  });

  it('the refusal is its own type, never the follower tab one (whose consumer says "use the main tab")', async () => {
    const { svc } = client();
    svc.fenceCommits();
    const error = await svc.addMember('g', device).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommitsFencedError);
    expect(error).not.toBeInstanceOf(FollowerTabCommitError);
  });

  it('a follower is still refused as a follower, fenced or not', async () => {
    role.now = 'follower';
    noteMlsStateLoaded(false);
    const { svc } = client();
    svc.fenceCommits();
    await expect(svc.addMember('g', device)).rejects.toBeInstanceOf(FollowerTabCommitError);
  });

  it('a commit already running is not cut: the fence is read at the ENTRY only (N1)', async () => {
    const { svc } = client();
    let enteredRun!: () => void;
    let finish!: () => void;
    (svc as unknown as Record<string, unknown>).commitAttemptsLocked = async () => {
      enteredRun();
      await new Promise<void>((resolve) => (finish = resolve));
      return 'committed';
    };
    const entered = new Promise<void>((resolve) => (enteredRun = resolve));
    (svc as unknown as Record<string, unknown>).runCommitUnderMlsLock = async (
      _g: string,
      run: () => Promise<unknown>
    ) => run();
    (svc as unknown as Record<string, unknown>).commitBatches = { enqueue: () => false };
    const running = svc.refreshOwnLeaf('g').catch((e: unknown) => e);
    await entered;
    svc.fenceCommits();
    // The NEXT commit of the same loop is refused...
    await expect(svc.addMember('g', device)).rejects.toBeInstanceOf(CommitsFencedError);
    // ...and the one already granted finishes.
    finish();
    expect(await running).not.toBeInstanceOf(CommitsFencedError);
  });
});

describe('destroy() does NOT fence: a tab client behaves as it always did (the switch is off)', () => {
  it('a commit entered after destroy() still reaches the commit', async () => {
    const { svc, reached, stop } = client();
    Object.assign(svc, {
      releaseHandOff: () => {},
      pauseSocket: () => {},
      wakeKeyPackageRoundWaiters: () => {},
      abandonGroupDrainedWaiters: () => {},
      destroyPlatformResources: () => {},
      heldFrames: [],
      addLockExpiryWakes: new Map(),
    });
    svc.destroy();
    await expect(svc.addMember('g', device)).rejects.toBe(stop);
    expect(reached.commits).toBe(1);
  });
});

describe('a member running when the lock is lost can post no commit (N2, through the runner)', () => {
  it('close(lost) fences and destroys while addMember waits, and its commit is refused, never staged', async () => {
    const { svc, reached } = client();
    let vetted!: () => void;
    Object.assign(svc, {
      // addMember vets the key package before it reaches the commit: parked there, it is a member
      // RUNNING when the lock is stolen - exactly the one that used to post its second commit.
      vetKeyPackage: () => new Promise<string>((resolve) => (vetted = () => resolve('pinned'))),
      refuseKeyPackageLackingKind: async () => undefined,
      pauseSocket: () => {},
      destroy: () => {},
    });
    const runner = createMlsHostServiceRunner({
      create: async () => svc as unknown as IMlsService,
      log: () => {},
    });
    const running = runner.run({ member: 'addMember', args: ['g', device] }, {});
    await vi.waitFor(() => expect(vetted).toBeTypeOf('function'));
    runner.close('lost');
    vetted();
    const outcome = await running;
    expect(outcome).toMatchObject({ ok: false, errorName: 'CommitsFencedError' });
    expect(reached.commits).toBe(0);
  });
});

describe('settleEach stops its loop once the commits are fenced', () => {
  const settle = (ctx: unknown, pending: string[]) =>
    (
      BaseMlsService.prototype as unknown as { settleEach: (p: string[]) => Promise<void> }
    ).settleEach.call(ctx, pending);

  it('settles every staged commit unfenced, and none once fenced (the stages stay kept for the successor)', async () => {
    const ran: string[] = [];
    const ctx = {
      runCommitUnderMlsLock: async (groupId: string) => {
        ran.push(groupId);
        return 'none';
      },
      commitsFenced: false,
    };
    await settle(ctx, ['a', 'b']);
    expect(ran).toEqual(['a', 'b']);

    ran.length = 0;
    // Fenced while the first is being settled: the second is not started.
    ctx.runCommitUnderMlsLock = async (groupId: string) => {
      ran.push(groupId);
      ctx.commitsFenced = true;
      return 'none';
    };
    await settle(ctx, ['a', 'b', 'c']);
    expect(ran).toEqual(['a']);
  });
});
