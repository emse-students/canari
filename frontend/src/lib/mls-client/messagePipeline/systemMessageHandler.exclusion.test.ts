// Resolve names offline: identity function so the handler runs without the user store / network.
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn(async () => (id: string) => id),
}));

import { handleSystemEvent } from './systemMessageHandler';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/** Minimal context to exercise the `memberRemoved` (self-exclusion) path. */
function makeCtx(overrides: Record<string, unknown> = {}) {
  const conversations = new Map<string, any>();
  conversations.set('g1', { id: 'g1', lifecycle: 'active', messages: [] });
  return {
    mlsService: {
      forgetGroup: vi.fn(),
      releaseHeldKind: vi.fn().mockResolvedValue(undefined),
      persistCheckpoint: vi.fn().mockResolvedValue(undefined),
    },
    storage: null,
    userId: 'me',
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
    convo: { id: 'g1', lifecycle: 'active', messages: [] },
    convoKey: 'g1',
    // The server's acceptance of the frame: a notice is dated by it, never by this device's clock.
    deliveryMeta: { queuedCreatedAt: 1_700_000_000_000 },
    senderNorm: 'admin',
    ...overrides,
  };
}

describe('handleSystemEvent - memberRemoved (self-exclusion)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('exclusion of SELF -> banner + lifecycle removed, NO silent purge', async () => {
    const ctx = makeCtx({ senderNorm: 'admin', userId: 'me' });
    await handleSystemEvent('memberRemoved', { targetUser: 'me' }, ctx as any);

    // WASM forget (can no longer decrypt future epochs) + persistence, which `dropGroupState`
    // owns: the checkpoint is part of the drop rather than a line each caller remembers.
    expect(ctx.mlsService.forgetGroup).toHaveBeenCalledWith('g1', 0);
    expect(ctx.mlsService.persistCheckpoint).toHaveBeenCalled();
    // An announced removal is an explicit end: the held conversation kind goes with the state.
    expect(ctx.mlsService.releaseHeldKind).toHaveBeenCalledWith('g1');
    // System banner displayed, conversation marked `removed` and saved.
    expect(ctx.addMessageToChat).toHaveBeenCalledWith(
      'system',
      expect.any(String),
      'g1',
      expect.objectContaining({ isSystem: true })
    );
    expect((ctx.conversations.get('g1') as any).lifecycle).toBe('removed');
    expect(ctx.saveConversation).toHaveBeenCalledWith('g1');
    // Above all: NO silent deletion (the conv stays readable until manual deletion).
    expect(ctx.deleteConversation).not.toHaveBeenCalled();
    expect(ctx.conversations.has('g1')).toBe(true);
    expect(ctx.setSelectedContact).not.toHaveBeenCalled();
  });

  it("exclusion d'un AUTRE membre -> simple message systeme, conversation intacte", async () => {
    const ctx = makeCtx({ senderNorm: 'admin', userId: 'me', messageId: 'frame-id' });
    await handleSystemEvent('memberRemoved', { targetUser: 'other' }, ctx as any);

    expect(ctx.addMessageToChat).toHaveBeenCalled();
    expect((ctx.conversations.get('g1') as any).lifecycle).toBe('active');
    expect(ctx.mlsService.forgetGroup).not.toHaveBeenCalled();
    expect(ctx.mlsService.releaseHeldKind).not.toHaveBeenCalled();
    expect(ctx.deleteConversation).not.toHaveBeenCalled();
  });
});
