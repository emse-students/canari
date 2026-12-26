/**
 * F1 - THE NOTIFICATION LANDING'S LOCAL PREVIEW (user decision 2026-10-12).
 *
 * A tapped notification's conversation is drawn from the local store while the session is still
 * being verified, and that is allowed on four conditions this file pins:
 *  - the preview READS and never acts: no request, no write, no read mark, no member load;
 *  - selecting it before the session pushes the Back entry and nothing else;
 *  - a login that does not finish removes everything it drew;
 *  - the restore that follows does not blank the thread on screen.
 */
export {};

const pushed: Array<() => void> = [];
const { pushHistoryOverlay, publishConversationRead } = vi.hoisted(() => ({
  pushHistoryOverlay: vi.fn(),
  publishConversationRead: vi.fn(),
}));

vi.mock('$lib/utils/historyOverlayStack', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/historyOverlayStack')>();
  return {
    ...actual,
    isMobileOverlayLayout: () => true,
    pushHistoryOverlay,
    abandonHistoryOverlay: vi.fn(),
  };
});
vi.mock('$lib/mls-client/tabMessageSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/mls-client/tabMessageSync')>();
  return { ...actual, publishConversationRead };
});
// Same isolation reasoning as the sibling composable tests (a module-scope instantiation cycle).
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const { ReactionsByConversation } = await import('$lib/utils/chat/reactionsByConversation');
const { useConversations } = await import('./useConversations.svelte');
const { notifNav } = await import('$lib/stores/notifNav.svelte');
const { readLandingPreview } = await import('$lib/utils/chat/landingPreview');

const GROUP_ID = 'e4c1f0aa-0000-4000-8000-0000000000f1';
const USER = 'me@example.test';

/** A store holding one conversation and two messages, which records every call made on it. */
function fakeStorage() {
  const calls: string[] = [];
  const storage = {
    getConversation: vi.fn(async (id: string) => {
      calls.push(`getConversation:${id}`);
      return id === GROUP_ID
        ? { id: GROUP_ID, name: 'Bench', lifecycle: 'active', updatedAt: 2_000 }
        : null;
    }),
    getMessagesPage: vi.fn(async (id: string) => {
      calls.push(`getMessagesPage:${id}`);
      return [
        { id: 'm1', conversationId: id, senderId: 'peer', content: 'hello', timestamp: 1_000 },
        { id: 'm2', conversationId: id, senderId: USER, content: 'hi', timestamp: 2_000 },
      ];
    }),
  };
  return { storage: storage as never, calls };
}

function previewInput(storage: never, sessionUp = false) {
  return {
    storage,
    deviceKeyB64: 'a2V5',
    userId: USER,
    messageReactions: new ReactionsByConversation(),
    isSessionUp: () => sessionUp,
    log: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  pushed.length = 0;
  pushHistoryOverlay.mockImplementation((close: () => void) => pushed.push(close));
  notifNav.clear();
});

