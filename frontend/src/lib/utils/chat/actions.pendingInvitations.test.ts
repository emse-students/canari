// @vitest-environment happy-dom
import type { Conversation } from '$lib/types';
import type { IMlsService } from '$lib/mlsService';

vi.mock('$lib/utils/hex', () => ({
  saveMlsState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/utils/chat/groupSyncEligibility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/groupSyncEligibility')>()),
  resolveTerminalGroup: vi.fn().mockResolvedValue({
    terminalId: 'g1',
    groupMeta: { name: 'a::b', isGroup: false, deletedAt: null },
    hasChain: false,
  }),
}));

import { processPendingInvitations } from './actions';

import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import {
  DeviceTrustRefusedError,
  resetReportedDeviceTrustRefusals,
} from '$lib/mls-client/deviceTrust';
import { devicePackages } from '$lib/mls-client/test/fixtures/devicePackages';

function makeMls(overrides: Partial<IMlsService> = {}): IMlsService {
  return {
    getDeviceId: vi.fn().mockReturnValue('self-device'),
    getLocalGroups: vi.fn().mockReturnValue(['g1']),
    getPendingInvitations: vi.fn().mockResolvedValue([]),
    acquireAddLock: vi.fn().mockResolvedValue(true),
    releaseAddLock: vi.fn().mockResolvedValue(undefined),
    getGroupMembers: vi.fn().mockResolvedValue([]),
    // `peer` is a MEMBER by default: an automatic Add brings in a member's device, never a new person
    // (`automaticAdmission`) - the cases about a new person are in `actions.admission.test.ts`.
    getGroupMemberIdentities: vi.fn().mockResolvedValue(['self:self-device', 'peer:old-phone']),
    fetchUserDevices: vi.fn().mockResolvedValue([]),
    fetchDeviceKeyPackage: vi.fn().mockResolvedValue({ kind: 'none', reason: 'unregistered' }),
    removeMemberDevice: vi.fn().mockResolvedValue(undefined),
    kickStaleDevice: vi.fn().mockResolvedValue(undefined),
    addMember: vi.fn(),
    // A device seen before, pinned and never reaffirmed: what a remembered refusal is judged against.
    pinnedSignatureKeys: vi
      .fn()
      .mockResolvedValue({ keys: [new Uint8Array([1])], anchored: true, reaffirmations: 0 }),
    updateInvitationStatus: vi.fn().mockResolvedValue(undefined),
    registerMember: vi.fn().mockResolvedValue(undefined),
    sendWelcome: vi.fn().mockResolvedValue(undefined),
    sendCommit: vi.fn().mockResolvedValue(undefined),
    // The tree an Add's premise is re-read from (`confirmPendingAddPremise`): at the server's epoch.
    getEpoch: vi.fn().mockReturnValue(0),
    fetchCommitsSince: vi
      .fn()
      .mockResolvedValue({ commits: [], activeEpoch: 0, belowFloor: false }),
    runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
    ...overrides,
  } as unknown as IMlsService;
}

function readyConversation(id: string): Conversation {
  return {
    id,
    contactName: id,
    name: 'a::b',
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
  } as Conversation;
}

