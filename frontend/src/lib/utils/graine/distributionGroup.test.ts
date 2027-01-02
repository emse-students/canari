import {
  convergeAfterWelcomeInstall,
  distributionGapListener,
  ensureCommunityDistributionGroup,
  ensureDistributionGroupFor,
  enterPrivateSalonGroup,
  rejoinBehindDistributionGroup,
  resetDeclinedSalons,
} from './distributionGroup';
import { ChannelApiError } from '$lib/services/ChannelService';
import { setGraineRuntime } from './runtime';
import { channelScope, workspaceScope } from '$lib/mls-client/distributionScope';
import {
  convergenceTicket,
  forgetAllKeyGroupConvergence,
  forgetKeyGroupConvergence,
} from './keyGroupConvergence';

const reconcile = vi.fn().mockResolvedValue([]);
vi.mock('./rosterReconcile', () => ({
  reconcileDistributionGroupRosterReported: (...args: unknown[]) => reconcile(...args),
}));

beforeEach(() => {
  resetDeclinedSalons();
  reconcile.mockClear();
});

/**
 * The seam between the two services, on the client.
 *
 * What matters here is that the three ways this can fail stay three: a community with no
 * distribution group at all (a server-side gap somebody has to fix), a refusal (this user is not a
 * member any more), and transport. They are told apart by the server's `code`, never by the
 * sentence in the message - a distinction carried in prose is one exactly one call site ever makes.
 */

function makeMls(overrides: Record<string, unknown> = {}) {
  return {
    distributionGroupFor: vi.fn().mockReturnValue(null),
    getLocalGroups: vi.fn().mockReturnValue([]),
    ensureDistributionGroup: vi.fn().mockResolvedValue({ joined: true }),
    // The published base matches the group's epoch in every case here, so nothing republishes; the
    // stale-base repair has its own describe block below and sets these itself.
    getEpoch: vi.fn().mockReturnValue(7),
    // `null` = the publish did not land, which is what a stub that publishes nowhere honestly did.
    // `undefined` is not a value of this contract at all; the block below that DOES republish sets
    // a real `{ stored, baseEpoch }`.
    refreshGroupInfo: vi.fn().mockResolvedValue(null),
    forgetDistributionGroup: vi.fn().mockReturnValue('g-1'),
    forgetDistributionGroupById: vi.fn().mockReturnValue(true),
    registerDistributionGroup: vi.fn(),
    // Scheduled on every held load; its outcome is `BaseMlsService`'s subject, not this file's.
    verifyDistributionEpoch: vi.fn().mockResolvedValue('current'),
    distributionScopes: vi.fn().mockReturnValue([]),
    // A held group is a live one unless a case says otherwise - see "held but evicted" below.
    isGroupActive: vi.fn().mockResolvedValue(true),
    getDeviceId: vi.fn().mockReturnValue('dev-me'),
    // No membership row by default: nothing is owed, so a seated device serves itself (section 20).
    getDeviceMemberships: vi.fn().mockResolvedValue([]),
    // The checkpoint's landing place: with no session persister registered, a structural checkpoint
    // falls back to the MLS service the caller was handed - so counting calls here counts the
    // writes to disk.
    persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

/** A device that holds the group locally - the state a re-grant used to strand for ever. */
function makeHeldMls(overrides: Record<string, unknown> = {}) {
  return makeMls({
    distributionGroupFor: vi.fn().mockReturnValue('g-1'),
    getLocalGroups: vi.fn().mockReturnValue(['g-1']),
    ...overrides,
  });
}

function makeChannels(overrides: Record<string, unknown> = {}) {
  return {
    getDistributionGroup: vi
      .fn()
      .mockResolvedValue({ groupId: 'g-1', groupInfo: 'c29j', baseEpoch: 7, activeEpoch: 7 }),
    ...overrides,
  };
}

const run = (mls: unknown, channels: unknown, log: (m: string) => void = () => {}) =>
  ensureCommunityDistributionGroup(mls as never, channels as never, 'ws-1', log);

describe('ensureCommunityDistributionGroup - concurrent callers share one join', () => {
  /**
   * TWO CALLERS ON ONE GESTURE, which is what production did.
   *
   * Creating a private salon initialises its MLS state, and the workspace refetch that puts the new
   * salon in the sidebar walks every private channel and enters its group - so one click reaches this
   * seam twice for the same scope. Measured 2026-08-21: both calls read a group with no roster row,
   * both created and published epoch 0, and the second then saw a group held locally that the server
   * named no row for - the signature of an eviction - so it FORGOT the tree the first call had just
   * built and joined again, costing an epoch and leaving a leaf behind.
   *
   * A race that heals is still a defect, so what is pinned is the absence of the overlap: one
   * execution, whatever the number of callers.
   */
  it('runs the join once when two callers arrive together', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const mls = makeMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn(async () => {
        await gate;
        return {
          groupId: 'g-1',
          groupInfo: 'c29j',
          baseEpoch: 7,
          activeEpoch: 7,
          memberDevices: [],
        };
      }),
    });

    const both = Promise.all([run(mls, channels), run(mls, channels)]);
    release(null);
    expect(await both).toEqual([true, true]);

    // The read, the join and the reconciliation each happen ONCE - not once per caller.
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('says so, so a caller that waited is not indistinguishable from one that did the work', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const lines: string[] = [];
    const mls = makeMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn(async () => {
        await gate;
        return {
          groupId: 'g-1',
          groupInfo: 'c29j',
          baseEpoch: 7,
          activeEpoch: 7,
          memberDevices: [],
        };
      }),
    });

    const both = Promise.all([
      run(mls, channels, (m) => lines.push(m)),
      run(mls, channels, (m) => lines.push(m)),
    ]);
    release(null);
    await both;

    expect(lines.some((l) => l.includes('a join is already in flight'))).toBe(true);
  });

  it('holds nothing after it settles, so a later join runs for real', async () => {
    // The entry is removed in `finally`. Without that, the FIRST join of a session would answer
    // every later one - including the re-join a revoke makes necessary, which is the one that must
    // not be skipped.
    const mls = makeMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: [],
      }),
    });

    await run(mls, channels);
    await run(mls, channels);

    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('shares a REJECTION too, and leaves nothing behind for the next caller', async () => {
    // A failed join must not poison the map: the next attempt has to be a real attempt.
    const mls = makeMls();
    let attempts = 0;
    const channels = makeChannels({
      getDistributionGroup: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) throw new ChannelApiError(503, null, 'the gateway is down');
        return {
          groupId: 'g-1',
          groupInfo: 'c29j',
          baseEpoch: 7,
          activeEpoch: 7,
          memberDevices: [],
        };
      }),
    });

    expect(await Promise.all([run(mls, channels), run(mls, channels)])).toEqual([false, false]);
    expect(await run(mls, channels)).toBe(true);
    expect(attempts).toBe(2);
  });
});

