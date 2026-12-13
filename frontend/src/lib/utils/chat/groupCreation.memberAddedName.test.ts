import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
}));
vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveDisplayNames: async () => (id: string) => id,
}));

import { decodeAppMessage } from '$lib/proto/codec';
import { inviteMembersToGroup } from './groupCreation';
import { memberAddedNameField } from './groupName';

/** The inviter's side of an Add, as `groupCreation.inviteOrder.test.ts` stubs it. */
function inviter() {
  const mlsService = {
    registerMember: vi.fn(async () => {}),
    fetchUserDevices: vi.fn(async (u: string) => [{ deviceId: `${u}-dev` }]),
    getGroupRosterAtGeneration: vi.fn(async () => ({
      members: [{ userId: 'u1' }],
      seatGeneration: 3,
    })),
    getGroupUserMembers: vi.fn(async () => [{ userId: 'u1' }]),
    acquireAddLock: vi.fn(async () => true),
    acquireAddLockAnswer: vi.fn(async () => 'taken'),
    releaseAddLock: vi.fn(async () => {}),
    getGroupMemberIdentities: vi.fn(async () => [] as string[]),
    runUnderMlsLock: vi.fn((fn: () => Promise<unknown>) => fn()),
    addMembersBulk: vi.fn(async () => ({
      addedDeviceIds: ['bob-dev'],
      skipped: [],
      welcome: new Uint8Array([1]),
    })),
    sendWelcome: vi.fn(async () => {}),
    sendMessage: vi.fn(async (_g: string, _b: Uint8Array) => {}),
    getDeviceId: vi.fn(() => 'dev-1'),
    getEpoch: vi.fn(() => 1),
  };
  const deps = {
    mlsService: mlsService as never,
    storage: null,
    userId: 'u1',
    deviceKeyB64: 'k',
    historyBaseUrl: 'https://example.invalid',
    conversations: new SvelteMap(),
    selectConversation: vi.fn(),
    saveConversation: vi.fn(async () => {}),
    addMessageToChat: vi.fn(async () => {}),
    log: vi.fn(),
  };
  return { mlsService, deps };
}

/** The `memberAdded` payload the inviter sent, parsed. */
function memberAddedData(mlsService: ReturnType<typeof inviter>['mlsService']) {
  const frames = vi
    .mocked(mlsService.sendMessage)
    .mock.calls.map(([, bytes]) => decodeAppMessage(bytes as unknown as Uint8Array)?.system)
    .filter((s) => s?.event === 'memberAdded');
  expect(frames).toHaveLength(1);
  return JSON.parse(frames[0]?.data ?? '{}') as Record<string, unknown>;
}

/**
 * THE LINK A CLOSED PHONE NEEDED (Mi 9T reading of 2026-12-13): a group created with its name, then
 * its members added. The newcomer joins at the epoch after the Add, so it reads neither the creation's
 * statement nor, while offline, the join push; the `memberAdded` frame is the one it decrypts, and it
 * must carry the name.
 */
describe('the memberAdded frame names the group for its newcomers', () => {
  beforeEach(() => vi.spyOn(console, 'debug').mockImplementation(() => {}));

  it('carries the dated name of a named group', async () => {
    const d = inviter();
    const row = { id: 'g1', name: 'Les ROOTz', nameAt: 1_700_000_000_000, nameFromStatement: true };
    await inviteMembersToGroup(['bob'], row as never, d.deps as never);
    expect(memberAddedData(d.mlsService)).toMatchObject({
      newUsers: ['bob'],
      groupName: { name: 'Les ROOTz', at: 1_700_000_000_000, statement: true },
    });
  });

  it('carries none for an unnamed group, whose members are named by the device', async () => {
    const d = inviter();
    await inviteMembersToGroup(['bob'], { id: 'g1', name: 'g1' } as never, d.deps as never);
    expect(memberAddedData(d.mlsService)).not.toHaveProperty('groupName');
  });

  it('never states a name no frame dated, or a DM', () => {
    expect(memberAddedNameField({ name: 'Old', conversationType: 'group' })).toEqual({});
    expect(
      memberAddedNameField({ name: 'Bob', nameAt: 1_700_000_000_000, conversationType: 'dm' })
    ).toEqual({});
  });
});