describe('processPendingInvitations - leaf already in tree', () => {
  it('skips without kicking or re-adding when device is already a member of the MLS tree', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi.fn().mockResolvedValue(['peer:peer-dev']),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
    });
    const conversations = new Map<string, Conversation>([['g1', readyConversation('g1')]]);
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations,
      requestReAdd: () => Promise.resolve(),
      log,
    });

    // A valid leaf must never be kicked or re-added: the invitation is fulfilled.
    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
    expect(mlsService.kickStaleDevice).not.toHaveBeenCalled();
    expect(mlsService.addMember).not.toHaveBeenCalled();
    expect(mlsService.sendWelcome).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('already in tree'));
    // AND THE ROUTING TABLE IS NEVER ASKED. It answers a different question, and this one is local.
    expect(mlsService.getGroupMembers).not.toHaveBeenCalled();
  });

  // THE DEFECT THIS PINS, and the reason the two sources cannot be swapped for one another: a
  // device fresh-start clears its routing rows while the ratchet tree stays full. Read the routing
  // table and you get "not a member" of a leaf sitting right there, so the Add goes out and OpenMLS
  // declines it - `[RUST::WARN] Skipping KeyPackage already a member of the group`, seen on GRP-5
  // (2026-08-23) and GRP-3 (2026-08-24) and mistaken for a flake both times.
  it('skips a leaf the tree holds even when the routing table has lost its row', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi.fn().mockResolvedValue(['self:self-device', 'peer:peer-dev']),
      // Empty, as a fresh-start leaves it. The old check read THIS and re-added over a live leaf.
      getGroupMembers: vi.fn().mockResolvedValue([]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
    });
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log,
    });

    expect(mlsService.addMember).not.toHaveBeenCalled();
  });

  // The converse divergence, which is the stale `pending` row: the server still lists a device it
  // never got into the tree. The invitation is NOT fulfilled and must be honoured - a check that
  // read the routing table would have skipped it and left the device outside forever.
  it('adds a device the routing table lists but the tree does not hold', async () => {
    const addMember = vi
      .fn()
      .mockResolvedValue({ welcome: new Uint8Array([9]), ratchetTree: null });
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi.fn().mockResolvedValue(['self:self-device', 'peer:old-phone']),
      getGroupMembers: vi.fn().mockResolvedValue([{ userId: 'peer', deviceId: 'peer-dev' }]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      addMember,
    });

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
    });

    expect(addMember).toHaveBeenCalled();
  });

  // THE SEAT ALREADY HOLDS THE ANSWER (`admit_redundant`, nit 3 of the review of #4392): the device
  // turned active since the sweep read the row, or its Welcome is queued. Skipped - no Welcome, no
  // registration, no kick, no retry in the same sweep - and said once.
  it('skips a device the gate answers admit_redundant: nothing sent, nothing retried', async () => {
    const addMember = vi
      .fn()
      .mockRejectedValue(
        new CommitRefusedError('admit_redundant', 0, 0, null, null, [
          { userId: 'peer', deviceId: 'peer-dev' },
        ])
      );
    const log = vi.fn();
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMembers: vi.fn().mockResolvedValue([{ userId: 'peer', deviceId: 'peer-dev' }]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      addMember,
    });

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log,
    });

    expect(addMember).toHaveBeenCalledTimes(1);
    expect(mlsService.sendWelcome).not.toHaveBeenCalled();
    expect(mlsService.registerMember).not.toHaveBeenCalled();
    expect(mlsService.kickStaleDevice).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('already answered'));
  });

  // A LEAF IS `userId:deviceId` AND THE WHOLE OF IT IS THE KEY. Two users can hold the same device
  // id - it is client-generated - so a suffix or substring test would let one answer for the other
  // and silently drop a real invitation.
  it('does not let another user leaf answer for this one', async () => {
    const addMember = vi
      .fn()
      .mockResolvedValue({ welcome: new Uint8Array([9]), ratchetTree: null });
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi
        .fn()
        .mockResolvedValue(['someone-else:peer-dev', 'peer:old-phone']),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      addMember,
    });

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
    });

    expect(addMember).toHaveBeenCalled();
  });

  // THREE ANSWERS, AND THE THIRD IS NOT A "NO" - NOR A "YES". An unreadable tree cannot say whether
  // the device's USER is a member, and an automatic Add of a new person is refused
  // (`automaticAdmission`), so nothing is added and the line says why. It used to fall through to the
  // Add; the row stays, and the next sweep asks again.
  it('adds nothing on an unreadable tree, and logs that it could not tell', async () => {
    const addMember = vi
      .fn()
      .mockResolvedValue({ welcome: new Uint8Array([9]), ratchetTree: null });
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi.fn().mockRejectedValue(new Error('GroupNotFound')),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      addMember,
    });
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log,
    });

    expect(addMember).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Tree of g1'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('GroupNotFound'));
  });

  it('normally adds a device absent from the tree', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMembers: vi.fn().mockResolvedValue([]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      addMember: vi.fn().mockResolvedValue({
        welcome: new Uint8Array([2]),
        ratchetTree: new Uint8Array([4]),
      }),
    });
    const conversations = new Map<string, Conversation>([['g1', readyConversation('g1')]]);
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations,
      requestReAdd: () => Promise.resolve(),
      log,
    });

    // addMember now runs the whole staged transaction and takes the commit-broadcast exclude list.
    // And the device the package was fetched for, which the Add checks the package names.
    expect(mlsService.addMember).toHaveBeenCalledWith(
      'g1',
      { keyPackage: expect.any(Uint8Array), userId: 'peer', deviceId: 'peer-dev' },
      ['peer:peer-dev']
    );
    expect(mlsService.sendWelcome).toHaveBeenCalled();
    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
  });

  // THE ROW IS RETIRED, NOT MERELY SKIPPED. Skipping answered this one sync and left the server's
  // `pending` row untouched, so every member of the group re-derived the same answer on every sync
  // for ever. Production held 104 such rows across 47 groups on 2026-09-15, 98 of them older than
  // a day.
  it('vouches for a leaf it found in the tree, so the invitation stops coming back', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMemberIdentities: vi.fn().mockResolvedValue(['peer:peer-dev']),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
    });

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
    });

    expect(mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'peer-dev',
      'peer',
      'g1',
      'active'
    );
    // And still no Add: retiring the row is the ONLY thing that changes here.
    expect(mlsService.addMember).not.toHaveBeenCalled();
  });

  // Best-effort, and it has to be: the vouch is a network call inside a sweep that must finish. A
  // failure leaves the row pending and the next sync says this again, which is what today does.
  it('a vouch the server refuses neither throws nor stops the sweep', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi.fn().mockResolvedValue([
        { id: 'i1', userId: 'peer', deviceId: 'dev-a', groupId: 'g1', status: 'pending' },
        { id: 'i2', userId: 'peer', deviceId: 'dev-b', groupId: 'g1', status: 'pending' },
      ]),
      getGroupMemberIdentities: vi.fn().mockResolvedValue(['peer:dev-a', 'peer:dev-b']),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'dev-a', keyPackage: new Uint8Array([1]) },
        { deviceId: 'dev-b', keyPackage: new Uint8Array([2]) },
      ]),
      updateInvitationStatus: vi.fn().mockRejectedValue(new Error('403')),
    });
    const log = vi.fn();

    await expect(
      processPendingInvitations({
        mlsService,
        userId: 'self',
        deviceKeyB64: 'pin',
        conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
        requestReAdd: () => Promise.resolve(),
        log,
      })
    ).resolves.toBe(true);

    // Both were attempted: the first refusal did not abandon the second invitation.
    expect(mlsService.updateInvitationStatus).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('the vouch failed'));
  });
});

