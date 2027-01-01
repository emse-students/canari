// @vitest-environment happy-dom
/**
 * THE LOCAL HALF OF THE STARTUP LOAD (design local-ready-boot-design.md 2.3, 2.4 and tests 3 to 6):
 * the store read, the stubs and the stored pages with NO network and NO MLS call, behind the session's
 * generation, after the landing preview, holding back the fold candidates - and a network half that
 * merges into what it left.
 */
import { SvelteMap } from 'svelte/reactivity';
import type { ConversationMeta, IStorage, StoredMessage } from '$lib/db/types';
import type { Conversation } from '$lib/types';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';
import { decideAbsentGroupFate } from './groupLifecycle';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: {},
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));
// The identity priming is a network read (`users/batch`): counted, never sent.
vi.mock('$lib/utils/users/primeIdentities', () => ({ primeIdentities: vi.fn() }));
// The replay is the WASM half: not what is under test.
vi.mock('$lib/utils/chat/history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/chat/history')>();
  return { ...actual, replayConversationHistory: vi.fn(async () => undefined) };
});

const { loadLocalConversations, loadNetworkConversations, loadExistingConversations } =
  await import('./conversations');
const { registerFollowingOutbox } = await import('../../../test/groupFollowerFakes');

const ME = 'a11ce000-0000-4000-8000-000000000000';
const PEER = 'b0b00000-0000-4000-8000-000000000000';
/** The LOWER id of a crossed pair: the one a fold keeps. */
const LOW = '10000000-0000-4000-8000-00000000000a';
const HIGH = 'f0000000-0000-4000-8000-00000000000b';
const SOLO = 'c0000000-0000-4000-8000-00000000000c';

let unregisterOutbox: () => void = () => undefined;
beforeEach(() => {
  unregisterOutbox = registerFollowingOutbox();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  unregisterOutbox();
  vi.restoreAllMocks();
});

const direct = (id: string, updatedAt: number, peer = PEER): ConversationMeta => ({
  id,
  name: `${ME}::${peer}`,
  lifecycle: 'active',
  updatedAt,
});
const group = (id: string, updatedAt: number): ConversationMeta => ({
  id,
  name: `Group ${id.slice(0, 4)}`,
  lifecycle: 'active',
  updatedAt,
});

/** A store holding `metas` (mutated by a fold's delete) with `pages` of stored messages per id. */
function makeStorage(metas: ConversationMeta[], pages: Record<string, string[]> = {}) {
  const rows = [...metas];
  const messages = new Map<string, StoredMessage>();
  for (const [conv, ids] of Object.entries(pages)) {
    ids.forEach((id, i) =>
      messages.set(id, {
        id,
        conversationId: conv,
        senderId: PEER,
        content: id,
        timestamp: i + 1,
      } as StoredMessage)
    );
  }
  const storage = {
    getConversations: vi.fn(async () => [...rows]),
    saveConversation: vi.fn(async () => {}),
    deleteConversation: vi.fn(async (id: string) => {
      const at = rows.findIndex((r) => r.id === id);
      if (at >= 0) rows.splice(at, 1);
    }),
    getMessagesPage: vi.fn(async (conv: string) =>
      [...messages.values()].filter((m) => m.conversationId === conv)
    ),
    getMessages: vi.fn(async (conv: string) =>
      [...messages.values()].filter((m) => m.conversationId === conv)
    ),
    saveMessages: vi.fn(async () => {}),
    moveMessages: vi.fn(async () => ({ moved: [], alreadyThere: [], kept: [] })),
    countMessages: vi.fn(async () => 0),
    deleteMessagesForConversation: vi.fn(async () => {}),
  };
  return { storage: storage as unknown as IStorage, spy: storage, rows };
}

/** The MLS client: every call counted, `getUserGroups` answering the test's list (or refusing). */
function makeMls(
  serverGroups: Array<{ groupId: string; isGroup: boolean }> | 'offline',
  held: string[]
) {
  return {
    getUserGroups: vi.fn(async () => {
      if (serverGroups === 'offline') throw new TypeError('Failed to fetch');
      return serverGroups.map((g) => ({ ...g, name: '' }));
    }),
    getConversationKind: vi.fn(async () => ({ state: 'absent' as const })),
    getGroupMemberIdentities: vi.fn(async () => [ME, PEER]),
    getLocalGroups: vi.fn(() => held),
    deleteGroupOnServer: vi.fn(async () => {}),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    heldGroupsKnown: vi.fn(() => true),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
    isDistributionGroup: vi.fn(() => false),
    notifyConversationRowsSeeded: vi.fn(),
  };
}

