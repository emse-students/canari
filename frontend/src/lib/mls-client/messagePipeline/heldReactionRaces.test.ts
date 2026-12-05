// @vitest-environment happy-dom
/**
 * A REACTION HELD BY A CATCH-UP SURVIVES THE WRITERS THAT RACE ITS STORED WRITE (the 1.8.5 report:
 * "mon pouce s'est enleve tout seul").
 *
 * Inside a catch-up window a reaction is applied to `messageReactions` at once and its write onto the
 * stored row waits for the window's close (`catchupWrites.ts`). Two writers then read the row while
 * it is still older than the screen and put what they read back on screen: the boot restore's page
 * (`loadExistingConversations`) and a pending mutation settled against the row at rest
 * (`showSettled`). Both ASSIGNED it, and the thumb that had just arrived vanished. These drive the
 * real ledger, the real reaction handler, the real restore and the real settlement against one store.
 */
import 'fake-indexeddb/auto';
import { SvelteMap } from 'svelte/reactivity';
import { IndexedDbStorage } from '$lib/db/indexeddb';
import type { Conversation } from '$lib/types';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { keepPendingMutation } from '$lib/utils/chat/pendingMutationStore';
import { createCatchupWrites } from './catchupWrites';
import { applyReactionFrame } from './reactionFrame';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { loadExistingConversations } = await import('$lib/utils/chat/conversations');

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const GROUP = 'g-held';
const WINDOW = { bufferUi: true, showOverlay: false } as const;
const thumbOf = (userId: string, at: number) => ({ userId, emoji: '+1', at });

/** One device: a real store holding m1 with X's thumb, and the session pieces that write into it. */
async function device() {
  const storage = new IndexedDbStorage(`held-reaction-${Math.random()}`);
  await storage.init();
  await storage.saveConversation({ id: GROUP, name: 'Equipe', lifecycle: 'active', updatedAt: 1 });
  await storage.saveMessages(
    [
      {
        id: 'm1',
        conversationId: GROUP,
        senderId: 'author',
        content: 'hello',
        timestamp: 1_000,
        serverTimestamp: 1_000,
        reactions: [thumbOf('x', 10)],
      },
    ],
    KEY
  );
  const conversations = new SvelteMap<string, Conversation>();
  const messageReactions = new ReactionsByConversation();
  const log = vi.fn();
  const writes = createCatchupWrites({
    storage,
    deviceKey: () => KEY,
    conversations,
    saveConversation: async () => {},
    log,
  });
  const deps = {
    storage,
    deviceKey: () => KEY,
    conversations,
    messageReactions,
    log,
    catchupWrites: writes,
  };
  /** Y's thumb arrives in an open catch-up window: on screen at once, its write held. */
  const yReactsInACatchUp = async () => {
    writes.onBulkIngestStart(WINDOW);
    await applyReactionFrame(
      deps as never,
      GROUP,
      'y',
      { messageId: 'm1', emoji: '+1', at: 20 },
      undefined,
      2_000,
      'frame-y'
    );
  };
  const drawn = () => (messageReactions.get(GROUP, 'm1') ?? []).map((r) => r.userId).sort();
  return { storage, conversations, messageReactions, writes, deps, yReactsInACatchUp, drawn };
}

function mls() {
  return {
    getLocalGroups: vi.fn(() => []),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => []),
    notifyConversationsRestored: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    persistCheckpoint: vi.fn(async () => {}),
    isDistributionGroup: vi.fn(() => false),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
  };
}

describe('a reaction whose stored write a catch-up holds', () => {
  it('stays drawn when the boot restore reads the page before the write lands', async () => {
    const d = await device();
    // The restore's page read: the row is read, and the catch-up applies Y's thumb while it is in
    // flight - so the page comes back older than the screen.
    const storage = new Proxy(d.storage, {
      get(target, prop, receiver) {
        if (prop === 'getMessagesPage') {
          return async (...args: Parameters<IndexedDbStorage['getMessagesPage']>) => {
            const page = await target.getMessagesPage(...args);
            if (!d.messageReactions.has(GROUP, 'm1')) await d.yReactsInACatchUp();
            return page;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    await loadExistingConversations({
      storage,
      mlsService: mls(),
      conversations: d.conversations,
      messageReactions: d.messageReactions,
      userId: 'me',
      deviceKeyB64: KEY,
      archivedConversationIds: [],
      historyBaseUrl: '',
      onArchivedIdsChange: vi.fn(),
      log: vi.fn(),
    } as never);

    expect(d.drawn()).toEqual(['x', 'y']);
    await d.writes.onBulkIngestEnd(WINDOW);
    const atRest = await d.storage.getMessage(GROUP, 'm1', KEY);
    expect(atRest?.reactions?.map((r) => r.userId).sort()).toEqual(['x', 'y']);
    expect(d.drawn()).toEqual(['x', 'y']);
  });

  it('stays drawn when a pending mutation is settled against the row at rest meanwhile', async () => {
    const d = await device();
    d.conversations.set(GROUP, {
      id: GROUP,
      name: 'Equipe',
      messages: [],
    } as unknown as Conversation);
    await d.yReactsInACatchUp();
    expect(d.drawn()).toEqual(['x', 'y']);

    // Z's thumb, kept as a pending mutation and settled at once against the stored row - which
    // still lacks Y's, its write being held.
    await keepPendingMutation(
      d.deps as never,
      {
        conversationId: GROUP,
        messageId: 'm1',
        sender: 'z',
        kind: 'reaction',
        slot: '+1',
        rank: 30,
      },
      3_000
    );

    expect(d.drawn()).toEqual(['x', 'y', 'z']);
    await d.writes.onBulkIngestEnd(WINDOW);
    const atRest = await d.storage.getMessage(GROUP, 'm1', KEY);
    expect(atRest?.reactions?.map((r) => r.userId).sort()).toEqual(['x', 'y', 'z']);
  });
});