describe('processPendingInvitations - staged Add commit outcomes', () => {
  it('does NOT trigger fork recovery when a staged Add commit is rejected (benign retry, C7-A)', async () => {
    // C7-A: a staged Add validates the epoch server-side and rolls back on reject, so the local
    // epoch never advances - there is no fork. The rejection carries a plain `epoch_mismatch`
    // reason WITHOUT the `server epoch:.., sent:..` marker, so it is treated as a transient race to
    // retry on the next cycle, NEVER as a divergent branch needing destructive recovery.
    const mlsService = makeMls({
      getPendingInvitations: vi.fn().mockResolvedValue([
        { id: 'i1', userId: 'peer', deviceId: 'peer-dev-1', groupId: 'g1', status: 'pending' },
        { id: 'i2', userId: 'peer', deviceId: 'peer-dev-2', groupId: 'g1', status: 'pending' },
      ]),
      getGroupMembers: vi.fn().mockResolvedValue([]),
      getDeviceMemberships: vi.fn().mockResolvedValue([]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev-1', keyPackage: new Uint8Array([1]) },
        { deviceId: 'peer-dev-2', keyPackage: new Uint8Array([1]) },
      ]),
      addMember: vi.fn().mockRejectedValue(new CommitRefusedError('epoch_mismatch', 3, 4)),
    });
    const conversations = new Map<string, Conversation>([['g1', readyConversation('g1')]]);
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations,
      requestReAdd: () => Promise.resolve(),
      log,
    });

    // The group is not abandoned: both invitations are still attempted (a benign reject just
    // retries next cycle).
    expect(mlsService.addMember).toHaveBeenCalledTimes(2);
  });

  it('treats ALREADY_MEMBER as a fulfilled invitation (skip, no kick or recovery)', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev-1', groupId: 'g1', status: 'pending' },
        ]),
      getGroupMembers: vi.fn().mockResolvedValue([]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev-1', keyPackage: new Uint8Array([1]) },
      ]),
      addMember: vi
        .fn()
        .mockRejectedValue(
          new Error('ALREADY_MEMBER: All KeyPackages already belong to existing group members')
        ),
    });
    const conversations = new Map<string, Conversation>([['g1', readyConversation('g1')]]);
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations,
      requestReAdd: () => Promise.resolve(),
      log,
    });

    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
    expect(mlsService.kickStaleDevice).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('invitation fulfilled'));
    // The fulfilled invitation is promoted to active so the server stops re-serving it.
    expect(mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'peer-dev-1',
      'peer',
      'g1',
      'active'
    );
  });
});

