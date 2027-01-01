import type { ChannelService } from '$lib/services/ChannelService';
import {
  diffRosterAgainstTree,
  forgetRevokedLeafAnswers,
  reconcileDistributionGroupRoster,
  reconcileDistributionGroupRosterReported,
  revokedLeafCandidates,
} from './rosterReconcile';
import {
  AcceptedCommitNotMergedError,
  CommitOutcomeUnknownError,
} from '$lib/mls-client/commitSubmission';
import { userIdOfLeaf } from '$lib/mls-client/leafIdentity';
import { setGraineRuntime } from './runtime';
import { convergenceTicket, forgetAllKeyGroupConvergence } from './keyGroupConvergence';
import { channelScope, workspaceScope } from '$lib/mls-client/distributionScope';
import { UnpublishedBranchError } from '$lib/mls-client/publishedBranch';
import { DEADLINE_MS, fetchUnderDeadline } from '$lib/utils/requestDeadline';
import { MlsDeliveryApi } from '$lib/mls-client/mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * A departure must move the distribution group's epoch (WP-GRAINE-2).
 *
 * The rotation Graine already implements fires on an epoch that changed. Nothing ever changed it,
 * so a member who left kept a seed that opened every message sent afterwards, and their leaf would
 * have received every seed minted afterwards. These pin the diff that makes the epoch move, and -
 * just as important - every case in which it must NOT.
 */

/** The admission ledger's observation (section 25) - its rules are `admissionGate.test.ts`'s. */
const observeAdmissionState = vi.fn();
vi.mock('./admissionGate', () => ({
  observeAdmissionState: (...args: unknown[]) => observeAdmissionState(...args),
}));

let getGroupMemberIdentities: ReturnType<typeof vi.fn>;
let removeDepartedMembers: ReturnType<typeof vi.fn>;
let removeMemberDevice: ReturnType<typeof vi.fn>;
let getRevokedLeaves: ReturnType<typeof vi.fn>;
let getLocalGroups: ReturnType<typeof vi.fn>;
let distributionGroupFor: ReturnType<typeof vi.fn>;
let persisted: number;
const listWorkspaceMembers = vi.fn();
const listMembers = vi.fn();
/** The load's own bulk source, bound to one community by its walk (`CommunityBootReads`). */
const takePrefetchedKeyGroupRead = vi.fn();
const takeBulk = (groupId: string) => takePrefetchedKeyGroupRead('ws-1', groupId);

const channelService = {
  listWorkspaceMembers: (workspaceId: string) => listWorkspaceMembers(workspaceId),
  listMembers: (channelId: string, scope: string) => listMembers(channelId, scope),
} as unknown as ChannelService;

beforeEach(() => {
  forgetRevokedLeafAnswers();
  getGroupMemberIdentities = vi.fn().mockResolvedValue(['alice:web-1', 'bob:web-1']);
  removeDepartedMembers = vi.fn().mockResolvedValue(undefined);
  removeMemberDevice = vi.fn().mockResolvedValue(undefined);
  getRevokedLeaves = vi.fn().mockResolvedValue([]);
  getLocalGroups = vi.fn().mockReturnValue(['dist-group']);
  distributionGroupFor = vi.fn().mockReturnValue('dist-group');
  listWorkspaceMembers.mockReset();
  listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);
  listMembers.mockReset();
  listMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);
  // No bulk read by default: every pass reads its own routes, as before the bulk read existed.
  takePrefetchedKeyGroupRead.mockReset();
  takePrefetchedKeyGroupRead.mockResolvedValue(null);
  observeAdmissionState.mockReset();
  observeAdmissionState.mockResolvedValue(undefined);
  persisted = 0;

  setGraineRuntime({
    storage: {} as never,
    deviceKey: () => 'device-key',
    userId: 'alice',
    mlsService: {
      distributionGroupFor,
      getLocalGroups,
      getGroupMemberIdentities,
      removeDepartedMembers,
      removeMemberDevice,
      getRevokedLeaves,
      getDeviceId: () => 'web-1',
      getEpoch: () => 26,
      persistCheckpoint: vi.fn().mockImplementation(async () => {
        persisted += 1;
      }),
    } as never,
  });
});

afterEach(() => {
  setGraineRuntime(null);
});

describe('userIdOfLeaf', () => {
  it('splits on the one colon an identity may carry, and refuses one with more', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(userIdOfLeaf('alice:web-alice-abcd-1234')).toBe('alice');
    // Matches Rust's binding check: a second colon names nobody (`leafIdentity.ts`).
    expect(userIdOfLeaf('alice:tauri:weird')).toBe('');
    error.mockRestore();
  });

  it('answers the whole string when there is no colon at all', () => {
    expect(userIdOfLeaf('alice')).toBe('alice');
  });
});