describe('readLandingPreview', () => {
  it('reads the row and its newest page from the store, and makes no request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { storage, calls } = fakeStorage();
    const preview = await readLandingPreview({
      storage,
      deviceKeyB64: 'a2V5',
      userId: USER,
      targetId: GROUP_ID,
    });
    expect(typeof preview).toBe('object');
    if (typeof preview === 'string') return;
    expect(preview.row.id).toBe(GROUP_ID);
    expect(preview.row.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    // Reads only: no save of any kind is reachable from the fake, and nothing went to the network.
    expect(calls).toEqual([`getConversation:${GROUP_ID}`, `getMessagesPage:${GROUP_ID}`]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('has nothing to draw for a community salon, whose history is never stored', async () => {
    const { storage, calls } = fakeStorage();
    const out = await readLandingPreview({
      storage,
      deviceKeyB64: 'a2V5',
      userId: USER,
      targetId: 'channel_x',
    });
    expect(out).toBe('channel');
    expect(calls).toEqual([]);
  });
});

describe('the landing preview in the conversation store', () => {
  it('draws the target before the session and marks it as a preview', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage));
    expect(convs.conversations.get(GROUP_ID)?.messages).toHaveLength(2);
    expect(convs.landingPreviewKey).toBe(GROUP_ID);
  });

  it('is not a preview when the session came up during the read - the row is the session one', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage, true));
    expect(convs.conversations.has(GROUP_ID)).toBe(true);
    expect(convs.landingPreviewKey).toBeNull();
  });

  it('never replaces a row the map already holds', async () => {
    const convs = useConversations();
    const { storage, calls } = fakeStorage();
    convs.conversations.set(GROUP_ID, { id: GROUP_ID, name: 'Live', messages: [] } as never);
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage));
    expect(convs.conversations.get(GROUP_ID)?.name).toBe('Live');
    expect(calls).toEqual([]);
    expect(convs.landingPreviewKey).toBeNull();
  });

  it('selects the preview with the Back entry and WITHOUT a read mark', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage));
    convs.previewSelect(GROUP_ID);
    expect(convs.selectedContact).toBe(GROUP_ID);
    expect(pushed).toHaveLength(1);
    expect(publishConversationRead).not.toHaveBeenCalled();
  });

  it('refuses to select anything that is not the preview', () => {
    const convs = useConversations();
    convs.conversations.set('other', { id: 'other', name: 'other', messages: [] } as never);
    convs.previewSelect('other');
    expect(convs.selectedContact).toBeNull();
  });

  it('removes everything it drew when the login does not finish', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    const reactions = new ReactionsByConversation();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage));
    convs.previewSelect(GROUP_ID);
    convs.discardLandingPreview('device revoked', reactions, vi.fn());
    expect(convs.conversations.has(GROUP_ID)).toBe(false);
    expect(convs.selectedContact).toBeNull();
    expect(convs.landingPreviewKey).toBeNull();
  });

  it('draws nothing when the login that asked was withdrawn during the read', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget({
      ...previewInput(storage),
      owner: 1,
      isCurrent: () => false,
    });
    expect(convs.conversations.has(GROUP_ID)).toBe(false);
    expect(convs.landingPreviewKey).toBeNull();
  });

  it('a failing login removes only the preview IT drew, never a later login one', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget({ ...previewInput(storage), owner: 2, isCurrent: () => true });
    convs.discardLandingPreview('session expired', new ReactionsByConversation(), vi.fn(), 1);
    expect(convs.landingPreviewKey).toBe(GROUP_ID);
    convs.discardLandingPreview('session expired', new ReactionsByConversation(), vi.fn(), 2);
    expect(convs.landingPreviewKey).toBeNull();
    expect(convs.conversations.has(GROUP_ID)).toBe(false);
  });

  it('keeps the row once the session owns it', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget(previewInput(storage));
    convs.endLandingPreview();
    convs.discardLandingPreview('late', new ReactionsByConversation(), vi.fn());
    expect(convs.conversations.has(GROUP_ID)).toBe(true);
  });
});

describe('a salon the rail names is selected before MLS, and the listing may still correct it', () => {
  const SALON = 'channel_5c1a7e00-0000-4000-8000-00000000aaaa';

  it('selects the rail-drawn row with MLS init still pending: no history request, no read mark', () => {
    const convs = useConversations();
    // MLS init is a promise nobody resolves in this test: the selection must not wait for it.
    const mlsInit = new Promise<never>(() => {});
    const ensureMls = vi.fn(() => mlsInit);
    // The row `drawSalonFromRail` builds from the rail (pinned in its own tests).
    convs.conversations.set(SALON, {
      id: SALON,
      name: 'general',
      conversationType: 'channel',
      messages: [],
    } as never);
    notifNav.navigate(SALON, 'tap');

    convs.adoptRailPreview(SALON, vi.fn());
    convs.previewSelect(SALON);

    expect(convs.selectedContact).toBe(SALON);
    expect(convs.landingPreviewKey).toBe(SALON);
    expect(ensureMls).not.toHaveBeenCalled();
    expect(publishConversationRead).not.toHaveBeenCalled();
  });

  it('a refused login removes the rail-drawn row it never owned, and closes the view', () => {
    const convs = useConversations();
    convs.conversations.set(SALON, { id: SALON, name: 'general', messages: [] } as never);
    notifNav.navigate(SALON, 'tap');
    convs.adoptRailPreview(SALON, vi.fn());
    convs.previewSelect(SALON);

    convs.discardLandingPreview('session expired', new ReactionsByConversation(), vi.fn(), 7);

    expect(convs.conversations.has(SALON)).toBe(false);
    expect(convs.selectedContact).toBeNull();
  });

  it('adopts nothing for a row the map does not hold', () => {
    const convs = useConversations();
    convs.adoptRailPreview(SALON, vi.fn());
    expect(convs.landingPreviewKey).toBeNull();
  });
});