// THE PASS CAN DISCOVER THAT **THIS** DEVICE IS THE ONE MISSING, and what it does then used to
// bypass the ladder entirely: a bare `sendWelcomeRequest`, which asks a member for something the
// device can very often serve itself, races that member's in-flight Add, and is subject to no
// throttle on a pass that runs on every connection.
describe('processPendingInvitations - the group is absent from THIS device', () => {
  function absentLocally() {
    return makeMls({
      // No local state for g1, and no conversation record either - the `isAbsent` branch.
      getLocalGroups: vi.fn().mockReturnValue([]),
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      // Present and live on the server: the group exists, we simply hold nothing for it.
      getUserGroups: vi.fn().mockResolvedValue([{ groupId: 'g1', deletedAt: null }]),
      sendWelcomeRequest: vi.fn().mockResolvedValue(null),
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
    });
  }

  it('drives the single recovery seam and never asks a member directly', async () => {
    const mlsService = absentLocally();
    const requestReAdd = vi.fn().mockResolvedValue(undefined);

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd,
      log: vi.fn(),
    });

    expect(requestReAdd).toHaveBeenCalledWith('g1');
    expect(mlsService.sendWelcomeRequest).not.toHaveBeenCalled();
  });

  // ONE LIST FOR THE WHOLE PASS: the loop asked the server's whole group list once per absent group
  // (serial, so nothing merged them); production read it 6 times per distinct client a day.
  it('reads the server group list once for the pass, plus one fresh read before a delete', async () => {
    const mlsService = makeMls({
      getLocalGroups: vi.fn().mockReturnValue([]),
      getPendingInvitations: vi.fn().mockResolvedValue(
        ['g1', 'g2', 'g3'].map((groupId) => ({
          id: `i-${groupId}`,
          userId: 'peer',
          deviceId: 'peer-dev',
          groupId,
          status: 'pending',
        }))
      ),
      getUserGroups: vi.fn().mockResolvedValue(
        ['g1', 'g2', 'g3'].map((groupId) => ({
          groupId,
          deletedAt: groupId === 'g3' ? 'x' : null,
        }))
      ),
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
    });
    const requestReAdd = vi.fn().mockResolvedValue(undefined);

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd,
      log: vi.fn(),
    });

    // One read for the pass, plus ONE fresh read confirming the only destructive answer (g3).
    expect(mlsService.getUserGroups).toHaveBeenCalledTimes(2);
    expect(requestReAdd).toHaveBeenCalledTimes(2);
    expect(mlsService.deleteDeviceMembership).toHaveBeenCalledWith('peer', 'peer-dev', 'g3');
  });

  // A list read at the start of a long pass must not decide a DELETE: a membership added since is
  // active on the fresh read, and nothing is deleted.
  it('does not delete when the fresh read says the group is active (stale snapshot)', async () => {
    const getUserGroups = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ groupId: 'g1', deletedAt: null }]);
    const mlsService = makeMls({
      getLocalGroups: vi.fn().mockReturnValue([]),
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      getUserGroups,
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
    });
    const requestReAdd = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd,
      log,
    });

    expect(mlsService.deleteDeviceMembership).not.toHaveBeenCalled();
    expect(requestReAdd).toHaveBeenCalledWith('g1');
    expect(log.mock.calls.map((c) => String(c[0])).some((l) => l.includes('STALE SNAPSHOT'))).toBe(
      true
    );
  });

  // A failed list read answers `null` (never a delete), is not kept, and the next group asks again.
  it('keeps nothing of a failed list read: the next absent group reads again', async () => {
    const getUserGroups = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue([
        { groupId: 'g1', deletedAt: null },
        { groupId: 'g2', deletedAt: null },
      ]);
    const mlsService = makeMls({
      getLocalGroups: vi.fn().mockReturnValue([]),
      getPendingInvitations: vi.fn().mockResolvedValue(
        ['g1', 'g2'].map((groupId) => ({
          id: `i-${groupId}`,
          userId: 'peer',
          deviceId: 'peer-dev',
          groupId,
          status: 'pending',
        }))
      ),
      getUserGroups,
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
    });
    const requestReAdd = vi.fn().mockResolvedValue(undefined);

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd,
      log: vi.fn(),
    });

    expect(getUserGroups).toHaveBeenCalledTimes(2);
    expect(requestReAdd).toHaveBeenCalledTimes(2);
    expect(mlsService.deleteDeviceMembership).not.toHaveBeenCalled();
  });

  // A rejected recovery must not take the invitation pass down with it: the remaining groups still
  // have to be processed, and the watchdog re-drives this one on its own cadence.
  it('logs and continues when the seam rejects', async () => {
    const mlsService = absentLocally();
    const log = vi.fn();

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd: () => Promise.reject(new Error('offline')),
      log,
    });

    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('recovery requested'))).toBe(true);
    expect(lines.some((l) => l.includes('recovery request failed'))).toBe(true);
  });

  // The opposite answer, and the one that must NOT reach recovery: the server says the group is
  // gone, so the invitations are residue to delete rather than a group to rejoin.
  it('cleans up the invitations instead when the server says the group is gone', async () => {
    const mlsService = absentLocally();
    (mlsService.getUserGroups as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const requestReAdd = vi.fn().mockResolvedValue(undefined);

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>(),
      requestReAdd,
      log: vi.fn(),
    });

    expect(requestReAdd).not.toHaveBeenCalled();
    expect(mlsService.deleteDeviceMembership).toHaveBeenCalledWith('peer', 'peer-dev', 'g1');
  });
});