describe('ensureCommunityDistributionGroup', () => {
  it('re-joins nothing when the group is held AND the server routes to this device', async () => {
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: ['dev-me'],
      }),
    });

    expect(await run(mls, channels)).toBe(true);
    // Held is a MEMORY of having joined; the rows are the fact. Asking is what tells them apart, so
    // the ask happens on this branch too - it just changes nothing when the two agree.
    expect(channels.getDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'));
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
  });

  it('records the scope-group pair on the branch that joins nothing', async () => {
    // The join used to be the only thing that registered it, and the join is reached only when one
    // is owed - so a device holding the group with a registration that did not name it returned
    // true while every scope-keyed reader saw nothing. Measured on production 2026-08-21 as
    // `no distribution group held for ... - roster not reconciled`, on every community, every load.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: ['dev-me'],
      }),
    });

    expect(await run(mls, channels)).toBe(true);
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
    expect(mls.registerDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'), 'g-1');
  });

  it('re-joins when the group is registered but no longer held locally', async () => {
    const mls = makeMls({ distributionGroupFor: vi.fn().mockReturnValue('g-1') });
    const channels = makeChannels();

    expect(await run(mls, channels)).toBe(true);
    expect(channels.getDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'));
    expect(mls.ensureDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'), {
      groupId: 'g-1',
      groupInfo: 'c29j',
      baseEpoch: 7,
      activeEpoch: 7,
    });
  });

  it('names a community that has no distribution group at all', async () => {
    const log = vi.fn();
    const channels = makeChannels({
      getDistributionGroup: vi
        .fn()
        .mockRejectedValue(
          new ChannelApiError(404, 'WORKSPACE_HAS_NO_DISTRIBUTION_GROUP', 'no group')
        ),
    });
    const mls = makeMls();

    expect(await run(mls, channels, log)).toBe(false);
    expect(log.mock.calls.flat().join(' ')).toMatch(/NO distribution group/);
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
  });

  it('calls a 403 what it is - an answer - and not a read that failed', async () => {
    // THIS TEST USED TO ASSERT THE DEFECT. It required the `could not read` line, which is the
    // sentence written for transport, so a 403 - the one refusal that settles entitlement - was
    // pinned as indistinguishable from a lost packet.
    const log = vi.fn();
    const channels = makeChannels({
      getDistributionGroup: vi
        .fn()
        .mockRejectedValue(new ChannelApiError(403, null, 'Not a member of this workspace')),
    });

    expect(await run(makeMls(), channels, log)).toBe(false);
    const said = log.mock.calls.flat().join(' ');
    expect(said).toMatch(/NOT entitled/);
    expect(said).toMatch(/no retry can help/);
    // Neither of the two lines it must not be: this community HAS a group, and the read did answer.
    expect(said).not.toMatch(/NO distribution group/);
    expect(said).not.toMatch(/could not read/);
  });

  it('reports a join that failed, rather than returning success', async () => {
    const log = vi.fn();
    const mls = makeMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });

    expect(await run(mls, makeChannels(), log)).toBe(false);
    expect(log.mock.calls.flat().join(' ')).toMatch(/could not join/);
  });
});

/**
 * WP-REGRANT-1, measured on production 2026-08-21: a member removed from a private salon and then
 * let back in was never routed again. The eviction deletes the delivery rows at once while the MLS
 * removal is committed later by a remaining member - published to a group the leaver is no longer
 * routed from - so the leaver never learns it was removed and keeps a live local group for ever.
 * Held-therefore-member then took the early return on every subsequent load, and the join, which is
 * the ONLY writer of delivery rows, never ran again.
 */
describe('ensureCommunityDistributionGroup - a held group the server routes nothing to', () => {
  const heldButUnrouted = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: [],
      }),
    });

  it('forgets it and re-joins, so the rows are written back', async () => {
    const mls = makeHeldMls();

    expect(await run(mls, heldButUnrouted())).toBe(true);
    // In this order, and the order is the fix: `ensureDistributionGroup` returns early on a group
    // it already holds, so re-joining without forgetting first would be a no-op.
    // BY GROUP ID: the scope registration is the layer that may be wrong, and resolving through it
    // would forget nothing and leave the join to early-return on the tree it left standing.
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
    expect(mls.ensureDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'), {
      groupId: 'g-1',
      groupInfo: 'c29j',
      baseEpoch: 7,
      activeEpoch: 7,
      memberDevices: [],
    });
  });

  it('accuses, because a repair with no report is a defect nobody counts', async () => {
    const log = vi.fn();

    expect(await run(makeHeldMls(), heldButUnrouted(), log)).toBe(true);
    expect(log.mock.calls.flat().join(' ')).toMatch(/holds NO row for it/);
  });

  it('keeps another device of the same user from counting as this one', async () => {
    // The server answers with THIS user's devices in the group. A second, still-routed device of
    // the same user says nothing about whether this one is routed.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: ['dev-other'],
      }),
    });

    expect(await run(mls, channels)).toBe(true);
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
  });

  it('leaves an UNPUBLISHED group alone, because its empty roster is not an eviction', async () => {
    // `groupInfo: null` is "the row exists but no client has initialised the MLS group yet", so no
    // delivery row has been written for anyone and an empty roster is the state before an answer.
    // Measured on production 2026-08-25: the heal fired on a salon the same run had just created.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
        activeEpoch: 0,
        memberDevices: [],
      }),
    });

    expect(await run(mls, channels)).toBe(true);
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
  });

  it('says why it left it alone, so the race is not repaired in silence', async () => {
    const log = vi.fn();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
        activeEpoch: 0,
        memberDevices: [],
      }),
    });

    expect(await run(makeHeldMls(), channels, log)).toBe(true);
    const said = log.mock.calls.flat().join(' ');
    expect(said).toMatch(/not published yet/);
    // AND NOT THE ACCUSING ONE: the whole point is that this is no longer read as an eviction.
    expect(said).not.toMatch(/holds NO row for it/);
  });

  it('changes nothing when the server did not answer the question, and SAYS so', async () => {
    // `undefined` is "nobody asked" and never "no devices" - an older server, or a caller that did
    // not pass the reader. Reading it as an eviction would forget a healthy group on every load.
    // Unchanged is not the same as unremarked: without the line, "the roster agreed" and "nobody
    // asked" reach a run log looking identical, which is how the first version of this fix shipped
    // and measured as a no-op on production.
    const mls = makeHeldMls();
    const log = vi.fn();

    expect(await run(mls, makeChannels(), log)).toBe(true);
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(' ')).toMatch(/named no devices for this user/);
  });

  it('checks the group the SERVER names, not the one the scope registration remembers', async () => {
    // The registration is a second copy of the same fact and it can lag. Here it names nothing at
    // all while the tree is held - the exact state that made the first version of this fix a no-op
    // on production, because it read `distributionGroupFor(scope)` and concluded "not held", while
    // `ensureDistributionGroup` early-returns on the GROUP ID and concluded "already in".
    const mls = makeMls({
      distributionGroupFor: vi.fn().mockReturnValue(null),
      getLocalGroups: vi.fn().mockReturnValue(['g-1']),
    });

    expect(await run(mls, heldButUnrouted())).toBe(true);
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
    expect(mls.ensureDistributionGroup).toHaveBeenCalled();
  });

  it('keeps a held group when the read itself failed', async () => {
    // A transport failure is not the server saying this device is out. The fetch used to happen
    // only when the group was NOT held, so it could never break a healthy load; now that it always
    // happens, a throw has to leave that path exactly as it was.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockRejectedValue(new Error('network')),
    });
    const log = vi.fn();

    expect(await run(mls, channels, log)).toBe(true);
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(' ')).toMatch(/keeping the one this device holds/);
  });

  it('does NOT keep a held group on the strength of a 403, which is the server answering', async () => {
    // THE ORDER WAS THE DEFECT. This branch was reached before anything classified the refusal, so
    // a revoked member holding the tree reported `keeping the one this device holds` - a claim about
    // transport - and then reconciled and asked for history on a scope it had just been refused.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi
        .fn()
        .mockRejectedValue(new ChannelApiError(403, null, 'Not a member of this workspace')),
    });
    const log = vi.fn();

    expect(await run(mls, channels, log)).toBe(false);
    const said = log.mock.calls.flat().join(' ');
    expect(said).toMatch(/NOT entitled/);
    expect(said).not.toMatch(/keeping the one this device holds/);
    // AND NOTHING DESTRUCTIVE EITHER: dropping key material on one answer is its own decision.
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
  });
});