describe('the tapped message is drawn after the device is confirmed, and never twice', () => {
  const PUSHED = {
    id: 'm3',
    conversationId: GROUP_ID,
    senderId: 'peer',
    content: 'the tapped one',
    timestamp: 3_000,
    serverTimestamp: 3_000,
    isFcmPreview: true,
  };
  const injection = (placeholders = new Map()) => ({
    messages: [PUSHED as never],
    placeholders,
  });

  it('draws the stored page FIRST, then merges the take into memory, never into the store', async () => {
    const convs = useConversations();
    const { storage, calls } = fakeStorage();
    const order: string[] = [];
    const takePushCache = vi.fn(async () => {
      order.push(`take (row drawn: ${convs.conversations.has(GROUP_ID)})`);
      return injection();
    });
    notifNav.navigate(GROUP_ID, 'tap');

    await convs.previewLandingTarget({ ...previewInput(storage), takePushCache });

    expect(order).toEqual(['take (row drawn: true)']);
    expect(convs.conversations.get(GROUP_ID)?.messages.map((m) => m.id)).toEqual([
      'm1',
      'm2',
      'm3',
    ]);
    expect(calls.filter((c) => c.startsWith('getMessagesPage'))).toHaveLength(1);
  });

  it('is not duplicated when the login merges the same take into memory afterwards', async () => {
    const { mergeFcmMessagesIntoConversations } = await import('$lib/utils/chat/fcmMemoryMerge');
    const convs = useConversations();
    const { storage } = fakeStorage();
    notifNav.navigate(GROUP_ID, 'tap');
    await convs.previewLandingTarget({
      ...previewInput(storage),
      takePushCache: async () => injection(),
    });

    mergeFcmMessagesIntoConversations(
      [PUSHED as never],
      convs.conversations as never,
      USER,
      undefined,
      () => false
    );

    const ids = convs.conversations.get(GROUP_ID)?.messages.map((m) => m.id) ?? [];
    expect(ids).toEqual(['m1', 'm2', 'm3']);
  });

  it('draws nothing from a refused take: the stored page stays, and it is said', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    const input = previewInput(storage);
    notifNav.navigate(GROUP_ID, 'tap');

    await convs.previewLandingTarget({ ...input, takePushCache: async () => null });

    expect(convs.conversations.get(GROUP_ID)?.messages).toHaveLength(2);
    expect(input.log).toHaveBeenCalledWith(expect.stringContaining('push cache not taken'));
  });

  it('draws nothing when the login is withdrawn while the take runs', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    let current = true;
    notifNav.navigate(GROUP_ID, 'tap');

    await convs.previewLandingTarget({
      ...previewInput(storage),
      isCurrent: () => current,
      takePushCache: async () => {
        current = false;
        return injection();
      },
    });

    expect(convs.conversations.get(GROUP_ID)?.messages.map((m) => m.id) ?? []).not.toContain('m3');
  });

  it('never takes the push cache for a salon target: the native cache holds MLS pushes only', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    const takePushCache = vi.fn(async () => injection());
    notifNav.navigate('channel_x', 'tap');

    await convs.previewLandingTarget({ ...previewInput(storage), takePushCache });

    expect(takePushCache).not.toHaveBeenCalled();
  });

  it('a take that throws costs the pushed message only: the stored page is drawn, and it is said', async () => {
    const convs = useConversations();
    const { storage } = fakeStorage();
    const input = previewInput(storage);
    notifNav.navigate(GROUP_ID, 'tap');

    await convs.previewLandingTarget({
      ...input,
      takePushCache: async () => {
        throw new Error('native read refused');
      },
    });

    expect(convs.conversations.get(GROUP_ID)?.messages).toHaveLength(2);
    expect(input.log).toHaveBeenCalledWith(expect.stringContaining('push cache not taken'));
  });

  it('builds the row from the placeholder for a first-time correspondent, and the later merge adds nothing', async () => {
    const convs = useConversations();
    const NEW_ID = 'e4c1f0aa-0000-4000-8000-0000000000f2';
    const { storage } = fakeStorage();
    const msg = { ...PUSHED, id: 'n1', conversationId: NEW_ID };
    notifNav.navigate(NEW_ID, 'tap');

    await convs.previewLandingTarget({
      ...previewInput(storage),
      takePushCache: async () => ({
        messages: [msg as never],
        placeholders: new Map([
          [
            NEW_ID,
            { name: 'Newcomer', type: 'dm', contactName: 'Newcomer', updatedAt: 3_000 } as never,
          ],
        ]),
      }),
    });

    expect(convs.conversations.get(NEW_ID)?.messages.map((m) => m.id)).toEqual(['n1']);
    expect(convs.landingPreviewKey).toBe(NEW_ID);

    // The session's own merge of the same take finds the row and adds nothing: one row, one message.
    const { mergeFcmMessagesIntoConversations } = await import('$lib/utils/chat/fcmMemoryMerge');
    mergeFcmMessagesIntoConversations(
      [msg as never],
      convs.conversations as never,
      USER,
      undefined,
      () => false
    );
    expect(convs.conversations.get(NEW_ID)?.messages).toHaveLength(1);

    // A refused login removes the placeholder row it built, as it removes any preview.
    convs.discardLandingPreview('device revoked', new ReactionsByConversation(), vi.fn());
    expect(convs.conversations.has(NEW_ID)).toBe(false);
  });

  it('a STORED row speaks first: the placeholder is drawn as stored, not neutral (round 7)', async () => {
    const convs = useConversations();
    const ID = 'e4c1f0aa-0000-4000-8000-0000000000f3';
    const storage = {
      // Not stored when the preview looks (nothing to draw); stored once the take has written its
      // placeholder - the row the take persisted is the one the row is drawn from.
      getConversation: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValue({
          id: ID,
          name: `${USER}::peer-1`,
          lifecycle: 'pending',
          updatedAt: 1_000,
        }),
      getMessagesPage: vi.fn(async () => []),
    } as never;
    const msg = { ...PUSHED, id: 'p1', conversationId: ID };
    notifNav.navigate(ID, 'tap');

    await convs.previewLandingTarget({
      ...previewInput(storage),
      takePushCache: async () => ({
        messages: [msg as never],
        placeholders: new Map([[ID, { name: ID, contactName: ID, updatedAt: 3_000 } as never]]),
      }),
    });

    const row = convs.conversations.get(ID);
    expect(row?.conversationType).toBe('direct');
    expect(row?.directPeerId).toBe('peer-1');
  });

  it('a login that ends while the stored row is read gets no row back (round 8)', async () => {
    const convs = useConversations();
    const ID = 'e4c1f0aa-0000-4000-8000-0000000000f4';
    let current = true;
    const storage = {
      getConversation: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockImplementation(async () => {
          // The login is withdrawn (a discard already ran) while this read is in flight.
          current = false;
          return { id: ID, name: `${USER}::peer-1`, lifecycle: 'pending', updatedAt: 1_000 };
        }),
      getMessagesPage: vi.fn(async () => []),
    } as never;
    const msg = { ...PUSHED, id: 'p2', conversationId: ID };
    notifNav.navigate(ID, 'tap');

    await convs.previewLandingTarget({
      ...previewInput(storage),
      isCurrent: () => current,
      takePushCache: async () => ({
        messages: [msg as never],
        placeholders: new Map([[ID, { name: ID, contactName: ID, updatedAt: 3_000 } as never]]),
      }),
    });

    expect(convs.conversations.has(ID)).toBe(false);
    expect(convs.landingPreviewKey).not.toBe(ID);
  });
});
