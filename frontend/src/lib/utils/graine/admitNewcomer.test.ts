import {
  admitInvitedMember,
  admitNewcomerToDistributionGroup,
  admitSalonGrantee,
  devicesToAdmit,
} from './admitNewcomer';
import { registerChannelWorkspace, setGraineRuntime } from './runtime';
import { channelScope, workspaceScope } from '$lib/mls-client/distributionScope';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import { MailboxListingIncompleteError } from '$lib/mls-client/IMlsService';

/**
 * Whoever admits a newcomer Welcomes them (channel-encryption section 20).
 *
 * An admin adding somebody from the community panel is online and holds the key group; the
 * newcomer's phone may be shut. These pin the admit decision - who is added, who is Welcomed, and
 * every case in which NOTHING may be committed.
 */

const kp = (n: number) => new Uint8Array([n]);

let mls: Record<string, ReturnType<typeof vi.fn>>;
let persisted: number;
let lines: string[];
const log = (m: string) => lines.push(m);

beforeEach(() => {
  persisted = 0;
  lines = [];
  mls = {
    distributionGroupFor: vi.fn().mockReturnValue('key-group'),
    getLocalGroups: vi.fn().mockReturnValue(['key-group']),
    fetchUserDevices: vi.fn().mockResolvedValue([
      { deviceId: 'phone', keyPackage: kp(1) },
      { deviceId: 'web', keyPackage: kp(2) },
    ]),
    acquireAddLock: vi.fn().mockResolvedValue(true),
    releaseAddLock: vi.fn().mockResolvedValue(undefined),
    getGroupMemberIdentities: vi.fn().mockResolvedValue(['admin:web-1']),
    addMembersBulk: vi.fn().mockResolvedValue({
      welcome: new Uint8Array([9]),
      ratchetTree: new Uint8Array([8]),
      addedDeviceIds: ['phone', 'web'],
      skipped: [],
    }),
    sendWelcome: vi.fn().mockResolvedValue(undefined),
    getEpoch: vi.fn().mockReturnValue(5),
    whenGroupDrained: vi.fn().mockResolvedValue(undefined),
    whenDistributionEpochSettled: vi.fn().mockResolvedValue(undefined),
    persistCheckpoint: vi.fn().mockImplementation(async () => {
      persisted += 1;
    }),
  };
  setGraineRuntime({
    storage: {} as never,
    deviceKey: () => 'device-key',
    userId: 'admin',
    mlsService: mls as never,
  });
});

afterEach(() => {
  setGraineRuntime(null);
});

describe('devicesToAdmit', () => {
  it('keeps only the devices the tree holds no leaf for, the user half without case', () => {
    const missing = devicesToAdmit({
      leafIdentities: ['admin:web-1', 'BOB:phone'],
      newcomerUserId: 'bob',
      devices: [
        { deviceId: 'phone', keyPackage: kp(1) },
        { deviceId: 'web', keyPackage: kp(2) },
      ],
    });
    expect(missing.map((d) => d.deviceId)).toEqual(['web']);
  });

  // THE DEVICE HALF IS EXACT, as the canonical identity Rust binds and pins by: `bob:Phone` is not
  // `bob:phone`, so reading it as one would leave a device of the newcomer unadmitted.
  it('reads the device half exactly, as Rust does', () => {
    const missing = devicesToAdmit({
      leafIdentities: ['bob:Phone'],
      newcomerUserId: 'bob',
      devices: [{ deviceId: 'phone', keyPackage: kp(1) }],
    });
    expect(missing).toHaveLength(1);
  });

  it('is not fooled by another user holding a device of the same name', () => {
    const missing = devicesToAdmit({
      leafIdentities: ['carol:phone'],
      newcomerUserId: 'bob',
      devices: [{ deviceId: 'phone', keyPackage: kp(1) }],
    });
    expect(missing).toHaveLength(1);
  });
});

