import { describe, expect, it, vi } from 'vitest';

/**
 * THE FEED'S LIVE CARD IS TOLD, NOT POLLING (2026-12-17): `live.list.changed` carries nothing, and its
 * one effect is that the card reads the list - never an "unhandled" line.
 */

const signal = vi.hoisted(() => ({ liveListChanged: vi.fn() }));
vi.mock('$lib/live/liveListSignal', () => ({
  LIVE_LIST_CHANGED_FRAME: 'live.list.changed',
  liveListChanged: signal.liveListChanged,
}));
const sibling = vi.hoisted(() => ({ siblingCallChanged: vi.fn() }));
vi.mock('$lib/utils/siblingCallSignal', () => ({
  SIBLING_CALL_CHANGED_FRAME: 'calls.sibling.changed',
  siblingCallChanged: sibling.siblingCallChanged,
}));
vi.mock('$lib/stores/typingStore.svelte', () => ({ setTyping: vi.fn() }));
vi.mock('$lib/stores/pinStore.svelte', () => ({ applyPin: vi.fn() }));
vi.mock('$lib/stores/pollStore.svelte', () => ({ setPollMeta: vi.fn() }));
vi.mock('$lib/stores/reactionStore.svelte', () => ({ applyChannelReactionFrame: vi.fn() }));
vi.mock('$lib/utils/graine/channelSeal', () => ({ openChannelMessageProving: vi.fn() }));
vi.mock('$lib/utils/chat/channelCrypto', () => ({ reportUnreadableChannelMessage: vi.fn() }));
vi.mock('$lib/proto/codec', () => ({ decodeAppMessage: vi.fn() }));
vi.mock('$lib/envelope', () => ({ serializeEnvelope: vi.fn(), mkTextEnvelope: vi.fn() }));
vi.mock('$lib/utils/chat/messageUtils', () => ({
  appMsgToEnvelope: vi.fn(),
  appMsgToChannelSystemEnvelope: vi.fn(),
}));
vi.mock('$lib/mls-client/incomingDelivery', () => ({ parseServerTimestampMs: vi.fn() }));

const { handleChannelEvent } = await import('./channelEventHandler');

describe('channelEventHandler - live.list.changed', () => {
  it('tells the live card, and logs no unhandled type', async () => {
    const log = vi.fn();
    await handleChannelEvent(
      { type: 'live.list.changed', data: {} },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        conversations: new Map(),
        userId: 'me',
        addMessageToChat: vi.fn(),
        log,
        onOutOfSync: vi.fn(),
      } as any
    );
    expect(signal.liveListChanged).toHaveBeenCalledTimes(1);
    expect(signal.liveListChanged).toHaveBeenCalledWith('frame');
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Unhandled'));
  });

  it('calls.sibling.changed tells the sibling-call check, naming the reporting device', async () => {
    const log = vi.fn();
    await handleChannelEvent(
      { type: 'calls.sibling.changed', data: { deviceId: 'device-a' } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      {
        conversations: new Map(),
        userId: 'me',
        addMessageToChat: vi.fn(),
        log,
        onOutOfSync: vi.fn(),
      } as any
    );
    expect(sibling.siblingCallChanged).toHaveBeenCalledWith('frame', 'device-a');
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Unhandled'));
  });
});