// A KEY THIS MEMBER REFUSES IS ITS JUDGEMENT, NOT A FACT ABOUT THE DEVICE: the row stays for a
// member who can judge otherwise, nothing is retried as a race, and the refusal is said once.
describe('processPendingInvitations - a device key this member refuses', () => {
  it('names the device being added to addMember, and keeps the row on a trust refusal', async () => {
    resetReportedDeviceTrustRefusals();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
      addMember: vi
        .fn()
        .mockRejectedValue(
          new DeviceTrustRefusedError('signature-key-changed', 'peer', 'peer-dev')
        ),
    });

    await processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
    });

    expect(mlsService.addMember).toHaveBeenCalledWith(
      'g1',
      { keyPackage: new Uint8Array([1]), userId: 'peer', deviceId: 'peer-dev' },
      ['peer:peer-dev']
    );
    expect(mlsService.deleteDeviceMembership).not.toHaveBeenCalled();
    expect(mlsService.registerMember).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('peer:peer-dev');
    error.mockRestore();
  });

  // A KEY CHANGE NO RETRY CAN LIFT IS REMEMBERED: the next sweep spends no one-time KeyPackage on
  // a device it would refuse again, and an identity mismatch (a package the server chose) is not.
  it('fetches nothing for a device refused for a changed key on an earlier sweep', async () => {
    localStorage.clear();
    resetReportedDeviceTrustRefusals();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
      addMember: vi
        .fn()
        .mockRejectedValue(
          new DeviceTrustRefusedError('signature-key-changed', 'peer', 'peer-dev')
        ),
    });
    const sweep = () =>
      processPendingInvitations({
        mlsService,
        userId: 'self',
        deviceKeyB64: 'pin',
        conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
        requestReAdd: () => Promise.resolve(),
        log: vi.fn(),
      });

    await sweep();
    await sweep();

    expect(mlsService.fetchDeviceKeyPackage).toHaveBeenCalledTimes(1);
    expect(mlsService.fetchUserDevices).not.toHaveBeenCalled();
    expect(mlsService.addMember).toHaveBeenCalledTimes(1);
    expect(mlsService.deleteDeviceMembership).not.toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();
  });

  it('fetches again after an identity mismatch, which the next package may not repeat', async () => {
    localStorage.clear();
    resetReportedDeviceTrustRefusals();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mlsService = makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      deleteDeviceMembership: vi.fn().mockResolvedValue(undefined),
      addMember: vi
        .fn()
        .mockRejectedValue(new DeviceTrustRefusedError('identity-mismatch', 'peer', 'peer-dev')),
    });
    const sweep = () =>
      processPendingInvitations({
        mlsService,
        userId: 'self',
        deviceKeyB64: 'pin',
        conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
        requestReAdd: () => Promise.resolve(),
        log: vi.fn(),
      });

    await sweep();
    await sweep();

    expect(mlsService.fetchDeviceKeyPackage).toHaveBeenCalledTimes(2);
    expect(mlsService.fetchUserDevices).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// A DUPLICATE SIGNATURE KEY ON A PENDING INVITATION IS NOT A KICK: a leaf of this identity means the