describe('admitNewcomerToDistributionGroup', () => {
  it('adds every device in ONE commit and sends one Welcome per device', async () => {
    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'Bob', log);

    expect(out).toEqual({
      kind: 'admitted',
      groupId: 'key-group',
      deviceIds: ['phone', 'web'],
      epoch: 5,
    });
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(1);
    expect(mls.addMembersBulk).toHaveBeenCalledWith(
      'key-group',
      [
        { deviceId: 'phone', keyPackage: kp(1), userId: 'bob' },
        { deviceId: 'web', keyPackage: kp(2), userId: 'bob' },
      ],
      ['bob:phone', 'bob:web']
    );
    expect(mls.sendWelcome).toHaveBeenCalledTimes(2);
    expect(mls.sendWelcome).toHaveBeenCalledWith(
      new Uint8Array([9]),
      'bob',
      'key-group',
      'phone',
      new Uint8Array([8])
    );
    // The merged epoch is on disk before the Welcomes go out.
    expect(persisted).toBe(1);
    // The lock is taken BEFORE the tree is read, and always released.
    expect(mls.acquireAddLock.mock.invocationCallOrder[0]).toBeLessThan(
      mls.getGroupMemberIdentities.mock.invocationCallOrder[0]
    );
    expect(mls.releaseAddLock).toHaveBeenCalledWith('key-group');
  });

  it('admits NOBODY when the newcomer has published no KeyPackage, and says so', async () => {
    mls.fetchUserDevices.mockResolvedValue([]);

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'no-key-package' });
    expect(mls.acquireAddLock).not.toHaveBeenCalled();
    expect(mls.addMembersBulk).not.toHaveBeenCalled();
    expect(lines.some((l) => /published NO KeyPackage/.test(l))).toBe(true);
  });

  it('admits nobody when this device does not hold the group, and says so', async () => {
    mls.getLocalGroups.mockReturnValue([]);

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'not-held' });
    expect(mls.fetchUserDevices).not.toHaveBeenCalled();
    expect(mls.addMembersBulk).not.toHaveBeenCalled();
    expect(lines.some((l) => /holds no key group/.test(l))).toBe(true);
  });

  it('commits nothing when every device of the newcomer already holds a leaf', async () => {
    mls.getGroupMemberIdentities.mockResolvedValue(['admin:web-1', 'bob:phone', 'bob:web']);

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'already-in-tree' });
    expect(mls.addMembersBulk).not.toHaveBeenCalled();
    expect(mls.sendWelcome).not.toHaveBeenCalled();
    expect(persisted).toBe(0);
    expect(mls.releaseAddLock).toHaveBeenCalled();
  });

  it('adds only the missing device when one already joined by its own door', async () => {
    mls.getGroupMemberIdentities.mockResolvedValue(['admin:web-1', 'bob:web']);
    mls.addMembersBulk.mockResolvedValue({
      welcome: new Uint8Array([9]),
      addedDeviceIds: ['phone'],
      skipped: [],
    });

    await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(mls.addMembersBulk).toHaveBeenCalledWith(
      'key-group',
      [{ deviceId: 'phone', keyPackage: kp(1), userId: 'bob' }],
      ['bob:phone']
    );
    expect(mls.sendWelcome).toHaveBeenCalledTimes(1);
  });

  it('admits nobody while another admitter holds the add-lock', async () => {
    mls.acquireAddLock.mockResolvedValue(false);

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'lock-busy' });
    expect(mls.getGroupMemberIdentities).not.toHaveBeenCalled();
    expect(mls.releaseAddLock).not.toHaveBeenCalled();
  });

  it('re-builds a refused Add on the epoch that beat it, for the devices still without a leaf', async () => {
    // NOTIF-21, 2026-09-28: the newcomer's live web client joined by its own external commit in the
    // same second; the dead phone had no door but this Add.
    let epoch = 5;
    mls.getEpoch.mockImplementation(() => epoch);
    mls.getGroupMemberIdentities
      .mockResolvedValueOnce(['admin:web-1'])
      .mockResolvedValueOnce(['admin:web-1', 'bob:web']);
    mls.addMembersBulk
      .mockImplementationOnce(async () => {
        epoch = 6; // the refusal's catch-up applied the winning external commit
        throw new CommitRefusedError('epoch_mismatch', 5, 6);
      })
      .mockResolvedValueOnce({
        welcome: new Uint8Array([9]),
        ratchetTree: new Uint8Array([8]),
        addedDeviceIds: ['phone'],
        skipped: [],
      });

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toMatchObject({ kind: 'admitted', deviceIds: ['phone'] });
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(2);
    expect(
      mls.addMembersBulk.mock.calls[1][1].map((d: { deviceId: string }) => d.deviceId)
    ).toEqual(['phone']);
    expect(mls.sendWelcome).toHaveBeenCalledTimes(1);
    expect(mls.releaseAddLock).toHaveBeenCalledTimes(1);
  });

  it('re-builds at once an Add whose seat claim an unrelated eviction overtook', async () => {
    // The server refused the whole commit and advanced nothing: the epoch did not move, and the
    // retry meets a fresh claim. Each such refusal proves an eviction landed, which bounds it.
    mls.getEpoch.mockReturnValue(5);
    mls.addMembersBulk
      .mockRejectedValueOnce(new CommitRefusedError('seat_claim_overtaken', 5, 5))
      .mockResolvedValueOnce({
        welcome: new Uint8Array([9]),
        ratchetTree: new Uint8Array([8]),
        addedDeviceIds: ['phone'],
        skipped: [],
      });

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toMatchObject({ kind: 'admitted' });
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(2);
    expect(mls.releaseAddLock).toHaveBeenCalledTimes(1);
  });

  it('re-builds on the epoch the QUEUE reached when the refusal came before the mailbox was listed', async () => {
    // Early in a resume a key group's refusal replays no log (channel-encryption 22.2): the epoch
    // is unmoved when the refusal returns, and the drain of this link is what moves it.
    let epoch = 5;
    mls.getEpoch.mockImplementation(() => epoch);
    mls.whenGroupDrained.mockImplementation(async () => {
      epoch = 7; // the queued commits applied in order
    });
    mls.addMembersBulk
      .mockRejectedValueOnce(new CommitRefusedError('epoch_mismatch', 5, 7))
      .mockResolvedValueOnce({
        welcome: new Uint8Array([9]),
        ratchetTree: new Uint8Array([8]),
        addedDeviceIds: ['phone', 'web'],
        skipped: [],
      });

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toMatchObject({ kind: 'admitted' });
    expect(mls.whenGroupDrained).toHaveBeenCalledWith('key-group');
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(2);
  });

  it('defers the rebuild past a pull that ended incomplete, to the next complete one', async () => {
    // The epoch the queue reaches is unknown while part of the mailbox is unlisted: reading it then
    // would rebuild on - or give up at - an epoch the rest of the queue may still move.
    let epoch = 5;
    mls.getEpoch.mockImplementation(() => epoch);
    mls.whenGroupDrained
      .mockRejectedValueOnce(new MailboxListingIncompleteError('key-group', new Error('a 502')))
      .mockImplementationOnce(async () => {
        epoch = 7; // the next pull listed the mailbox whole, and its commits applied in order
      });
    mls.addMembersBulk
      .mockRejectedValueOnce(new CommitRefusedError('epoch_mismatch', 5, 7))
      .mockResolvedValueOnce({
        welcome: new Uint8Array([9]),
        ratchetTree: new Uint8Array([8]),
        addedDeviceIds: ['phone', 'web'],
        skipped: [],
      });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toMatchObject({ kind: 'admitted' });
    expect(mls.whenGroupDrained).toHaveBeenCalledTimes(2);
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(2);
    expect(info.mock.calls.flat().join(' ')).toContain('deferred to the next complete pull');
    info.mockRestore();
  });

  it('does not wait for a drain when the refusal already moved the epoch', async () => {
    let epoch = 5;
    mls.getEpoch.mockImplementation(() => epoch);
    mls.addMembersBulk
      .mockImplementationOnce(async () => {
        epoch = 6;
        throw new CommitRefusedError('epoch_mismatch', 5, 6);
      })
      .mockResolvedValueOnce({
        welcome: new Uint8Array([9]),
        ratchetTree: new Uint8Array([8]),
        addedDeviceIds: ['phone', 'web'],
        skipped: [],
      });

    await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(mls.whenGroupDrained).not.toHaveBeenCalled();
  });

  it('gives up, loudly, on a refusal its catch-up could not move past', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mls.addMembersBulk.mockRejectedValue(new CommitRefusedError('epoch_mismatch', 5, 7));

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'failed', stage: 'commit' });
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('NOT admitted'));
    warn.mockRestore();
  });

  it('abandons the admission, with nothing committed, when the gate refuses to admit the newcomer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mls.addMembersBulk.mockRejectedValue(
      new CommitRefusedError('admit_refused', 5, 5, null, ['Bob'], null, [
        { userId: 'Bob', reason: 'not_entitled' },
      ])
    );

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    // Not a retry (the refusal moved nothing and rebuilding without the one person offered leaves
    // nothing), not a failure to report: the person is not entitled.
    expect(out).toEqual({ kind: 'not-admitted' });
    expect(mls.addMembersBulk).toHaveBeenCalledTimes(1);
    expect(mls.sendWelcome).not.toHaveBeenCalled();
    expect(persisted).toBe(0);
    expect(mls.releaseAddLock).toHaveBeenCalled();
    expect(lines.some((l) => l.includes('admit_refused') && l.includes('not entitled'))).toBe(true);
    // Decided BEFORE the drain wait: the refusal moved nothing, the add-lock is not held for it.
    expect(mls.whenGroupDrained).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('says a departure in progress may be cancelled, and that nothing re-offers the admit', async () => {
    mls.addMembersBulk.mockRejectedValue(
      new CommitRefusedError('admit_refused', 5, 5, null, ['bob'], null, [
        { userId: 'bob', reason: 'departure_in_progress' },
      ])
    );

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'not-admitted' });
    const line = lines.find((l) => l.includes('admit_refused')) ?? '';
    expect(line).toContain('may still be cancelled');
    expect(line).toContain('nothing here re-offers it');
    expect(line).not.toContain('not entitled');
  });

  it('guards existing behaviour: an admit_refused naming somebody else is a failed commit, not the newcomer refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mls.addMembersBulk.mockRejectedValue(
      new CommitRefusedError('admit_refused', 5, 5, null, ['carol'])
    );

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'failed', stage: 'commit' });
    warn.mockRestore();
  });

  it('sends no Welcome and persists nothing when the Add fails for any other cause', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mls.addMembersBulk.mockRejectedValue(new Error('network down'));

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'failed', stage: 'commit' });
    expect(mls.sendWelcome).not.toHaveBeenCalled();
    expect(persisted).toBe(0);
    expect(mls.releaseAddLock).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports devices that could not be READ apart from a newcomer that has none', async () => {
    mls.fetchUserDevices.mockRejectedValue(new Error('503'));

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(out).toEqual({ kind: 'failed', stage: 'devices' });
    expect(lines.some((l) => /published NO KeyPackage/.test(l))).toBe(false);
  });

  it('keeps Welcoming the other devices when one Welcome is refused', async () => {
    mls.sendWelcome.mockRejectedValueOnce(new Error('404'));

    const out = await admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log);

    expect(mls.sendWelcome).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ kind: 'admitted', deviceIds: ['web'] });
  });

  it('is harmless before a session has wired the Graine runtime', async () => {
    setGraineRuntime(null);

    await expect(
      admitNewcomerToDistributionGroup(workspaceScope('ws-1'), 'bob', log)
    ).resolves.toEqual({ kind: 'no-runtime' });
    expect(mls.addMembersBulk).not.toHaveBeenCalled();
  });
});