describe('diffRosterAgainstTree', () => {
  it('names the users the roster no longer holds, once each whatever their device count', () => {
    const diff = diffRosterAgainstTree({
      leafIdentities: ['alice:web-1', 'bob:web-1', 'bob:tauri-1', 'carol:web-1'],
      rosterUserIds: ['alice', 'carol'],
      selfUserId: 'alice',
    });

    expect(diff.strayUserIds).toEqual(['bob']);
    expect(diff.keptLeafCount).toBe(2);
  });

  it('finds nothing when the tree and the roster already agree', () => {
    const diff = diffRosterAgainstTree({
      leafIdentities: ['alice:web-1', 'bob:web-1'],
      rosterUserIds: ['alice', 'bob'],
      selfUserId: 'alice',
    });

    expect(diff.strayUserIds).toEqual([]);
  });

  it('never names this device, whatever the roster says', () => {
    // A device that removed its own leaf would leave the group it is holding open, with no way back
    // in but a fresh external join - and it reads its own roster, so its own absence from it can
    // only be a fetch for the wrong community or a membership row mid-write.
    const diff = diffRosterAgainstTree({
      leafIdentities: ['alice:web-1', 'bob:web-1'],
      rosterUserIds: [],
      selfUserId: 'alice',
    });

    expect(diff.strayUserIds).toEqual(['bob']);
  });

  it('compares user ids case-insensitively, since one list is stored and the other is minted', () => {
    const diff = diffRosterAgainstTree({
      leafIdentities: ['ALICE:web-1', 'BOB:web-1'],
      rosterUserIds: ['alice', 'bob'],
      selfUserId: 'alice',
    });

    expect(diff.strayUserIds).toEqual([]);
  });
});

describe('reconcileDistributionGroupRoster', () => {
  it('commits ONE removal covering every departed member, then persists the new epoch', async () => {
    getGroupMemberIdentities.mockResolvedValue([
      'alice:web-1',
      'bob:web-1',
      'bob:tauri-1',
      'carol:web-1',
    ]);
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual(['bob', 'carol']);

    // One commit, one epoch, whatever the fleet behind the departures.
    expect(removeDepartedMembers).toHaveBeenCalledTimes(1);
    expect(removeDepartedMembers).toHaveBeenCalledWith('dist-group', ['bob', 'carol']);
    // An epoch that only ever existed in memory is one the next load walks back out of.
    expect(persisted).toBe(1);
  });

  it('commits nothing when the tree already agrees with the roster, and SAYS it ran', async () => {
    const lines: string[] = [];

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) => lines.push(m))
    ).resolves.toEqual([]);

    expect(removeDepartedMembers).not.toHaveBeenCalled();
    expect(persisted).toBe(0);
    // A pass whose success is indistinguishable from its absence can only be verified against the
    // database - which is how this mechanism had to be checked on prod the first time.
    expect(lines.some((l) => /agrees with its roster/.test(l))).toBe(true);
  });

  it('records the admission state at every community sync, with the roster it read', async () => {
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));

    // The roots are fixed HERE, at the first sync - never at a moment an ask chooses.
    expect(observeAdmissionState).toHaveBeenCalledWith('ws-1', 'dist-group', [
      { userId: 'alice' },
      { userId: 'bob' },
    ]);
  });

  it('still reconciles when the admission state cannot be recorded, and says so', async () => {
    observeAdmissionState.mockRejectedValue(new Error('tree unreadable'));
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
    const lines: string[] = [];

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      lines.push(m)
    );

    expect(removeDepartedMembers).toHaveBeenCalledTimes(1);
    expect(lines.some((l) => /admission state .* not recorded/.test(l))).toBe(true);
  });

  it('REMOVES NOBODY when the roster could not be read', async () => {
    // The whole reason this is a separate case: a fetch that threw is not an empty community, and
    // reading it as one would empty the tree of everyone but this device.
    listWorkspaceMembers.mockRejectedValue(new Error('offline'));

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual([]);
    expect(removeDepartedMembers).not.toHaveBeenCalled();
  });

  it('removes nobody when the tree could not be read', async () => {
    getGroupMemberIdentities.mockRejectedValue(new Error('group not found'));

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual([]);
    expect(removeDepartedMembers).not.toHaveBeenCalled();
  });

  it('does not even look when this device has not joined the group', async () => {
    getLocalGroups.mockReturnValue([]);

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual([]);
    expect(getGroupMemberIdentities).not.toHaveBeenCalled();
    expect(listWorkspaceMembers).not.toHaveBeenCalled();
  });

  it('reports a rejected commit and persists nothing', async () => {
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
    removeDepartedMembers.mockRejectedValue(new Error('epoch rejected'));
    const lines: string[] = [];

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) => lines.push(m))
    ).resolves.toEqual([]);

    expect(persisted).toBe(0);
    // The tree, read again, still holds bob: until a commit lands he can read everything.
    expect(lines.some((l) => l.includes('1 of them still hold a leaf and can still read it'))).toBe(
      true
    );
  });

  it('says "already gone" when the refused removal was made by another device first', async () => {
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
    // First read decides the Remove; the read after the refusal finds bob gone.
    getGroupMemberIdentities
      .mockResolvedValueOnce(['alice:web-1', 'bob:web-1'])
      .mockResolvedValueOnce(['alice:web-1']);
    removeDepartedMembers.mockRejectedValue(new Error('epoch rejected'));
    const lines: string[] = [];

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      lines.push(m)
    );

    const said = lines.join(' | ');
    expect(said).toContain('already gone from the tree - another device removed them first');
    expect(said).not.toContain('can still read it');
  });

  // The removal is a commit the DIFF decided, so it is staged only on the published branch: each
  // reason is a non-refusal, said as one, and never the accusing "they can still read it".
  it.each(['no-base', 'other-epoch', 'diverged'] as const)(
    'removes nobody from a state the published base cannot vouch for (%s), and says why',
    async (reason) => {
      listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
      removeDepartedMembers.mockRejectedValue(
        new UnpublishedBranchError('dist-group', reason, 'departed-member removal')
      );
      const lines: string[] = [];

      await expect(
        reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
          lines.push(m)
        )
      ).resolves.toEqual([]);

      expect(persisted).toBe(0);
      const said = lines.join(' | ');
      expect(said).toContain(`cannot vouch for this device's state (${reason}) - nothing staged`);
      expect(said).not.toContain('they can still read it');
    }
  );

  it('is silent and harmless before a session has wired the Graine runtime', async () => {
    setGraineRuntime(null);

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual([]);
    expect(removeDepartedMembers).not.toHaveBeenCalled();
  });
});

