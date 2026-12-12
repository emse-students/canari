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
