// @vitest-environment happy-dom
import type { StoredGraineSession } from '$lib/db/types';
import { forgetCommunityGraine, settleOwedCommunityForgets } from './forget';
import {
  dropForgetsOwedForHeld,
  forgetRetriesFailed,
  forgetsOwed,
  noteForgetOwed,
} from './forgetOwed';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import {
  cacheGraineSession,
  cachedGraineSession,
  registerChannelWorkspace,
  registerCommunityHistoryVisibility,
  setGraineRuntime,
  workspaceForChannel,
} from './runtime';
import { requestCommunityHistory, resetGraineRepairState } from './repair';
import {
  channelScope,
  workspaceScope,
  type DistributionScope,
} from '$lib/mls-client/distributionScope';

/**
 * A community leaving the device takes its seeds with it (WP-60).
 *
 * Everything here is about residue that NOTHING else would ever come back for: a purge that drops
 * the sidebar entry while leaving key material behind looks complete from every screen in the app.
 */

const tab = vi.hoisted(() => ({ role: 'leader' as string }));
vi.mock('$lib/mls-client/tabLeader', () => ({ getTabLeadership: () => tab.role }));

const listWorkspaceMembers = vi.fn();
vi.mock('$lib/services/ChannelService', () => ({
  ChannelService: class {
    listWorkspaceMembers(...args: unknown[]) {
      return listWorkspaceMembers(...args);
    }
  },
}));

const forgetMirror = vi.fn();
vi.mock('./graineMirror', () => ({
  mirrorGraineSeed: vi.fn(),
  forgetGraineChannelMirror: (channelId: string, accountId: string) =>
    forgetMirror(channelId, accountId),
}));

function mkSession(over: Partial<StoredGraineSession> = {}): StoredGraineSession {
  return {
    workspaceId: 'ws-1',
    channelId: 'chan-1',
    sessionId: 's-1',
    senderId: 'bob',
    seedB64: 'seed',
    firstIndex: 0,
    createdAt: 1,
    ...over,
  };
}

let held: StoredGraineSession[];
let deleted: string[];
let sendMessage: ReturnType<typeof vi.fn>;
let forgetDistributionGroup: ReturnType<typeof vi.fn>;
/**
 * What this device holds a distribution group for. Two scopes by default - the community and one
 * private salon of it - because a purge that only left the community's group is exactly the defect
 * the salon scope introduced, and a single-scope fixture could not see it.
 */
let scopes: DistributionScope[];

beforeEach(() => {
  resetGraineRepairState();
  forgetMirror.mockClear();
  listWorkspaceMembers.mockResolvedValue([
    { userId: 'alice', online: true },
    { userId: 'bob', online: true },
  ]);
  held = [mkSession(), mkSession({ sessionId: 's-2', channelId: 'chan-2' })];
  deleted = [];
  sendMessage = vi.fn().mockResolvedValue(undefined);
  forgetDistributionGroup = vi.fn().mockReturnValue('dist-group');
  scopes = [workspaceScope('ws-1'), channelScope('ws-1', 'chan-1'), workspaceScope('ws-other')];
  setGraineRuntime({
    storage: {
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        const gone = held.length;
        held = [];
        return gone;
      },
    } as never,
    deviceKey: () => 'device-key',
    userId: 'alice',
    mlsService: {
      sendMessage,
      distributionGroupFor: () => 'dist-group',
      // The drain has settled and the group is current: a request waits on this, and none here is
      // about a group catching up.
      whenDistributionEpochSettled: async () => {},
      // The history ask versions "nobody to ask" on the distribution epoch, so the mock has to be
      // able to answer one. Fixed here: this file measures the purge, not the roster.
      getLocalGroups: () => ['dist-group'],
      isDistributionBaseSettled: () => true,
      getEpoch: () => 3,
      distributionScopes: () => scopes,
      forgetDistributionGroup,
      persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    } as never,
  });
});

afterEach(() => {
  setGraineRuntime(null);
});