describe('ensureCommunityDistributionGroup - reconciling the tree with the roster', () => {
  it('reconciles on the branch that was already in the group', async () => {
    const mls = makeMls({
      distributionGroupFor: vi.fn().mockReturnValue('g-1'),
      getLocalGroups: vi.fn().mockReturnValue(['g-1']),
    });

    expect(await run(mls, makeChannels())).toBe(true);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('reconciles on the branch that has just joined', async () => {
    // The device that just joined can carry a departure as well as one that has been in the group
    // for a week; a pass that only ran on the other branch would leave a community whose members
    // all reconnect fresh with a tree nobody ever prunes.
    expect(await run(makeMls(), makeChannels())).toBe(true);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('reconciles nothing when the group could not be joined', async () => {
    const mls = makeMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });

    expect(await run(mls, makeChannels())).toBe(false);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('still loads the community when the reconciliation fails', async () => {
    // A tree still holding a departed leaf works for every message from now on, badly. Refusing to
    // load the community over it would only mean nobody ever prunes it.
    reconcile.mockRejectedValueOnce(new Error('commit rejected'));
    const lines: string[] = [];

    expect(await run(makeMls(), makeChannels(), (m) => lines.push(m))).toBe(true);
    expect(lines.some((l) => l.includes('roster reconciliation failed'))).toBe(true);
  });
});

/**
 * A TREE THAT MOVED IN MEMORY ONLY IS A TREE THE NEXT LOAD WALKS BACK INTO (WP-REGRANT-2).
 *
 * The re-join above forgets a stale group and joins again. Neither half was ever written to disk:
 * the walk that loads a community does not checkpoint, the MLS layer's join path does not, and the
 * roster reconciliation that runs immediately afterwards persists only when it actually removed a
 * leaf. So the failure mode was not the join failing - it was the FORGET not surviving. A device
 * that forgot a stale tree and then failed to re-join reloaded straight back into the tree it had
 * just dropped, took the early return every time after that, and read nothing from the salon again.
 *
 * Measured on production 2026-08-25: one second after `could not join the distribution group`, the
 * same device logged `[SYNC] WASM kept` for the group it had just forgotten.
 *
 * These pin the checkpoint on both outcomes AND its absence when nothing moved - an unconditional
 * one would cost an Argon2 pass per salon on every load, which is what the early return above
 * exists to avoid.
 */
describe('ensureCommunityDistributionGroup - a tree that moved is written to disk', () => {
  /** Published, and naming no device of this user: the signature of an eviction. */
  const evicted = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: [],
      }),
    });

  /** Published, and naming this device: nothing to repair. */
  const routed = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 7,
        activeEpoch: 7,
        memberDevices: ['dev-me'],
      }),
    });

  /**
   * The runtime is what the checkpoint travels through, so it is installed rather than mocked: the
   * degrade branch is a case of its own below and must be reachable by ABSENCE, not by a stub.
   */
  beforeEach(() => {
    setGraineRuntime({
      storage: {} as never,
      deviceKey: () => 'device-key',
      userId: 'alice',
      mlsService: { getDeviceId: () => 'dev-me' } as never,
    });
  });
  afterEach(() => setGraineRuntime(null));

  it('writes the forget to disk when the re-join then fails - the state that used to strand a device', async () => {
    const mls = makeHeldMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });

    expect(await run(mls, evicted())).toBe(false);

    // ONE checkpoint, and it carries the session's device key: the forget is on disk before the
    // caller is told the join failed, so the next load finds no group held and asks again.
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
    expect(mls.persistCheckpoint).toHaveBeenCalledTimes(1);
    expect(mls.persistCheckpoint).toHaveBeenCalledWith();
  });

  it('says what the checkpoint bought, so the give-up line is not the last word on a dead salon', async () => {
    const mls = makeHeldMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });
    const lines: string[] = [];

    await run(mls, evicted(), (m) => lines.push(m));

    const giveUp = lines.find((l) => l.includes('could not join the distribution group'));
    expect(giveUp).toContain('the next load asks again');
  });

  it('writes a successful re-join too, so the epoch it cost is not paid again next load', async () => {
    const mls = makeHeldMls();

    expect(await run(mls, evicted())).toBe(true);

    expect(mls.persistCheckpoint).toHaveBeenCalledTimes(1);
  });

  it('writes a first join, so the leaf it minted is not left behind by the next one', async () => {
    const mls = makeMls();

    expect(await run(mls, makeChannels())).toBe(true);

    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(mls.persistCheckpoint).toHaveBeenCalledTimes(1);
  });

  /**
   * THE COST GUARD. A device already in the group takes the early return, and on a community with
   * twenty private salons an unconditional checkpoint would be twenty Argon2 passes per load for a
   * tree nothing touched.
   */
  it('does not checkpoint a load that changed nothing', async () => {
    const mls = makeHeldMls();

    expect(await run(mls, routed())).toBe(true);

    expect(mls.persistCheckpoint).not.toHaveBeenCalled();
  });

  /**
   * A JOIN THAT FAILED WITHOUT FORGETTING ANYTHING left memory and disk agreeing that this device
   * holds nothing - which is already the truth, and already the state the next trigger repairs.
   */
  it('does not checkpoint a failed first join', async () => {
    const mls = makeMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });

    expect(await run(mls, makeChannels())).toBe(false);

    expect(mls.persistCheckpoint).not.toHaveBeenCalled();
  });

  /**
   * DEGRADES, AND ACCUSES. A checkpoint that cannot be written must not fail the join it describes,
   * but silence here would mean a device stranded exactly as before with nothing saying why.
   */
  it('says so when there is no session to checkpoint through', async () => {
    setGraineRuntime(null);
    const mls = makeHeldMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'refused', serverReason: 'epoch_mismatch' }),
    });
    const lines: string[] = [];

    expect(await run(mls, evicted(), (m) => lines.push(m))).toBe(false);

    expect(mls.persistCheckpoint).not.toHaveBeenCalled();
    expect(lines.some((l) => l.includes('changed in memory only'))).toBe(true);
  });
});

