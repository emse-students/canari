const recordNativeReadElsewhere = vi.fn();
vi.mock('$lib/utils/nativeNotification', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/nativeNotification')>()),
  recordNativeReadElsewhere: (...args: unknown[]) => recordNativeReadElsewhere(...args),
}));

import { handleSystemEvent } from './systemMessageHandler';
import { createCatchupWrites } from './catchupWrites';
import { pinnedMessageIds } from '$lib/stores/pinStore.svelte';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * Read state on the LIVE path: the `read_watermark` frame and the read state a `history_bundle` carries.
 *
 * Every message here has a real timestamp, and that is load-bearing rather than decorative: a
 * watermark is compared against the message's own instant, so a fixture without one would make
 * every assertion below pass by comparing against `NaN`.
 */

/** Builds a minimal context. */
function makeCtx(overrides: Record<string, unknown> = {}) {
  const conversations = new Map<string, any>();
  conversations.set('g1', {
    id: 'g1',
    unreadCount: 3,
    readWatermarks: {},
    messages: [{ id: 'm1', senderId: 'peer', timestamp: new Date(1000) }],
  });
  return {
    // `getDeviceId` is what an addressed `history_bundle` is matched against - a bundle with no `to`
    // never reaches it, which is exactly what the legacy frames below exercise.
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
    onReadStateAdvanced: vi.fn(),
    log: vi.fn(),
    convo: {},
    convoKey: 'g1',
    senderNorm: 'me',
    persistMlsStateNow: vi.fn(),
    ...overrides,
  };
}

const watermarks = (ctx: ReturnType<typeof makeCtx>) =>
  (ctx.conversations.get('g1') as any).readWatermarks;