describe('a private salon reconciles against ITS OWN roster', () => {
  it('asks the salon who may open it, never the community', async () => {
    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', 'bob:web-1', 'carol:web-1']);
    // The community has everybody; the salon has two of them. Reading the community's roster here
    // is what would re-authorise, at every pass, exactly the leaves the salon had just removed.
    listWorkspaceMembers.mockResolvedValue([
      { userId: 'alice' },
      { userId: 'bob' },
      { userId: 'carol' },
    ]);
    listMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);

    await expect(
      reconcileDistributionGroupRoster(channelService, channelScope('ws-1', 'chan-1'))
    ).resolves.toEqual(['carol']);

    expect(listMembers).toHaveBeenCalledWith('chan-1', 'channel');
    expect(listWorkspaceMembers).not.toHaveBeenCalled();
    expect(removeDepartedMembers).toHaveBeenCalledWith('dist-group', ['carol']);
  });

  it('looks the group up under the salon scope, not the community one', async () => {
    listMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);

    await reconcileDistributionGroupRoster(channelService, channelScope('ws-1', 'chan-1'));

    expect(distributionGroupFor).toHaveBeenCalledWith(channelScope('ws-1', 'chan-1'));
  });

  it('removes nobody when the salon roster could not be read', async () => {
    listMembers.mockRejectedValue(new Error('502'));

    await expect(
      reconcileDistributionGroupRoster(channelService, channelScope('ws-1', 'chan-1'))
    ).resolves.toEqual([]);

    // Absence is a reason to ask again later, never to empty the tree of everybody but this device.
    expect(removeDepartedMembers).not.toHaveBeenCalled();
  });
});

/**
 * ONE PASS PER SCOPE AT A TIME (2026-10-27). The actor of a removal runs a pass the moment the
 * server accepts it, so it can meet a load's pass on the same scope: two passes reading one tree
 * would both decide the same Remove. A caller arriving during a pass waits for it - that pass may
 * have read the roster before the caller's server write - and callers arriving while a pass still
 * waits share it, since it has read nothing yet.
 */