/**
 * The repair for COMM-8, measured on production 2026-08-25.
 *
 * The external-join base is minted by the device whose commit was just accepted, in a follow-up
 * call, and NOTHING else ever mints one. Lose that call and the group's epoch advances while the
 * published base does not - and the commit gate accepts a base equal to the active epoch and
 * nothing else, so from that moment every device without local MLS state is refused, for ever. A
 * distribution group has no peer-Welcome fallback by construction, so that is a permanent lockout
 * from a salon the user is entitled to.
 *
 * The trigger pinned here is a HOLDER's ordinary read - not a timer, not a sweep - and the
 * termination condition is the server's own `baseEpoch >= activeEpoch`.
 */
describe('ensureCommunityDistributionGroup - a published base the group has outrun', () => {
  /** Published at 5 while the group is at 7: no stateless device can get in. */
  const stale = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 5,
        activeEpoch: 7,
        memberDevices: ['dev-me'],
      }),
    });

  it('republishes from the tree this device holds', async () => {
    const mls = makeHeldMls({ getEpoch: vi.fn().mockReturnValue(7) });

    expect(await run(mls, stale())).toBe(true);

    expect(mls.refreshGroupInfo).toHaveBeenCalledWith('g-1');
    // The repair rides an early return that joins nothing, so it must not perturb the rest of it.
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
  });

  it('accuses when it repairs, because the rate is what says whether the loss is rare', async () => {
    const mls = makeHeldMls({ getEpoch: vi.fn().mockReturnValue(7) });
    const lines: string[] = [];

    await run(mls, stale(), (m) => lines.push(m));

    // The three numbers and the accusation are what this asserts; the sentence itself moved to
    // `chat/staleBase.ts` on 2026-09-04, when the connect-time repair for ordinary conversations
    // started reading the same predicate. What stays Graine's is the scope label.
    const said = lines.find((l) => l.includes('the published base is at epoch 5'));
    expect(said).toContain('group is at 7');
    expect(said).toContain('republishing');
    expect(said).toContain('[GRAINE]');
  });

  it('publishes nothing from a device whose own tree is behind the group', async () => {
    // Its export would be refused by the same gate, so publishing it would replace one unusable
    // base with another and report success. Some other member will be current.
    const mls = makeHeldMls({ getEpoch: vi.fn().mockReturnValue(6) });
    const lines: string[] = [];

    expect(await run(mls, stale(), (m) => lines.push(m))).toBe(true);

    expect(mls.refreshGroupInfo).not.toHaveBeenCalled();
    const said = lines.find((l) => l.includes("this device's tree is at 6"));
    expect(said).toContain('cannot mint a');
    // Still labelled, so a salon's lockout stays legible in a run log full of other groups.
    expect(said).toContain('[GRAINE]');
  });

  it('sends nothing in the common case, where the two epochs already agree', async () => {
    const mls = makeHeldMls();

    expect(await run(mls, makeChannels())).toBe(true);

    expect(mls.refreshGroupInfo).not.toHaveBeenCalled();
  });

  it('leaves an UNPUBLISHED base alone - absent is not stale', async () => {
    // `activeEpoch` defaults to the base on an older build, and a group with no base at all has
    // nothing to republish: the first device in publishes it through the create path instead.
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: null,
        baseEpoch: null,
        activeEpoch: 0,
        memberDevices: ['dev-me'],
      }),
    });

    await run(mls, channels);

    expect(mls.refreshGroupInfo).not.toHaveBeenCalled();
  });
});

/**
 * G-D1 - FIVE CALL SITES, ONE JOIN, AND THREE COPIES OF THE PRECONDITION.
 *
 * The audit row read "`ensureDistributionGroupFor`, 5 call sites, deduplicated only by an in-flight
 * map". **The call sites were never the duplicate.** `ensureDistributionGroupFor` is one
 * implementation and the in-flight map is a deliberate coalescer with a production trace behind it -
 * two calls one second apart on one gesture, both creating and publishing epoch 0, the second then
 * reading its own sibling's half-finished work as an eviction and forgetting the tree it had just
 * built. A count of call sites is not a count of implementations.
 *
 * **What WAS written three times is the precondition around it**, in the three moments a private
 * salon is entered: the workspace walk, a salon joined in-session, a salon just created. Copies
 * drift, and these had:
 *
 *  - one entry logging through `console.info`, so a salon joined in-session left nothing in the log
 *    every other GRAINE line lands in;
 *  - only ONE of the three saying anything when it DECLINED to enter - and that line is what a
 *    stale-tree diagnosis reads, because its absence is supposed to mean "the walk did not run".
 *
 * `enterPrivateSalonGroup` is the one entrance. `viewerHasAccess` is the single thing that genuinely
 * differs between the moments, so it is the single parameter that carries it.
 */