describe('the two ways somebody else lets a newcomer in', () => {
  it('an invitation to a PRIVATE salon admits into the community group, then the salon one', async () => {
    await admitInvitedMember('ws-1', 'chan-1', true, 'bob', log);

    expect(mls.distributionGroupFor.mock.calls.map((c) => c[0])).toEqual([
      workspaceScope('ws-1'),
      channelScope('ws-1', 'chan-1'),
    ]);
  });

  it('an invitation to a public salon admits into the community group only', async () => {
    await admitInvitedMember('ws-1', 'chan-1', false, 'bob', log);

    expect(mls.distributionGroupFor.mock.calls.map((c) => c[0])).toEqual([workspaceScope('ws-1')]);
  });

  it("a private-salon grant admits into that salon's own group", async () => {
    registerChannelWorkspace('channel_chan-2', 'ws-1', true);

    await admitSalonGrantee('channel_chan-2', 'bob', log);

    expect(mls.distributionGroupFor).toHaveBeenCalledWith(channelScope('ws-1', 'chan-2'));
  });

  it('a grant in a community this session never loaded admits nobody', async () => {
    await expect(admitSalonGrantee('chan-unknown', 'bob', log)).resolves.toEqual({
      kind: 'not-held',
    });
    expect(mls.distributionGroupFor).not.toHaveBeenCalled();
  });
});