describe('reconcileDistributionGroupRoster - one pass per scope at a time', () => {
  it('starts the next pass only after the running one, and shares a pass that has not started', async () => {
    let releaseFirst: () => void = () => {};
    let reads = 0;
    listWorkspaceMembers.mockImplementation(async () => {
      reads += 1;
      if (reads === 1) await new Promise<void>((r) => (releaseFirst = r));
      return [{ userId: 'alice' }, { userId: 'bob' }];
    });

    const first = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    await Promise.resolve();
    await Promise.resolve();
    const second = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    const third = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));

    // The second waits for the first, which is still reading; the third shares the second.
    expect(third).toBe(second);
    await Promise.resolve();
    expect(reads).toBe(1);

    releaseFirst();
    await Promise.all([first, second, third]);
    expect(reads).toBe(2);
  });

  it('logs a shared pass through every caller that shares it', async () => {
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((r) => (releaseFirst = r));
    let reads = 0;
    listWorkspaceMembers.mockImplementation(async () => {
      reads += 1;
      if (reads === 1) await firstGate;
      return [{ userId: 'alice' }, { userId: 'bob' }];
    });
    const a: string[] = [];
    const b: string[] = [];

    const first = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    await Promise.resolve();
    const second = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      a.push(m)
    );
    const third = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      b.push(m)
    );
    releaseFirst();
    await Promise.all([first, second, third]);

    expect(a.some((l) => l.includes('agrees with its roster'))).toBe(true);
    expect(b.some((l) => l.includes('agrees with its roster'))).toBe(true);
  });

  it('a HUNG roster read ends on its typed deadline and releases the lane - termination', async () => {
    // The real deadline primitive `apiFetch` sends every request through, over a server that never
    // answers: nothing here rejects the read by hand. Fake time is the only thing advanced.
    vi.useFakeTimers();
    try {
      const neverAnswers = ((_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        )) as unknown as typeof fetch;
      listWorkspaceMembers.mockImplementationOnce(() =>
        fetchUnderDeadline(neverAnswers, '/api/members', {}, 'read', DEADLINE_MS.read)
      );
      const lines: string[] = [];

      const hung = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      );
      // Let it START reading, so the next caller queues behind it rather than sharing it.
      await vi.advanceTimersByTimeAsync(0);
      expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);
      const next = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS.read - 1);
      // Still hung, and the next pass waits behind it.
      expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await expect(hung).resolves.toEqual([]);
      expect(lines.join(' ')).toContain('RequestDeadlineError');
      expect(lines.join(' ')).toContain('nobody removed');
      // The lane was released: the queued pass ran its own read.
      await expect(next).resolves.toEqual([]);
      expect(listWorkspaceMembers).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a HUNG revoked-leaves read ends on its typed deadline and releases the lane - termination', async () => {
    // The real delivery route over a server that never answers: the one revocation read a key
    // group has runs INSIDE the lane, so the lane's termination rests on it ending too.
    vi.useFakeTimers();
    try {
      const neverAnswers = ((_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        )) as unknown as typeof fetch;
      const delivery = new MlsDeliveryApi({
        environment: testServiceEnvironment(),
        historyUrl: 'https://test.local',
        getToken: async () => 'tok',
        fetchImpl: neverAnswers,
      });
      getRevokedLeaves.mockImplementationOnce((groupId: string, ids: string[]) =>
        delivery.fetchRevokedLeaves(groupId, ids)
      );
      const lines: string[] = [];

      const hung = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(getRevokedLeaves).toHaveBeenCalledTimes(1);
      const next = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS.read - 1);
      expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);

      // The read class plus the time its few-byte body needs to leave (`deadlineFor`).
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(hung).resolves.toEqual([]);
      expect(lines.join(' ')).toContain('RequestDeadlineError');
      expect(lines.join(' ')).toContain('no device removed this pass');
      expect(removeMemberDevice).not.toHaveBeenCalled();
      // The lane was released, and the unanswered question was not remembered as an answer.
      await expect(next).resolves.toEqual([]);
      expect(listWorkspaceMembers).toHaveBeenCalledTimes(2);
      expect(getRevokedLeaves).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not hold a pass on one scope behind a pass on another', async () => {
    let release: () => void = () => {};
    listWorkspaceMembers.mockImplementation(
      () =>
        new Promise((r) => {
          release = () => r([{ userId: 'alice' }, { userId: 'bob' }]);
        })
    );

    const community = reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    await expect(
      reconcileDistributionGroupRoster(channelService, channelScope('ws-1', 'chan-1'))
    ).resolves.toEqual([]);

    release();
    await community;
  });
});

