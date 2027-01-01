/**
 * THE SESSION'S RESTORE GENERATION AND THE `localReady` OPEN (design local-ready-boot-design.md 2.2,
 * 2.4 and test 7): the local half of the load starts once per generation and the first restore runs the
 * network half on its result; a login's own exit retires ONLY the generation it captured; and a tile
 * tap before `mlsReady` renders the stored page and nothing else - no MLS client, no history fetch.
 */
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

const loadLocalConversations = vi.hoisted(() => vi.fn());
const loadNetworkConversations = vi.hoisted(() => vi.fn());

vi.mock('$lib/utils/chat/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/conversations')>();
  return { ...actual, loadLocalConversations, loadNetworkConversations };
});
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { useConversations } = await import('./useConversations.svelte');

const RESULT = { seeded: new Set<string>(), heldBack: new Set<string>(), published: new Map() };

function makeCtx(overrides: Record<string, unknown> = {}) {
  const mls = {
    getLocalGroups: () => [],
    getDeviceId: () => 'dev-1',
    notifyConversationsRestored: vi.fn(),
    setOwedInvitationReplanner: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
  };
  const ensureMls = vi.fn(() => mls);
  return {
    ctx: {
      storage: {
        saveConversation: vi.fn(async () => undefined),
        getMessagesPage: vi.fn(async () => []),
      },
      ensureMls,
      userId: 'u1',
      deviceKeyB64: 'k',
      historyBaseUrl: 'https://example.invalid',
      messageReactions: new ReactionsByConversation(),
      log: vi.fn(),
      addMessageToChat: vi.fn(),
      ...overrides,
    } as never,
    ensureMls,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  loadLocalConversations.mockResolvedValue(RESULT);
  loadNetworkConversations.mockResolvedValue(undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('the local half and the first restore', () => {
  it('starts the local half once per generation, and the first restore runs the network half on it', async () => {
    const convs = useConversations();
    const { ctx } = makeCtx();
    convs.startLocalConversations(ctx, {});
    convs.startLocalConversations(ctx, {});
    expect(loadLocalConversations, 'a second start in one generation').toHaveBeenCalledTimes(1);

    await convs.loadAndRestoreConversations(ctx);
    // The network half ran on the result the boot started - no second local load.
    expect(loadLocalConversations).toHaveBeenCalledTimes(1);
    expect(loadNetworkConversations).toHaveBeenCalledTimes(1);
    expect(loadNetworkConversations.mock.calls[0][1]).toBe(RESULT);
    expect(loadLocalConversations.mock.invocationCallOrder[0]).toBeLessThan(
      loadNetworkConversations.mock.invocationCallOrder[0]
    );

    // A restore mid-session (a Welcome) calls the pair again, in the same order.
    await convs.loadAndRestoreConversations(ctx);
    expect(loadLocalConversations).toHaveBeenCalledTimes(2);
    expect(loadNetworkConversations).toHaveBeenCalledTimes(2);
  });

  it('the network half never runs on a local load that wrote nothing (its session ended)', async () => {
    const convs = useConversations();
    const { ctx } = makeCtx();
    loadLocalConversations.mockResolvedValueOnce(null);
    convs.startLocalConversations(ctx, {});
    convs.invalidateRestores();
    await convs.loadAndRestoreConversations(ctx);
    expect(loadNetworkConversations).not.toHaveBeenCalledWith(expect.anything(), null);
  });

  it('hands the load a guard that turns false when the generation is retired', () => {
    const convs = useConversations();
    const { ctx } = makeCtx();
    convs.startLocalConversations(ctx, { after: Promise.resolve() });
    const loadCtx = loadLocalConversations.mock.calls[0][0] as { isCurrent: () => boolean };
    expect(loadLocalConversations.mock.calls[0][1]).toEqual({ after: expect.any(Promise) });
    expect(loadCtx.isCurrent()).toBe(true);
    convs.invalidateRestores();
    expect(loadCtx.isCurrent(), 'a retired generation still reads as current').toBe(false);
  });
});

describe('the local load belongs to ONE login store, never to the generation (blocker 1)', () => {
  it('a second login store in the same generation starts its own local load and restores on it', async () => {
    const convs = useConversations();
    const a = makeCtx();
    const c = makeCtx();
    const RESULT_A = { ...RESULT, seeded: new Set(['a-row']) };
    const RESULT_C = { ...RESULT, seeded: new Set(['c-row']) };
    loadLocalConversations.mockResolvedValueOnce(RESULT_A).mockResolvedValueOnce(RESULT_C);
    convs.startLocalConversations(a.ctx, {});
    // Another account's login reaches localReady in the same generation (A's rows were never dropped).
    convs.startLocalConversations(c.ctx, {});
    expect(loadLocalConversations, "C's local load was skipped for A's").toHaveBeenCalledTimes(2);
    await convs.loadAndRestoreConversations(c.ctx);
    expect(loadNetworkConversations.mock.calls[0][1], "C restored on A's rows").toBe(RESULT_C);
  });

  it("a later login's start stops the earlier login's local load from writing (its guard turns false)", () => {
    const convs = useConversations();
    const a = makeCtx();
    const c = makeCtx();
    convs.startLocalConversations(a.ctx, {});
    const guardA = (loadLocalConversations.mock.calls[0][0] as { isCurrent: () => boolean })
      .isCurrent;
    expect(guardA()).toBe(true);
    convs.startLocalConversations(c.ctx, {});
    const guardC = (loadLocalConversations.mock.calls[1][0] as { isCurrent: () => boolean })
      .isCurrent;
    expect(guardA(), "A's load still writes under C's login").toBe(false);
    expect(guardC()).toBe(true);
  });

  it('a restore of a store that started no local load runs its own, never the other one', async () => {
    const convs = useConversations();
    const a = makeCtx();
    const c = makeCtx();
    convs.startLocalConversations(a.ctx, {});
    await convs.loadAndRestoreConversations(c.ctx);
    expect(loadLocalConversations).toHaveBeenCalledTimes(2);
  });

  it('the local half names no MLS client: none is asked for, none created', () => {
    const convs = useConversations();
    const a = makeCtx();
    convs.startLocalConversations(a.ctx, {});
    expect(a.ensureMls).not.toHaveBeenCalled();
    const loadCtx = loadLocalConversations.mock.calls[0][0] as Record<string, unknown>;
    expect(loadCtx.mlsService).toBeUndefined();
  });
});

describe('the list answer and the read gate (review of #5616)', () => {
  it('localListAnswered turns true when the local half answers, and false with the generation', async () => {
    const convs = useConversations();
    const { ctx } = makeCtx();
    expect(convs.localListAnswered).toBe(false);
    let release: (v: unknown) => void = () => {};
    loadLocalConversations.mockReturnValueOnce(new Promise((r) => (release = r)));
    convs.startLocalConversations(ctx, {});
    expect(convs.localListAnswered, 'answered before the local half did').toBe(false);
    release(RESULT);
    await Promise.resolve();
    await Promise.resolve();
    expect(convs.localListAnswered).toBe(true);
    convs.invalidateRestores();
    expect(convs.localListAnswered).toBe(false);
  });

  it('a read is recorded only once the gate allows it', () => {
    const convs = useConversations();
    convs.conversations.set('g1', {
      id: 'g1',
      name: 'g1',
      messages: [],
      unreadCount: 3,
      lastMessageAt: 10,
    } as never);
    let up = false;
    convs.setReadMarkGate(() => up);
    convs.acknowledgeRead('g1');
    expect(convs.conversations.get('g1')?.unreadCount, 'the badge was zeroed at localReady').toBe(
      3
    );
    up = true;
    convs.acknowledgeRead('g1');
    expect(convs.conversations.get('g1')?.unreadCount).toBe(0);
  });
});

describe("a login's own exit retires only the generation it captured", () => {
  it('leaves a newer generation alone, retires its own', () => {
    const convs = useConversations();
    const captured = convs.currentRestoreGenerationId();
    // A global exit already retired it: the next login's generation is the current one.
    convs.invalidateRestores();
    const next = convs.currentRestoreGenerationId();
    expect(next).toBe(captured + 1);
    // The stale login's exit names its OWN (already retired) generation: nothing happens.
    convs.invalidateRestores(captured);
    expect(convs.currentRestoreGenerationId(), 'a stale exit retired the newer generation').toBe(
      next
    );
    // The owner's exit retires the generation it captured.
    convs.invalidateRestores(next);
    expect(convs.currentRestoreGenerationId()).toBe(next + 1);
  });
});

describe('a tile tap before mlsReady (test 7)', () => {
  it('renders the stored page only: no MLS client, no history fetch', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const convs = useConversations();
      convs.conversations.set('g1', { id: 'g1', name: 'g1', messages: [] } as never);
      const { ctx, ensureMls } = makeCtx();
      await convs.openConversationThread('g1', 'g1', ctx, false);
      expect(ensureMls, 'the tap asked for the MLS client').not.toHaveBeenCalled();
      expect(fetchSpy, 'the tap reached the server').not.toHaveBeenCalled();
      expect(
        (ctx as unknown as { storage: { getMessagesPage: ReturnType<typeof vi.fn> } }).storage
          .getMessagesPage
      ).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the landing row a held send targets keeps its page (review of #5616)', () => {
  it('is preserved by the load though the tap cleared the landing, and not once discarded', () => {
    const convs = useConversations();
    convs.conversations.set('landing', { id: 'landing', name: 'landing', messages: [] } as never);
    convs.adoptRailPreview('landing', () => {});
    const { ctx } = makeCtx();
    convs.startLocalConversations(ctx, {});
    // Read at build time: the hold is pressed AFTER the load started, and `notifNav` is cleared.
    const loadCtx = loadLocalConversations.mock.calls[0][0] as {
      preserveMessagesOf?: string | null;
    };
    expect(loadCtx.preserveMessagesOf).toBeNull();
    convs.noteLandingHolds(['landing']);
    convs.noteLandingHolds([]);
    expect(loadCtx.preserveMessagesOf, 'released holds blanked the landing row').toBe('landing');
    convs.discardLandingPreview('refused', new ReactionsByConversation(), () => {});
    expect(loadCtx.preserveMessagesOf).toBeNull();
  });

  it('forgets the preview and the held row at sign-out', () => {
    const convs = useConversations();
    convs.conversations.set('landing', { id: 'landing', name: 'landing', messages: [] } as never);
    convs.adoptRailPreview('landing', () => {});
    const { ctx } = makeCtx();
    convs.startLocalConversations(ctx, {});
    const loadCtx = loadLocalConversations.mock.calls[0][0] as {
      preserveMessagesOf?: string | null;
    };
    convs.noteLandingHolds(['landing']);
    convs.invalidateRestores();
    expect(convs.landingPreviewKey).toBeNull();
    expect(loadCtx.preserveMessagesOf).toBeNull();
  });
});
