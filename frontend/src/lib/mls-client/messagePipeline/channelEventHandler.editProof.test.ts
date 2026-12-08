// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A LIVE SALON EDIT WITHDRAWS THE PROOF OF THE SALON'S LAST MESSAGE (owner rule, 2026-12-08: a
 * message that changed is never shown from its stored copy). The stored copy holds the text from
 * before the edit, and the row's id still matches the server's, so only this withdrawal keeps the
 * home card from drawing it.
 */

vi.mock('$lib/stores/typingStore.svelte', () => ({ setTyping: vi.fn() }));
vi.mock('$lib/stores/pinStore.svelte', () => ({ applyPin: vi.fn() }));
vi.mock('$lib/stores/pollStore.svelte', () => ({ setPollMeta: vi.fn() }));
vi.mock('$lib/stores/reactionStore.svelte', () => ({ applyChannelReactionFrame: vi.fn() }));
vi.mock('$lib/utils/graine/channelSeal', () => ({
  openChannelMessageProving: vi.fn(async () => ({ bytes: new Uint8Array(), authorProven: true })),
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({
  reportUnreadableChannelMessage: vi.fn(() => false),
}));
const decodeAppMessage = vi.fn((): unknown => ({}));
vi.mock('$lib/proto/codec', () => ({ decodeAppMessage: () => decodeAppMessage() }));
vi.mock('$lib/envelope', () => ({ serializeEnvelope: vi.fn(), mkTextEnvelope: vi.fn() }));
vi.mock('$lib/utils/chat/messageUtils', () => ({
  appMsgToEnvelope: vi.fn(),
  appMsgToChannelSystemEnvelope: vi.fn(),
}));
vi.mock('$lib/mls-client/incomingDelivery', () => ({ parseServerTimestampMs: vi.fn() }));
vi.mock('$lib/mls-client/tabMessageSync', () => ({ publishTabMessageUpdate: vi.fn() }));
vi.mock('$lib/utils/chat/messaging', () => ({ forgetDeliveredSalonSend: vi.fn() }));

const { handleChannelEvent } = await import('./channelEventHandler');
const { applySalonLastMessageIds, resetSalonUnread } = await import('$lib/utils/chat/salonUnread');

const frame = {
  type: 'channel.message.created',
  data: { channelId: 'c1', messageId: 'srv-edit', senderId: 'Peer', ciphertext: 'x', nonce: 'n' },
};

function setup() {
  const conversations = new Map<string, Record<string, unknown>>([
    ['channel_c1', { id: 'channel_c1', messages: [], serverLastMessageId: 'm-last' }],
  ]);
  const ctx = {
    conversations,
    userId: 'me',
    addMessageToChat: vi.fn(async () => {}),
    log: vi.fn(),
    onOutOfSync: vi.fn(),
    storage: null,
    deviceKey: () => 'device-key',
  } as never;
  return { conversations, ctx };
}

describe('channelEventHandler - a live salon edit withdraws the last-message proof', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSalonUnread();
  });

  it('clears the id when the edit names the last message, keeps it for any other message', async () => {
    const { conversations, ctx } = setup();

    decodeAppMessage.mockReturnValueOnce({ edit: { messageId: 'm-other', newContent: 'x' } });
    await handleChannelEvent(frame, ctx);
    expect(conversations.get('channel_c1')?.serverLastMessageId).toBe('m-last');

    decodeAppMessage.mockReturnValueOnce({ edit: { messageId: 'm-last', newContent: 'x' } });
    await handleChannelEvent(frame, ctx);
    expect(conversations.get('channel_c1')?.serverLastMessageId).toBeUndefined();
  });

  it('is not undone by an answer counted before the edit (answer in flight, then edit)', async () => {
    const { conversations, ctx } = setup();
    decodeAppMessage.mockReturnValueOnce({ edit: { messageId: 'm-last', newContent: 'x' } });
    await handleChannelEvent(frame, ctx);

    // The stale answer still names the row as the last one.
    applySalonLastMessageIds(conversations as never, { c1: 'm-last' });

    expect(conversations.get('channel_c1')?.serverLastMessageId).toBeUndefined();
  });
});