describe('the pass report - what the actor of a removal releases on', () => {
  // The actor releases a Remove it claimed only on a PROOF that it did not commit it: the report
  // names who holds a leaf of the tree the pass LEFT, and is null whenever that is not known.
  const run = () =>
    reconcileDistributionGroupRosterReported(channelService, workspaceScope('ws-1'), () => {});

  beforeEach(() => {
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
  });

  it('a pass that removed bob reports he holds no leaf', async () => {
    await expect(run()).resolves.toEqual({ removedUserIds: ['bob'], heldUserIds: ['alice'] });
  });

  it('nothing staged (an unvouched base) reports the tree as read - bob still holds a leaf', async () => {
    removeDepartedMembers.mockRejectedValue(
      new UnpublishedBranchError('dist-group', 'other-epoch', 'departed-member removal')
    );
    await expect(run()).resolves.toEqual({ removedUserIds: [], heldUserIds: ['alice', 'bob'] });
  });

  it('a definite refusal reports the tree read again', async () => {
    removeDepartedMembers.mockRejectedValue(new Error('epoch rejected'));
    await expect(run()).resolves.toEqual({ removedUserIds: [], heldUserIds: ['alice', 'bob'] });
  });

  it('a commit with an UNKNOWN outcome reports nothing known - it may yet land', async () => {
    const lines: string[] = [];
    removeDepartedMembers.mockRejectedValue(
      new CommitOutcomeUnknownError('dist-group', 26, new Error('no answer'))
    );
    await expect(
      reconcileDistributionGroupRosterReported(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      )
    ).resolves.toEqual({ removedUserIds: [], heldUserIds: null });
    expect(lines.join(' | ')).toContain('sent and NOT answered');
    expect(lines.join(' | ')).not.toContain('can still read it');
  });

  it('a commit the server ACCEPTED and this device failed to merge is no refusal - it landed', async () => {
    const lines: string[] = [];
    removeDepartedMembers.mockRejectedValue(
      new AcceptedCommitNotMergedError('dist-group', 26, new Error('merge failed'))
    );
    await expect(
      reconcileDistributionGroupRosterReported(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      )
    ).resolves.toEqual({ removedUserIds: [], heldUserIds: null });
    // The tree here is the one BEFORE the commit: read again, it would say he still holds a leaf.
    expect(lines.join(' | ')).toContain('ACCEPTED by the server and NOT merged here');
    expect(lines.join(' | ')).not.toContain('can still read it');
  });

  it('a roster it could not read reports the tree as read, nothing having been staged', async () => {
    listWorkspaceMembers.mockRejectedValue(new Error('502'));
    await expect(run()).resolves.toEqual({ removedUserIds: [], heldUserIds: ['alice', 'bob'] });
  });

  it('a group this device does not hold reports nothing known', async () => {
    distributionGroupFor.mockReturnValue(null);
    await expect(run()).resolves.toEqual({ removedUserIds: [], heldUserIds: null });
  });
});

/**
 * A REVOKED DEVICE OF A MEMBER WHO STAYS KEEPS ITS LEAF UNLESS THE PASS ASKS BY DEVICE (2026-10-27).
 * The roster names people, so the user diff never sees it, and `group-rosters` never answers a key
 * group: the pass asks the server which kept leaves are revoked and removes exactly those.
 */
describe('reconcileDistributionGroupRoster - revoked devices of members who stay', () => {
  it('asks about the kept leaves only - never this device, never a stray - and removes by device', async () => {
    getGroupMemberIdentities.mockResolvedValue([
      'alice:web-1',
      'alice:phone-2',
      'bob:web-1',
      'carol:web-1',
    ]);
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);
    getRevokedLeaves.mockResolvedValue(['alice:phone-2']);

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual(['carol']);

    expect(getRevokedLeaves).toHaveBeenCalledExactlyOnceWith('dist-group', [
      'alice:phone-2',
      'bob:web-1',
    ]);
    // The departure first, then the revoked device, each its own commit.
    expect(removeDepartedMembers).toHaveBeenCalledWith('dist-group', ['carol']);
    expect(removeMemberDevice).toHaveBeenCalledExactlyOnceWith('dist-group', ['alice:phone-2']);
    expect(persisted).toBe(2);
  });

  it('removes a revoked device when nobody departed', async () => {
    getRevokedLeaves.mockResolvedValue(['bob:web-1']);
    const lines: string[] = [];

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) => lines.push(m))
    ).resolves.toEqual([]);

    expect(removeDepartedMembers).not.toHaveBeenCalled();
    expect(removeMemberDevice).toHaveBeenCalledExactlyOnceWith('dist-group', ['bob:web-1']);
    expect(lines.join(' | ')).not.toContain('agrees with its roster');
  });

  it('removes no device when the revocation question was not answered, and says so', async () => {
    getRevokedLeaves.mockRejectedValue(new Error('404'));
    const lines: string[] = [];

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      lines.push(m)
    );

    expect(removeMemberDevice).not.toHaveBeenCalled();
    expect(lines.join(' | ')).toContain('no device removed this pass');
  });

  it('removes only a named leaf the FRESH tree still holds', async () => {
    getRevokedLeaves.mockResolvedValue(['bob:web-1']);
    getGroupMemberIdentities
      .mockResolvedValueOnce(['alice:web-1', 'bob:web-1'])
      .mockResolvedValueOnce(['alice:web-1']);

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));

    expect(removeMemberDevice).not.toHaveBeenCalled();
  });

  it.each(['no-base', 'other-epoch', 'diverged'] as const)(
    'stages no revoked-leaf removal the published base cannot vouch for (%s), and says why',
    async (reason) => {
      getRevokedLeaves.mockResolvedValue(['bob:web-1']);
      removeMemberDevice.mockRejectedValue(
        new UnpublishedBranchError('dist-group', reason, 'revoked-leaf removal')
      );
      const lines: string[] = [];

      await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      );

      expect(persisted).toBe(0);
      expect(lines.join(' | ')).toContain(`(${reason}) - nothing staged`);
    }
  );
});