describe('handleSystemEvent - read_watermark', () => {
  it('reads by ourselves on another device clear the badge, and are persisted', async () => {
    const ctx = makeCtx({ senderNorm: 'me', userId: 'me' });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(0);
    expect(watermarks(ctx)).toEqual({ me: 1000 });
    expect(ctx.saveConversation).toHaveBeenCalledWith('g1');
  });

  it('a peer mark inside a catch-up window holds its save for the close - once, final row', async () => {
    const saved: unknown[] = [];
    const ctx = makeCtx({ senderNorm: 'peer', userId: 'me' });
    ctx.saveConversation = vi.fn(async (key: string) => {
      saved.push(structuredClone(ctx.conversations.get(key)));
    });
    const writes = createCatchupWrites({
      storage: null,
      deviceKey: () => 'k',
      conversations: ctx.conversations,
      saveConversation: ctx.saveConversation,
      log: vi.fn(),
    });
    const window = { bufferUi: true, showOverlay: false } as const;
    writes.onBulkIngestStart(window);
    const held = { ...ctx, catchupWrites: writes };

    await handleSystemEvent('read_watermark', { at: 500 }, held as any);
    await handleSystemEvent('read_watermark', { at: 900 }, {
      ...held,
      deliveryMeta: { queuedMessageId: 'frame-2' },
    } as any);

    expect(ctx.saveConversation).not.toHaveBeenCalled();
    expect([...writes.framesLeftUnstored()]).toEqual(['frame-2']);
    await writes.onBulkIngestEnd(window);

    // ONE save, of the row the last mark left - what the per-frame saves ended on.
    expect(ctx.saveConversation).toHaveBeenCalledTimes(1);
    expect(saved).toHaveLength(1);
    expect((saved[0] as any).readWatermarks.peer).toBe(900);
  });

  it('our own marks inside a catch-up window reach the native side and the UI once, with the greatest', async () => {
    recordNativeReadElsewhere.mockClear();
    const ctx = makeCtx({ senderNorm: 'me', userId: 'me' });
    const writes = createCatchupWrites({
      storage: null,
      deviceKey: () => 'k',
      conversations: ctx.conversations,
      saveConversation: ctx.saveConversation,
      log: vi.fn(),
    });
    const window = { bufferUi: true, showOverlay: false } as const;
    writes.onBulkIngestStart(window);
    const held = { ...ctx, catchupWrites: writes };

    for (const at of [400, 900, 700, 900, 100]) {
      await handleSystemEvent('read_watermark', { at }, held as any);
    }

    // The row follows every frame (a later frame may read it), the effects derived from it wait.
    expect(watermarks(ctx)).toEqual({ me: 900 });
    expect(recordNativeReadElsewhere).not.toHaveBeenCalled();
    expect(ctx.onReadStateAdvanced).not.toHaveBeenCalled();
    await writes.onBulkIngestEnd(window);

    expect(recordNativeReadElsewhere).toHaveBeenCalledExactlyOnceWith(
      'g1',
      'read_watermark',
      900,
      'stamped'
    );
    expect(ctx.onReadStateAdvanced).toHaveBeenCalledExactlyOnceWith({
      conversationKey: 'g1',
      senderId: 'me',
      at: 900,
    });
  });

  it('a read on another device keeps counted a message newer than what it read', async () => {
    const ctx = makeCtx({ senderNorm: 'me', userId: 'me' });
    const c = ctx.conversations.get('g1') as any;
    c.messages.push({ id: 'm2', senderId: 'peer', timestamp: new Date(2000) });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(1);
  });

  // READ ELSEWHERE, LEARNED OVER THE SOCKET (owner's report, 2026-11-20): the server pushes only a
  // frame the device did not ACK, so the push that was the cancel's only trigger never came for a
  // receipt the WebView took, and the Android banner of the conversation stayed for good.
  it('our own mark from another device dismisses the native banner of that conversation', async () => {
    recordNativeReadElsewhere.mockClear();
    const ctx = makeCtx({ senderNorm: 'me', userId: 'me' });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    // The mark travels with the cancel, so a post still on its way to Kotlin is refused there.
    expect(recordNativeReadElsewhere).toHaveBeenCalledExactlyOnceWith(
      'g1',
      'read_watermark',
      1000,
      'stamped'
    );
  });

  // Re-review of #3912: this row can lag behind the shade, so it does not decide the cancel - the
  // native side weighs the mark against the shade's own lines (`ReadElsewhereMarksTest`). The mark
  // is handed over all the same: an older message's post still on its way is refused against it.
  it('our own mark that leaves a newer message unread is still handed over - the shade decides', async () => {
    recordNativeReadElsewhere.mockClear();
    const ctx = makeCtx({ senderNorm: 'me', userId: 'me' });
    (ctx.conversations.get('g1') as any).messages.push({
      id: 'm2',
      senderId: 'peer',
      timestamp: new Date(2000),
    });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(1);
    expect(recordNativeReadElsewhere).toHaveBeenCalledExactlyOnceWith(
      'g1',
      'read_watermark',
      1000,
      'stamped'
    );
  });

  it("a peer's mark hands nothing to the native side", async () => {
    recordNativeReadElsewhere.mockClear();
    await handleSystemEvent(
      'read_watermark',
      { at: 1000 },
      makeCtx({ senderNorm: 'peer', userId: 'me' }) as any
    );

    expect(recordNativeReadElsewhere).not.toHaveBeenCalled();
  });

  // Review of #3912: a mark this row already held (learned on a reconnect) moves nothing here, and
  // the banner posted for the conversation still has to go.
  it('our own mark that moves nothing is still handed over', async () => {
    recordNativeReadElsewhere.mockClear();
    const conversations = new Map<string, any>([
      [
        'g1',
        {
          id: 'g1',
          unreadCount: 0,
          readWatermarks: { me: 5000 },
          messages: [{ id: 'm1', senderId: 'peer', timestamp: new Date(1000) }],
        },
      ],
    ]);
    const ctx = makeCtx({ conversations, senderNorm: 'me', userId: 'me' });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect(ctx.saveConversation).not.toHaveBeenCalled();
    expect(recordNativeReadElsewhere).toHaveBeenCalledExactlyOnceWith(
      'g1',
      'read_watermark',
      1000,
      'stamped'
    );
  });

  it("records a peer's read state without touching our own badge", async () => {
    const ctx = makeCtx({ senderNorm: 'peer', userId: 'me' });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(3);
    expect(watermarks(ctx)).toEqual({ peer: 1000 });
    // The read state lives on the conversation row, so a peer's watermark is persisted too - the
    // whole point being that it survives a reload without asking anyone again.
    expect(ctx.saveConversation).toHaveBeenCalledWith('g1');
    expect(ctx.onReadStateAdvanced).toHaveBeenCalledWith(
      expect.objectContaining({ senderId: 'peer', at: 1000 })
    );
  });

  it('ignores a watermark that is behind what we already hold', async () => {
    const conversations = new Map<string, any>();
    conversations.set('g1', {
      id: 'g1',
      unreadCount: 3,
      readWatermarks: { peer: 5000 },
      messages: [{ id: 'm1', senderId: 'peer', timestamp: new Date(1000) }],
    });
    const ctx = makeCtx({ conversations, senderNorm: 'peer', userId: 'me' });

    await handleSystemEvent('read_watermark', { at: 1000 }, ctx as any);

    expect(watermarks(ctx)).toEqual({ peer: 5000 });
    expect(ctx.onReadStateAdvanced).not.toHaveBeenCalled();
  });

  it('a frame that says `serverAt` moves the server-clock map and leaves the stamped one', async () => {
    const ctx = makeCtx({
      senderNorm: 'peer',
      userId: 'me',
      deliveryMeta: { queuedCreatedAt: 8000 },
    });

    await handleSystemEvent('read_watermark', { at: 7000, serverAt: 7000 }, ctx as any);

    expect((ctx.conversations.get('g1') as any).serverReadWatermarks).toEqual({ peer: 7000 });
    expect(watermarks(ctx)).toEqual({});
    expect(ctx.onReadStateAdvanced).toHaveBeenCalledOnce();
  });

  // A MEMBER'S MARK IS BOUNDED BY WHAT THE SERVER SAID OF THE FRAME (review of #2824): an honest
  // sender's server mark is a row's server time, accepted before the frame was. Dated 2100, it would
  // mark every later message read for good.
  it('refuses a server mark dated after the frame that carries it, or with no frame time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const y2100 = Date.UTC(2100, 0, 1);
    for (const deliveryMeta of [{ queuedCreatedAt: 8000 }, undefined]) {
      const ctx = makeCtx({ senderNorm: 'peer', userId: 'me', deliveryMeta });
      await handleSystemEvent('read_watermark', { at: y2100, serverAt: y2100 }, ctx as any);
      expect((ctx.conversations.get('g1') as any).serverReadWatermarks ?? {}).toEqual({});
      expect(watermarks(ctx)).toEqual({});
      expect(ctx.onReadStateAdvanced).not.toHaveBeenCalled();
    }
  });
});