function ctxOf(
  storage: IStorage,
  mls: ReturnType<typeof makeMls>,
  conversations: SvelteMap<string, Conversation>,
  extra: Record<string, unknown> = {}
) {
  return {
    storage,
    mlsService: mls,
    conversations,
    messageReactions: new ReactionsByConversation(),
    userId: ME,
    deviceKeyB64: 'k',
    historyBaseUrl: 'https://example.invalid',
    archivedConversationIds: [],
    onArchivedIdsChange: vi.fn(),
    log: vi.fn(),
    preserveMessagesOf: null,
    ...extra,
  } as never;
}

/** Records the size of the map after every write, to read "no empty frame" off it. */
function watchSizes(map: SvelteMap<string, Conversation>): number[] {
  const sizes: number[] = [];
  const set = map.set.bind(map);
  const del = map.delete.bind(map);
  map.set = (k, v) => {
    const r = set(k, v);
    sizes.push(map.size);
    return r;
  };
  map.delete = (k) => {
    const r = del(k);
    sizes.push(map.size);
    return r;
  };
  return sizes;
}

describe('the local half: no network, no MLS, behind the generation', () => {
  it('reads the store and the stored pages without one call to the MLS client', async () => {
    const { storage } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1', 'm2'] });
    const mls = makeMls([], []);
    const conversations = new SvelteMap<string, Conversation>();
    const result = await loadLocalConversations(ctxOf(storage, mls, conversations));
    expect(result).not.toBeNull();
    expect([...conversations.keys()]).toEqual([SOLO]);
    expect(conversations.get(SOLO)?.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    for (const [name, fn] of Object.entries(mls)) {
      expect(fn, `the local half called mlsService.${name}`).not.toHaveBeenCalled();
    }
  });

  // TEST 3
  it('a load that resolves after its generation was retired writes nothing', async () => {
    const { storage, spy } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1'] });
    let current = true;
    spy.getConversations.mockImplementation(async () => {
      // The session ends while the store is being read.
      current = false;
      return [group(SOLO, 5)];
    });
    const conversations = new SvelteMap<string, Conversation>();
    const result = await loadLocalConversations(
      ctxOf(storage, makeMls([], []), conversations, { isCurrent: () => current })
    );
    expect(result).toBeNull();
    expect(conversations.size).toBe(0);
    expect(spy.getMessagesPage).not.toHaveBeenCalled();
  });

  it('a session that ends while the stored pages are read leaves no merged page behind', async () => {
    const { storage, spy } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1'] });
    let current = true;
    spy.getMessagesPage.mockImplementation(async () => {
      current = false;
      return [{ id: 'm1', conversationId: SOLO, senderId: PEER, content: 'm1', timestamp: 1 }];
    });
    const conversations = new SvelteMap<string, Conversation>();
    const result = await loadLocalConversations(
      ctxOf(storage, makeMls([], []), conversations, { isCurrent: () => current })
    );
    expect(result).toBeNull();
    expect(conversations.get(SOLO)?.messages ?? []).toEqual([]);
  });

  // TEST 6
  it('waits for the landing preview BEFORE it reads or writes anything', async () => {
    const { storage, spy } = makeStorage([group(SOLO, 5)]);
    const conversations = new SvelteMap<string, Conversation>();
    let release!: () => void;
    const preview = new Promise<void>((done) => (release = done));
    const load = loadLocalConversations(ctxOf(storage, makeMls([], []), conversations), {
      after: preview,
    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(
      spy.getConversations,
      'the store was read while the preview was open'
    ).not.toHaveBeenCalled();
    expect(conversations.size).toBe(0);
    release();
    await load;
    expect(spy.getConversations).toHaveBeenCalledTimes(1);
    expect([...conversations.keys()]).toEqual([SOLO]);
  });
});

describe('the fold hold-back and the merge (tests 4 and 5)', () => {
  it('a crossed pair shows NO row at localReady and ends as ONE row, on the live map', async () => {
    // Recency keeps the LOWEST id: the fold is allowed.
    const { storage } = makeStorage([direct(LOW, 200), direct(HIGH, 100)]);
    const mls = makeMls(
      [
        { groupId: LOW, isGroup: false },
        { groupId: HIGH, isGroup: false },
      ],
      [LOW, HIGH]
    );
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    expect(local?.heldBack.size).toBe(2);
    expect([...conversations.keys()], 'the list showed a row of the pair before the fold').toEqual(
      []
    );
    await loadNetworkConversations(ctx, local!);
    expect([...conversations.keys()]).toEqual([LOW]);
  });

  it('a message stored between localReady and mlsReady shows offline: the skipped replay re-reads the page', async () => {
    const { storage, spy } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1'] });
    const mls = makeMls('offline', [SOLO]);
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    expect(conversations.get(SOLO)?.messages.map((m) => m.id)).toEqual(['m1']);
    // The link is KNOWN down (the replay is skipped, nothing else reloads the page).
    connectivity.reset();
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerUnreachable('test');
    expect(connectivity.isOffline).toBe(true);
    // Another tab or a native drain stores m2 before the network half runs; the link is down.
    spy.getMessagesPage.mockImplementation(async () => [
      { id: 'm1', conversationId: SOLO, senderId: PEER, content: 'm1', timestamp: 1 },
      { id: 'm2', conversationId: SOLO, senderId: PEER, content: 'm2', timestamp: 2 },
    ]);
    await loadNetworkConversations(ctx, local!);
    expect(
      conversations.get(SOLO)?.messages.map((m) => m.id),
      'a message stored since localReady stayed off the list'
    ).toEqual(['m1', 'm2']);
    connectivity.reset();
  });

  it('a stored page that fails to read publishes no count for a retired generation', async () => {
    const { storage, spy } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1'] });
    let current = true;
    spy.getMessagesPage.mockImplementation(async () => {
      current = false;
      throw new Error('store closed');
    });
    const conversations = new SvelteMap<string, Conversation>();
    const result = await loadLocalConversations(
      ctxOf(storage, makeMls([], []), conversations, { isCurrent: () => current })
    );
    expect(result?.published.has(SOLO), 'a retired load published a count').toBe(false);
  });

  it('a held-back row on the map that the fold merges AWAY leaves the map (the fold only deletes store rows)', async () => {
    const { storage } = makeStorage([direct(LOW, 200), direct(HIGH, 100)]);
    const mls = makeMls(
      [
        { groupId: LOW, isGroup: false },
        { groupId: HIGH, isGroup: false },
      ],
      [LOW, HIGH]
    );
    const conversations = new SvelteMap<string, Conversation>();
    // The landing preview drew the row the fold is about to merge into its twin.
    conversations.set(HIGH, { id: HIGH, name: HIGH, messages: [] } as never);
    const ctx = ctxOf(storage, mls, conversations, { preserveMessagesOf: HIGH });
    const local = await loadLocalConversations(ctx);
    expect(conversations.has(HIGH)).toBe(true);
    await loadNetworkConversations(ctx, local!);
    expect([...conversations.keys()], 'the folded-away row stayed on the map').toEqual([LOW]);
  });

  it('on a HOLD both rows are on the live map after the network half', async () => {
    // Recency keeps the HIGHER id: the fold decides nothing, and both rows must show.
    const { storage } = makeStorage([direct(LOW, 100), direct(HIGH, 200)]);
    const mls = makeMls(
      [
        { groupId: LOW, isGroup: false },
        { groupId: HIGH, isGroup: false },
      ],
      [LOW, HIGH]
    );
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    expect(conversations.size).toBe(0);
    await loadNetworkConversations(ctx, local!);
    expect([...conversations.keys()].sort()).toEqual([LOW, HIGH].sort());
  });

  it('with the server list offline both rows still show, written before any network step can throw', async () => {
    const { storage } = makeStorage([direct(LOW, 200), direct(HIGH, 100)]);
    const mls = makeMls('offline', [LOW, HIGH]);
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    await loadNetworkConversations(ctx, local!);
    expect([...conversations.keys()].sort()).toEqual([LOW, HIGH].sort());
  });

  it('a fold that THROWS still writes every row, then fails the restore', async () => {
    const { storage } = makeStorage([direct(LOW, 200), direct(HIGH, 100)]);
    const mls = makeMls(
      [
        { groupId: LOW, isGroup: false },
        { groupId: HIGH, isGroup: false },
      ],
      [LOW, HIGH]
    );
    // The one call of the fold no inner `catch` answers for.
    mls.getLocalGroups.mockImplementation(() => {
      throw new Error('tree unreadable');
    });
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    await expect(loadNetworkConversations(ctx, local!)).rejects.toThrow('tree unreadable');
    expect([...conversations.keys()].sort()).toEqual([LOW, HIGH].sort());
  });

  it('a held-back row already on the map (the landing target) stays, and a second restore never deletes it', async () => {
    const { storage } = makeStorage([direct(LOW, 100), direct(HIGH, 200)]);
    const mls = makeMls('offline', [LOW, HIGH]);
    const conversations = new SvelteMap<string, Conversation>();
    // The landing preview drew the HIGH row before the restore.
    conversations.set(HIGH, { id: HIGH, name: HIGH, messages: [] } as never);
    const ctx = ctxOf(storage, mls, conversations, { preserveMessagesOf: HIGH });
    const local = await loadLocalConversations(ctx);
    expect(conversations.has(HIGH), 'the landing target held back was pruned').toBe(true);
    await loadNetworkConversations(ctx, local!);
    expect([...conversations.keys()].sort()).toEqual([LOW, HIGH].sort());
    // A second restore (a Welcome mid-session): both rows are open and held back, none may go.
    const again = await loadLocalConversations(ctx);
    expect(again?.heldBack.size).toBe(2);
    expect([...conversations.keys()].sort()).toEqual([LOW, HIGH].sort());
  });

  it('the union of a stored and a server list never shows an empty frame, and the merge removes nothing', async () => {
    const STORED_ONLY = 'd0000000-0000-4000-8000-00000000000d';
    const { storage } = makeStorage([group(SOLO, 5), group(STORED_ONLY, 4)], {
      [SOLO]: ['m1'],
    });
    // The server lists SOLO and a group this device has no row for.
    const mls = makeMls(
      [
        { groupId: SOLO, isGroup: true },
        { groupId: 'e0000000-0000-4000-8000-00000000000e', isGroup: true },
      ],
      [SOLO]
    );
    const conversations = new SvelteMap<string, Conversation>();
    const sizes = watchSizes(conversations);
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    const afterLocal = sizes.length;
    expect([...conversations.keys()].sort()).toEqual([SOLO, STORED_ONLY].sort());
    await loadNetworkConversations(ctx, local!);
    // NO EMPTY FRAME once the first row was drawn.
    expect(
      Math.min(...sizes.slice(afterLocal - 1)),
      'the map emptied during the network half'
    ).toBeGreaterThan(0);
    // A row absent on the server is NOT removed by the merge (it owns no removal)...
    expect(conversations.has(STORED_ONLY)).toBe(true);
    // ...its removal belongs to discovery, which purges on a confirmed absence and keeps on doubt.
    expect(
      decideAbsentGroupFate({
        lifecycle: 'active',
        serverStatus: { kind: 'absent' },
        isStillUserMember: null,
      }).action
    ).toBe('purge');
    expect(
      decideAbsentGroupFate({
        lifecycle: 'active',
        serverStatus: { kind: 'unknown' },
        isStillUserMember: null,
      }).action
    ).toBe('keep');
  });

  // TEST 5
  it('the network half sets only the rows it changed', async () => {
    const { storage } = makeStorage([group(SOLO, 5), group(HIGH, 4)], {
      [SOLO]: ['m1', 'm2'],
      [HIGH]: ['h1'],
    });
    const mls = makeMls(
      [
        { groupId: SOLO, isGroup: true },
        { groupId: HIGH, isGroup: true },
      ],
      [SOLO, HIGH]
    );
    const conversations = new SvelteMap<string, Conversation>();
    const ctx = ctxOf(storage, mls, conversations);
    const local = await loadLocalConversations(ctx);
    const sets: string[] = [];
    const set = conversations.set.bind(conversations);
    conversations.set = (k, v) => {
      sets.push(k);
      return set(k, v);
    };
    await loadNetworkConversations(ctx, local!);
    expect(sets, 'the merge rewrote rows it had nothing to change in').toEqual([]);
  });

  it('the composition of the two halves equals the old single load', async () => {
    const { storage } = makeStorage([group(SOLO, 5)], { [SOLO]: ['m1'] });
    const conversations = new SvelteMap<string, Conversation>();
    await loadExistingConversations(ctxOf(storage, makeMls([], []), conversations));
    expect(conversations.get(SOLO)?.messages.map((m) => m.id)).toEqual(['m1']);
  });
});