describe('the revocation question is asked again only when the leaves changed', () => {
  it('reuses the last answer for an unchanged tree, and asks again once it changed', async () => {
    getRevokedLeaves.mockResolvedValue([]);
    const lines: string[] = [];

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      lines.push(m)
    );
    expect(getRevokedLeaves).toHaveBeenCalledTimes(1);
    expect(lines.join(' | ')).toContain('the revocation answer of an unchanged tree reused');

    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', 'bob:web-1', 'bob:phone-2']);
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    expect(getRevokedLeaves).toHaveBeenCalledTimes(2);
  });

  it('never records an unanswered question as "none revoked"', async () => {
    getRevokedLeaves.mockRejectedValueOnce(new Error('502')).mockResolvedValue(['bob:web-1']);

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));

    expect(getRevokedLeaves).toHaveBeenCalledTimes(2);
    expect(removeMemberDevice).toHaveBeenCalledExactlyOnceWith('dist-group', ['bob:web-1']);
  });
});

describe('revokedLeafCandidates', () => {
  it('keeps every leaf of a kept user except this very device, user half without case', () => {
    expect(
      revokedLeafCandidates(
        ['ALICE:web-1', 'alice:WEB-1', 'bob:x', 'carol:y', 'bob:x'],
        new Set(['carol']),
        'Alice',
        'web-1'
      )
    ).toEqual({ candidates: ['alice:WEB-1', 'bob:x'], malformed: [] });
  });

  it('never asks about a legacy bare leaf, and does not count it: a known shape', () => {
    expect(revokedLeafCandidates(['bob', 'bob:x', 'dave'], new Set(), 'alice', 'web-1')).toEqual({
      candidates: ['bob:x'],
      malformed: [],
    });
  });

  it('leaves out and COUNTS a crafted credential, and still asks about every other leaf', () => {
    const real = `${'b0b'.padEnd(64, '7')}:tauri-${'b0b'.padEnd(64, '7')}-mh9x2k1q-0z9y`;
    expect(
      revokedLeafCandidates(
        [
          real,
          'mallory:dev 1',
          `mallory:d${String.fromCharCode(0xe9)}v`,
          `eve:${'d'.repeat(129)}`,
          'x:y:z',
          'carl:ok',
        ],
        new Set(),
        'alice',
        'web-1'
      ).malformed
    ).toHaveLength(4);
    expect(
      revokedLeafCandidates([real, 'mallory:dev 1', 'carl:ok'], new Set(), 'alice', 'web-1')
        .candidates
    ).toEqual([real, 'carl:ok']);
  });
});

describe('a crafted credential in a key group', () => {
  it('does not cost the other leaves their revocation question, and is said by count', async () => {
    const bob = 'b0b'.padEnd(64, '7');
    const real = `${bob}:web-${bob}-mh9x2k1q-a7c3`;
    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', real, 'mallory:dev 1']);
    listWorkspaceMembers.mockResolvedValue([
      { userId: 'alice' },
      { userId: bob },
      { userId: 'mallory' },
    ]);
    getRevokedLeaves.mockResolvedValue([real]);
    const lines: string[] = [];

    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
      lines.push(m)
    );

    expect(getRevokedLeaves).toHaveBeenCalledExactlyOnceWith('dist-group', [real]);
    expect(removeMemberDevice).toHaveBeenCalledExactlyOnceWith('dist-group', [real]);
    expect(lines.join(' | ')).toContain('1 leaf/leaves outside the leaf-identity rule');
    // The count only: a leaf identity names a person.
    expect(lines.join(' | ')).not.toContain('mallory');
  });

  it('says the count once while the tree still holds it, and again when the set changes', async () => {
    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', 'bob:web-1', 'mallory:dev 1']);
    const lines: string[] = [];
    const pass = () =>
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'), (m) =>
        lines.push(m)
      );
    const said = () => lines.filter((l) => l.includes('outside the leaf-identity rule')).length;

    await pass();
    await pass();
    expect(said()).toBe(1);

    getGroupMemberIdentities.mockResolvedValue([
      'alice:web-1',
      'bob:web-1',
      'mallory:dev 1',
      'eve:dev 2',
    ]);
    await pass();
    expect(said()).toBe(2);
    expect(lines.join(' | ')).toContain('2 leaf/leaves outside the leaf-identity rule');
  });
});