describe('handleSystemEvent - history_bundle read state', () => {
  function seed(unreadCount: number, messages: Array<Record<string, unknown>>) {
    const conversations = new Map<string, any>();
    conversations.set('g1', { id: 'g1', unreadCount, readWatermarks: {}, messages });
    return makeCtx({ conversations, convo: conversations.get('g1'), userId: 'me' });
  }

  const peerMsg = (id: string, at: number) => ({
    id,
    senderId: 'peer',
    content: id,
    isOwn: false,
    timestamp: new Date(at),
  });

  it('merges the read state a bundle carries, normalising the user ids', async () => {
    const ctx = seed(0, [peerMsg('m1', 1000)]);

    await handleSystemEvent(
      'history_bundle',
      { messages: [], readWatermarks: { PEER: 4000 } },
      ctx as any
    );

    expect(watermarks(ctx)).toEqual({ peer: 4000 });
  });

  it('takes the read state of a bundle carrying no messages at all', async () => {
    // "You are missing nothing, and here is who has read what" is an ordinary answer.
    const ctx = seed(0, [peerMsg('m1', 1000)]);

    await handleSystemEvent('history_bundle', { readWatermarks: { peer: 4000 } }, ctx as any);

    expect(watermarks(ctx)).toEqual({ peer: 4000 });
  });

  it('clears the badge for messages this user already read on another device', async () => {
    const ctx = seed(3, [peerMsg('m1', 1000), peerMsg('m2', 2000), peerMsg('m3', 3000)]);

    await handleSystemEvent(
      'history_bundle',
      {
        // Our own watermark comes back: another of our devices read up to m2.
        messages: [
          { id: 'm1', senderId: 'peer', content: 'm1', timestamp: 1000 },
          { id: 'm2', senderId: 'peer', content: 'm2', timestamp: 2000 },
          { id: 'm3', senderId: 'peer', content: 'm3', timestamp: 3000 },
        ],
        readWatermarks: { me: 2000 },
      },
      ctx as any
    );

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(1);
  });

  it('keeps the full count for a genuine new member, whose watermark is 0', async () => {
    const ctx = seed(2, [peerMsg('m1', 1000), peerMsg('m2', 2000)]);

    await handleSystemEvent(
      'history_bundle',
      {
        // Somebody else read them; this device never did.
        messages: [
          { id: 'm1', senderId: 'peer', content: 'm1', timestamp: 1000 },
          { id: 'm2', senderId: 'peer', content: 'm2', timestamp: 2000 },
        ],
        readWatermarks: { other: 9000 },
      },
      ctx as any
    );

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(2);
  });

  // THE RECOUNT ASKS THE READ POINT A LOAD DERIVES FROM (`derivedUnreadCount`, 2026-11-11), so the
  // badge a bundle leaves is the one the next cold start re-derives. Both fail on the saved-mark
  // recount it replaced, which kept the add path's 2.
  const bundleOf = (...ids: Array<[string, number]>) => ({
    messages: ids.map(([id, at]) => ({ id, senderId: 'peer', content: id, timestamp: at })),
  });

  it('with no saved mark, counts nothing the server holds before my own newest reply', async () => {
    const myReply = {
      id: 'r1',
      senderId: 'me',
      content: 'r1',
      isOwn: true,
      timestamp: new Date(2500),
      serverTimestamp: 2500,
    };
    const ctx = seed(2, [peerMsg('m1', 1000), peerMsg('m2', 2000), myReply]);

    await handleSystemEvent('history_bundle', bundleOf(['m1', 1000], ['m2', 2000]), ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(0);
  });

  it("counts nothing the upgrade's local seed covers", async () => {
    const ctx = seed(2, [peerMsg('m1', 1000), peerMsg('m2', 2000)]);
    (ctx.conversations.get('g1') as any).localReadSeed = 2000;

    await handleSystemEvent('history_bundle', bundleOf(['m1', 1000], ['m2', 2000]), ctx as any);

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(0);
  });

  it('never raises the badge of a conversation the add-path already zeroed', async () => {
    // unreadCount 0 = the conversation was open while the bundle landed.
    const ctx = seed(0, [peerMsg('m1', 1000), peerMsg('m2', 2000)]);

    await handleSystemEvent(
      'history_bundle',
      {
        messages: [
          { id: 'm1', senderId: 'peer', content: 'm1', timestamp: 1000 },
          { id: 'm2', senderId: 'peer', content: 'm2', timestamp: 2000 },
        ],
      },
      ctx as any
    );

    expect((ctx.conversations.get('g1') as any).unreadCount).toBe(0);
  });
});

describe('handleSystemEvent - pin and unpin frames', () => {
  it('applies a dated pin, and refuses one that carries no `at`, loudly', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx({ senderNorm: 'peer', userId: 'me', convoKey: 'g-live-pin' });

    await handleSystemEvent('pin', { messageId: 'm1' }, ctx as any);
    expect(pinnedMessageIds('g-live-pin')).toEqual([]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('[PINS] REFUSED a pin frame'));

    await handleSystemEvent('pin', { messageId: 'm1', at: 100 }, ctx as any);
    expect(pinnedMessageIds('g-live-pin')).toEqual(['m1']);
  });
});

describe('handleSystemEvent - retired live frame shapes', () => {
  it.each(['remove_reaction', 'read_receipt'])(
    'drops a live %s from a below-floor client and says so',
    async (event) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const ctx = makeCtx({ senderNorm: 'peer', userId: 'me' });

      const handled = await handleSystemEvent(
        event,
        { messageId: 'm1', emoji: 'x', messageIds: ['m1'] },
        ctx as any
      );

      expect(handled).toBe(true);
      expect(watermarks(ctx)).toEqual({});
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(`[LEGACY] DROPPED a live ${event}`)
      );
    }
  );
});
