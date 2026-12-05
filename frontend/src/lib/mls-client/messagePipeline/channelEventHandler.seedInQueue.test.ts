import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMlsService } from '$lib/mls-client/IMlsService';

/**
 * A LIVE SALON MESSAGE WHOSE SEED IS STILL IN ITS KEY GROUP'S QUEUE IS NOT UNREADABLE (owner's web
 * log 1.8.3, 2026-11-28). The message arrived on the socket while the key group was applying the
 * frame that carried its seed, was opened at once, declared `no seed ... (repairable)` and drawn only
 * by the refetch the seed's landing announced. The verdict now follows the drain: these tests hold
 * the drain by hand (the event `whenGroupDrained` stands for) and read what the handler decided
 * before and after it.
 */

const leadership = vi.hoisted(() => ({ value: 'leader' as 'leader' | 'follower' }));
vi.mock('$lib/mls-client/tabLeader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/mls-client/tabLeader')>();
  return {
    ...actual,
    getTabLeadership: () => leadership.value,
    onLeaderTabChanged: () => () => {},
  };
});
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/stores/typingStore.svelte', () => ({ setTyping: vi.fn() }));
vi.mock('$lib/stores/pinStore.svelte', () => ({ applyPin: vi.fn() }));
vi.mock('$lib/stores/pollStore.svelte', () => ({ setPollMeta: vi.fn() }));
vi.mock('$lib/stores/reactionStore.svelte', () => ({ applyChannelReactionFrame: vi.fn() }));
vi.mock('$lib/utils/graine/repair', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/graine/repair')>();
  return { ...actual, noteMissingSeed: vi.fn() };
});
const opener = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('$lib/utils/graine/channelSeal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/graine/channelSeal')>();
  return { ...actual, openChannelMessageProving: opener.open };
});

const { handleChannelEvent } = await import('./channelEventHandler');
const { registerChannelWorkspace, setGraineRuntime } = await import('$lib/utils/graine/runtime');
const { GraineSessionUnavailableError } = await import('$lib/utils/graine/channelSeal');
const { noteMissingSeed } = await import('$lib/utils/graine/repair');
const { encodeAppMessage, mkText } = await import('$lib/proto/codec');
const { forgetSalonRemovals, noteSalonRowRemoved } = await import('$lib/utils/chat/salonRemovals');

const CHANNEL = '11111111-2222-3333-4444-555555555555';
const KEY_GROUP = 'kg-0001-community';
const ME = 'alpha';

/** The key group's queue, held by hand: `drainedNow` is read from state, `release` is the event. */
function keyGroup(drainedNow: () => boolean) {
  let release!: () => void;
  const whenGroupDrained = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const mlsService = {
    distributionGroupFor: () => KEY_GROUP,
    groupDrainedNow: vi.fn(drainedNow),
    whenGroupDrained,
  } as unknown as IMlsService;
  setGraineRuntime({ storage: {} as never, deviceKey: () => 'k', userId: ME, mlsService });
  registerChannelWorkspace(CHANNEL, 'ws-1', false);
  return { whenGroupDrained, release: () => release() };
}

