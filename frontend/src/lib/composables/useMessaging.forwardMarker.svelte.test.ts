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

const sendEncryptedChannelMessage = vi.fn(async () => ({}));
vi.mock('$lib/utils/chat/channelCrypto', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/chat/channelCrypto')>()),
  sendEncryptedChannelMessage: (...a: unknown[]) =>
    (sendEncryptedChannelMessage as (...x: unknown[]) => unknown)(...a),
}));

const sendFrameFromThisTab = vi.fn(async () => {});
vi.mock('$lib/mls-client/frameFromAnyTab', async (orig) => ({
  ...(await orig<typeof import('$lib/mls-client/frameFromAnyTab')>()),
  sendFrameFromThisTab: (...a: unknown[]) =>
    (sendFrameFromThisTab as (...x: unknown[]) => unknown)(...a),
}));

await import('./useMessaging.svelte');

import type { Conversation } from '$lib/types';
import { mkMediaEnvelope, mkTextEnvelope, parseEnvelope, serializeEnvelope } from '$lib/envelope';
import { decodeAppMessage } from '$lib/proto/codec';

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
    selectedNow: () => null,
    selectedContact: null,
    saveConversation: async () => {},
    setSendError: () => {},
    playSendTone: () => {},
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

const photo = serializeEnvelope(
  mkMediaEnvelope(
    {
      type: 'image',
      mediaId: 'm1',
      key: '00'.repeat(32),
      iv: '00'.repeat(12),
      mimeType: 'image/png',
      size: 3,
    },
    'cap'
  )
);

describe('forwardMessage marks a media forward', () => {
  it('to a DM: the frame AND the stored echo both say forwarded', async () => {
    sendFrameFromThisTab.mockClear();
    const ctx = ctxFor();
    const { useMessaging } = await import('./useMessaging.svelte');
    const result = await useMessaging().forwardMessage(photo, DM, ctx);
    expect(result, JSON.stringify(ctx.log.mock?.calls ?? result)).toMatchObject({ success: true });
    // The frame that leaves.
    const frame = (sendFrameFromThisTab.mock.calls[0] as unknown as unknown[])[2] as Uint8Array;
    expect(decodeAppMessage(frame)?.media?.forwarded).toBe(true);
    // The row the sender sees (`mkMediaEnvelope(..., true)`).
    const rows = ctx.conversations.get(DM)!.messages;
    expect(rows).toHaveLength(1);
    expect(parseEnvelope(rows[0].content)).toMatchObject({ kind: 'media', forwarded: true });
  });

  it('to a salon: the sealed payload says forwarded', async () => {
    sendEncryptedChannelMessage.mockClear();
    const { useMessaging } = await import('./useMessaging.svelte');
    const result = await useMessaging().forwardMessage(photo, CHANNEL, ctxFor());
    expect(result.success).toBe(true);
    const payload = (sendEncryptedChannelMessage.mock.calls[0] as unknown as unknown[])[1];
    expect(decodeAppMessage(payload as Uint8Array)?.media?.forwarded).toBe(true);
  });
});
