// @vitest-environment happy-dom
/**
 * THE BOOT DM REPAIR CONFIRMS TYPE AND PEER FROM THE GROUP'S OWN MLS TREE (review of #5363).
 *
 * The server's `isGroup === false` flag and a stored `self::peer` name only make a row a candidate:
 * re-typing it `direct` from the name would undo the Welcome's verdict on the next boot. A foreign
 * tree changes nothing, an unreadable one leaves the row for a later pass.
 */
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

import { loadExistingConversations } from './conversations';
import { forgetDirectReconfirmations } from './directTree';

const GROUP = 'g1';
let bootSaved: Array<{ id: string; name: string }> = [];

function mls(tree: () => Promise<string[]>) {
  return {
    getLocalGroups: vi.fn(() => [GROUP]),
    getEpoch: vi.fn(() => 0),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => [{ groupId: GROUP, name: 'u1::alice', isGroup: false }]),
    getConversationKind: async () => ({ state: 'absent' as const }),
    getGroupMemberIdentities: vi.fn(tree),
    getGroupUserMembers: vi.fn(async () => [{ userId: 'u1' }, { userId: 'alice' }]),
    notifyConversationsRestored: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    persistCheckpoint: vi.fn(async () => {}),
    isDistributionGroup: vi.fn(() => false),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
  } as never;
}

async function boot(
  tree: () => Promise<string[]>,
  storedName = 'a group',
  extra: Record<string, unknown> = {}
) {
  forgetDirectReconfirmations();
  const saved: Array<{ id: string; name: string }> = [];
  const conversations = new SvelteMap<string, Conversation>();
  const storage = {
    getConversations: vi.fn(async () => [
      { id: GROUP, name: storedName, lifecycle: 'active', updatedAt: 1, ...extra },
    ]),
    saveConversation: vi.fn(async (m: { id: string; name: string }) => {
      saved.push(m);
    }),
    getMessagesPage: vi.fn(async () => []),
    deleteMessagesForConversation: vi.fn(async () => {}),
    getMessages: vi.fn(async () => []),
    deleteConversation: vi.fn(async () => {}),
  } as never;
  await loadExistingConversations({
    storage,
    mlsService: mls(tree),
    conversations,
    messageReactions: new ReactionsByConversation(),
    userId: 'u1',
    deviceKeyB64: 'k',
    archivedConversationIds: [],
    historyBaseUrl: '',
    onArchivedIdsChange: vi.fn(),
    log: vi.fn(),
  } as never);
  bootSaved = saved;
  return conversations.get(GROUP);
}

describe('the boot DM repair', () => {
  it('re-types a MARKED neutral placeholder (name = id, no dated name) when the tree is this account plus the peer', async () => {
    const row = await boot(async () => ['u1', 'alice'], GROUP, { neutralPlaceholder: true });
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
    expect(row?.neutralPlaceholder).toBeUndefined();
    expect(
      bootSaved.every((m) => (m as { neutralPlaceholder?: boolean }).neutralPlaceholder !== true)
    ).toBe(true);
  });

  it('NEVER promotes an UNMARKED row whose name is its id (an invitee unnamed group, a demoted row) (round 11)', async () => {
    const row = await boot(async () => ['u1', 'alice'], GROUP);
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(bootSaved).toEqual([]);
  });

  it('NEVER promotes a named group the server lists as a 1:1, whatever the tree says (round 10)', async () => {
    const row = await boot(async () => ['u1', 'alice'], 'a group');
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(row?.directPeerId).toBeUndefined();
    expect(bootSaved).toEqual([]);
  });

  it('NEVER promotes a row with a dated name, even when the name is the id (round 10)', async () => {
    const row = await boot(async () => ['u1', 'alice'], GROUP, {
      nameAt: 5,
      neutralPlaceholder: true,
    });
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(bootSaved).toEqual([]);
  });

  it('leaves the row a group when the tree is foreign, whatever the server flag and name say', async () => {
    const row = await boot(async () => ['u1', 'mallory', 'eve']);
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(row?.directPeerId).toBeUndefined();
  });

  it('leaves the row as it is when the tree cannot be read', async () => {
    const row = await boot(async () => {
      throw new Error('no state');
    });
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(row?.directPeerId).toBeUndefined();
  });

  it('re-types an ALREADY-direct row (peer set) whose held tree is foreign', async () => {
    const row = await boot(async () => ['u1', 'mallory', 'eve'], 'u1::alice');
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(row?.directPeerId).toBeUndefined();
  });

  it('re-types a DM row whose incomplete held tree names only ANOTHER user (round 7)', async () => {
    const row = await boot(async () => ['bob:d1', ''], 'u1::mallory');
    expect(row?.conversationType ?? 'group').toBe('group');
    expect(row?.directPeerId).toBeUndefined();
  });

  it('keeps an already-direct row whose tree confirms the peer', async () => {
    const row = await boot(async () => ['u1', 'alice'], 'u1::alice');
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
  });

  it("a revoked peer leaf or this account's own eviction leaves an already-direct row a DM", async () => {
    expect((await boot(async () => ['u1'], 'u1::alice'))?.conversationType).toBe('direct');
    expect((await boot(async () => ['alice'], 'u1::alice'))?.conversationType).toBe('direct');
  });

  it('PERSISTS the canonical self::peer name after a re-peer, and that name restores as a DM', async () => {
    const row = await boot(async () => ['u1', 'bob'], 'u1::alice');
    expect(row?.directPeerId).toBe('bob');
    const persisted = bootSaved.at(-1)!;
    expect(persisted.name).toBe('u1::bob');
    const again = await boot(async () => ['u1', 'bob'], persisted.name);
    expect(again?.conversationType).toBe('direct');
    expect(again?.directPeerId).toBe('bob');
  });
});
