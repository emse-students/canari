// @vitest-environment happy-dom
import type { StoredGraineSession } from '$lib/db/types';
import { forgetCommunityGraine, settleOwedCommunityForgets, snapshotOwedForgets } from './forget';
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
  scopeKey,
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
  let rows: StoredGraineSession[];
  let deletedIds: string[];
  let groupIds: Map<string, string>;
  let forgetById: ReturnType<typeof vi.fn>;

  /** A full storage double: readable rows, a row count, delete by ids and by community. */
  const storeOf = (
    opts: { readFail?: boolean; wsDeleteFail?: boolean; unreadable?: number } = {}
  ) => ({
    getGraineSessionsForWorkspace: async (ws: string) => {
      if (opts.readFail) throw new Error('device key is wrong');
      return rows.filter((r) => r.workspaceId === ws);
    },
    countGraineSessionsForWorkspace: async (ws: string) =>
      rows.filter((r) => r.workspaceId === ws).length + (opts.unreadable ?? 0),
    deleteGraineSessions: async (ids: readonly string[]) => {
      deletedIds.push(...ids);
      const before = rows.length;
      rows = rows.filter((r) => !ids.includes(r.sessionId));
      return before - rows.length;
    },
    deleteGraineSessionsForWorkspace: async (workspaceId: string) => {
      if (opts.wsDeleteFail) throw new Error('store locked');
      deleted.push(workspaceId);
      const before = rows.length;
      rows = rows.filter((r) => r.workspaceId !== workspaceId);
      return before - rows.length;
    },
  });

  const runtimeWith = (storage: ReturnType<typeof storeOf>) =>
    setGraineRuntime({
      storage: storage as never,
      deviceKey: () => 'device-key',
      userId: 'alice',
      mlsService: {
        distributionScopes: () => scopes,
        distributionGroupFor: (scope: DistributionScope) => groupIds.get(scopeKey(scope)) ?? null,
        forgetDistributionGroup,
        forgetDistributionGroupById: forgetById,
        persistCheckpoint: vi.fn().mockResolvedValue(undefined),
      } as never,
    });

  /** One listing: the snapshot is taken BEFORE the answer, the settle runs after it. */
  const settleNow = async (listHeld: () => Promise<readonly string[]> = none) =>
    settleOwedCommunityForgets(listHeld, await snapshotOwedForgets());

  beforeEach(() => {
    localStorage.clear();
    tab.role = 'leader';
    rows = [mkSession(), mkSession({ sessionId: 's-2', channelId: 'chan-2' })];
    deletedIds = [];
    scopes = [workspaceScope('ws-1'), channelScope('ws-1', 'chan-1')];
    groupIds = new Map(scopes.map((scope) => [scopeKey(scope), `grp-${scopeKey(scope)}`]));
    forgetById = vi.fn().mockResolvedValue(true);
  });

  it('keeps the community when no runtime is wired, and purges its snapshot at the next listing', async () => {
    setGraineRuntime(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(forgetCommunityGraine('ws-1', 'Alice')).resolves.toBe(0);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(deletedIds).toEqual([]);

    runtimeWith(storeOf());
    await expect(settleNow()).resolves.toBe(1);
    expect(deletedIds.sort()).toEqual(['s-1', 's-2']);
    expect(forgetById).toHaveBeenCalledTimes(2);
    expect(forgetsOwed('alice')).toEqual([]);
    await expect(settleNow()).resolves.toBe(0);
  });

  it('a seed, a scope and a group that arrive after the listing was asked SURVIVE (the rejoin window)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf());

    // The listing request goes out: everything held now is named.
    const snapshot = await snapshotOwedForgets();
    // Meanwhile the member is re-added elsewhere: a fresh seed and a fresh private salon arrive.
    rows.push(mkSession({ sessionId: 's-fresh', channelId: 'chan-new' }));
    const freshScope = channelScope('ws-1', 'chan-new');
    scopes = [...scopes, freshScope];
    groupIds.set(scopeKey(freshScope), 'grp-fresh');
    // The answer predates the re-add: not held.
    await expect(settleOwedCommunityForgets(none, snapshot)).resolves.toBe(0);

    // Only what was named is gone; the fresh seed and the fresh scope's group are untouched.
    expect(deletedIds.sort()).toEqual(['s-1', 's-2']);
    expect(rows.map((r) => r.sessionId)).toEqual(['s-fresh']);
    expect(forgetById).not.toHaveBeenCalledWith('grp-fresh', expect.anything());
    // The debt stays (a retry is counted): the next listing drops it if the community is held.
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(forgetRetriesFailed('alice', 'ws-1')).toBe(1);
    expect(dropForgetsOwedForHeld('alice', ['ws-1'])).toEqual(['ws-1']);
  });

  it('a scope re-registered under ANOTHER group id is left alone, and the debt is kept', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf());
    const snapshot = await snapshotOwedForgets();
    groupIds.set(scopeKey(workspaceScope('ws-1')), 'grp-rejoined');

    await settleOwedCommunityForgets(none, snapshot);

    expect(forgetById).not.toHaveBeenCalledWith('grp-rejoined', expect.anything());
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('a debt written after the request has no snapshot and waits for the next listing', async () => {
    runtimeWith(storeOf());
    const snapshot = await snapshotOwedForgets();
    noteForgetOwed('alice', 'ws-1');

    await expect(settleOwedCommunityForgets(none, snapshot)).resolves.toBe(0);

    expect(deletedIds).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('rows no key opens cannot be named: the readable ones go, the debt stays and is accused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf({ unreadable: 1 }));

    await expect(settleNow()).resolves.toBe(0);

    expect(deletedIds.sort()).toEqual(['s-1', 's-2']);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(forgetRetriesFailed('alice', 'ws-1')).toBe(1);
    expect(error).toHaveBeenCalled();
  });

  it('never purges a community the server lists as held (a rejoin), and drops its debt', async () => {
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf());

    await expect(settleNow(async () => ['ws-1'])).resolves.toBe(0);

    expect(deletedIds).toEqual([]);
    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('a listing with no answer defers every debt: nothing purged, nothing counted, no ERROR', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf());

    await expect(
      settleNow(async () => {
        throw new TransportFailureError(new TypeError('offline'));
      })
    ).resolves.toBe(0);

    expect(deletedIds).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
    expect(forgetRetriesFailed('alice', 'ws-1')).toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('deferred to the next listing'));
  });

  it('seed rows that cannot be read are not snapshotted: nothing is purged, the debt stays', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf({ readFail: true }));

    await expect(settleNow()).resolves.toBe(0);

    expect(deletedIds).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('the direct purge of an unreadable store is incomplete yet clears the maps by community', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    cacheGraineSession(mkSession());
    registerChannelWorkspace('chan-1', 'ws-1', false);
    runtimeWith(storeOf({ readFail: true }));

    await expect(forgetCommunityGraine('ws-1', 'alice')).resolves.toBe(2);

    expect(cachedGraineSession('s-1')).toBeNull();
    expect(workspaceForChannel('chan-1')).toBeNull();
    expect(forgetMirror).toHaveBeenCalledWith('chan-1', 'alice');
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('keeps a debt for an account the call does not name, so nothing is owed to nobody', async () => {
    setGraineRuntime(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await forgetCommunityGraine('ws-1');

    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('keeps the debt when the direct durable delete fails, and clears it when a later run completes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    runtimeWith(storeOf({ wsDeleteFail: true }));

    await expect(forgetCommunityGraine('ws-1', 'alice')).resolves.toBe(0);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);

    runtimeWith(storeOf());
    await expect(settleNow()).resolves.toBe(1);
    expect(forgetsOwed('alice')).toEqual([]);
  });

  it('keeps the debt when the direct purge throws part-way, and still raises the throw', async () => {
    runtimeWith(storeOf());
    forgetDistributionGroup.mockRejectedValueOnce(new Error('checkpoint refused'));

    await expect(forgetCommunityGraine('ws-1', 'alice')).rejects.toThrow('checkpoint refused');

    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('a follower tab takes no snapshot and leaves the debt to the leader', async () => {
    tab.role = 'follower';
    noteForgetOwed('alice', 'ws-1');
    runtimeWith(storeOf());

    await expect(settleNow()).resolves.toBe(0);

    expect(deletedIds).toEqual([]);
    expect(forgetsOwed('alice')).toEqual(['ws-1']);
  });

  it('two settles at once run one after the other, never together', async () => {
    noteForgetOwed('alice', 'ws-1');
    let inside = 0;
    let overlapped = false;
    const store = storeOf();
    const slow = {
      ...store,
      deleteGraineSessions: async (ids: readonly string[]) => {
        inside++;
        if (inside > 1) overlapped = true;
        await Promise.resolve();
        const n = await store.deleteGraineSessions(ids);
        inside--;
        return n;
      },
    };
    runtimeWith(slow);
    const snapshot = await snapshotOwedForgets();

    const [a, b] = await Promise.all([
      settleOwedCommunityForgets(none, snapshot),
      settleOwedCommunityForgets(none, snapshot),
    ]);

    expect(overlapped).toBe(false);
    // The second run reads the durable record AFTER the first settled it: nothing left.
    expect([a, b]).toEqual([1, 0]);
  });

  it("refuses to purge another account's runtime, and keeps the debt for the account that owes it", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    runtimeWith(storeOf());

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

  it('a debt dropped by a join while an earlier purge of the run is in flight is not purged', async () => {
    noteForgetOwed('alice', 'ws-a');
    noteForgetOwed('alice', 'ws-b');
    rows = [
      mkSession({ workspaceId: 'ws-a', sessionId: 'a-1' }),
      mkSession({ workspaceId: 'ws-b', sessionId: 'b-1' }),
    ];
    scopes = [];
    const store = storeOf();
    runtimeWith({
      ...store,
      deleteGraineSessions: async (ids: readonly string[]) => {
        // ws-b is rejoined while ws-a is being purged.
        dropForgetsOwedForHeld('alice', ['ws-b']);
        return store.deleteGraineSessions(ids);
      },
    });

    await expect(settleNow()).resolves.toBe(1);

    expect(deletedIds).toEqual(['a-1']);
    expect(forgetsOwed('alice')).toEqual([]);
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
