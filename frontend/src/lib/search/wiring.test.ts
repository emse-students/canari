// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE SEARCH CAN MOUNT BEFORE THE SESSION ID IS KNOWN (a cold load on the home page). The account is
 * read when a section asks, never once at mount: a search that captured an empty id at mount kept
 * the stored conversations and the message index disabled for the rest of its opening.
 */
const session = vi.hoisted(() => ({
  userId: null as string | null,
  isLoggedIn: false,
  storage: null as unknown,
  deviceKeyB64: null as string | null,
}));
const saved = vi.hoisted(() => ({ id: null as string | null }));
const readStored = vi.hoisted(() => vi.fn(async (_uid: string) => [] as unknown[]));
const directory = vi.hoisted(() => vi.fn());
const blocks = vi.hoisted(() => vi.fn(async () => [] as { userId: string }[]));

vi.mock('$lib/profile/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/profile/api')>()),
  searchDirectory: directory,
}));
const feed = vi.hoisted(() => vi.fn(async (_opts: unknown) => [] as unknown[]));
vi.mock('$lib/associations/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/associations/api')>()),
  listAggregatedCalendarFeed: feed,
}));
vi.mock('$lib/users/blocks', () => ({ listBlockedUsers: blocks }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/paths', () => ({ resolve: (p: string) => p }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalSession: session,
  globalConvs: { conversations: new Map(), conversationsRestored: false },
  globalChannels: { channelWorkspaces: [] },
}));
vi.mock('$lib/stores/user', () => ({
  getSavedUserId: () => saved.id,
  currentUserId: () => session.userId,
  getSavedDisplayName: () => null,
}));
vi.mock('$lib/utils/chat/heldConversations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/heldConversations')>()),
  readStoredConversations: readStored,
}));

const { wireUniversalSearch, wireDiscussionsSearch } = await import('./wiring');

function discussions() {
  const wiring = wireUniversalSearch({ onStoreChanged: () => {}, onOpenEvent: () => {} });
  const provider = wiring.providers.find((p) => p.section === 'discussions');
  if (!provider) throw new Error('no discussions provider');
  return { wiring, provider };
}

beforeEach(() => {
  session.userId = null;
  session.isLoggedIn = false;
  saved.id = null;
  readStored.mockClear();
});

describe('wireUniversalSearch reads the account when a section asks', () => {
  it('reads no stored conversation while no account is known, and reads them once it is', async () => {
    const { wiring, provider } = discussions();
    await provider.search({ query: 'camille', limit: 3 });
    expect(readStored).not.toHaveBeenCalled();

    session.userId = 'u-1';
    await provider.search({ query: 'camille', limit: 3 });
    expect(readStored).toHaveBeenCalledTimes(1);
    expect(readStored).toHaveBeenCalledWith('u-1');

    await provider.search({ query: 'camille', limit: 3 });
    expect(readStored).toHaveBeenCalledTimes(1);
    wiring.close();
  });

  it('keeps the first account it saw: another one signed in later reads that one, not its own', async () => {
    saved.id = 'u-1';
    const { wiring, provider } = discussions();
    await provider.search({ query: 'camille', limit: 3 });
    session.userId = 'u-2';
    await provider.search({ query: 'camille', limit: 3 });
    expect(readStored.mock.calls.every(([uid]) => uid === 'u-1')).toBe(true);
    wiring.close();
  });
});

describe('wireUniversalSearch events read', () => {
  it('asks the agenda for SESSIONS, naming its mode (the server default is going away)', async () => {
    const { wireUniversalSearch } = await import('./wiring');
    const wiring = wireUniversalSearch({ onStoreChanged: () => {}, onOpenEvent: () => {} });
    const events = wiring.providers.find((p) => p.section === 'events')!;
    await events.search({ query: 'gala', limit: 3 });
    expect(feed).toHaveBeenCalledWith(expect.objectContaining({ occurrences: true }));
    wiring.close();
  });
});

describe('wireDiscussionsSearch people: who already has a direct conversation', () => {
  const row = (id: string, peer: string, lifecycle: string, type = 'direct') => ({
    meta: { id, name: peer, lifecycle, updatedAt: 0 },
    contactId: peer,
    displayName: peer,
    displayNameResolved: true,
    unnamedGroup: false,
    conversationType: type,
    isReady: lifecycle === 'active',
    unreadCount: 0,
    imageMediaId: null,
    order: { id, messages: [], lastMessageAt: 0, hasRealMessage: true },
  });
  const user = (id: string) => ({
    id,
    displayName: id,
    promo: null,
    formation: null,
    campus: null,
    cursus: [],
    posts: [],
    bio: null,
  });

  it('hides live direct peers and blocked accounts; a retired or group row hides nobody', async () => {
    session.userId = 'me';
    readStored.mockResolvedValue([
      row('c1', 'live-peer', 'active'),
      row('c2', 'pending-peer', 'pending'),
      row('c3', 'retired-peer', 'removed'),
      row('c4', 'group-member', 'active', 'group'),
    ]);
    blocks.mockResolvedValue([{ userId: 'blocked-peer' }]);
    directory.mockResolvedValue({
      total: 6,
      users: [
        'live-peer',
        'pending-peer',
        'retired-peer',
        'group-member',
        'blocked-peer',
        'new',
      ].map(user),
    });
    const start = vi.fn();
    const wiring = wireDiscussionsSearch(() => {}, start);
    const answer = await wiring.people!.search({ query: 'pe', limit: 8 });
    expect(answer.hits.map((h) => h.key)).toEqual(['retired-peer', 'group-member', 'new']);
    answer.hits[0].open!();
    expect(start).toHaveBeenCalledWith('retired-peer');
    wiring.close();
    readStored.mockResolvedValue([]);
    blocks.mockResolvedValue([]);
  });
});

describe('wireDiscussionsSearch opening a conversation hit', () => {
  const stored = {
    meta: { id: 'c1', name: 'Matias', lifecycle: 'active', updatedAt: 0 },
    contactId: 'matias',
    displayName: 'Matias',
    displayNameResolved: true,
    unnamedGroup: false,
    conversationType: 'direct',
    isReady: true,
    unreadCount: 0,
    imageMediaId: null,
    order: { id: 'c1', messages: [], lastMessageAt: 0, hasRealMessage: true },
  };

  async function hit(openInPlace?: (id: string, messageId?: string) => boolean) {
    session.userId = 'me';
    readStored.mockResolvedValue([stored]);
    const wiring = wireDiscussionsSearch(() => {}, vi.fn(), openInPlace);
    const answer = await wiring.provider.search({ query: 'mat', limit: 8 });
    const found = answer.hits.find((h) => h.key === 'conversation/c1');
    if (!found?.open) throw new Error('no openable conversation hit');
    return { wiring, open: found.open };
  }

  it('hands the open to the page when it holds the conversation: no pending ask is stored', async () => {
    sessionStorage.clear();
    const inPlace = vi.fn(() => true);
    const { wiring, open } = await hit(inPlace);
    open();
    expect(inPlace).toHaveBeenCalledWith('c1', undefined);
    expect(sessionStorage.length).toBe(0);
    wiring.close();
    readStored.mockResolvedValue([]);
  });

  it('falls back to the landing (a pending ask) when the page does not hold it', async () => {
    sessionStorage.clear();
    const { wiring, open } = await hit(() => false);
    open();
    expect(sessionStorage.length).toBeGreaterThan(0);
    wiring.close();
    readStored.mockResolvedValue([]);
  });
});