describe('a private salon is entered one way, and declining says so (G-D1)', () => {
  const enter = (
    channels: unknown,
    log: (m: string) => void,
    opts: {
      isPrivate?: boolean;
      viewerHasAccess?: boolean;
      ensureMls?: () => unknown;
    } = {}
  ) =>
    enterPrivateSalonGroup(channels as never, 'ws-123456', 'chan-abcdef', {
      isPrivate: opts.isPrivate ?? true,
      viewerHasAccess: opts.viewerHasAccess ?? true,
      ensureMls: (opts.ensureMls ?? (() => makeMls())) as never,
      log,
    });

  it("enters the salon's OWN group, not its community's", async () => {
    const channels = makeChannels();
    const mls = makeMls();

    await expect(enter(channels, () => {}, { ensureMls: () => mls })).resolves.toBe(true);

    // The scope is built here now, from the two ids, so a caller cannot hand it the wrong one.
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.registerDistributionGroup).toHaveBeenCalled();
  });

  it('a PUBLIC salon is not entered and is not narrated - its seeds ride the community group', async () => {
    const lines: string[] = [];
    const channels = makeChannels();

    await expect(enter(channels, (m) => lines.push(m), { isPrivate: false })).resolves.toBe(false);

    expect(channels.getDistributionGroup).not.toHaveBeenCalled();
    // Every public salon of every community would otherwise print a line on every hydration.
    expect(lines).toEqual([]);
  });

  const DECLINED = [
    {
      name: 'the viewer only SEES the salon - an admin who has not joined',
      // An MLS client IS present: the refusal is the server's answer about this viewer, and reading
      // it as the one below would send a diagnosis at the load order instead of at the roster.
      viewerHasAccess: false,
      hasMls: true,
      because: 'no access to it',
    },
    {
      name: 'this load has no MLS client at all',
      viewerHasAccess: true,
      hasMls: false,
      because: 'no MLS client on this load',
    },
  ];

  it('drives two distinct refusals, not one written twice', () => {
    expect(
      new Set(DECLINED.map((d) => `${String(d.viewerHasAccess)}/${String(d.hasMls)}`)).size
    ).toBe(DECLINED.length);
  });

  for (const declined of DECLINED) {
    it(`says WHICH refusal it was: ${declined.name}`, async () => {
      const lines: string[] = [];
      const channels = makeChannels();

      await expect(
        enterPrivateSalonGroup(channels as never, 'ws-123456', 'chan-abcdef', {
          isPrivate: true,
          viewerHasAccess: declined.viewerHasAccess,
          ensureMls: declined.hasMls ? ((() => makeMls()) as never) : undefined,
          log: (m) => lines.push(m),
        })
      ).resolves.toBe(false);

      // A SKIP IS INDISTINGUISHABLE FROM A WALK THAT NEVER RAN unless it is written down, and the
      // two causes are read in opposite directions: a wrong `viewerHasAccess` is a server bug, a
      // missing MLS client is a load-order one.
      const out = lines.join(' | ');
      expect(out).toContain('not entered');
      expect(out).toContain('chan-abc');
      expect(out).toContain(declined.because);
      expect(channels.getDistributionGroup).not.toHaveBeenCalled();
    });
  }

  it('says a declined salon ONCE however many walks meet it, and again after access is regained and lost', async () => {
    const lines: string[] = [];
    const channels = makeChannels();
    const declined = () => enter(channels, (m) => lines.push(m), { viewerHasAccess: false });

    await declined();
    await declined();
    await declined();
    expect(lines).toHaveLength(1);

    // A logout forgets what was said: the next account's walk says it again.
    resetDeclinedSalons();
    await declined();
    expect(lines).toHaveLength(2);

    // Access regained (entered), then lost: the new refusal is a new fact.
    await enter(channels, () => {}, { viewerHasAccess: true });
    await declined();
    expect(lines).toHaveLength(3);
  });

  it('every moment that enters a salon goes through this entrance, into a real log', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { withoutAnyComments } = await import('$lib/styles/markupSources');
    // READ WITHOUT ITS COMMENTS, because this is a claim about CODE and a comment is prose. The
    // assertion below failed on 2026-09-21 for a docblock that NAMED `ensureDistributionGroupFor`
    // while explaining why the call beside it is safe to repeat - which is the explanation this
    // guard wants written down, reported as the defect it exists to forbid. A guard that punishes
    // its own rationale teaches the next author to delete the rationale.
    const src = withoutAnyComments(
      readFileSync(
        join(process.cwd(), 'src', 'lib', 'composables', 'useChannelWorkspaces.svelte.ts'),
        'utf8'
      )
    );

    // Three moments, one entrance. A fourth that reaches the generic join directly is a fourth copy
    // of the precondition, which is the defect itself. Two CALLS since 2026-11-08: the load's, and
    // `enterSalonGroupWithAccess`, which the in-session join, the creation and the leader's run of a
    // follower tab's entry (`tabCommitDelegation`) all share.
    expect(src.split('enterPrivateSalonGroup(').length - 1).toBe(2);
    expect(src.split('enterSalonGroupWithAccess(').length - 1).toBe(4);
    expect(src).not.toContain('ensureDistributionGroupFor');

    // AND THE COMMUNITY'S GROUP IS ENTERED FROM THE SAME THREE, which is the half this guard did
    // not state and which was therefore missing for one of them. `registerJoinedChannel` mapped
    // the channel and entered a PRIVATE salon's group, so a member added in-session to a PUBLIC
    // salon joined nothing at all and read `nouveau message` until the app restarted (measured
    // 2026-09-21). Creating a salon is the fourth moment and does NOT appear here, deliberately:
    // a salon cannot be created in a community this device has not already loaded. The fourth call
    // (2026-11-08) is the leader running a follower tab's entry of the same group (`tabCommitDelegation`).
    expect(src.split('ensureCommunityDistributionGroup(').length - 1).toBe(4);

    // AND THE THIRD MOMENT LANDS IN THE SESSION LOG. It is the one with no context object to hand,
    // it reached for `console.info`, and its caller is the only thing that can pass the real log.
    const caller = readFileSync(
      join(process.cwd(), 'src', 'lib', 'components', 'layout', 'ChatBackgroundService.svelte'),
      'utf8'
    );
    const call = caller.slice(caller.indexOf('.registerJoinedChannel('));
    expect(call.slice(0, call.indexOf(')'))).toContain('appendLog');
  });
});

/**
 * TWO DOORS, NEVER BOTH (channel-encryption section 20). An admitter's Welcome is on its way when
 * its Add has written this device's `pending` seat; joining by external commit on top would write
 * this device's leaf a second time - the GRP-4 duplicate-leaf race.
 *
 * THE QUESTION IS THE JOIN'S, asked of the seat served with the base it builds on
 * (`BaseMlsService.externalJoin`, `welcomeOwed: 'ask'`); the loader says what the join answered. It
 * used to ask here, of a roster read BEFORE that base, and an Add landing between the two reads was
 * joined over (11 of 11 kept rig consoles, 2026-10-25..29).
 */
