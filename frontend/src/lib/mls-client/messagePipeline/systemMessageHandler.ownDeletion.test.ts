vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn(async () => (id: string) => id),
}));
// The MLS state drop is not what is under test: the handler's own removal of the row is.
vi.mock('$lib/utils/chat/dropGroupState', () => ({ dropGroupState: vi.fn(async () => undefined) }));

import { dropGroupState } from '$lib/utils/chat/dropGroupState';
import { handleSystemEvent } from './systemMessageHandler';
import { registerGroupFollower } from '$lib/utils/chat/groupFollowers';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * THIS ACCOUNT DELETING A GROUP FROM ANOTHER DEVICE REACHES `purgeConversation`, and that purge is
 * a remover of the conversation: it must tell the outbox which group went, or a message queued
 * here for it asks for a re-add of a row that no longer exists. The sender of another member's
 * deletion only retires the row (kept, readable), so it announces nothing.
 */
describe('groupDeleted - this account on another device', () => {
  function makeCtx(senderNorm: string) {
    const convo = { id: 'g1', lifecycle: 'active', messages: [], name: 'Groupe' };
    const conversations = new Map<string, any>([['g1', convo]]);
    return {
      mlsService: {},
      storage: null,
      userId: 'alice',
      deviceKey: () => 'device-key',
      conversations,
      messageReactions: new ReactionsByConversation(),
      addMessageToChat: vi.fn().mockResolvedValue(undefined),
      batchAddMessages: vi.fn(),
      deleteConversation: vi.fn().mockResolvedValue(undefined),
      saveConversation: vi.fn().mockResolvedValue(undefined),
      getSelectedContact: () => 'g1',
      setSelectedContact: vi.fn(),
      onReadStateAdvanced: vi.fn(),
      log: vi.fn(),
      convo,
      convoKey: 'g1',
      deliveryMeta: { queuedCreatedAt: 1_700_000_000_000 },
      senderNorm,
      messageId: 'frame-id-1',
      persistMlsStateNow: vi.fn(),
    };
  }

  it('removes the row and announces the group to the outbox', async () => {
    const removed = vi.fn(async () => undefined);
    const unregister = registerGroupFollower({ rekeyed: async () => 'followed' as const, removed });
    const ctx = makeCtx('alice');
    await expect(handleSystemEvent('groupDeleted', {}, ctx as any)).resolves.toBe(true);
    unregister();

    expect(ctx.conversations.has('g1')).toBe(false);
    expect(ctx.deleteConversation).toHaveBeenCalledWith('g1');
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('g1');
  });

  it('another member deleting it retires the row and announces nothing', async () => {
    const removed = vi.fn(async () => undefined);
    const unregister = registerGroupFollower({ rekeyed: async () => 'followed' as const, removed });
    const ctx = makeCtx('bob');
    await handleSystemEvent('groupDeleted', {}, ctx as any);
    unregister();

    expect(ctx.conversations.has('g1')).toBe(true);
    expect(removed).not.toHaveBeenCalled();
    // A deletion by a member is an explicit end: the held conversation kind is released with it.
    expect(dropGroupState).toHaveBeenCalledWith(
      expect.anything(),
      'g1',
      expect.objectContaining({ release: true })
    );
  });
});
