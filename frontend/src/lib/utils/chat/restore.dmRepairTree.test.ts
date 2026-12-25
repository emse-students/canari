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

const GROUP = 'g1';

function mls(tree: () => Promise<string[]>) {
  return {
    getLocalGroups: vi.fn(() => [GROUP]),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => [{ groupId: GROUP, name: 'u1::alice', isGroup: false }]),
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

async function boot(tree: () => Promise<string[]>, storedName = 'a group') {
  const conversations = new SvelteMap<string, Conversation>();
  const storage = {
    getConversations: vi.fn(async () => [
      { id: GROUP, name: storedName, lifecycle: 'active', updatedAt: 1 },
    ]),
    saveConversation: vi.fn(async () => {}),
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
  return conversations.get(GROUP);
}

describe('the boot DM repair', () => {
  it('re-types a row direct when the tree is this account plus the peer', async () => {
    const row = await boot(async () => ['u1', 'alice']);
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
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

  it('keeps an already-direct row whose tree confirms the peer', async () => {
    const row = await boot(async () => ['u1', 'alice'], 'u1::alice');
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('alice');
  });
});
