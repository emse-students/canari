/**
 * ONE START PER PEER AT A TIME, AND ONE LIVE 1:1 PER PERSON.
 *
 * Reported 2026-12-09 (Mi 9T, 1.9.2): opening a conversation from a profile created TWO 1:1s with
 * the same person. The first start stalled behind a 6 s block-status and the app's hand-off; a
 * second start for the same peer ran the lookup, found nothing yet, and both built a group. The
 * lookup and the creation are now one critical section per (account, peer), and a server that
 * already holds the live 1:1 (a racing device) answers it typed, so it is opened, not duplicated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
}));
vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));

import { isBlockedWith } from '$lib/users/blocks';
import { DirectConversationExistsError } from '$lib/mls-client/mlsDeliveryApi';
import { startNewConversation } from './groupCreation';

function dmDeps(over: { silent?: boolean } = {}) {
  const local = new Set<string>();
  let n = 0;
  const mlsService = {
    getUserGroups: vi.fn(async () => [] as unknown[]),
    fetchUserDevices: vi.fn(async (uid: string) =>
      uid === 'peer' || uid === 'other' ? [{ deviceId: `${uid}-dev` }] : []
    ),
    getDeviceId: vi.fn(() => 'dev-1'),
    createRemoteGroup: vi.fn(async () => `g-dm-${++n}`),
    registerMember: vi.fn(async () => {}),
    createGroup: vi.fn(async (id: string) => {
      local.add(id);
    }),
    getLocalGroups: vi.fn(() => Array.from(local)),
    acquireAddLock: vi.fn(async () => true),
    acquireAddLockAnswer: vi.fn(async () => 'taken'),
    releaseAddLock: vi.fn(async () => {}),
    getConversationKind: async () => ({ state: 'absent' as const }),
    getGroupMemberIdentities: vi.fn(async () => [] as string[]),
    runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
    getEpoch: vi.fn().mockReturnValue(0),
    deviceKeyPackagesLackingKind: vi.fn(async () => [] as string[]),
    addMembersBulk: vi.fn(async () => ({
      addedDeviceIds: ['peer-dev'],
      skipped: [],
      welcome: new Uint8Array([1]),
    })),
    sendWelcome: vi.fn(async () => {}),
    deleteGroupOnServer: vi.fn(async () => {}),
  };
  return {
    local,
    mlsService,
    args: {
      mlsService: mlsService as never,
      storage: null,
      userId: 'me',
      deviceKeyB64: 'k',
      historyBaseUrl: 'https://example.invalid',
      conversations: new SvelteMap<string, { lifecycle?: string }>(),
      selectConversation: vi.fn(),
      saveConversation: vi.fn(async () => {}),
      log: vi.fn(),
      ...over,
    },
  };
}

/** A block check that stays pending until `open()` - the slow request of the report. */
function gatedBlockCheck() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  vi.mocked(isBlockedWith).mockImplementation(async () => {
    await gate;
    return false;
  });
  return open;
}

beforeEach(() => {
  vi.mocked(isBlockedWith).mockReset();
  vi.mocked(isBlockedWith).mockResolvedValue(false);
});

