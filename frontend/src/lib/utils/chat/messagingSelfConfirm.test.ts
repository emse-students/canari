import { describe, expect, it, vi } from 'vitest';
import { sendChatMessage } from './messaging';
import type { Conversation } from '$lib/types';

vi.mock('./outbox', () => ({
  enqueueOutboxMessage: vi.fn().mockResolvedValue(undefined),
  cancelOutboxMessage: vi.fn().mockResolvedValue(false),
}));

const conversation = {
  id: 'g-1',
  name: '',
  lifecycle: 'active',
  conversationType: 'self',
  messages: [],
} as unknown as Conversation;

function deps(confirmSelf?: () => Promise<boolean>) {
  const echo = vi.fn(async (_s: string, _c: string, _n: string, o: Record<string, any>) => {
    o.onPairWritten?.();
  });
  return {
    echo,
    deps: {
      userId: 'me',
      conversation,
      log: () => {},
      addMessageToChat: echo,
      ...(confirmSelf ? { confirmSelf } : {}),
    } as any,
  };
}

describe('a send into a row typed Mes notes is confirmed from the MLS tree first', () => {
  it('writes nothing when the tree does not confirm the row', async () => {
    const h = deps(async () => false);
    const out = await sendChatMessage('private', 'g-1', null, h.deps);
    expect(out.success).toBe(false);
    expect(h.echo).not.toHaveBeenCalled();
  });

  it('sends when the tree confirms it', async () => {
    const h = deps(async () => true);
    expect((await sendChatMessage('private', 'g-1', null, h.deps)).success).toBe(true);
    expect(h.echo).toHaveBeenCalledOnce();
  });
});