describe('a pass says it CONVERGED only when a repetition would do nothing', () => {
  // What lets a load skip the next pass on an unchanged key-group version (`keyGroupConvergence.ts`).
  const report = () =>
    reconcileDistributionGroupRosterReported(channelService, workspaceScope('ws-1'), () => {});

  it('an agreeing tree with the revocation question answered converged', async () => {
    await expect(report()).resolves.toEqual({
      removedUserIds: [],
      heldUserIds: ['alice', 'bob'],
      converged: true,
    });
  });

  it('an agreeing tree whose revocation question went unanswered did not', async () => {
    getRevokedLeaves.mockRejectedValue(new Error('502'));
    expect((await report()).converged).toBeUndefined();
  });

  it('a pass that removed somebody, or a revoked device, did not', async () => {
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
    expect((await report()).converged).toBeUndefined();
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);
    forgetRevokedLeafAnswers();
    getRevokedLeaves.mockResolvedValue(['bob:web-1']);
    expect((await report()).converged).toBeUndefined();
  });

  it('a roster it could not read did not', async () => {
    listWorkspaceMembers.mockRejectedValue(new Error('offline'));
    expect((await report()).converged).toBeUndefined();
  });
});

describe('a pass that did not converge withdraws the convergence record of its scope, in the lane', () => {
  // By construction, whoever ran it: the actor of a removal (`commitRemoval.ts`) and the departure
  // committer call the lane directly, never `ensureCommunityDistributionGroup`.
  beforeEach(() => forgetAllKeyGroupConvergence());

  it('a converged pass leaves it; a removal, an unreadable roster, an unrecorded admission withdraw it', async () => {
    // Counters are never cleared (only the session ends), so the assertions are on the delta.
    const base = convergenceTicket(workspaceScope('ws-1')).withdrawn;
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(base);

    listWorkspaceMembers.mockResolvedValueOnce([{ userId: 'alice' }]);
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(base + 1);

    listWorkspaceMembers.mockRejectedValueOnce(new Error('offline'));
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(base + 2);

    observeAdmissionState.mockRejectedValueOnce(new Error('ledger write failed'));
    const report = await reconcileDistributionGroupRosterReported(
      channelService,
      workspaceScope('ws-1'),
      () => {}
    );
    expect(report.converged).toBeUndefined();
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(base + 3);
  });

  it('a private salon pass withdraws its own record and touches no community record', async () => {
    const salon = channelScope('ws-1', 'chan-1');
    const base = convergenceTicket(workspaceScope('ws-1')).withdrawn;
    const salonBase = convergenceTicket(salon).withdrawn;
    listMembers.mockRejectedValueOnce(new Error('offline'));
    await reconcileDistributionGroupRoster(channelService, salon);
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(base);
    expect(convergenceTicket(salon).withdrawn).toBe(salonBase + 1);
  });
});