describe('startNewConversation is single-flight per peer', () => {
  it('creates exactly one group for concurrent starts of the same peer, whatever their order', async () => {
    const d = dmDeps();
    const open = gatedBlockCheck();

    const first = startNewConversation('peer', d.args as never);
    const second = startNewConversation(' Peer ', d.args as never);
    const third = startNewConversation('peer', d.args as never);
    open();
    const outcomes = await Promise.all([first, second, third]);

    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    expect(outcomes.every((o) => o.ok && o.key === 'g-dm-1')).toBe(true);
  });

  it('a joiner whose gesture is not silent still opens the conversation the silent first one made', async () => {
    const d = dmDeps({ silent: true });
    const open = gatedBlockCheck();
    const loud = { ...d.args, silent: false };

    const first = startNewConversation('peer', d.args as never);
    const second = startNewConversation('peer', loud as never);
    open();
    await Promise.all([first, second]);

    expect(d.args.selectConversation).toHaveBeenCalledWith('g-dm-1');
  });

  it('does not join across peers, and a settled start leaves nothing behind', async () => {
    const d = dmDeps();

    const [a, b] = await Promise.all([
      startNewConversation('peer', d.args as never),
      startNewConversation('other', d.args as never),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(2);

    // A later start for the same peer is a fresh lookup (the conversation exists locally now).
    await startNewConversation('peer', d.args as never);
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(2);
  });

  it('a failed start frees the peer: the next one runs', async () => {
    const d = dmDeps();
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(new Error('server down'));

    const failed = await startNewConversation('peer', d.args as never);
    const retried = await startNewConversation('peer', d.args as never);

    expect(failed).toEqual({ ok: false, reason: 'creation-failed' });
    expect(retried.ok).toBe(true);
  });
});

describe('a server that already holds the 1:1 is opened, not duplicated', () => {
  it('re-reads the server groups on `DirectConversationExistsError` and opens the live group', async () => {
    const d = dmDeps();
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new DirectConversationExistsError('g-live')
    );
    d.mlsService.getUserGroups
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ groupId: 'g-live', name: 'me::peer', isGroup: false }]);
    d.local.add('g-live');
    // The held group's own tree confirms the 1:1 with this peer (the server's name only names it).
    d.mlsService.getGroupMemberIdentities.mockResolvedValue(['me', 'peer']);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-live' });
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    expect(d.mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
  });

  it('a 409 naming a group the lookup does not find: that unseated group is ended once, then the create runs once', async () => {
    const d = dmDeps();
    d.mlsService.createRemoteGroup
      .mockRejectedValueOnce(new DirectConversationExistsError('g-orphan'))
      .mockRejectedValueOnce(new DirectConversationExistsError('g-orphan'));

    const outcome = await startNewConversation('peer', d.args as never);

    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledTimes(1);
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith('g-orphan', undefined, true);
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(3);
    expect(outcome.ok).toBe(true);
  });

  it('if the server refuses to end it (the PEER is seated in it), that is final: no create, no loop', async () => {
    const d = dmDeps();
    d.mlsService.createRemoteGroup.mockRejectedValue(new DirectConversationExistsError('g-peers'));
    d.mlsService.deleteGroupOnServer.mockRejectedValue(new Error('403 NOT_A_MEMBER'));

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'creation-failed' });
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledTimes(1);
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(2);
  });

  it('a 409 again after the repair is a refusal: one repair, never a loop', async () => {
    const d = dmDeps();
    d.mlsService.createRemoteGroup.mockRejectedValue(new DirectConversationExistsError('g-x'));

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: false, reason: 'creation-failed' });
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledTimes(1);
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(3);
  });
});

describe('a held server group is opened as a DM only when its own tree confirms the contact (review of #5363)', () => {
  it('a FOREIGN group named me::peer is never opened as the peer: a fresh DM is created', async () => {
    const d = dmDeps();
    d.mlsService.getUserGroups.mockResolvedValue([
      { groupId: 'g-foreign', name: 'me::peer', isGroup: false },
    ]);
    d.local.add('g-foreign');
    d.mlsService.getGroupMemberIdentities.mockResolvedValue(['me', 'mallory', 'eve']);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-dm-1' });
    expect(
      (d.args.conversations as Map<string, { conversationType?: string }>).get('g-foreign')
        ?.conversationType
    ).not.toBe('direct');
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
  });

  it('with the real row only PENDING, a foreign group listed first never wins: the unheld real one is opened', async () => {
    const d = dmDeps();
    d.mlsService.getUserGroups.mockResolvedValue([
      { groupId: 'g-foreign', name: 'me::peer', isGroup: false },
      { groupId: 'g-real', name: 'me::peer', isGroup: false },
    ]);
    d.local.add('g-foreign');
    d.mlsService.getGroupMemberIdentities.mockResolvedValue(['me', 'mallory', 'eve']);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-real' });
    expect(
      (d.args.conversations as Map<string, { conversationType?: string }>).get('g-foreign')
        ?.conversationType
    ).not.toBe('direct');
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });

  it('a HELD, tree-confirmed candidate listed AFTER an unheld one wins over it (round 6)', async () => {
    const d = dmDeps();
    d.mlsService.getUserGroups.mockResolvedValue([
      { groupId: 'g-unheld', name: 'me::peer', isGroup: false },
      { groupId: 'g-held', name: 'me::peer', isGroup: false },
    ]);
    d.local.add('g-held');
    d.mlsService.getGroupMemberIdentities.mockResolvedValue(['me', 'peer']);

    const outcome = await startNewConversation('peer', d.args as never);

    expect(outcome).toEqual({ ok: true, key: 'g-held' });
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
  });
});