// invitation is fulfilled (vouched, no commit), and a key on another identity's leaf removes nothing.
describe('processPendingInvitations - a duplicate signature key', () => {
  const sweep = (mlsService: IMlsService) =>
    processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
    });
  // The two tree reads before the Add (whether `peer` is a member, then whether this device is a
  // leaf) hold `peer` by another device only; the read after the refusal is `afterRefusal`. `holder`
  // is the leaf the tree says carries the package's key.
  const withTree = (afterRefusal: string[], holder: string | null) =>
    makeMls({
      getPendingInvitations: vi
        .fn()
        .mockResolvedValue([
          { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
      ]),
      getGroupMemberIdentities: vi
        .fn()
        .mockResolvedValueOnce(['self:self-device', 'peer:old-phone'])
        .mockResolvedValueOnce(['self:self-device', 'peer:old-phone'])
        .mockResolvedValue(afterRefusal),
      leafHoldingKeyOf: vi.fn().mockResolvedValue(holder),
      addMember: vi.fn().mockRejectedValue(new Error('AddMembers: DuplicateSignatureKey')),
    });

  it('vouches a leaf of the same identity as fulfilled, with no commit', async () => {
    const mlsService = withTree(['self:self-device', 'peer:peer-dev'], 'peer:peer-dev');

    await sweep(mlsService);

    expect(mlsService.leafHoldingKeyOf).toHaveBeenCalledWith('g1', new Uint8Array([1]));
    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
    expect(mlsService.kickStaleDevice).not.toHaveBeenCalled();
    expect(mlsService.updateInvitationStatus).toHaveBeenCalledWith(
      'peer-dev',
      'peer',
      'g1',
      'active'
    );
  });

  it('removes nothing when the key sits on another identity, and says so as an error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mlsService = withTree(['self:self-device', 'peer:other-dev'], 'peer:other-dev');

    await sweep(mlsService);

    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
    expect(mlsService.kickStaleDevice).not.toHaveBeenCalled();
    expect(mlsService.updateInvitationStatus).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('DUPLICATE KEY HELD BY ANOTHER DEVICE')
    );
    error.mockRestore();
  });

  // THE TREE HOLDING THIS IDENTITY DOES NOT MAKE THE DUPLICATE ITS LEAF: the key may be another
  // device's, and vouching would tell the server a device is in on another device's key.
  it('does not vouch when the identity is in the tree but another leaf holds the key', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mlsService = withTree(['self:self-device', 'peer:peer-dev'], 'peer:other-dev');

    await sweep(mlsService);

    expect(mlsService.updateInvitationStatus).not.toHaveBeenCalled();
    expect(mlsService.removeMemberDevice).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('DUPLICATE KEY HELD BY ANOTHER DEVICE')
    );
    error.mockRestore();
  });
});

