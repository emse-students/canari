import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeEnvelope } from '$lib/envelope';
import type { StoredMessage } from '$lib/db/types';
import type { HeldConversation } from '$lib/utils/chat/heldConversations';
import { LocalMessageIndex, discardLocalMessageIndex } from './localMessageIndex';
import { discussionsProvider } from './providers';
import { ChatListSearch } from './chatListSearch.svelte';
import type { DiscussionsWiring } from './wiring';

/**
 * THE CHAT LIST'S FILTER FIELD runs the universal search's own Discussions provider: names first,
 * then message contents, on the device. These tests drive the REAL provider and index through the
 * field's state, so the ranking asserted is the one users get.
 */
afterEach(() => discardLocalMessageIndex('test teardown'));

function held(id: string, displayName: string, type: 'direct' | 'group' = 'direct') {
  return {
    meta: { id, name: displayName, lifecycle: 'active', updatedAt: 0 },
    contactId: type === 'direct' ? `peer-${id}` : '',
    displayName,
    displayNameResolved: true,
    conversationType: type,
    isReady: true,
    unreadCount: 0,
    imageMediaId: null,
    order: { id, messages: [], lastMessageAt: 0, hasRealMessage: true },
  } as HeldConversation;
}

const message = (conversationId: string, id: string, s: string, timestamp: number) =>
  ({
    id,
    conversationId,
    senderId: 'u-a',
    content: serializeEnvelope({ kind: 'text', text: s }),
    timestamp,
  }) as StoredMessage;

function field() {
  const conversations = [held('g-1', 'Gala'), held('g-2', 'Bureau', 'group')];
  const store = new Map([['g-2', [message('g-2', 'm-1', 'on prepare le gala', 5)]]]);
  const index = new LocalMessageIndex(
    {
      conversationIds: async () => conversations.map((c) => c.meta.id),
      readMessages: async (id) => store.get(id) ?? [],
      readMessagesByIds: async (id, ids) =>
        (store.get(id) ?? []).filter((msg) => ids.includes(msg.id)),
    },
    () => {}
  );
  const close = vi.fn();
  const wire = vi.fn(async (): Promise<DiscussionsWiring> => ({
    provider: discussionsProvider({
      conversations: async () => conversations,
      index: () => index,
      selfLabels: () => ['notes'],
      open: () => {},
    }),
    close,
  }));
  return { search: new ChatListSearch(wire), wire, close, index };
}

/** Lets the pending search settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the chat list filter', () => {
  it('lists conversation NAMES before message contents while typing', async () => {
    const { search, index } = field();
    await index.refresh();
    search.setQuery('gala');
    await settle();
    expect(search.active).toBe(true);
    expect(search.hits.map((h) => h.key)).toEqual(['conversation/g-1', 'message/g-2/m-1']);
  });

  it('filters again at every keystroke and keeps only the latest answer', async () => {
    const { search, index } = field();
    await index.refresh();
    search.setQuery('gala');
    search.setQuery('bure');
    await settle();
    expect(search.hits.map((h) => h.title)).toEqual(['Bureau']);
  });

  it('clearing empties the results and drops the decrypted index', async () => {
    const { search, close, index } = field();
    await index.refresh();
    search.setQuery('gala');
    await settle();
    search.setQuery('');
    await settle();
    expect(search.active).toBe(false);
    expect(search.hits).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('says it failed rather than showing an empty answer', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const search = new ChatListSearch(async () => ({
      provider: {
        section: 'discussions',
        source: 'device',
        search: async () => {
          throw new Error('boom');
        },
      },
      close: () => {},
    }));
    search.setQuery('gala');
    await settle();
    expect(search.failed).toBe(true);
    expect(search.hits).toEqual([]);
    error.mockRestore();
  });
});