function ctx() {
  const addMessageToChat = vi.fn().mockResolvedValue(undefined);
  const onSalonArrivalUncounted = vi.fn();
  return {
    addMessageToChat,
    onSalonArrivalUncounted,
    context: {
      conversations: new Map([[`channel_${CHANNEL}`, { messages: [] }]]),
      userId: ME,
      addMessageToChat,
      onSalonArrivalUncounted,
      log: vi.fn(),
      onOutOfSync: vi.fn(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  };
}

const created = {
  type: 'channel.message.created',
  data: {
    messageId: 'row-1',
    channelId: CHANNEL,
    senderId: 'beta',
    ciphertext: 'Y2lwaGVy',
    nonce: 'bm9uY2U=',
    senderSessionId: 'sess-in-queue',
    messageIndex: 0,
    signature: 'c2ln',
    createdAt: '2026-11-28T12:00:49.318Z',
    silent: false,
  },
};

const missing = () => new GraineSessionUnavailableError('sess-in-queue', CHANNEL);
const opened = () => ({ bytes: encodeAppMessage(mkText('bonjour')), authorProven: true });

/** Lets every pending microtask of the handler run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  leadership.value = 'leader';
  opener.open.mockReset();
  vi.mocked(noteMissingSeed).mockClear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});
afterEach(() => {
  setGraineRuntime(null);
  forgetSalonRemovals();
  vi.restoreAllMocks();
});

describe('a live salon message whose seed is in its key group queue', () => {
  it('is neither declared unreadable nor asked for nor badged before the drain, and is drawn after it', async () => {
    const queue = keyGroup(() => false);
    opener.open.mockRejectedValueOnce(missing()).mockResolvedValueOnce(opened());
    const { context, addMessageToChat, onSalonArrivalUncounted } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    expect(queue.whenGroupDrained).toHaveBeenCalledWith(KEY_GROUP);
    expect(addMessageToChat).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(noteMissingSeed).not.toHaveBeenCalled();
    expect(onSalonArrivalUncounted).not.toHaveBeenCalled();

    queue.release();
    await handled;
    expect(opener.open).toHaveBeenCalledTimes(2);
    expect(addMessageToChat).toHaveBeenCalledTimes(1);
    expect(JSON.parse(addMessageToChat.mock.calls[0][1])).toEqual({
      kind: 'text',
      text: 'bonjour',
    });
    expect(warn).not.toHaveBeenCalled();
    expect(noteMissingSeed).not.toHaveBeenCalled();
    expect(onSalonArrivalUncounted).not.toHaveBeenCalled();
  });

  it('waits too when the seed frame began applying during the open itself', async () => {
    let draining = false;
    const queue = keyGroup(() => !draining);
    opener.open
      .mockImplementationOnce(async () => {
        draining = true;
        throw missing();
      })
      .mockResolvedValueOnce(opened());
    const { context, addMessageToChat } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    expect(addMessageToChat).not.toHaveBeenCalled();
    queue.release();
    await handled;
    expect(addMessageToChat).toHaveBeenCalledTimes(1);
  });

  it('still missing after the drain is the seed this device was never sent: said, asked, badged', async () => {
    const queue = keyGroup(() => false);
    opener.open.mockRejectedValue(missing());
    const { context, addMessageToChat, onSalonArrivalUncounted } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    queue.release();
    await handled;
    expect(opener.open).toHaveBeenCalledTimes(2);
    expect(addMessageToChat).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(noteMissingSeed).toHaveBeenCalledTimes(1);
    expect(onSalonArrivalUncounted).toHaveBeenCalledTimes(1);
  });

  it('with its key group drained, a missing seed is decided at once and nothing waits', async () => {
    const queue = keyGroup(() => true);
    opener.open.mockRejectedValue(missing());
    const { context, onSalonArrivalUncounted } = ctx();

    await handleChannelEvent(created, context);
    expect(queue.whenGroupDrained).not.toHaveBeenCalled();
    expect(opener.open).toHaveBeenCalledTimes(1);
    expect(noteMissingSeed).toHaveBeenCalledTimes(1);
    expect(onSalonArrivalUncounted).toHaveBeenCalledTimes(1);
  });

  it('a salon left during the wait is not drawn into', async () => {
    const queue = keyGroup(() => false);
    opener.open.mockRejectedValueOnce(missing()).mockResolvedValueOnce(opened());
    const { context, addMessageToChat } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    context.conversations.delete(`channel_${CHANNEL}`);
    queue.release();
    await handled;
    expect(addMessageToChat).not.toHaveBeenCalled();
  });

  it('a salon left during the wait whose seed never came is neither reported, asked for nor badged', async () => {
    const queue = keyGroup(() => false);
    opener.open.mockRejectedValue(missing());
    const { context, onSalonArrivalUncounted } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    context.conversations.delete(`channel_${CHANNEL}`);
    queue.release();
    await handled;
    expect(warn).not.toHaveBeenCalled();
    expect(noteMissingSeed).not.toHaveBeenCalled();
    expect(onSalonArrivalUncounted).not.toHaveBeenCalled();
  });

  it('a message deleted live during the wait is not put back on screen', async () => {
    const queue = keyGroup(() => false);
    opener.open.mockRejectedValueOnce(missing()).mockResolvedValueOnce(opened());
    const { context, addMessageToChat } = ctx();

    const handled = handleChannelEvent(created, context);
    await settle();
    // The one path every live removal takes records it in the session's ledger.
    noteSalonRowRemoved('row-1');
    queue.release();
    await handled;
    expect(addMessageToChat).not.toHaveBeenCalled();
  });

  it("a removed frame of this account's own message takes its unconfirmed copy with it", async () => {
    keyGroup(() => true);
    opener.open.mockResolvedValueOnce({
      bytes: encodeAppMessage({ ...mkText('mine'), messageId: 'client-uuid-1' }),
      authorProven: true,
    });
    const { context, addMessageToChat } = ctx();
    context.userId = 'beta';
    context.conversations.set(`channel_${CHANNEL}`, {
      messages: [
        {
          id: 'client-uuid-1',
          senderId: 'beta',
          content: 'mine',
          timestamp: new Date(0),
          isOwn: true,
          awaitingServerId: true,
        },
      ],
    });
    // Deleted from the author's other device before this frame was drawn: the removal named the
    // server id, which no row here carries.
    noteSalonRowRemoved('row-1');

    await handleChannelEvent(created, context);

    expect(addMessageToChat).not.toHaveBeenCalled();
    expect(context.conversations.get(`channel_${CHANNEL}`).messages).toEqual([]);
  });
});