// THE ADD LOCK IS TAKEN FOR AN ADD, NEVER FOR A READ (1.7.0-alpha.10): a creator's other device that
// swept the new group to vouch for its siblings held the lock in the second the creator's own
// invitation asked for it, and the group was created holding its creator alone.
describe('processPendingInvitations - the add lock is taken only for an Add', () => {
  const sweep = (mlsService: IMlsService, onGroupNotSwept?: (groupId: string) => void) =>
    processPendingInvitations({
      mlsService,
      userId: 'self',
      deviceKeyB64: 'pin',
      conversations: new Map<string, Conversation>([['g1', readyConversation('g1')]]),
      requestReAdd: () => Promise.resolve(),
      log: vi.fn(),
      ...(onGroupNotSwept ? { onGroupNotSwept } : {}),
    });

  it('vouches for every sibling already in the tree without taking the lock', async () => {
    // The creation's shape: its commit admitted the creator's devices, two of them still `pending`.
    const mlsService = makeMls({
      getPendingInvitations: vi.fn().mockResolvedValue([
        { id: 'i1', userId: 'self', deviceId: 'tablet', groupId: 'g1', status: 'pending' },
        { id: 'i2', userId: 'self', deviceId: 'laptop', groupId: 'g1', status: 'pending' },
      ]),
      getGroupMemberIdentities: vi
        .fn()
        .mockResolvedValue([
          'self:creator-phone',
          'self:self-device',
          'self:tablet',
          'self:laptop',
        ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'tablet', keyPackage: new Uint8Array([1]) },
        { deviceId: 'laptop', keyPackage: new Uint8Array([2]) },
      ]),
    });
    const notSwept = vi.fn();

    await sweep(mlsService, notSwept);

    expect(mlsService.acquireAddLock).not.toHaveBeenCalled();
    expect(mlsService.releaseAddLock).not.toHaveBeenCalled();
    expect(mlsService.addMember).not.toHaveBeenCalled();
    // A fulfilled invitation spends no one-time package either.
    expect(mlsService.fetchDeviceKeyPackage).not.toHaveBeenCalled();
    expect(mlsService.updateInvitationStatus).toHaveBeenCalledTimes(2);
    expect(notSwept).not.toHaveBeenCalled();
  });

  it('takes the lock at the first row that needs an Add, and releases it', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi.fn().mockResolvedValue([
        { id: 'i1', userId: 'peer', deviceId: 'old-phone', groupId: 'g1', status: 'pending' },
        { id: 'i2', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
      ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'old-phone', keyPackage: new Uint8Array([1]) },
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([2]) },
      ]),
      addMember: vi.fn().mockResolvedValue({ welcome: null, notAdmitted: undefined }),
    });

    await sweep(mlsService);

    // `old-phone` is vouched before any lock; `peer-dev` needs the Add, which takes it - and only
    // then is its package claimed.
    expect(mlsService.acquireAddLock).toHaveBeenCalledTimes(1);
    expect(mlsService.fetchDeviceKeyPackage).toHaveBeenCalledExactlyOnceWith('peer', 'peer-dev');
    expect(vi.mocked(mlsService.acquireAddLock).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(mlsService.fetchDeviceKeyPackage).mock.invocationCallOrder[0]
    );
    expect(vi.mocked(mlsService.updateInvitationStatus).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(mlsService.acquireAddLock).mock.invocationCallOrder[0]
    );
    expect(mlsService.addMember).toHaveBeenCalledTimes(1);
    expect(mlsService.releaseAddLock).toHaveBeenCalledTimes(1);
  });

  it('leaves the rows still owed an Add when the lock is refused, and says the group was not swept', async () => {
    const mlsService = makeMls({
      getPendingInvitations: vi.fn().mockResolvedValue([
        { id: 'i1', userId: 'peer', deviceId: 'peer-dev', groupId: 'g1', status: 'pending' },
        { id: 'i2', userId: 'peer', deviceId: 'peer-tab', groupId: 'g1', status: 'pending' },
      ]),
      fetchDeviceKeyPackage: devicePackages([
        { deviceId: 'peer-dev', keyPackage: new Uint8Array([1]) },
        { deviceId: 'peer-tab', keyPackage: new Uint8Array([2]) },
      ]),
      acquireAddLock: vi.fn().mockResolvedValue(false),
    });
    const notSwept = vi.fn();

    await sweep(mlsService, notSwept);

    expect(mlsService.acquireAddLock).toHaveBeenCalledTimes(1);
    expect(mlsService.addMember).not.toHaveBeenCalled();
    expect(mlsService.releaseAddLock).not.toHaveBeenCalled();
    // THE PACKAGE IS CLAIMED UNDER THE LOCK: a refused lock spends none of the device's pool.
    expect(mlsService.fetchDeviceKeyPackage).not.toHaveBeenCalled();
    expect(notSwept).toHaveBeenCalledWith('g1');
  });
});
