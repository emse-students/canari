// @vitest-environment happy-dom
/**
 * ONE OPEN IS ONE LOAD (S17, 2026-11-20: the iPhone 12 asked for a salon's page four times within
 * 50 ms). Every opener of a conversation - the press, the notification landing, the listing's end,
 * the reconnect catch-up - calls the same entry, and the entry owns the load: a second non-forced
 * call joins the one in flight. What still reloads is what changes the answer: a stream change after
 * the request left, and a forced call.
 */
import type { Conversation } from '$lib/types';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { openNotificationTarget } from '$lib/utils/chat/openConversationFromId';

const listMessages = vi.hoisted(() => vi.fn());
const listReadMarks = vi.hoisted(() => vi.fn());
const replayConversationHistory = vi.hoisted(() => vi.fn());
const readHistoryStreamCursor = vi.hoisted(() => vi.fn());

vi.mock('$lib/services/ChannelService', () => ({
  channelService: { listMessages, listReadMarks },
}));
vi.mock('$lib/utils/chat/history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/history')>();
  return { ...actual, replayConversationHistory, readHistoryStreamCursor };
});
vi.mock('$lib/mls-client/mlsBulkIngest', () => ({
  withMlsBulkIngest: async (_mls: unknown, fn: () => unknown) => fn(),
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({
  isChannelConversationId: (id: string) => id.startsWith('channel_'),
  decodeChannelMessagePage: vi.fn(async () => []),
  decodeChannelMessageRow: vi.fn(),
  UnreadableRowTally: class {
    report() {}
    rowsOf() {
      return [];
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
const { connectivity } = await import('$lib/stores/connectivity.svelte');

const SALON = 'channel_7d2f0aa0-0000-4000-8000-000000000001';
const DM = 'peer-dm';
const GROUP_ID = 'e4c1f0aa-0000-4000-8000-000000000002';

function makeCtx(userId = 'u1', storage: unknown = null) {
  const mls = { fetchHistory: vi.fn(), getDeviceId: () => 'dev-1' };
  return {
    storage,
    ensureMls: () => mls,
    userId,
    deviceKeyB64: 'k',
    historyBaseUrl: '',
    messageReactions: new ReactionsByConversation(),
    log: vi.fn(),
    addMessageToChat: vi.fn(),
  } as never;
}

/** A request that stays on the wire until the test lets it answer. */
function held<T>(value: T) {
  let release: () => void = () => {};
  const promise = new Promise<T>((resolve) => (release = () => resolve(value)));
  return { promise, release };
}

beforeEach(() => {
  vi.clearAllMocks();
  connectivity.reset();
  readHistoryStreamCursor.mockReturnValue(null);
  listReadMarks.mockResolvedValue([]);
});

describe('one open is one load - a salon', () => {
  it('asks for the page once however many openers fire in the same tick', async () => {
    const wire = held([{ id: 'm1' }]);
    listMessages.mockReturnValue(wire.promise);
    const convs = useConversations();
    convs.conversations.set(SALON, {
      id: SALON,
      name: SALON,
      messages: [],
    } as unknown as Conversation);
    const ctx = makeCtx();
    const nav = {
      conversations: convs.conversations,
      selectConversation: convs.selectConversation,
      loadHistoryForConversation: convs.loadHistoryForConversation,
    };

    // The press, the notification landing, the listing's end and the generic open: four openers.
    const loads = [
      convs.loadHistoryForConversation(SALON, SALON, ctx, { atTap: true }),
      Promise.resolve(openNotificationTarget(nav as never, ctx, SALON, 'notif-click')),
      convs.loadHistoryForConversation(SALON, SALON, ctx),
      convs.loadHistoryForConversation(SALON, SALON, ctx),
    ];
    await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1));
    wire.release();
    await Promise.all(loads);

    expect(listMessages).toHaveBeenCalledTimes(1);
    expect(listReadMarks).toHaveBeenCalledTimes(1);
  });

  it('still reloads when the stream changed after the request left', async () => {
    const wire = held([{ id: 'm1' }]);
    listMessages.mockReturnValueOnce(wire.promise).mockResolvedValue([{ id: 'm1' }]);
    const convs = useConversations();
    convs.conversations.set(SALON, {
      id: SALON,
      name: SALON,
      messages: [],
    } as unknown as Conversation);
    const ctx = makeCtx();

    const first = convs.loadHistoryForConversation(SALON, SALON, ctx, { atTap: true });
    await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1));
    await convs.noteLiveStreamTransition(false, ctx);
    const second = convs.loadHistoryForConversation(SALON, SALON, ctx);
    await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(2));
    wire.release();
    await Promise.all([first, second]);
  });
});

describe('one open is one load - a discussion', () => {
  function setup() {
    const convs = useConversations();
    convs.conversations.set(DM, {
      id: GROUP_ID,
      name: DM,
      messages: [],
    } as unknown as Conversation);
    return { convs, ctx: makeCtx() };
  }

  it('replays the stream once however many openers fire in the same tick', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValue(wire.promise);
    const { convs, ctx } = setup();

    const loads = [
      convs.loadHistoryForConversation(DM, GROUP_ID, ctx),
      convs.loadHistoryForConversation(DM, GROUP_ID, ctx),
      convs.loadHistoryForConversation(DM, GROUP_ID, ctx),
      convs.loadHistoryForConversation(DM, GROUP_ID, ctx),
    ];
    wire.release();
    await Promise.all(loads);

    expect(replayConversationHistory).toHaveBeenCalledTimes(1);
  });

  it('loads again once the first has finished (a later open is a new open)', async () => {
    replayConversationHistory.mockResolvedValue(undefined);
    const { convs, ctx } = setup();

    await convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    await convs.loadHistoryForConversation(DM, GROUP_ID, ctx);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it('does not join across a stream change, nor when forced', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs, ctx } = setup();

    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    await convs.noteLiveStreamTransition(true, ctx);
    const afterGap = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    const forced = convs.loadHistoryForConversation(DM, GROUP_ID, ctx, { force: true });
    wire.release();
    await Promise.all([first, afterGap, forced]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(3);
  });
});

describe('one open is one load - what a join must never swallow', () => {
  function setup() {
    const convs = useConversations();
    convs.conversations.set(DM, {
      id: GROUP_ID,
      name: DM,
      messages: [],
    } as unknown as Conversation);
    return { convs, ctx: makeCtx() };
  }

  it('does not join a load that left before a reachability return (the owed-archive replay)', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs, ctx } = setup();

    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    // The link dropped and came back: the count is bumped BEFORE any reconnect listener runs.
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    const owed = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    wire.release();
    await Promise.all([first, owed]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it('does not join while the link is declared offline', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs, ctx } = setup();

    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    connectivity.notifyServerUnreachable('test');
    const second = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    wire.release();
    await Promise.all([first, second]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it("does not let the next account join the previous account's load after a sign-out", async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs } = setup();

    const a = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('user-a'));
    convs.invalidateRestores();
    const b = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('user-b'));
    wire.release();
    await Promise.all([a, b]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it("does not join another account's load even when nothing cleared the registry", async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs } = setup();

    const a = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('user-a'));
    const b = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('user-b'));
    wire.release();
    await Promise.all([a, b]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it('does not join a load started under another row key of the same group', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const { convs, ctx } = setup();
    convs.conversations.set('renamed', {
      id: GROUP_ID,
      name: 'renamed',
      messages: [],
    } as unknown as Conversation);

    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    const second = convs.loadHistoryForConversation('renamed', GROUP_ID, ctx);
    wire.release();
    await Promise.all([first, second]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  it('a press that joins still raises the skeleton until the joined load settles', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValue(wire.promise);
    const { convs, ctx } = setup();

    // Started for a conversation NOT on screen, so it raised nothing itself.
    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    expect(convs.isLoadingHistory).toBe(false);
    convs.selectConversation(DM, 'tap');
    const press = convs.loadHistoryForConversation(DM, GROUP_ID, ctx, { atTap: true });
    expect(convs.isLoadingHistory).toBe(true);
    wire.release();
    await Promise.all([first, press]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(1);
    expect(convs.isLoadingHistory).toBe(false);
  });

  it('a rejected load clears its entry and rejects its joiners; the next open loads afresh', async () => {
    // The stored-page fast path runs outside the replay's own catch, so a throw there escapes.
    readHistoryStreamCursor.mockImplementationOnce(() => {
      throw new Error('cursor unreadable');
    });
    replayConversationHistory.mockResolvedValue(undefined);
    const { convs } = setup();
    const ctx = makeCtx('u1', {});

    const first = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    const joiner = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    await expect(first).rejects.toThrow('cursor unreadable');
    await expect(joiner).rejects.toThrow('cursor unreadable');

    await convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    expect(replayConversationHistory).toHaveBeenCalledTimes(1);
  });
});

describe('one open is one load - the registry and the skeleton across sessions and salons', () => {
  it('a sign-out and a new login of the SAME account never join the old session load', async () => {
    const wire = held(undefined);
    replayConversationHistory.mockReturnValueOnce(wire.promise).mockResolvedValue(undefined);
    const convs = useConversations();
    convs.conversations.set(DM, {
      id: GROUP_ID,
      name: DM,
      messages: [],
    } as unknown as Conversation);

    // Every other discriminator (account, row key, stream, link) is equal: ONLY the teardown's
    // `discussionLoadsInFlight.clear()` keeps the second session's open from joining.
    const before = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('same-user'));
    convs.invalidateRestores();
    const after = convs.loadHistoryForConversation(DM, GROUP_ID, makeCtx('same-user'));
    wire.release();
    await Promise.all([before, after]);

    expect(replayConversationHistory).toHaveBeenCalledTimes(2);
  });

  function twoConversations() {
    const dmWire = held(undefined);
    const salonWire = held([{ id: 'm1' }]);
    replayConversationHistory.mockReturnValue(dmWire.promise);
    listMessages.mockReturnValue(salonWire.promise);
    const convs = useConversations();
    convs.conversations.set(DM, {
      id: GROUP_ID,
      name: DM,
      messages: [],
    } as unknown as Conversation);
    convs.conversations.set(SALON, {
      id: SALON,
      name: SALON,
      messages: [],
    } as unknown as Conversation);
    return { convs, ctx: makeCtx(), dmWire, salonWire };
  }

  it('a discussion joiner settling never lowers a skeleton a salon load raised after it', async () => {
    const { convs, ctx, dmWire, salonWire } = twoConversations();

    // The DM load starts off screen; the press on the DM selects it and joins, holding its skeleton.
    const owner = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    convs.selectConversation(DM, 'tap');
    const joiner = convs.loadHistoryForConversation(DM, GROUP_ID, ctx, { atTap: true });
    expect(convs.isLoadingHistory).toBe(true);
    // Then the reader taps a salon: its load raises its own skeleton on the salon.
    convs.selectConversation(SALON, 'tap');
    const salon = convs.loadHistoryForConversation(SALON, SALON, ctx, { atTap: true });
    await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1));
    expect(convs.isLoadingHistory).toBe(true);

    dmWire.release();
    await Promise.all([owner, joiner]);
    expect(convs.isLoadingHistory).toBe(true); // the salon's skeleton stays

    salonWire.release();
    await salon;
    expect(convs.isLoadingHistory).toBe(false);
  });

  it('a salon settling first never hands its skeleton to a discussion hold the reader has left', async () => {
    const { convs, ctx, dmWire, salonWire } = twoConversations();

    const owner = convs.loadHistoryForConversation(DM, GROUP_ID, ctx);
    convs.selectConversation(DM, 'tap');
    const joiner = convs.loadHistoryForConversation(DM, GROUP_ID, ctx, { atTap: true });
    convs.selectConversation(SALON, 'tap');
    const salon = convs.loadHistoryForConversation(SALON, SALON, ctx, { atTap: true });
    await vi.waitFor(() => expect(listMessages).toHaveBeenCalledTimes(1));

    // The SALON settles while the DM holds are still standing: nothing is loading on the salon.
    salonWire.release();
    await salon;
    expect(convs.isLoadingHistory).toBe(false);

    // Back on the DM, whose load is still in flight, its own skeleton shows again.
    convs.selectConversation(DM, 'tap');
    expect(convs.isLoadingHistory).toBe(true);

    dmWire.release();
    await Promise.all([owner, joiner]);
    expect(convs.isLoadingHistory).toBe(false);
  });
});
