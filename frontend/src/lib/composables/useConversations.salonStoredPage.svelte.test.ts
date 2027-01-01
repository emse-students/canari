/**
 * F4 of community-open-budget: a salon's last page is kept on the device and drawn while its
 * server page is on the wire; the server page then replaces the copy, on screen and in the store.
 */
import type { Conversation } from '$lib/types';
import type { StoredMessage } from '$lib/db';
import { flushMacrotask } from '../../test/flush';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

const listMessages = vi.hoisted(() => vi.fn());
const listReadMarks = vi.hoisted(() => vi.fn());
const fetchAllChannelMessages = vi.hoisted(() => vi.fn());
/** Row ids the mocked decoder counts as `v1 session not held` - they raise the notice. */
const droppedV1 = vi.hoisted(() => ({ ids: [] as string[] }));

vi.mock('$lib/services/ChannelService', () => ({
  channelService: { listMessages, listReadMarks, fetchAllChannelMessages },
}));

vi.mock('$lib/utils/chat/channelCrypto', () => ({
  isChannelConversationId: (id: string) => id.startsWith('channel_'),
  decodeChannelMessagePage: vi.fn(
    async (raw: string, rows: readonly unknown[], me: string, tally: unknown) => {
      // The page entry decodes row by row through the stub below, as the real one does.
      const { decodeChannelMessageRow } = await import('$lib/utils/chat/channelCrypto');
      const out = [];
      for (const r of rows)
        out.push(await decodeChannelMessageRow(raw, r as never, me, tally as never));
      return out;
    }
  ),
  decodeChannelMessageRow: vi.fn(
    async (_raw: string, row: { id: string; at: number; vouched?: boolean }) =>
      droppedV1.ids.includes(row.id)
        ? null
        : {
            kind: 'message',
            message: {
              id: row.id,
              senderId: 'peer',
              content: `server ${row.id}`,
              timestamp: new Date(row.at),
              isOwn: false,
              isSystem: false,
              ...(row.vouched ? { everyoneVouched: true } : {}),
            },
          }
  ),
  UnreadableRowTally: class {
    report() {}
    rowsOf() {
      return droppedV1.ids;
    }
  },
  V1_SESSION_NOT_HELD: 'v1 session not held',
}));

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { useConversations } = await import('./useConversations.svelte');
const { notifNav } = await import('$lib/stores/notifNav.svelte');

const SALON = 'channel_7d2f0aa0-0000-4000-8000-000000000001';

function storedRow(id: string, at: number): StoredMessage {
  return { id, conversationId: SALON, senderId: 'peer', content: `stored ${id}`, timestamp: at };
}

function makeStorage(page: StoredMessage[] | (() => Promise<StoredMessage[]>)) {
  const calls: string[] = [];
  return {
    calls,
    getMessagesPage: vi.fn(async () => {
      calls.push('read');
      return typeof page === 'function' ? page() : page;
    }),
    saveConversation: vi.fn(async () => {
      calls.push('conversation');
    }),
    deleteMessagesForConversation: vi.fn(async () => {
      calls.push('delete');
    }),
    saveMessages: vi.fn(async () => {
      calls.push('save');
    }),
  };
}

function makeCtx(storage: unknown) {
  return {
    storage,
    ensureMls: () => ({}),
    userId: 'u1',
    deviceKeyB64: 'k',
    historyBaseUrl: '',
    messageReactions: new ReactionsByConversation(),
    log: vi.fn(),
    addMessageToChat: vi.fn(),
  } as never;
}

/**
 * Yields queue position by queue position until `happened()` holds. It waits for the EVENT, however
 * many hops it takes: no poll interval and no deadline to lose under load (the test's own timeout
 * is the only bound).
 */
async function until(happened: () => boolean): Promise<void> {
  while (!happened()) await flushMacrotask();
}

/** Waits until the salon's drawn rows are exactly `ids`. */
function drawnAs(convs: ReturnType<typeof useConversations>, ids: string[]): Promise<void> {
  return until(
    () =>
      (convs.conversations.get(SALON)?.messages ?? []).map((m) => m.id).join(',') === ids.join(',')
  );
}

function salon(): Conversation {
  return { id: SALON, name: SALON, messages: [] } as unknown as Conversation;
}

beforeEach(() => {
  vi.clearAllMocks();
  droppedV1.ids = [];
  listReadMarks.mockResolvedValue([]);
});