describe('forgetCommunityGraine', () => {
  it('drops the durable seeds, the decrypted cache and the channel map together', async () => {
    cacheGraineSession(mkSession());
    registerChannelWorkspace('chan-1', 'ws-1', false);

    await expect(forgetCommunityGraine('ws-1')).resolves.toBe(2);

    expect(deleted).toEqual(['ws-1']);
    // The cache is what this tab answers from until it reloads: leaving it holding the seed would
    // let an already-open salon keep decrypting a community the device has just been purged of.
    expect(cachedGraineSession('s-1')).toBeNull();
    expect(workspaceForChannel('chan-1')).toBeNull();
  });

  it('unmirrors every channel it held a seed for, once each', async () => {
    held = [
      mkSession(),
      mkSession({ sessionId: 's-2' }),
      mkSession({ sessionId: 's-3', channelId: 'chan-2' }),
    ];

    await forgetCommunityGraine('ws-1');

    expect(forgetMirror.mock.calls.map(([id]) => id).sort()).toEqual(['chan-1', 'chan-2']);
    // This account's entries only: another account of the install may still read the salon.
    expect(forgetMirror.mock.calls.every(([, account]) => account === 'alice')).toBe(true);
  });

  it('lets a rejoining member ask for the history again', async () => {
    registerCommunityHistoryVisibility('ws-1', 'shared');
    // A device that already holds seeds asks nothing, so the ask is only visible on an empty one.
    held = [];
    // First ask: this device holds nothing, so the request goes out.
    await requestCommunityHistory('ws-1');
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Without the purge clearing `historyAsked`, the ask after a rejoin is silently skipped and the
    // member sits in front of an empty salon with nothing anywhere saying why.
    await forgetCommunityGraine('ws-1');
    await requestCommunityHistory('ws-1');
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('purges the durable rows even when the seeds cannot be read', async () => {
    setGraineRuntime({
      storage: {
        getGraineSessionsForWorkspace: async () => {
          throw new Error('device key is wrong');
        },
        deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
          deleted.push(workspaceId);
          return 4;
        },
      } as never,
      deviceKey: () => 'device-key',
      userId: 'alice',
      mlsService: {
        sendMessage,
        distributionGroupFor: () => 'dist-group',
        whenDistributionEpochSettled: async () => {},
        getLocalGroups: () => ['dist-group'],
        isDistributionBaseSettled: () => true,
        getEpoch: () => 3,
        distributionScopes: () => scopes,
        forgetDistributionGroup,
        persistCheckpoint: vi.fn().mockResolvedValue(undefined),
      } as never,
    });

    // The delete is keyed by workspaceId, a clear column - it needs no device key. An unreadable
    // store must not be the reason key material survives.
    await expect(forgetCommunityGraine('ws-1')).resolves.toBe(4);
    expect(deleted).toEqual(['ws-1']);
  });

  it('says so rather than pretending, when no runtime is wired', async () => {
    setGraineRuntime(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(forgetCommunityGraine('ws-1')).resolves.toBe(0);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('its seeds stay on this device'));
    warn.mockRestore();
  });
});

const none = async () => [] as string[];

describe('a purge that could not finish is owed, then run (G-E10)', () => {
  const runtimeWith = (storage: Record<string, unknown>) =>
    setGraineRuntime({
      storage: storage as never,
      deviceKey: () => 'device-key',
      userId: 'alice',
      mlsService: {
        distributionScopes: () => scopes,
        forgetDistributionGroup,
        persistCheckpoint: vi.fn().mockResolvedValue(undefined),
      } as never,
    });

  beforeEach(() => {
    localStorage.clear();
    tab.role = 'leader';
  });

  it('never purges a community the server lists as held (a rejoin), and drops its debt', async () => {
    noteForgetOwed('alice', 'ws-1');
    noteForgetOwed('alice', 'ws-left');
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 1;
      },
    });

    await expect(settleOwedCommunityForgets(async () => ['ws-1'])).resolves.toBe(1);

    // ws-1 was rejoined: its seeds are NOT touched, its debt is gone; ws-left is purged.
    expect(deleted).toEqual(['ws-left']);
    expect(forgetsOwed('alice')).toEqual([]);
    expect(forgetDistributionGroup).not.toHaveBeenCalledWith(workspaceScope('ws-1'));
  });

  it('a listing with no answer defers every debt: nothing purged, nothing counted, no ERROR', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 1;
      },
    });

    await expect(
      settleOwedCommunityForgets(async () => {
        throw new TransportFailureError(new TypeError('offline'));
      })
    ).resolves.toBe(0);

    expect(deleted).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    // A purge that never ran is not a failed purge.
    expect(forgetRetriesFailed('alice', 'ws-1')).toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('deferred to the next listing'));
  });

  it('a debt dropped by a join while an earlier purge of the run is in flight is not purged', async () => {
    noteForgetOwed('alice', 'ws-a');
    noteForgetOwed('alice', 'ws-b');
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        // ws-b is rejoined while ws-a is being purged.
        dropForgetsOwedForHeld('alice', ['ws-b']);
        return 1;
      },
    });

    await expect(settleOwedCommunityForgets(none)).resolves.toBe(1);

    expect(deleted).toEqual(['ws-a']);
    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('a purge whose seed rows could not be read is NOT complete, yet clears the maps by community', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    cacheGraineSession(mkSession());
    registerChannelWorkspace('chan-1', 'ws-1', false);
    noteForgetOwed('alice', 'ws-1');
    runtimeWith({
      getGraineSessionsForWorkspace: async () => {
        throw new Error('device key is wrong');
      },
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 2;
      },
    });

    await expect(settleOwedCommunityForgets(none)).resolves.toBe(0);

    // Cleared WITHOUT the rows, from what this tab knows...
    expect(cachedGraineSession('s-1')).toBeNull();
    expect(workspaceForChannel('chan-1')).toBeNull();
    expect(forgetMirror).toHaveBeenCalledWith('chan-1', 'alice');
    // ...but the mirror's other channels cannot be named: the debt stays, one retry failed.
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(forgetRetriesFailed('alice', 'ws-1')).toBe(1);
  });

  it('a follower tab leaves the debt to the leader', async () => {
    tab.role = 'follower';
    noteForgetOwed('alice', 'ws-1');
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 1;
      },
    });

    await expect(settleOwedCommunityForgets(none)).resolves.toBe(0);

    expect(deleted).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('two settles at once run one after the other, never together', async () => {
    noteForgetOwed('alice', 'ws-1');
    let inside = 0;
    let overlapped = false;
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        inside++;
        if (inside > 1) overlapped = true;
        await Promise.resolve();
        deleted.push(workspaceId);
        inside--;
        return 1;
      },
    });

    const [a, b] = await Promise.all([
      settleOwedCommunityForgets(none),
      settleOwedCommunityForgets(none),
    ]);

    expect(overlapped).toBe(false);
    // The second run reads the durable record AFTER the first settled it: nothing left.
    expect([a, b]).toEqual([1, 0]);
    expect(deleted).toEqual(['ws-1']);
  });

  it("refuses to purge another account's runtime, and keeps the debt for the account that owes it", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 1;
      },
    });

    await expect(forgetCommunityGraine('ws-1', 'Bob')).resolves.toBe(0);

    expect(deleted).toEqual([]);
    expect(forgetsOwed('bob')).toEqual(['ws-1']);
  });

  it('the record key folds the user id case, so a wipe of one spelling reaches the other', () => {
    noteForgetOwed('Alice', 'ws-1');
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(ACCOUNT_KEY.graineForgetOwed('Alice')).toBe(ACCOUNT_KEY.graineForgetOwed('alice'));
  });

  it('a listing or a join that shows the community held drops its debt at once', () => {
    noteForgetOwed('alice', 'ws-1');
    noteForgetOwed('alice', 'ws-2');
    expect(dropForgetsOwedForHeld('alice', ['ws-1', 'ws-3'])).toEqual(['ws-1']);
    expect(forgetsOwed('alice')).toEqual(['ws-2']);
  });

  it('keeps the community for the account when no runtime is wired, and runs it at the next wiring', async () => {
    setGraineRuntime(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(forgetCommunityGraine('ws-1', 'Alice')).resolves.toBe(0);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(deleted).toEqual([]);

    // The next session wiring: the debt is read from the durable record, not from memory.
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 2;
      },
    });
    await expect(settleOwedCommunityForgets(none)).resolves.toBe(1);
    expect(deleted).toEqual(['ws-1']);
    expect(forgetDistributionGroup).toHaveBeenCalled();
    expect(forgetsOwed('alice')).toEqual([]);
    // Settled means settled: a second wiring finds nothing to run.
    await expect(settleOwedCommunityForgets(none)).resolves.toBe(0);
    expect(deleted).toEqual(['ws-1']);
  });

  it('keeps a debt for an account the call does not name, so nothing is owed to nobody', async () => {
    setGraineRuntime(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await forgetCommunityGraine('ws-1');

    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('keeps the debt when the durable delete fails, and clears it when a later run completes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async () => {
        throw new Error('store locked');
      },
    });

    await expect(forgetCommunityGraine('ws-1', 'alice')).resolves.toBe(0);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    // Still failing: the debt stays, the settle reports nothing settled.
    await expect(settleOwedCommunityForgets(none)).resolves.toBe(0);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);

    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 2;
      },
    });
    await expect(settleOwedCommunityForgets(none)).resolves.toBe(1);
    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('keeps the debt when the purge throws part-way, and still raises the throw', async () => {
    forgetDistributionGroup.mockRejectedValueOnce(new Error('checkpoint refused'));

    await expect(forgetCommunityGraine('ws-1', 'alice')).rejects.toThrow('checkpoint refused');

    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('one community failing does not stop another from being settled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setGraineRuntime(null);
    await forgetCommunityGraine('ws-bad', 'alice');
    await forgetCommunityGraine('ws-1', 'alice');
    forgetDistributionGroup.mockImplementation((scope: DistributionScope) => {
      if (scope.workspaceId === 'ws-bad') throw new Error('boom');
      return 'dist-group';
    });
    scopes = [workspaceScope('ws-bad'), workspaceScope('ws-1')];
    runtimeWith({
      getGraineSessionsForWorkspace: async () => held,
      deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
        deleted.push(workspaceId);
        return 1;
      },
    });

    await expect(settleOwedCommunityForgets(none)).resolves.toBe(1);

    expect(forgetsOwed('alice')).toEqual(['ws-bad']);
    expect(deleted).toEqual(['ws-1']);
  });
});

describe('the distribution group', () => {
  it('is LEFT with the seeds, or the community goes on delivering to a device that left it', async () => {
    // The counterpart of joining, and it did not exist: seeds, maps and the mirror are what the
    // device HELD, while the distribution group is what keeps feeding it. A reconciliation sweep
    // used to destroy the group on the next connection for an unrelated - and wrong - reason, which
    // is the only thing that ever ended it.
    await forgetCommunityGraine('ws-1');

    // BOTH scopes of this community, and NEITHER of another's. A private salon has its own group,
    // so a purge that left only the community's would leave this device in every private salon it
    // could read - still fed, still committing, in a community it has left.
    expect(forgetDistributionGroup.mock.calls.map(([scope]) => scope)).toEqual([
      workspaceScope('ws-1'),
      channelScope('ws-1', 'chan-1'),
    ]);
  });

  it('is not claimed to have been left when this device held none', async () => {
    forgetDistributionGroup.mockReturnValue(null);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    await forgetCommunityGraine('ws-1');

    expect(info.mock.calls.flat().join(' ')).not.toContain('distribution group(s) of community');
    info.mockRestore();
  });
});
