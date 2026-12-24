/**
 * "MES NOTES" - the account's conversation with itself (owner, 2026-11-22; server `dm_groups.kind =
 * 'self'`, migration 056). An MLS group whose only members are this account's devices: it has no
 * peer, so every site that would hunt for one must be handed the server's `kind` and skip it, and
 * its row must say what it is across a reload because neither its name nor its roster can.
 * docs/wiki/frontend/modules/chat-new-conversations.md
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

// The title asks for the own profile once when it has no name yet (`selfConversationTitle`): no network here.
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveUserDisplayName: vi.fn(async () => null),
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: {
    isMessageCatchupActive: false,
    resetMessageCatchupState: vi.fn(),
  },
}));

import type { Conversation } from '$lib/types';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import {
  SelfConversationExistsError,
  SelfConversationUnsupportedError,
} from '$lib/mls-client/mlsDeliveryApi';
import {
  buildConversationRow,
  findSelfConversation,
  retaggedAsSelf,
  resolveConversationListPresentation,
  restoredConversationRow,
  selfConversationIdentity,
  selfConversationTitle,
  toConversationMeta,
} from './conversations';
import { readSelfArriving } from './selfArriving';
import { ensureConversationForServerGroup } from './serverGroupConversation';
import { createSelfConversation, devicesKnowingSelf } from './groupCreation';
import { readSelfConversationDeviceCover } from './selfConversationLossNotice';

/** The node test environment has no `localStorage`: a Map-backed one stands in. */
function stubLocalStorage(): void {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  });
}

const ME = 'a1'.repeat(32);
const SELF_GROUP = 'e4c1f0aa-0000-4000-8000-00000000005e';

function selfRow(over: Partial<Conversation> = {}): Conversation {
  return {
    ...buildConversationRow({
      id: SELF_GROUP,
      lifecycle: 'active',
      identity: selfConversationIdentity(),
    }),
    ...over,
  };
}

describe('the row of "Mes notes"', () => {
  it('names no peer, ever', () => {
    const row = selfRow();
    expect(row.conversationType).toBe('self');
    expect(row).not.toHaveProperty('directPeerId');
  });

  it('is stored with its kind, and restored as itself - never re-read from its name', () => {
    const meta = toConversationMeta(SELF_GROUP, selfRow({ lastMessageAt: 42 }), ME);
    expect(meta.kind).toBe('self');

    // A legacy 1:1 with a malformed self-only name parses as nothing useful; the kind decides.
    const restored = restoredConversationRow({ ...meta, name: `${ME}::${ME}` }, ME);
    expect(restored.conversationType).toBe('self');
    expect(restored).not.toHaveProperty('directPeerId');
    expect(restored.lastMessageAt).toBe(42);
  });

  it('an ordinary row is stored with no kind', () => {
    const group = buildConversationRow({
      id: 'g1',
      lifecycle: 'active',
      identity: { conversationType: 'group', contactName: 'Club', displayName: 'Club' },
    });
    expect(toConversationMeta('g1', group, ME)).not.toHaveProperty('kind');
  });

  it("is drawn with the reader's own label", () => {
    const pres = resolveConversationListPresentation(
      { id: SELF_GROUP, name: '', contactName: '', conversationType: 'self', nameAt: null },
      ME
    );
    expect(pres).toEqual({
      conversationType: 'self',
      contactId: ME,
      displayName: selfConversationTitle('', ME),
      displayNameResolved: true,
    });
  });

  it('is found live, and a tombstone is not it', () => {
    const live = new Map([[SELF_GROUP, selfRow()]]);
    expect(findSelfConversation(live)?.[0]).toBe(SELF_GROUP);
    const dead = new Map([[SELF_GROUP, selfRow({ lifecycle: 'removed' })]]);
    expect(findSelfConversation(dead)).toBeNull();
  });
});