describe('a seat for a device that holds nothing - the admitter Welcome may be the door', () => {
  const owed = (reading: string | null) =>
    makeMls({
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue(
          reading === null
            ? { joined: false, reason: 'seat_unreadable' }
            : { joined: false, reason: 'welcome_owed', reading }
        ),
    });
  const seated = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 8,
        activeEpoch: 8,
        memberDevices: ['dev-me'],
      }),
    });

  it('waits for a Welcome the join found owed, and says the admitter is the door', async () => {
    const lines: string[] = [];
    const mls = owed('welcome-queued');

    expect(await run(mls, seated(), (m) => lines.push(m))).toBe(false);
    expect(lines).toContain(
      "[GRAINE] community ws-1: a Welcome is owed to this device (welcome-queued) - not joining by external commit, the admitter's Welcome is the door"
    );
    expect(lines.some((l) => l.includes('could not join'))).toBe(false);
  });

  it('says an unreadable seat is no door, in words of its own and not as an owed Welcome', async () => {
    const lines: string[] = [];
    expect(await run(owed(null), seated(), (m) => lines.push(m))).toBe(false);
    expect(lines).toContain(
      '[GRAINE] community ws-1: whether a Welcome is owed to this device could not be read with the base - joining nothing this pass, so two doors are never opened at once'
    );
    expect(lines.some((l) => l.includes('a Welcome is owed to this device ('))).toBe(false);
    expect(lines.some((l) => l.includes('could not join'))).toBe(false);
  });

  it('asks the join, not its own earlier read, even when the roster it read named no seat', async () => {
    // The race itself: the roster `ref` carries predates the Add, so it names nobody - and the join,
    // reading the seat after its base, still finds the Welcome owed.
    const lines: string[] = [];
    const mls = owed('add-in-flight');

    expect(await run(mls, makeChannels(), (m) => lines.push(m))).toBe(false);
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.getDeviceMemberships).not.toHaveBeenCalled();
    expect(lines.some((l) => l.includes('(add-in-flight)'))).toBe(true);
  });
});

/**
 * HELD IS NOT CURRENT (production, 2026-09-28): `activeEpoch` was read on every load and compared
 * with nothing, so a device frozen behind its key group reloaded into the same freeze for a day.
 */
describe('a held key group and the epoch the server names', () => {
  it('schedules the comparison on the branch that joins nothing, with the epoch the server named', async () => {
    const mls = makeHeldMls();
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 9,
        activeEpoch: 9,
        memberDevices: ['dev-me'],
      }),
    });

    expect(await run(mls, channels)).toBe(true);
    expect(mls.verifyDistributionEpoch).toHaveBeenCalledWith('g-1', 9);
  });

  /** A device holding `g-1` until it forgets it, so the loader's re-join is actually reached. */
  function holdingUntilForgotten() {
    let held = true;
    const mls = makeHeldMls({
      getLocalGroups: vi.fn(() => (held ? ['g-1'] : [])),
      distributionScopes: vi.fn().mockReturnValue([workspaceScope('ws-1')]),
      forgetDistributionGroupById: vi.fn(async () => {
        held = false;
        return true;
      }),
    });
    const channels = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 12,
        activeEpoch: 12,
        // No seat named: the external commit is this device's own door, so nothing waits on a Welcome.
        memberDevices: [],
      }),
    });
    return { mls, channels };
  }

  it('re-joins through the loader: forget, then the one join implementation', async () => {
    const { mls, channels } = holdingUntilForgotten();

    expect(
      await rejoinBehindDistributionGroup(mls as never, channels as never, 'g-1', 'test', () => {})
    ).toBe(true);

    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringContaining('key group behind its server'),
      { rejoining: true }
    );
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.forgetDistributionGroupById.mock.invocationCallOrder[0]).toBeLessThan(
      mls.ensureDistributionGroup.mock.invocationCallOrder[0]
    );
  });

  it('answers null, touching nothing, for a group no loaded scope names', async () => {
    const mls = makeHeldMls({ distributionScopes: vi.fn().mockReturnValue([]) });

    expect(
      await rejoinBehindDistributionGroup(
        mls as never,
        makeChannels() as never,
        'g-1',
        'test',
        () => {}
      )
    ).toBeNull();
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
  });

  it('re-joins at once on an EXHAUSTED verdict, and not on the others', async () => {
    const { mls, channels } = holdingUntilForgotten();
    const listener = distributionGapListener(mls as never, channels as never, () => {});

    listener('g-1', 'caught-up');
    listener('g-1', 'replay-failed');
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();

    listener('g-1', 'replay-exhausted');
    await vi.waitFor(() => expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1));
  });
});

/**
 * HELD IS NOT USABLE (production 2026-09-28): the user's PC joined Mineurchestre's key group twice
 * with one key pair, OpenMLS's resync Remove took its first leaf, and the state left on disk was
 * that first one. Every load read "held", took the branch that joins nothing, and the salon stayed
 * blank for three days.
 */
describe('a held key group whose own leaf is gone', () => {
  const seated = () =>
    makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({
        groupId: 'g-1',
        groupInfo: 'c29j',
        baseEpoch: 16,
        activeEpoch: 16,
        memberDevices: ['dev-me'],
      }),
    });

  beforeEach(() => {
    setGraineRuntime({
      storage: {} as never,
      deviceKey: () => 'k',
      userId: 'me',
      mlsService: { getDeviceId: () => 'dev-me' } as never,
    });
  });
  afterEach(() => setGraineRuntime(null));

  it('forgets the dead state and re-joins, instead of calling it held', async () => {
    const lines: string[] = [];
    const mls = makeHeldMls({ isGroupActive: vi.fn().mockResolvedValue(false) });

    expect(await run(mls, seated(), (m) => lines.push(m))).toBe(true);

    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.verifyDistributionEpoch).not.toHaveBeenCalled();
    expect(lines.some((l) => l.includes('its own leaf was removed from it'))).toBe(true);
  });

  it('waits for a Welcome owed to it rather than opening a second door', async () => {
    // The dead tree goes first, so the owed Welcome installs; the JOIN asks the seat served with its
    // base and stands down - no separate read of the seat here.
    const mls = makeHeldMls({
      isGroupActive: vi.fn().mockResolvedValue(false),
      ensureDistributionGroup: vi
        .fn()
        .mockResolvedValue({ joined: false, reason: 'welcome_owed', reading: 'welcome-queued' }),
    });

    expect(await run(mls, seated())).toBe(false);
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringMatching(/key group/),
      { rejoining: true }
    );
    expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1);
    expect(mls.getDeviceMemberships).not.toHaveBeenCalled();
  });

  it('keeps an ACTIVE held group on the branch that joins nothing', async () => {
    const mls = makeHeldMls();

    expect(await run(mls, seated())).toBe(true);
    expect(mls.forgetDistributionGroupById).not.toHaveBeenCalled();
    expect(mls.ensureDistributionGroup).not.toHaveBeenCalled();
  });

  it('re-joins on an EVICTED verdict told live', async () => {
    let held = true;
    const mls = makeHeldMls({
      getLocalGroups: vi.fn(() => (held ? ['g-1'] : [])),
      distributionScopes: vi.fn().mockReturnValue([workspaceScope('ws-1')]),
      forgetDistributionGroupById: vi.fn(async () => {
        held = false;
        return true;
      }),
    });
    const listener = distributionGapListener(mls as never, seated() as never, () => {});

    listener('g-1', 'evicted');

    await vi.waitFor(() => expect(mls.ensureDistributionGroup).toHaveBeenCalledTimes(1));
    expect(mls.forgetDistributionGroupById).toHaveBeenCalledWith(
      'g-1',
      expect.stringContaining('key group behind its server'),
      { rejoining: true }
    );
  });
});

