/**
 * The list filter matches a group by the name the reader SEES: the sealed name applied on this
 * device (`conv.name` + `nameAt`), never the server's name, which is '' for a group (sealed names).
 * Bench iPhone, 1.10.1-alpha.1: typing "Bench" did not list "Bench-names-D2".
 */
import { describe, expect, it } from 'vitest';
import { mergeHeldConversations } from '$lib/utils/chat/heldConversations';
import { discussionsProvider } from './providers';
import type { Conversation } from '$lib/types';

function group(name: string, nameAt?: number): Conversation {
  return {
    id: 'g1',
    contactName: 'g1',
    name,
    messages: [],
    lifecycle: 'active',
    mlsStateHex: null,
    unreadCount: 0,
    conversationType: 'group',
    ...(nameAt !== undefined ? { nameAt } : {}),
  } as Conversation;
}

async function hits(conv: Conversation, query: string, stored = []): Promise<string[]> {
  const provider = discussionsProvider({
    conversations: async () =>
      mergeHeldConversations({
        stored,
        live: [['g1', conv]],
        uid: 'me',
        liveAuthoritative: true,
      }),
    index: () => null,
    selfLabels: () => [],
    open: () => {},
  });
  return (await provider.search({ query, limit: 10 })).hits.map((h) => h.title);
}

describe('discussions search over a sealed group name', () => {
  it('finds a group by the sealed name applied locally', async () => {
    expect(await hits(group('Bench-names-D2', 1000), 'Bench')).toEqual(['Bench-names-D2']);
  });

  it('finds it by a later word and by its whole name', async () => {
    expect(await hits(group('Bench-names-D2', 1000), 'names')).toEqual(['Bench-names-D2']);
    expect(await hits(group('Bench-names-D2', 1000), 'bench-names-d2')).toEqual(['Bench-names-D2']);
  });
});