describe('discovery of a self group the server lists', () => {
  it('builds the self row without asking the roster for a peer, once the tree confirms the group', async () => {
    const conversations = new Map<string, Conversation>();
    const getGroupUserMembers = vi.fn(async () => [{ userId: ME }]);
    const notifyConversationAvailable = vi.fn();
    const outcome = await ensureConversationForServerGroup(
      { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' },
      {
        mlsService: {
          getGroupUserMembers,
          notifyConversationAvailable,
          getLocalGroups: () => [SELF_GROUP],
          getGroupMemberIdentities: async () => [`${ME}:dev-1`],
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation: vi.fn(async () => {}),
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );

    expect(outcome).toBe('created');
    expect(getGroupUserMembers).not.toHaveBeenCalled();
    expect(conversations.get(SELF_GROUP)).toMatchObject({
      conversationType: 'self',
      lifecycle: 'active',
    });
    expect(conversations.get(SELF_GROUP)).not.toHaveProperty('directPeerId');
  });

  it('draws no "Mes notes" row for a label alone: a held group whose tree holds anyone else, or a roster that does', async () => {
    for (const mls of [
      {
        getLocalGroups: () => [SELF_GROUP],
        getGroupMemberIdentities: async () => [`${ME}:dev-1`, 'someone-else:phone'],
        getGroupUserMembers: vi.fn(async () => [{ userId: ME }]),
      },
      {
        getLocalGroups: () => [] as string[],
        getGroupUserMembers: vi.fn(async () => [{ userId: ME }, { userId: 'x' }]),
      },
      {
        getLocalGroups: () => [] as string[],
        getGroupUserMembers: vi.fn(async () => {
          throw new Error('offline');
        }),
      },
    ]) {
      const conversations = new Map<string, Conversation>();
      const outcome = await ensureConversationForServerGroup(
        { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' },
        {
          mlsService: {
            ...mls,
            notifyConversationAvailable: vi.fn(),
          } as unknown as IMlsService,
          userId: ME,
          conversations,
          saveConversation: vi.fn(async () => {}),
          owedExits: new Set<string>(),
          log: vi.fn(),
        }
      );
      expect(outcome).toBe('peer-unresolved');
      expect(conversations.size).toBe(0);
    }
  });

  it('a NEW DEVICE draws a pending "Mes notes" row for an unheld self group whose roster is this account alone (HEAL-REVOKE-5: the row the join waits for)', async () => {
    const conversations = new Map<string, Conversation>();
    const outcome = await ensureConversationForServerGroup(
      { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' },
      {
        mlsService: {
          getLocalGroups: () => [] as string[],
          getGroupUserMembers: vi.fn(async () => [{ userId: ME }]),
          notifyConversationAvailable: vi.fn(),
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation: vi.fn(async () => {}),
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );
    // 'created' is what lets `recovery.ts` go on to its join and ask the account's other device.
    expect(outcome).toBe('created');
    expect(conversations.get(SELF_GROUP)).toMatchObject({
      conversationType: 'self',
      lifecycle: 'pending',
    });
  });

  const unheldDeps = (
    getGroupUserMembers: () => Promise<{ userId: string }[]>,
    conversations: Map<string, Conversation>
  ) => ({
    mlsService: {
      getLocalGroups: () => [] as string[],
      getGroupUserMembers: vi.fn(getGroupUserMembers),
      notifyConversationAvailable: vi.fn(),
    } as unknown as IMlsService,
    userId: ME,
    conversations,
    saveConversation: vi.fn(async () => {}),
    owedExits: new Set<string>(),
    log: vi.fn(),
  });
  const labelled = { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' } as const;

  it('an EMPTY roster draws no row', async () => {
    const conversations = new Map<string, Conversation>();
    expect(
      await ensureConversationForServerGroup(
        labelled,
        unheldDeps(async () => [], conversations)
      )
    ).toBe('peer-unresolved');
    expect(conversations.size).toBe(0);
  });

  it('the roster is compared on the canonical user id (case), as the Welcome path does', async () => {
    const conversations = new Map<string, Conversation>();
    const outcome = await ensureConversationForServerGroup(
      labelled,
      unheldDeps(async () => [{ userId: ME.toUpperCase() }], conversations)
    );
    expect(outcome).toBe('created');
  });

  it("the roster's definite 403 is its own outcome, typed at the throw", async () => {
    const conversations = new Map<string, Conversation>();
    const outcome = await ensureConversationForServerGroup(
      labelled,
      unheldDeps(async () => {
        throw new ApiRefusalError(403, 'NOT_A_MEMBER', 'refused');
      }, conversations)
    );
    expect(outcome).toBe('not-a-member');
    expect(conversations.size).toBe(0);
  });

  it('a pending self row whose installed tree holds someone else is re-typed as a group', async () => {
    const conversations = new Map<string, Conversation>([
      [SELF_GROUP, selfRow({ lifecycle: 'pending' })],
    ]);
    await ensureConversationForServerGroup(labelled, {
      mlsService: {
        getLocalGroups: () => [SELF_GROUP],
        getGroupMemberIdentities: async () => ['attacker:phone'],
      } as unknown as IMlsService,
      userId: ME,
      conversations,
      saveConversation: vi.fn(async () => {}),
      owedExits: new Set<string>(),
      log: vi.fn(),
    });
    expect(conversations.get(SELF_GROUP)?.conversationType).toBe('group');
  });

  it("does not re-type a row held as a group from the server label when its tree is not the account's alone", async () => {
    const asGroup = buildConversationRow({
      id: SELF_GROUP,
      lifecycle: 'active',
      identity: { conversationType: 'group', contactName: ME, displayName: ME },
    });
    const conversations = new Map<string, Conversation>([[SELF_GROUP, asGroup]]);
    const saveConversation = vi.fn(async () => {});
    await ensureConversationForServerGroup(
      { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' },
      {
        mlsService: {
          getLocalGroups: () => [SELF_GROUP],
          getGroupMemberIdentities: async () => [`${ME}:dev-1`, 'someone-else:phone'],
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation,
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );
    expect(conversations.get(SELF_GROUP)?.conversationType).toBe('group');
    expect(saveConversation).not.toHaveBeenCalled();
  });

  it('a row this device holds under another type is re-typed as "Mes notes", its messages kept', async () => {
    // Built from a Welcome while the group read failed: an ordinary group row.
    const asGroup = buildConversationRow({
      id: SELF_GROUP,
      lifecycle: 'active',
      identity: { conversationType: 'group', contactName: ME, displayName: ME },
    });
    asGroup.messages = [{ id: 'm1' } as Conversation['messages'][number]];
    const conversations = new Map<string, Conversation>([[SELF_GROUP, asGroup]]);
    const saveConversation = vi.fn(async () => {});

    const outcome = await ensureConversationForServerGroup(
      { groupId: SELF_GROUP, name: null, isGroup: false, kind: 'self' },
      {
        mlsService: {
          getLocalGroups: () => [SELF_GROUP],
          getGroupMemberIdentities: async () => [`${ME}:dev-1`],
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation,
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );

    expect(outcome).toBe('existed');
    expect(conversations.get(SELF_GROUP)?.conversationType).toBe('self');
    expect(conversations.get(SELF_GROUP)?.messages).toHaveLength(1);
    expect(saveConversation).toHaveBeenCalledWith(SELF_GROUP);
  });

  it('the same row WITHOUT the kind (a server before 056) is a 1:1 with no peer, and skipped', async () => {
    const conversations = new Map<string, Conversation>();
    const outcome = await ensureConversationForServerGroup(
      { groupId: SELF_GROUP, name: null, isGroup: false },
      {
        mlsService: {
          getGroupUserMembers: vi.fn(async () => [{ userId: ME }]),
          getLocalGroups: () => [],
        } as unknown as IMlsService,
        userId: ME,
        conversations,
        saveConversation: vi.fn(async () => {}),
        owedExits: new Set<string>(),
        log: vi.fn(),
      }
    );
    expect(outcome).toBe('peer-unresolved');
    expect(conversations.size).toBe(0);
  });
});

describe('opening "Mes notes"', () => {
  beforeEach(() => stubLocalStorage());
  function deps(conversations = new SvelteMap<string, Conversation>()) {
    const local = new Set<string>();
    const mlsService = {
      createRemoteGroup: vi.fn(async () => SELF_GROUP),
      registerMember: vi.fn(async () => {}),
      createGroup: vi.fn(async (id: string) => {
        local.add(id);
      }),
      fetchUserDevices: vi.fn(async () => []),
      getDeviceId: vi.fn(() => 'dev-1'),
      getLocalGroups: vi.fn(() => Array.from(local)),
      // The group's own MLS members: this account's devices alone, unless a test says otherwise.
      getGroupMemberIdentities: vi.fn(async (): Promise<string[]> => [
        `${ME}:dev-1`,
        `${ME}:dev-2`,
      ]),
      deleteGroupOnServer: vi.fn(async () => {}),
    };
    const selectConversation = vi.fn();
    return {
      mlsService,
      conversations,
      selectConversation,
      args: {
        mlsService: mlsService as never,
        storage: null,
        userId: ME,
        deviceKeyB64: 'k',
        historyBaseUrl: 'https://example.invalid',
        conversations,
        selectConversation,
        saveConversation: vi.fn(async () => {}),
        log: vi.fn(),
      },
    };
  }

  it('creates it the first time: a self group, no name, opened, its row typed self', async () => {
    const d = deps();
    expect(await createSelfConversation(d.args)).toEqual({ ok: true, key: SELF_GROUP });

    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledWith(null, false, 'self', {
      replaceUnheld: false,
    });
    expect(d.mlsService.registerMember).toHaveBeenCalledWith(SELF_GROUP, ME);
    expect(d.conversations.get(SELF_GROUP)?.conversationType).toBe('self');
    expect(d.selectConversation).toHaveBeenCalledWith(SELF_GROUP);
  });

  it('refuses the one it holds when its tree holds anyone else, and selects nothing', async () => {
    const d = deps(new SvelteMap([[SELF_GROUP, selfRow()]]));
    d.mlsService.createGroup(SELF_GROUP);
    d.mlsService.getGroupMemberIdentities.mockResolvedValue([`${ME}:dev-1`, 'other:phone']);
    expect(await createSelfConversation(d.args)).toEqual({ ok: false, reason: 'creation-failed' });
    expect(d.selectConversation).not.toHaveBeenCalled();
  });

  const PENDING_OLD = 'f00dfeed-0000-4000-8000-0000000000ee';

  it('a pending row not installed here: the server says another device holds it - arriving', async () => {
    const d = deps(
      new SvelteMap([[PENDING_OLD, selfRow({ id: PENDING_OLD, lifecycle: 'pending' })]])
    );
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError(PENDING_OLD, 1)
    );
    expect(await createSelfConversation(d.args)).toEqual({
      ok: false,
      reason: 'self-conversation-arriving',
    });
    expect(d.selectConversation).not.toHaveBeenCalled();
    expect(d.mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
    // Recorded durably, so a silent caller does not ask the server again.
    expect(readSelfArriving(ME)).toBe(PENDING_OLD);
  });

  it('a pending row not installed here and a 409 with otherHolders 0 still reaches replaceUnheld, its stale row dropped', async () => {
    // The only device that held the notes group was revoked: no Welcome can ever come. The pending row
    // discovery drew must not hide the server's answer.
    const d = deps(
      new SvelteMap([[PENDING_OLD, selfRow({ id: PENDING_OLD, lifecycle: 'pending' })]])
    );
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError(PENDING_OLD, 0)
    );
    const deleteConversation = vi.fn(async () => {});
    d.args.storage = { deleteConversation } as never;
    expect(await createSelfConversation(d.args)).toEqual({ ok: true, key: SELF_GROUP });
    expect(d.mlsService.createRemoteGroup).toHaveBeenNthCalledWith(2, null, false, 'self', {
      replaceUnheld: true,
    });
    expect(d.conversations.has(PENDING_OLD)).toBe(false);
    // The stored row goes too, or it comes back at the next restore.
    expect(deleteConversation).toHaveBeenCalledWith(PENDING_OLD);
    expect(d.conversations.get(SELF_GROUP)?.conversationType).toBe('self');
  });

  it('opens the one it holds and creates nothing', async () => {
    const d = deps(new SvelteMap([[SELF_GROUP, selfRow()]]));
    d.mlsService.createGroup(SELF_GROUP);
    expect(await createSelfConversation(d.args)).toEqual({ ok: true, key: SELF_GROUP });
    expect(d.mlsService.createRemoteGroup).not.toHaveBeenCalled();
    expect(d.selectConversation).toHaveBeenCalledWith(SELF_GROUP);
  });

  it('another device already holds it: refused as arriving, and nothing is deleted server-side', async () => {
    const d = deps();
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError('f00dfeed-0000-4000-8000-000000000001', 1)
    );

    expect(await createSelfConversation(d.args)).toEqual({
      ok: false,
      reason: 'self-conversation-arriving',
    });
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    expect(d.mlsService.createGroup).not.toHaveBeenCalled();
    expect(d.mlsService.deleteGroupOnServer).not.toHaveBeenCalled();
    expect(d.conversations.size).toBe(0);
  });

  it("the live one is THIS device's: its row is put right and opened, nothing created", async () => {
    const d = deps();
    d.mlsService.createGroup(SELF_GROUP);
    d.mlsService.createGroup.mockClear();
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError(SELF_GROUP, 0)
    );

    expect(await createSelfConversation(d.args)).toEqual({ ok: true, key: SELF_GROUP });
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    expect(d.mlsService.createGroup).not.toHaveBeenCalled();
    expect(d.conversations.get(SELF_GROUP)?.conversationType).toBe('self');
    expect(d.selectConversation).toHaveBeenCalledWith(SELF_GROUP);
  });

  it('the live one the server names is held here but its tree holds anyone else: its row is NOT re-tagged', async () => {
    const d = deps();
    d.mlsService.createGroup(SELF_GROUP);
    d.mlsService.getGroupMemberIdentities.mockResolvedValue([`${ME}:dev-1`, 'other:phone']);
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError(SELF_GROUP, 0)
    );
    expect(await createSelfConversation(d.args)).toEqual({ ok: false, reason: 'creation-failed' });
    expect(d.conversations.has(SELF_GROUP)).toBe(false);
    expect(d.selectConversation).not.toHaveBeenCalled();
  });

  it('nobody holds the live one: the server is asked ONCE to replace it, and the new one opens', async () => {
    const d = deps();
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationExistsError('f00dfeed-0000-4000-8000-000000000001', 0)
    );

    expect(await createSelfConversation(d.args)).toEqual({ ok: true, key: SELF_GROUP });
    expect(d.mlsService.createRemoteGroup).toHaveBeenNthCalledWith(1, null, false, 'self', {
      replaceUnheld: false,
    });
    expect(d.mlsService.createRemoteGroup).toHaveBeenNthCalledWith(2, null, false, 'self', {
      replaceUnheld: true,
    });
    expect(d.conversations.get(SELF_GROUP)?.conversationType).toBe('self');
  });

  it('a server that does not know the kind: its ordinary group is deleted as such, and the creation refused', async () => {
    const d = deps();
    const ORDINARY = 'f00dfeed-0000-4000-8000-0000000000aa';
    d.mlsService.createRemoteGroup.mockRejectedValueOnce(
      new SelfConversationUnsupportedError(ORDINARY)
    );

    expect(await createSelfConversation(d.args)).toEqual({
      ok: false,
      reason: 'self-conversation-unsupported',
    });
    // No `?kind=self`: that server does not read it, and the group it wrote is an ordinary one.
    expect(d.mlsService.deleteGroupOnServer).toHaveBeenCalledWith(ORDINARY);
    expect(d.mlsService.registerMember).not.toHaveBeenCalled();
    expect(d.mlsService.createGroup).not.toHaveBeenCalled();
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(1);
    expect(d.conversations.size).toBe(0);
    expect(d.selectConversation).not.toHaveBeenCalled();
  });

  it('a replacement the server still refuses (a device was admitted meanwhile) is arriving, not a loop', async () => {
    const d = deps();
    d.mlsService.createRemoteGroup
      .mockRejectedValueOnce(new SelfConversationExistsError(SELF_GROUP, 0))
      .mockRejectedValueOnce(new SelfConversationExistsError(SELF_GROUP, 1));

    expect(await createSelfConversation(d.args)).toEqual({
      ok: false,
      reason: 'self-conversation-arriving',
    });
    expect(d.mlsService.createRemoteGroup).toHaveBeenCalledTimes(2);
  });
});

describe('which other devices "Mes notes" is given', () => {
  it('only those whose build stated the capability', () => {
    expect(
      devicesKnowingSelf([
        { deviceId: 'new', selfConversationVersion: 1 },
        { deviceId: 'old', selfConversationVersion: 0 },
      ]).map((d) => d.deviceId)
    ).toEqual(['new']);
  });

  it('a re-typed row keeps what it carried', () => {
    const row = retaggedAsSelf(
      buildConversationRow({
        id: SELF_GROUP,
        lifecycle: 'active',
        identity: { conversationType: 'group', contactName: '', displayName: 'x' },
        lastMessageAt: 7,
      })
    );
    expect(row.conversationType).toBe('self');
    expect(row.lastMessageAt).toBe(7);
  });
});

describe('the loss notice of "Mes notes"', () => {
  const dev = (deviceId: string, selfConversationVersion = 1) => ({
    deviceId,
    selfConversationVersion,
  });
  const cover = (devices: ReturnType<typeof dev>[], seated: string[]) =>
    readSelfConversationDeviceCover({
      listDevices: async () => devices,
      listSeatedDevices: async () => seated.map((deviceId) => ({ deviceId })),
    });

  it('speaks while one device holds the notes, not once two do', async () => {
    expect(await cover([dev('a')], ['a'])).toBe('single');
    expect(await cover([dev('a'), dev('b')], ['a', 'b'])).toBe('several');
  });

  it('a second device whose build does not know "Mes notes" is no copy', async () => {
    expect(await cover([dev('a'), dev('old', 0)], ['a'])).toBe('single');
    // Even were it seated somehow, an older build reads the group as something it may delete.
    expect(await cover([dev('a'), dev('old', 0)], ['a', 'old'])).toBe('single');
  });

  it('a capable device not yet seated in the group is no copy either', async () => {
    expect(await cover([dev('a'), dev('b')], ['a'])).toBe('single');
  });

  it('a seat of a device no longer active is no copy', async () => {
    expect(await cover([dev('a')], ['a', 'revoked'])).toBe('single');
  });

  it('says nothing when either read fails - a failure is not an answer', async () => {
    expect(
      await readSelfConversationDeviceCover({
        listDevices: async () => {
          throw new Error('offline');
        },
        listSeatedDevices: async () => [],
      })
    ).toBe('unknown');
    expect(
      await readSelfConversationDeviceCover({
        listDevices: async () => [dev('a')],
        listSeatedDevices: async () => {
          throw new Error('offline');
        },
      })
    ).toBe('unknown');
  });
});

describe('resolveStoredConversationPresentation (the home widget baseline)', () => {
  it('draws a stored notes row as the account itself, never as a group with its own id', async () => {
    const { resolveStoredConversationPresentation } = await import('./conversations');
    const meta = {
      id: 'group-uuid-1',
      name: 'Canari Stuff',
      lifecycle: 'active',
      updatedAt: 1,
      kind: 'self',
    } as unknown as Parameters<typeof resolveStoredConversationPresentation>[0];
    const pres = resolveStoredConversationPresentation(meta, 'user-1');
    expect(pres.conversationType).toBe('self');
    expect(pres.contactId).toBe('user-1');
  });

  it('keeps an ordinary named group a group', async () => {
    const { resolveStoredConversationPresentation } = await import('./conversations');
    const meta = {
      id: 'group-uuid-2',
      name: 'Team',
      lifecycle: 'active',
      updatedAt: 1,
    } as unknown as Parameters<typeof resolveStoredConversationPresentation>[0];
    const pres = resolveStoredConversationPresentation(meta, 'user-1');
    expect(pres.conversationType).toBe('group');
    expect(pres.displayName).toBe('Team');
  });
});