describe("reconcileDistributionGroupRoster - the load's bulk key-group read (audit C5)", () => {
  const listing = { revoked: [], held: ['alice:web-1', 'bob:web-1'] };
  /** The load's own walk: the only caller given a bulk source. */
  const walk = async (log?: (m: string) => void) =>
    (
      await reconcileDistributionGroupRosterReported(
        channelService,
        workspaceScope('ws-1'),
        log,
        takeBulk
      )
    ).removedUserIds;

  it('settles "nothing to do" from the bulk answer alone: no roster read, no GET - the listing is handed down', async () => {
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    const lines: string[] = [];

    await expect(walk((m) => lines.push(m))).resolves.toEqual([]);

    expect(takePrefetchedKeyGroupRead).toHaveBeenCalledExactlyOnceWith('ws-1', 'dist-group');
    expect(listWorkspaceMembers).not.toHaveBeenCalled();
    expect(getRevokedLeaves).toHaveBeenCalledExactlyOnceWith('dist-group', ['bob:web-1'], listing);
    expect(removeDepartedMembers).not.toHaveBeenCalled();
    expect(lines.join(' | ')).toContain('agrees with its roster');
  });

  it('NEVER removes from the bulk answer: a stray it names is confirmed on the live roster, which decides', async () => {
    // The bulk roster predates carol's admission, so carol's leaf reads as a stray...
    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', 'bob:web-1', 'carol:web-1']);
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    // ...and the live roster, read now, names her.
    listWorkspaceMembers.mockResolvedValue([
      { userId: 'alice' },
      { userId: 'bob' },
      { userId: 'carol' },
    ]);
    const lines: string[] = [];

    await expect(walk((m) => lines.push(m))).resolves.toEqual([]);

    expect(removeDepartedMembers).not.toHaveBeenCalled();
    expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);
    expect(lines.join(' | ')).toContain('confirming on the live routes');
    // The confirming pass never takes a second bulk entry.
    expect(takePrefetchedKeyGroupRead).toHaveBeenCalledTimes(1);
  });

  it('removes a stray the live roster confirms, after the confirming pass', async () => {
    getGroupMemberIdentities.mockResolvedValue(['alice:web-1', 'bob:web-1', 'carol:web-1']);
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }, { userId: 'bob' }]);

    await expect(walk()).resolves.toEqual(['carol']);

    expect(removeDepartedMembers).toHaveBeenCalledExactlyOnceWith('dist-group', ['carol']);
  });

  it('a revoked leaf the bulk listing names is asked again live, past the session answer cache', async () => {
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: { revoked: [{ userId: 'bob', deviceId: 'web-1' }], held: ['bob:web-1'] },
    });
    getRevokedLeaves.mockImplementation(async (_g: string, _ids: string[], pre?: unknown) =>
      pre ? ['bob:web-1'] : []
    );

    await walk();

    // First from the bulk listing (names bob), then LIVE (no listing handed down, says nobody):
    // the live answer decides, so nothing is removed.
    expect(getRevokedLeaves).toHaveBeenCalledTimes(2);
    expect(getRevokedLeaves.mock.calls[1]).toHaveLength(2);
    expect(removeMemberDevice).not.toHaveBeenCalled();
  });

  it('a removal or departure pass (no bulk source) reads the LIVE roster even after the bulk was fetched', async () => {
    // The load fetched its bulk answer at t0: bob is still a member in it.
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    // bob then left; the live roster says so.
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);

    // The removal caller (commitRemoval, departureCommitter) passes no bulk source.
    const report = await reconcileDistributionGroupRosterReported(
      channelService,
      workspaceScope('ws-1'),
      () => {}
    );

    expect(takePrefetchedKeyGroupRead).not.toHaveBeenCalled();
    expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);
    expect(report.removedUserIds).toEqual(['bob']);
    expect(removeDepartedMembers).toHaveBeenCalledExactlyOnceWith('dist-group', ['bob']);
  });

  it('the departure committer entry point never takes a bulk entry', async () => {
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);

    await expect(
      reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'))
    ).resolves.toEqual(['bob']);

    expect(takePrefetchedKeyGroupRead).not.toHaveBeenCalled();
  });

  it('a removal caller arriving while the walk pass still waits does NOT share it: it queues its own live pass', async () => {
    takePrefetchedKeyGroupRead.mockResolvedValue({
      members: [{ userId: 'alice' }, { userId: 'bob' }],
      revokedLeaves: listing,
    });
    listWorkspaceMembers.mockResolvedValue([{ userId: 'alice' }]);
    // Hold the lane open so the walk pass is WAITING when the removal caller arrives.
    let release!: () => void;
    getGroupMemberIdentities.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(['alice:web-1', 'bob:web-1']);
        })
    );
    const blocker = reconcileDistributionGroupRosterReported(
      channelService,
      workspaceScope('ws-1'),
      () => {}
    );
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const walking = reconcileDistributionGroupRosterReported(
      channelService,
      workspaceScope('ws-1'),
      () => {},
      takeBulk
    );
    const removal = reconcileDistributionGroupRosterReported(
      channelService,
      workspaceScope('ws-1'),
      () => {}
    );
    release();
    const [, walkReport, removalReport] = await Promise.all([blocker, walking, removal]);

    expect(removalReport).not.toBe(walkReport);
    // Whichever pass ran first removed bob from the LIVE roster; the removal pass never used the bulk.
    expect(takePrefetchedKeyGroupRead.mock.calls.length).toBeLessThanOrEqual(1);
    expect(removeDepartedMembers).toHaveBeenCalledWith('dist-group', ['bob']);
  });

  it('a pass that got no bulk entry reads its own routes, as before', async () => {
    await reconcileDistributionGroupRoster(channelService, workspaceScope('ws-1'));

    expect(listWorkspaceMembers).toHaveBeenCalledTimes(1);
    expect(getRevokedLeaves.mock.calls[0]).toHaveLength(2);
  });

  it('a private salon never takes a bulk entry', async () => {
    await reconcileDistributionGroupRoster(channelService, channelScope('ws-1', 'c-1'));

    expect(takePrefetchedKeyGroupRead).not.toHaveBeenCalled();
    expect(listMembers).toHaveBeenCalledTimes(1);
  });
});