describe("a salon's stored page", () => {
  it('is drawn while the server page is on the wire, and nothing is deleted before it answers', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('b', 2_000)]);
    let answer!: (rows: unknown[]) => void;
    listMessages.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    const loading = convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage), {
      atTap: true,
    });
    await drawnAs(convs, ['a', 'b']);
    expect(storage.deleteMessagesForConversation).not.toHaveBeenCalled();

    answer([
      { id: 'b', at: 2_000 },
      { id: 'c', at: 3_000 },
    ]);
    await loading;
    // The copy's row the server no longer holds, older than its page, is withdrawn.
    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['b', 'c']);
    expect(convs.conversations.get(SALON)?.messages[0].content).toBe('server b');
  });

  it('draws a vouched @tous from the device copy, so the chip does not flip when the server page lands', async () => {
    const storage = makeStorage([{ ...storedRow('a', 1_000), everyoneVouched: true }]);
    let answer!: (rows: unknown[]) => void;
    listMessages.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const vouchedOf = () => convs.conversations.get(SALON)?.messages[0]?.everyoneVouched;

    const loading = convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage), {
      atTap: true,
    });
    await drawnAs(convs, ['a']);
    // Drawn FIRST, from the copy: already vouched, so the bubble draws the chip from its first frame.
    expect(vouchedOf()).toBe(true);

    answer([{ id: 'a', at: 1_000, vouched: true }]);
    await loading;
    expect(vouchedOf()).toBe(true);
    // And the copy that replaces it keeps the fact for the next open.
    expect(storage.saveMessages).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'a', everyoneVouched: true })],
      'k'
    );
  });

  it('is replaced in the store by the server page, only once that page is in hand', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    listMessages.mockResolvedValue([{ id: 'c', at: 3_000 }]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    expect(storage.calls).toEqual(['read', 'conversation', 'delete', 'save']);
    expect(storage.saveMessages).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'c', conversationId: SALON, timestamp: 3_000 })],
      'k'
    );
  });

  // 2026-10-30, iPhone 12: `messages.conversation_id` is a foreign key onto `conversations`, and the
  // listing builds a salon's row in memory only, so the first page of a salon met for the first time
  // failed to store. Control: the `saveConversation` call removed -> the order below fails.
  it('writes the salon row before its page, so the foreign key holds', async () => {
    const storage = makeStorage([]);
    listMessages.mockResolvedValue([{ id: 'c', at: 3_000 }]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);

    await convs.loadHistoryForConversation(SALON, SALON, ctx);

    expect(storage.saveConversation).toHaveBeenCalledWith(expect.objectContaining({ id: SALON }));
    expect(storage.calls.indexOf('conversation')).toBeLessThan(storage.calls.indexOf('save'));
  });

  it('survives a failed server page: nothing deleted, the copy stays on screen', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    listMessages.mockRejectedValue(new Error('offline'));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    expect(storage.deleteMessagesForConversation).not.toHaveBeenCalled();
    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a']);
  });

  it('is not read for a salon already drawn in this process', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    listMessages.mockResolvedValue([{ id: 'c', at: 3_000 }]);
    const convs = useConversations();
    convs.conversations.set(SALON, {
      ...salon(),
      messages: [{ id: 'live', senderId: 'p', content: 'x', timestamp: new Date(2_500) }],
    } as unknown as Conversation);

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    expect(storage.getMessagesPage).not.toHaveBeenCalled();
  });

  // Review of #1892 (2026-10-15): the server HARD-deletes a salon message, so a row missing from its
  // page is the only sign it is gone. The merge keeps rows newer than a page as live arrivals, and
  // an empty page removed nothing - so a copy's deleted newest row, or an emptied salon, stayed.
  it('withdraws a stored row newer than the page that the page does not name (a deleted message)', async () => {
    const storage = makeStorage([
      storedRow('a', 1_000),
      storedRow('b', 2_000),
      storedRow('z', 9_000),
    ]);
    listMessages.mockResolvedValue([
      { id: 'a', at: 1_000 },
      { id: 'b', at: 2_000 },
    ]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('withdraws every stored row when the server page is empty, and empties the copy', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('b', 2_000)]);
    listMessages.mockResolvedValue([]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    expect(convs.conversations.get(SALON)?.messages).toEqual([]);
    expect(storage.calls).toEqual(['read', 'conversation', 'delete']);
  });

  it('keeps a message that arrived live after the stored page was drawn', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('z', 9_000)]);
    let answer!: (rows: unknown[]) => void;
    listMessages.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    const loading = convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));
    await drawnAs(convs, ['a', 'z']);
    const drawn = convs.conversations.get(SALON)!;
    convs.conversations.set(SALON, {
      ...drawn,
      messages: [
        ...drawn.messages,
        { id: 'live', senderId: 'peer', content: 'live', timestamp: new Date(10_000) },
      ],
    } as unknown as Conversation);
    answer([{ id: 'a', at: 1_000 }]);
    await loading;

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a', 'live']);
  });

  it('is not drawn by a load a newer one superseded while the store was read', async () => {
    let releaseFirstRead!: (rows: StoredMessage[]) => void;
    let reads = 0;
    const storage = makeStorage(() => {
      reads += 1;
      return reads === 1
        ? new Promise<StoredMessage[]>((resolve) => (releaseFirstRead = resolve))
        : Promise.resolve([]);
    });
    listMessages.mockReturnValue(new Promise(() => {}));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);

    void convs.loadHistoryForConversation(SALON, SALON, ctx);
    await until(() => reads === 1);
    // A stale mark makes the next load its own rather than a join, and the newer generation.
    convs.invalidateChannelHistoryCache(SALON);
    void convs.loadHistoryForConversation(SALON, SALON, ctx);
    await until(() => reads === 2);
    releaseFirstRead([storedRow('old', 1_000)]);
    await flushMacrotask();

    expect(convs.conversations.get(SALON)?.messages).toEqual([]);
  });

  // GRAINE-AUTH-1, 2026-10-22: a row the server page no longer serves (refused, or deleted) stayed
  // on screen once in five. A load that DREW the copy was superseded before its page came, so it
  // withdrew nothing; the newer load found the drawn rows already in memory, drew nothing itself,
  // and so had nothing to withdraw either.
  it('withdraws what a superseded load drew, when the newer load finds it already in memory', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('z', 9_000)]);
    const answers: ((rows: unknown[]) => void)[] = [];
    listMessages.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);

    const first = convs.loadHistoryForConversation(SALON, SALON, ctx);
    await drawnAs(convs, ['a', 'z']);
    convs.invalidateChannelHistoryCache(SALON);
    const second = convs.loadHistoryForConversation(SALON, SALON, ctx);
    await until(() => answers.length === 2);
    answers[0]([{ id: 'a', at: 1_000 }]);
    await first;
    answers[1]([{ id: 'a', at: 1_000 }]);
    await second;

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a']);
  });

  it('withdraws what a load drew whose page failed, once a later load merges its page', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('z', 9_000)]);
    listMessages.mockRejectedValueOnce(new Error('offline'));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);

    await convs.loadHistoryForConversation(SALON, SALON, ctx);
    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a', 'z']);
    listMessages.mockResolvedValueOnce([{ id: 'a', at: 1_000 }]);
    await convs.loadHistoryForConversation(SALON, SALON, ctx);

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a']);
  });

  // Review of #2245: a whole-history search fetches the rows from the server, so it confirms them. A
  // stored row it confirmed must not be withdrawn by a later page whose window starts above it.
  it('keeps a drawn row a search confirmed, when a later page does not reach down to it', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('b', 2_000)]);
    listMessages.mockRejectedValueOnce(new Error('offline'));
    fetchAllChannelMessages.mockResolvedValueOnce({
      rows: [
        { id: 'a', at: 1_000 },
        { id: 'b', at: 2_000 },
      ],
      capped: false,
    });
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);

    await convs.loadHistoryForConversation(SALON, SALON, ctx);
    await convs.searchChannelHistory(SALON, 'server', ctx);
    listMessages.mockResolvedValueOnce([
      { id: 'b', at: 2_000 },
      { id: 'c', at: 3_000 },
    ]);
    await convs.loadHistoryForConversation(SALON, SALON, ctx);

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it("forgets the ending account's unconfirmed draws on sign-out", async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('z', 9_000)]);
    listMessages.mockRejectedValueOnce(new Error('offline'));
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    const ctx = makeCtx(storage);
    await convs.loadHistoryForConversation(SALON, SALON, ctx);

    convs.forgetUnconfirmedSalonDraws();
    // The next account holds `z` from the live stream, not from a draw: its page must not withdraw it.
    convs.conversations.set(SALON, {
      ...salon(),
      messages: [
        { id: 'a', senderId: 'peer', content: 'a', timestamp: new Date(1_000) },
        { id: 'z', senderId: 'peer', content: 'z', timestamp: new Date(9_000) },
      ],
    } as unknown as Conversation);
    listMessages.mockResolvedValueOnce([{ id: 'a', at: 1_000 }]);
    await convs.loadHistoryForConversation(SALON, SALON, ctx);

    expect(convs.conversations.get(SALON)?.messages.map((m) => m.id)).toEqual(['a', 'z']);
  });

  it('never stores the older-messages notice, which is not a message', async () => {
    droppedV1.ids = ['gone'];
    const storage = makeStorage([]);
    listMessages.mockResolvedValue([
      { id: 'gone', at: 500, createdAt: new Date(500).toISOString() },
      { id: 'a', at: 1_000, createdAt: new Date(1_000).toISOString() },
    ]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    // On screen, first, as always; in the store, absent.
    expect(convs.conversations.get(SALON)?.messages.map((m) => m.isSystem)).toEqual([true, false]);
    expect(storage.saveMessages).toHaveBeenCalledWith([expect.objectContaining({ id: 'a' })], 'k');
  });
});