describe('ensureCommunityDistributionGroup - a converged pass on an unchanged key-group version is skipped', () => {
  // The return of the live stream used to read the key-group reference and the roster of EVERY
  // community to conclude "nobody to remove" (owner's log, 1.7.1: 2 325 of 5 050 requests). What is
  // pinned: the reads are skipped only on the version read before a CONVERGED pass, with this
  // device's tree where that pass left it - and run in full on any other difference.
  const version = (v: string, overrides: Record<string, unknown> = {}) => ({
    version: v,
    groupId: 'g-1',
    activeEpoch: 7,
    baseEpoch: 7,
    ...overrides,
  });
  const ref = {
    groupId: 'g-1',
    groupInfo: 'c29j',
    baseEpoch: 7,
    activeEpoch: 7,
    memberDevices: ['dev-me'],
  };
  const runOn = (
    mls: unknown,
    channels: unknown,
    v: unknown,
    log: (m: string) => void = () => {}
  ) => ensureCommunityDistributionGroup(mls as never, channels as never, 'ws-1', log, v as never);

  beforeEach(() => {
    setGraineRuntime({
      storage: {} as never,
      deviceKey: () => 'device-key',
      userId: 'alice',
      mlsService: { getDeviceId: () => 'dev-me' } as never,
    });
    forgetAllKeyGroupConvergence();
    reconcile.mockResolvedValue({ removedUserIds: [], heldUserIds: ['alice'], converged: true });
  });
  afterEach(() => {
    setGraineRuntime(null);
    reconcile.mockResolvedValue([]);
  });

  /** A device holding the key group at the active epoch: `holdsGroupState` reads `getLocalGroups`. */
  const current = () => makeHeldMls();

  it('reads nothing on the second load of an unchanged community', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    const lines: string[] = [];

    expect(await runOn(mls, channels, version('v1'), (m) => lines.push(m))).toBe(true);
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);

    expect(await runOn(mls, channels, version('v1'), (m) => lines.push(m))).toBe(true);
    // The second load: neither the reference nor the roster pass.
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(mls.registerDistributionGroup).toHaveBeenCalledWith(workspaceScope('ws-1'), 'g-1');
    expect(lines.join(' | ')).toContain('roster pass skipped');
  });

  it('says a skip once per version, not on every resume', async () => {
    // Owner's log, 2026-11-27: 961 identical skip lines in a session.
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    const lines: string[] = [];
    await runOn(mls, channels, version('v1'), (m) => lines.push(m));
    await runOn(mls, channels, version('v1'), (m) => lines.push(m));
    await runOn(mls, channels, version('v1'), (m) => lines.push(m));
    await runOn(mls, channels, version('v1'), (m) => lines.push(m));

    expect(lines.filter((l) => l.includes('roster pass skipped'))).toHaveLength(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('runs the pass when the version moved (a member left, a commit landed)', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(mls, channels, version('v1'));
    const lines: string[] = [];

    await runOn(mls, channels, version('v2'), (m) => lines.push(m));

    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(lines.join(' | ')).toContain('changed since the last converged pass');
  });

  it('runs the pass when this device is no longer where the converged pass left it', async () => {
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(current(), channels, version('v1'));

    // Behind the active epoch (a reload of mls.bin, a commit not drained): the pass, in full.
    await runOn(makeHeldMls({ getEpoch: vi.fn().mockReturnValue(6) }), channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('runs the pass when the device no longer holds the group, or was evicted from it', async () => {
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(current(), channels, version('v1'));

    await runOn(makeMls(), channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
    // The full pass above re-joined and converged on nothing (a fresh join is not converged).
    await runOn(current(), channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(3);
    await runOn(current(), channels, version('v1')); // converged again: recorded, then skipped
    await runOn(
      makeHeldMls({ isGroupActive: vi.fn().mockResolvedValue(false) }),
      channels,
      version('v1')
    );
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(4);
  });

  it('records nothing for a pass that did not converge - removal, unanswered question, stale base', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    reconcile.mockResolvedValue({ removedUserIds: ['bob'], heldUserIds: ['alice'] });
    await runOn(mls, channels, version('v1'));
    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);

    reconcile.mockResolvedValue({ removedUserIds: [], heldUserIds: ['alice'], converged: true });
    const stale = makeChannels({
      getDistributionGroup: vi.fn().mockResolvedValue({ ...ref, baseEpoch: 6 }),
    });
    await runOn(mls, stale, version('v3', { baseEpoch: 6 }));
    await runOn(mls, stale, version('v3', { baseEpoch: 6 }));
    expect(stale.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('a later pass that does not converge withdraws the record, whoever ran it', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(mls, channels, version('v1'));
    reconcile.mockResolvedValue({ removedUserIds: [], heldUserIds: null });
    // A caller with no version (a salon creation, an in-session join): the full pass, not converged.
    await run(mls, channels);
    reconcile.mockResolvedValue({ removedUserIds: [], heldUserIds: ['alice'], converged: true });

    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(3);
  });

  it('with no version known (an older server) runs every pass, as before', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(mls, channels, null);
    await runOn(mls, channels, null);
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('forgets every record at sign-out: the next session runs its first passes in full', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(mls, channels, version('v1'));
    forgetAllKeyGroupConvergence();
    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('a converged pass this load only SHARED records nothing - it read before this load did', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const mls = current();
    const channels = makeChannels({
      getDistributionGroup: vi.fn(async () => {
        await gate;
        return ref;
      }),
    });
    // Another caller's pass (no version) is in flight; the load arrives and shares it.
    const other = run(mls, channels);
    const load = runOn(mls, channels, version('v1'));
    release(null);
    await Promise.all([other, load]);
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);

    // Shared, so nothing was recorded: the next load on the same version runs in full.
    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('a pass of another caller that fails while this load runs refuses this load its record', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const mls = current();
    const lines: string[] = [];
    reconcile.mockImplementationOnce(async () => {
      await gate;
      return { removedUserIds: [], heldUserIds: ['alice'], converged: true };
    });
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    const load = runOn(mls, channels, version('v1'), (m) => lines.push(m));
    // While the load's roster pass runs, another caller's pass (the actor of a removal) does not
    // converge - the lane withdraws the record, which this load must not overwrite.
    forgetKeyGroupConvergence(workspaceScope('ws-1'));
    release(null);
    await load;
    expect(lines.join(' | ')).toContain('not recorded');

    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  it('a load that straddles a sign-out and a sign-in on the same account and device records nothing into the new session', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const mls = current();
    const lines: string[] = [];
    reconcile.mockImplementationOnce(async () => {
      await gate;
      return { removedUserIds: [], heldUserIds: ['alice'], converged: true };
    });
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    // Started in the old session; the sign-out ends it while the pass runs, and the sign-in that
    // follows is the same account on the same device - the same record key.
    const load = runOn(mls, channels, version('v1'), (m) => lines.push(m));
    forgetAllKeyGroupConvergence();
    release(null);
    await load;
    expect(lines.join(' | ')).toContain('session that has since ended');

    // The new session's first load on the same version still owes, and runs, its full pass.
    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
  });

  // THE 1.8.0-alpha.1 READING (Mi 9T): with every community skipped, each resume still read
  // `distribution-group` and `members` for every private salon the account reads. A salon's pass is
  // the same pass on its own key group, so it skips on the same terms - through the salon entry.
  describe('a private salon, entered by a load holding its version', () => {
    const salonRef = { ...ref, groupId: 'g-s' };
    const salonVersion = (v: string) => version(v, { groupId: 'g-s' });
    const enter = (
      mls: unknown,
      channels: unknown,
      v: unknown,
      log: (m: string) => void = () => {}
    ) =>
      enterPrivateSalonGroup(channels as never, 'ws-1', 'ch-1', {
        isPrivate: true,
        viewerHasAccess: true,
        ensureMls: () => mls as never,
        log,
        version: v as never,
      });
    const heldSalon = () =>
      makeHeldMls({
        distributionGroupFor: vi.fn().mockReturnValue('g-s'),
        getLocalGroups: vi.fn().mockReturnValue(['g-s']),
      });

    it('makes no request on the second load of an unchanged salon', async () => {
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      const lines: string[] = [];

      expect(await enter(mls, channels, salonVersion('s1'), (m) => lines.push(m))).toBe(true);
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
      expect(reconcile).toHaveBeenCalledTimes(1);

      expect(await enter(mls, channels, salonVersion('s1'), (m) => lines.push(m))).toBe(true);
      // Neither the salon's reference nor its roster pass: no request at all.
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(mls.registerDistributionGroup).toHaveBeenCalledWith(
        channelScope('ws-1', 'ch-1'),
        'g-s'
      );
      expect(lines.join(' | ')).toContain('salon ch-1 of ws-1');
      expect(lines.join(' | ')).toContain('roster pass skipped');
    });

    it('runs the pass of a salon whose version moved (a reader removed, a commit landed)', async () => {
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      await enter(mls, channels, salonVersion('s1'));
      const lines: string[] = [];

      await enter(mls, channels, salonVersion('s2'), (m) => lines.push(m));

      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
      expect(reconcile).toHaveBeenCalledTimes(2);
      expect(reconcile.mock.calls[1][1]).toEqual(channelScope('ws-1', 'ch-1'));
      expect(lines.join(' | ')).toContain('changed since the last converged pass');
    });

    it('keeps the salon record apart from its community record', async () => {
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      await enter(mls, channels, salonVersion('s1'));
      // The community's pass failing withdraws the COMMUNITY's record only.
      forgetKeyGroupConvergence(workspaceScope('ws-1'));
      await enter(mls, channels, salonVersion('s1'));
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(1);
      // Its own withdrawal does.
      forgetKeyGroupConvergence(channelScope('ws-1', 'ch-1'));
      await enter(mls, channels, salonVersion('s1'));
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
    });

    it('with no salon version (an older server, a salon it did not name) runs every pass', async () => {
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      await enter(mls, channels, null);
      await enter(mls, channels, null);
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(2);
    });

    it('a salon join that did not converge withdraws the salon record, whoever asked for it', async () => {
      const salon = channelScope('ws-1', 'ch-1');
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      await enter(mls, channels, salonVersion('s1'));
      const before = convergenceTicket(salon).withdrawn;
      // Through the join's own entry (a creation, an in-session join, the re-join of a group behind).
      reconcile.mockResolvedValueOnce({ removedUserIds: [], heldUserIds: null });
      await ensureDistributionGroupFor(mls as never, channels as never, salon);
      expect(convergenceTicket(salon).withdrawn).toBe(before + 1);

      // The next load on the same version runs the salon's pass in full.
      await enter(mls, channels, salonVersion('s1'));
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(3);
    });

    it('a salon join that THREW withdraws the salon record', async () => {
      const salon = channelScope('ws-1', 'ch-1');
      const mls = heldSalon();
      const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(salonRef) });
      await enter(mls, channels, salonVersion('s1'));
      const before = convergenceTicket(salon).withdrawn;
      mls.isGroupActive.mockRejectedValueOnce(new Error('wasm gone'));
      await expect(
        ensureDistributionGroupFor(mls as never, channels as never, salon)
      ).rejects.toThrow('wasm gone');
      expect(convergenceTicket(salon).withdrawn).toBe(before + 1);

      await enter(mls, channels, salonVersion('s1'));
      expect(channels.getDistributionGroup).toHaveBeenCalledTimes(3);
    });
  });

  it('a join that did not converge withdraws the record, whoever asked for it (the re-join of a group behind)', async () => {
    const mls = current();
    const channels = makeChannels({ getDistributionGroup: vi.fn().mockResolvedValue(ref) });
    await runOn(mls, channels, version('v1'));
    // Counters are never cleared (only the session ends), so the assertion is on the delta.
    const before = convergenceTicket(workspaceScope('ws-1')).withdrawn;
    // Through the join's own entry, as `rejoinBehindDistributionGroup` reaches it.
    reconcile.mockResolvedValueOnce({ removedUserIds: [], heldUserIds: null });
    await ensureDistributionGroupFor(mls as never, channels as never, workspaceScope('ws-1'));
    expect(convergenceTicket(workspaceScope('ws-1')).withdrawn).toBe(before + 1);

    await runOn(mls, channels, version('v1'));
    expect(channels.getDistributionGroup).toHaveBeenCalledTimes(3);
  });
});

describe('convergeAfterWelcomeInstall - a Welcome that landed after a pass found it owed', () => {
  it('reconciles the scope the install belongs to', async () => {
    const mls = makeMls({
      distributionScopes: vi.fn().mockReturnValue([workspaceScope('ws-1')]),
      distributionGroupFor: vi.fn().mockReturnValue('g-1'),
    });

    await convergeAfterWelcomeInstall(mls as never, 'g-1', () => {});

    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('owes nothing for a group no loaded scope names, and says so', async () => {
    const log = vi.fn();

    await convergeAfterWelcomeInstall(makeMls() as never, 'g-1', log);

    expect(reconcile).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no loaded scope names it'));
  });
});
