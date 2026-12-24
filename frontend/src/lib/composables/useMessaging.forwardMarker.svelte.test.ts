/** A text forward is sent WITH the forwarded marker, to a DM and to a salon (the label's source). */
import { describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

const sendChatMessage = vi.fn(async () => ({ success: true }));
vi.mock('$lib/utils/chat/messaging', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/chat/messaging')>()),
  sendChatMessage: (...args: unknown[]) =>
    (sendChatMessage as (...a: unknown[]) => unknown)(...args),
}));

await import('./useMessaging.svelte');

import type { Conversation } from '$lib/types';
import { mkTextEnvelope, serializeEnvelope } from '$lib/envelope';

type MessagingContext = import('./useMessaging.svelte').MessagingContext;

const CHANNEL = 'channel_12cf41f3-0000-0000-0000-000000000000';
const DM = 'alice';

function ctxFor() {
  const conversations = new SvelteMap<string, Conversation>(
    [CHANNEL, DM].map((id) => [
      id,
      {
        id,
        name: id,
        messages: [],
        unreadCount: 0,
        lastMessageAt: 0,
        lifecycle: 'active',
      } as never,
    ])
  );
  return {
    conversations,
    userId: 'me',
    log: vi.fn(),
    ensureMls: vi.fn(() => ({})),
  } as unknown as MessagingContext;
}

describe('forwardMessage marks a text forward', () => {
  for (const target of [CHANNEL, DM]) {
    it(`to ${target === CHANNEL ? 'a salon' : 'a DM'}`, async () => {
      sendChatMessage.mockClear();
      const { useMessaging } = await import('./useMessaging.svelte');
      await useMessaging().forwardMessage(
        serializeEnvelope(mkTextEnvelope('hello')),
        target,
        ctxFor()
      );
      expect(sendChatMessage).toHaveBeenCalledTimes(1);
      const call = sendChatMessage.mock.calls[0] as unknown as unknown[];
      expect(call[0]).toBe('hello');
      expect(call[4]).toEqual({ forwarded: true });
    });
  }
});
