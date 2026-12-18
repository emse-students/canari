import { describe, expect, it, vi } from 'vitest';

const publishConversationRead = vi.fn();
vi.mock('$lib/mls-client/tabMessageSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabMessageSync')>()),
  publishConversationRead: (...args: unknown[]) => publishConversationRead(...args),
}));

import { handleSystemEvent } from './systemMessageHandler';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * `discussions_cleared` on the LIVE path: the account's other device cleared its Discussions badges
 * and told this one over the self thread. Only the count-only seed moves; no read mark, no receipt.
 */
function makeCtx(over: Record<string, unknown> = {}) {
  const conversations = new Map<string, any>();
  conversations.set('self1', {
    id: 'self1',
    conversationType: 'self',
    unreadCount: 0,
    messages: [],
  });
  conversations.set('g1', {
    id: 'g1',
    unreadCount: 2,
    readWatermarks: {},
    messages: [
      { id: 'm1', senderId: 'peer', timestamp: new Date(1000), serverTimestamp: 1000 },
      { id: 'm2', senderId: 'peer', timestamp: new Date(2000), serverTimestamp: 2000 },
    ],
  });
  return {
    mlsService: { getDeviceId: () => 'device-me' },
    storage: null,
    userId: 'me',
    deviceKey: () => 'device-key',
    conversations,
    messageReactions: new ReactionsByConversation(),
    addMessageToChat: vi.fn(),
    batchAddMessages: vi.fn(),
    deleteConversation: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    log: vi.fn(),
    convo: {},
    convoKey: 'self1',
    senderNorm: 'me',
    deliveryMeta: { queuedCreatedAt: 5000 },
    persistMlsStateNow: vi.fn(),
    ...over,
  };
}

const frame = { marks: [{ c: 'g1', upTo: 2000 }] };

describe('handleSystemEvent - discussions_cleared', () => {
  it("clears the badge of a conversation the account's other device cleared, and saves it", async () => {
    publishConversationRead.mockClear();
    const ctx = makeCtx();

    await handleSystemEvent('discussions_cleared', frame, ctx as any);

    const g1 = ctx.conversations.get('g1');
    expect(g1.unreadCount).toBe(0);
    expect(g1.localReadSeed).toBe(2000);
    expect(ctx.saveConversation).toHaveBeenCalledWith('g1');
    // The follower tabs drop it too, with the seed and no read mark.
    expect(publishConversationRead).toHaveBeenCalledWith('g1', expect.anything(), undefined, 2000);
  });

  it('moves no read mark: nobody can learn of it (principle 1)', async () => {
    const ctx = makeCtx();
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    const g1 = ctx.conversations.get('g1');
    expect(g1.readWatermarks).toEqual({});
    expect(g1.serverReadWatermarks).toBeUndefined();
  });

  it('keeps a message newer than what was cleared counted', async () => {
    const ctx = makeCtx();
    await handleSystemEvent(
      'discussions_cleared',
      { marks: [{ c: 'g1', upTo: 1000 }] },
      ctx as any
    );
    expect(ctx.conversations.get('g1').unreadCount).toBe(1);
  });

  it('resolves the group id to the map key of a direct conversation keyed by its contact', async () => {
    publishConversationRead.mockClear();
    const ctx = makeCtx();
    // The receiver keys this DM by the contact (or a legacy key), not by the group id the frame names.
    ctx.conversations.set('alice', { ...ctx.conversations.get('g1'), id: 'dm-group' });
    ctx.conversations.delete('g1');

    await handleSystemEvent(
      'discussions_cleared',
      { marks: [{ c: 'dm-group', upTo: 2000 }] },
      ctx as any
    );

    expect(ctx.conversations.get('alice').unreadCount).toBe(0);
    expect(ctx.saveConversation).toHaveBeenCalledWith('alice');
    // The tab channel speaks in map keys, so the follower tabs find the row too.
    expect(publishConversationRead).toHaveBeenCalledWith(
      'alice',
      expect.anything(),
      undefined,
      2000
    );
  });

  it('refuses a frame from another member, even on the self thread id', async () => {
    const ctx = makeCtx({ senderNorm: 'peer' });
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    expect(ctx.conversations.get('g1').unreadCount).toBe(2);
  });

  it('refuses a frame that arrives on any thread but the self thread', async () => {
    const ctx = makeCtx({ convoKey: 'g1' });
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    expect(ctx.conversations.get('g1').unreadCount).toBe(2);
  });

  it('refuses a frame with no server time to bound it', async () => {
    const ctx = makeCtx({ deliveryMeta: undefined });
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    expect(ctx.conversations.get('g1').unreadCount).toBe(2);
  });

  it('skips a conversation this device does not hold and still applies the others', async () => {
    const ctx = makeCtx();
    await handleSystemEvent(
      'discussions_cleared',
      { marks: [{ c: 'ghost', upTo: 2000 }, ...frame.marks] },
      ctx as any
    );
    expect(ctx.conversations.has('ghost')).toBe(false);
    expect(ctx.conversations.get('g1').unreadCount).toBe(0);
  });

  it('a repeated frame changes and saves nothing', async () => {
    const ctx = makeCtx();
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    ctx.saveConversation.mockClear();
    await handleSystemEvent('discussions_cleared', frame, ctx as any);
    expect(ctx.saveConversation).not.toHaveBeenCalled();
  });
});
