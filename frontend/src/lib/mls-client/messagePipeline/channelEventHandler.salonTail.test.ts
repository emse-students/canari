// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A LIVE FRAME MOVES THE FETCHED TAIL OF ITS SALON (the home card, salonTailLedger): at ARRIVAL, before
 * any open settles, so a request already on the wire cannot land a pre-edit text; and a silent frame
 * this device cannot open (it may be an edit) withdraws the standing line.
 */

vi.mock('$lib/stores/typingStore.svelte', () => ({ setTyping: vi.fn() }));
vi.mock('$lib/stores/pinStore.svelte', () => ({ applyPin: vi.fn() }));
vi.mock('$lib/stores/pollStore.svelte', () => ({ setPollMeta: vi.fn() }));
vi.mock('$lib/stores/reactionStore.svelte', () => ({ applyChannelReactionFrame: vi.fn() }));
vi.mock('$lib/utils/graine/channelSeal', () => ({ openChannelMessageProving: vi.fn() }));
vi.mock('$lib/utils/chat/channelCrypto', () => ({
  reportUnreadableChannelMessage: vi.fn(() => false),
}));
vi.mock('$lib/proto/codec', () => ({ decodeAppMessage: () => ({}) }));
vi.mock('$lib/envelope', () => ({ serializeEnvelope: vi.fn(), mkTextEnvelope: vi.fn() }));
vi.mock('$lib/utils/chat/messageUtils', () => ({
  appMsgToEnvelope: vi.fn(),
  appMsgToChannelSystemEnvelope: vi.fn(),
}));
vi.mock('$lib/mls-client/incomingDelivery', () => ({ parseServerTimestampMs: vi.fn() }));
vi.mock('$lib/mls-client/tabMessageSync', () => ({ publishTabMessageUpdate: vi.fn() }));
vi.mock('$lib/utils/chat/messaging', () => ({ forgetDeliveredSalonSend: vi.fn() }));

const { handleChannelEvent } = await import('./channelEventHandler');
const { openChannelMessageProving } = await import('$lib/utils/graine/channelSeal');
const { beginTailFetch, fetchedSalonLine, landTailLine, noteTailStreamState, resetTailLedger } =
  await import('$lib/utils/chat/salonTailLedger.svelte');

const KEY = 'channel_c1';
const frame = (silent: boolean) => ({
  type: 'channel.message.created',
  data: {
    channelId: 'c1',
    messageId: 'srv-1',
    senderId: 'Peer',
    ciphertext: 'x',
    nonce: 'n',
    silent,
  },
});
const ctx = () =>
  ({
    conversations: new Map([[KEY, { id: KEY, messages: [] }]]),
    userId: 'me',
    addMessageToChat: vi.fn(async () => {}),
    log: vi.fn(),
    onOutOfSync: vi.fn(),
    storage: null,
    deviceKey: () => 'device-key',
  }) as never;
const standingLine = () => {
  const t = beginTailFetch(KEY)!;
  expect(landTailLine(t, { messageId: 'm1', content: 'x' })).toBe(true);
};

describe('channelEventHandler - a live frame and the fetched tail of its salon', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTailLedger();
    noteTailStreamState(true);
  });

  it('a silent frame that fails to open withdraws the fetched line', async () => {
    standingLine();
    vi.mocked(openChannelMessageProving).mockRejectedValueOnce(new Error('no seed'));
    await handleChannelEvent(frame(true), ctx());
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('a frame ARRIVING while a request is on the wire refuses its answer, before any open settles', async () => {
    const ticket = beginTailFetch(KEY)!;
    let release: (v: unknown) => void = () => {};
    vi.mocked(openChannelMessageProving).mockReturnValueOnce(
      new Promise((resolve) => (release = resolve)) as never
    );
    const done = handleChannelEvent(frame(true), ctx());
    // The open has NOT settled: the answer that predates the frame is already refused.
    expect(landTailLine(ticket, { messageId: 'm1', content: 'pre-edit' })).toBe(false);
    release({ bytes: new Uint8Array(), authorProven: true });
    await done;
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });
});
