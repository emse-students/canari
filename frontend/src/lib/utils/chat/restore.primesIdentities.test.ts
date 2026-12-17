// @vitest-environment happy-dom
/**
 * The restore asks ONCE for every person its rows name, the moment the rows exist (owner's console,
 * 2026-11-09: ten `users/batch` and ten `avatar-presence` at a cold start). Without this call each
 * tile asks for its own peer, in its own turn.
 */
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import type { ConversationMeta } from '$lib/db';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const prime = vi.hoisted(() => vi.fn(() => 0));
vi.mock('$lib/utils/users/primeIdentities', () => ({ primeIdentities: prime }));
vi.mock('./history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./history')>()),
  replayConversationHistory: vi.fn(async () => undefined),
}));

import { canonicalDirectName, loadExistingConversations } from './conversations';

const ME = '00000000-0000-4000-8000-00000000000a';
const ALICE = '00000000-0000-4000-8000-0000000000b1';

it('names the direct peers, once, to the one owner, before any history is replayed', async () => {
  const meta = (id: string, extra: Partial<ConversationMeta>): ConversationMeta => ({
    id,
    name: id,
    lifecycle: 'active',
    updatedAt: 1,
    localReadSeed: 0,
    ...extra,
  });
  const rows = [
    meta('g-dm', { name: canonicalDirectName(ME, ALICE) }),
    meta('g-team', { name: 'Equipe', conversationType: 'group' } as Partial<ConversationMeta>),
  ];
  const store = {
    getConversations: vi.fn(async () => rows.map((r) => ({ ...r }))),
    saveConversation: vi.fn(async () => {}),
    getMessagesPage: vi.fn(async () => []),
    deleteMessagesForConversation: vi.fn(async () => {}),
    getMessages: vi.fn(async () => []),
    deleteConversation: vi.fn(async () => {}),
  };
  const mls = {
    getLocalGroups: vi.fn(() => []),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => []),
    fetchHistoryBatch: vi.fn(async () => new Map()),
    notifyConversationsRestored: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    persistCheckpoint: vi.fn(async () => {}),
    isDistributionGroup: vi.fn(() => false),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
  };

  await loadExistingConversations({
    storage: store,
    mlsService: mls,
    conversations: new SvelteMap<string, Conversation>(),
    messageReactions: new ReactionsByConversation(),
    userId: ME,
    deviceKeyB64: 'k',
    archivedConversationIds: [],
    historyBaseUrl: '',
    onArchivedIdsChange: vi.fn(),
    log: vi.fn(),
  } as never);

  expect(prime).toHaveBeenCalledTimes(1);
  expect([...(prime.mock.calls[0] as unknown as [string[], string])[0]]).toEqual([ALICE]);
  // Before the history walk: the first thing the walk touches is the group listing.
  expect(prime.mock.invocationCallOrder[0]).toBeLessThan(
    mls.getUserGroups.mock.invocationCallOrder[0]
  );
});