describe('a salon reached before the session draws its stored page', () => {
  /** The landing's preview of a salon: the row comes from the community list, as the shell gives it. */
  function land(convs: ReturnType<typeof useConversations>, storage: unknown, sessionUp = false) {
    notifNav.navigate(SALON, 'tap');
    return convs.previewLandingTarget({
      storage: storage as never,
      deviceKeyB64: 'k',
      userId: 'u1',
      messageReactions: new ReactionsByConversation(),
      isSessionUp: () => sessionUp,
      log: vi.fn(),
      drawSalonRow: (id) => {
        convs.conversations.set(id, salon());
        return true;
      },
    });
  }
  const ids = (convs: ReturnType<typeof useConversations>) =>
    convs.conversations.get(SALON)?.messages.map((m) => m.id);

  beforeEach(() => notifNav.clear());

  it('draws it from the device alone, and the server page then withdraws a deleted message', async () => {
    // `b` is the NEWEST stored row: only the unconfirmed record can withdraw it.
    const storage = makeStorage([storedRow('a', 1_000), storedRow('b', 2_000)]);
    const convs = useConversations();

    await land(convs, storage);

    expect(ids(convs)).toEqual(['a', 'b']);
    expect(convs.landingPreviewKey).toBe(SALON);
    expect(listMessages).not.toHaveBeenCalled();
    expect(storage.calls).toEqual(['read']);

    convs.endLandingPreview();
    listMessages.mockResolvedValue([{ id: 'a', at: 1_000 }]);
    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));
    expect(ids(convs)).toEqual(['a']);
  });

  it('draws nothing once the session owns the salon', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    const convs = useConversations();

    await land(convs, storage, true);

    expect(storage.calls).toEqual([]);
    expect(convs.conversations.has(SALON)).toBe(false);
  });

  it('a login that does not finish removes the row and what it drew', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    const convs = useConversations();
    await land(convs, storage);
    expect(ids(convs)).toEqual(['a']);

    convs.discardLandingPreview('device revoked', new ReactionsByConversation(), vi.fn());

    expect(convs.conversations.has(SALON)).toBe(false);
  });

  it('refuses the copy when a load of the salon started and ended during the read', async () => {
    let release!: (rows: StoredMessage[]) => void;
    // The first read is the preview's and is held; the load's own read finds nothing new.
    let reads = 0;
    const storage = makeStorage(() =>
      reads++ === 0 ? new Promise((resolve) => (release = resolve)) : Promise.resolve([])
    );
    const convs = useConversations();
    const preview = land(convs, storage);
    await until(() => reads === 1);

    // The salon was emptied on the server: nothing is on screen to show that a load ran.
    listMessages.mockResolvedValue([]);
    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));
    release([storedRow('a', 1_000)]);
    await preview;

    expect(ids(convs)).toEqual([]);
  });

  it('refuses the copy at localReady once a load of the salon has completed', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());
    listMessages.mockResolvedValue([]);
    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));

    await convs.openConversationThread(SALON, SALON, makeCtx(storage), false);

    expect(ids(convs)).toEqual([]);
  });

  it('adopts a salon row another path already put in the map', async () => {
    const storage = makeStorage([storedRow('a', 1_000)]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await land(convs, storage);

    expect(convs.landingPreviewKey).toBe(SALON);
    convs.previewSelect(SALON);
    expect(convs.selectedContact).toBe(SALON);
    convs.discardLandingPreview('login refused', new ReactionsByConversation(), vi.fn());
    expect(convs.conversations.has(SALON)).toBe(false);
  });

  it('a salon opened at localReady records its stored rows too', async () => {
    const storage = makeStorage([storedRow('a', 1_000), storedRow('b', 2_000)]);
    const convs = useConversations();
    convs.conversations.set(SALON, salon());

    await convs.openConversationThread(SALON, SALON, makeCtx(storage), false);

    expect(ids(convs)).toEqual(['a', 'b']);
    expect(listMessages).not.toHaveBeenCalled();
    listMessages.mockResolvedValue([{ id: 'a', at: 1_000 }]);
    await convs.loadHistoryForConversation(SALON, SALON, makeCtx(storage));
    expect(ids(convs)).toEqual(['a']);
  });
});
