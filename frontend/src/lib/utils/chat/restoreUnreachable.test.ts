// @vitest-environment happy-dom
/**
 * A RESTORE WHOSE SERVER GOT NO ANSWER STOPS ITS CATCH-UP; ONE THAT GOT AN ANSWER KEEPS IT.
 *
 * Measured on production (`1.5.1`, a phone at a cold start with no network): the history batch got
 * no answer, each of 125 conversations then replayed its own page and took the mailbox barrier, and
 * 125 history reads plus 125 pulls left within one second, every one failing. A transport failure is
 * a fact about the link, so it stops the archive replays for the pass; a refusal is an answer about
 * some groups, and those groups still read their own page.
 */
import { SvelteMap } from 'svelte/reactivity';
import type { Conversation } from '$lib/types';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  globalMessaging: { isMessageCatchupActive: false, resetMessageCatchupState: vi.fn() },
  globalSession: {},
  globalConvs: {},
  globalChannels: {},
  globalNotifs: {},
  appendLog: vi.fn(),
}));

const replay = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('./history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./history')>()),
  replayConversationHistory: replay,
}));

import { loadExistingConversations } from './conversations';

const STORED = {
  id: 'stored-1',
  conversationId: 'g-1',
  senderId: 'bob',
  content: 'from yesterday',
  timestamp: 1_000,
};

function mls(overrides: Record<string, unknown> = {}) {
  return {
    getLocalGroups: vi.fn(() => []),
    heldGroupsKnown: vi.fn(() => true),
    getUserGroups: vi.fn(async () => []),
    fetchHistoryBatch: vi.fn(async () => new Map()),
    notifyConversationsRestored: vi.fn(),
    notifyConversationRowsSeeded: vi.fn(),
    beginBulkIngest: vi.fn(),
    endBulkIngest: vi.fn(),
    persistCheckpoint: vi.fn(async () => {}),
    isDistributionGroup: vi.fn(() => false),
    getDismissedGroups: vi.fn(async () => ({ kind: 'listed' as const, groupIds: [] })),
    ...overrides,
  };
}

function restore(
  conversations: SvelteMap<string, Conversation>,
  service: ReturnType<typeof mls>,
  onArchiveReplaysSkipped: (ids: string[]) => void = vi.fn(),
  log: (line: string) => void = vi.fn(),
  secondLifecycle = 'active'
) {
  return loadExistingConversations({
    onArchiveReplaysSkipped,
    storage: {
      getConversations: vi.fn(async () => [
        { id: 'g-1', name: 'Equipe', lifecycle: 'active' },
        { id: 'g-2', name: 'Autre', lifecycle: secondLifecycle },
      ]),
      saveConversation: vi.fn(async () => {}),
      getMessagesPage: vi.fn(async (id: string) => (id === 'g-1' ? [STORED] : [])),
      deleteMessagesForConversation: vi.fn(async () => {}),
      getMessages: vi.fn(async () => []),
      deleteConversation: vi.fn(async () => {}),
    },
    mlsService: service,
    conversations,
    messageReactions: new ReactionsByConversation(),
    userId: 'u1',
    deviceKeyB64: 'k',
    archivedConversationIds: [],
    historyBaseUrl: '',
    onArchivedIdsChange: vi.fn(),
    log,
  } as never);
}

describe('the restore against a server that got no answer', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    replay.mockClear();
    connectivity.reset();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    connectivity.reset();
  });

  /** What the real delivery API does on no answer: tells the store, then throws (typed). */
  const noAnswer = (e: unknown) => {
    connectivity.notifyServerUnreachable('test');
    throw e;
  };

  it('skips every archive replay when the batch got no answer, says so once, and hands them on', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({
      // Held: the batch primes only the groups the replay would walk.
      getLocalGroups: vi.fn(() => ['g-1', 'g-2']),
      fetchHistoryBatch: vi.fn(async () =>
        noAnswer(new TransportFailureError(new TypeError('Failed to fetch')))
      ),
    });
    const skipped = vi.fn();

    await restore(conversations, service, skipped);

    expect(replay).not.toHaveBeenCalled();
    // Owed to the next reconnect - the restore does not run again on its own.
    expect(skipped).toHaveBeenCalledExactlyOnceWith(['g-1', 'g-2']);
    // The local half still ran: the stored page is on the row.
    expect(conversations.get('g-1')?.messages.map((m) => m.id)).toEqual(['stored-1']);
    const lines = warn.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      lines.filter((l: string) => l.includes('[CATCHUP] the server got no answer'))
    ).toHaveLength(1);
  });

  it('does not even send the batch when the group list got no answer', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({
      getUserGroups: vi.fn(async () =>
        noAnswer(new TransportFailureError('error sending request for url (...)'))
      ),
    });

    await restore(conversations, service);

    expect(service.fetchHistoryBatch).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
  });

  it('primes the batch only for the groups this device holds, and counts the ones it left out', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({ getLocalGroups: vi.fn(() => ['g-1']) });
    const log = vi.fn();

    await restore(conversations, service, vi.fn(), log);

    expect(service.fetchHistoryBatch).toHaveBeenCalledExactlyOnceWith([
      { groupId: 'g-1', afterStreamId: undefined },
    ]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        '0/1 group(s) primed in 1 request(s), 1 not asked (not held or removed)'
      )
    );
  });

  it('does not replay a removed row, nor prime a page for it', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({ getLocalGroups: vi.fn(() => ['g-1', 'g-2']) });

    await restore(conversations, service, vi.fn(), vi.fn(), 'removed');

    expect(service.fetchHistoryBatch).toHaveBeenCalledExactlyOnceWith([
      { groupId: 'g-1', afterStreamId: undefined },
    ]);
    expect(replay.mock.calls.map((call) => (call as unknown as [{ id: string }])[0].id)).toEqual([
      'g-1',
    ]);
  });

  it('walks nothing while the held set is unknown, and says so once at error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({ heldGroupsKnown: vi.fn(() => false) });

    await restore(conversations, service);

    expect(service.fetchHistoryBatch).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
    const lines = error.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines.filter((l: string) => l.includes('held: unknown'))).toHaveLength(1);
    // The stored page is still drawn: only the archive walk is withheld.
    expect(conversations.get('g-1')?.messages.map((m) => m.id)).toEqual(['stored-1']);
    error.mockRestore();
  });

  it('keeps the per-group replay for groups a chunk left out on an ANSWER', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    // A refused chunk: the batch resolves, its groups absent from the map.
    const service = mls();

    await restore(conversations, service);

    expect(replay).toHaveBeenCalledTimes(2);
    expect(replay.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id).sort()).toEqual([
      'g-1',
      'g-2',
    ]);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('[CATCHUP] the server'));
  });

  // Weak-network audit: the link drops WITH the pass running, after the batch answered.
  it('stops at the conversation that finds the link known down, owes the rest, says it once', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls();
    const skipped = vi.fn();
    // The first replay's history read gets no answer: it tells the store (twice - one stall is not
    // an outage) and returns its empty page, as the real delivery API does.
    replay.mockImplementationOnce(async () => {
      connectivity.notifyServerUnreachable('test');
      connectivity.notifyServerUnreachable('test');
      return undefined;
    });

    await restore(conversations, service, skipped);

    expect(replay).toHaveBeenCalledTimes(1);
    expect(skipped).toHaveBeenCalledExactlyOnceWith(['g-2']);
    const lines = warn.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      lines.filter((l: string) => l.includes('[CATCHUP] the server got no answer'))
    ).toHaveLength(1);
  });

  // Review of #2726: ONE deadline on a slow but working link is not a link known down, and skipping
  // every replay on it would be a regression against the per-group path.
  it('keeps the per-group replay when the batch hit a deadline on a link not known down', async () => {
    const conversations = new SvelteMap<string, Conversation>();
    const service = mls({
      fetchHistoryBatch: vi.fn(async () => {
        throw new RequestDeadlineError('read', 30_000, 'POST', '/api/mls/history/batch', 0);
      }),
    });
    const skipped = vi.fn();
    expect(connectivity.isOffline).toBe(false);

    await restore(conversations, service, skipped);

    expect(replay).toHaveBeenCalledTimes(2);
    expect(skipped).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('[CATCHUP] the server'));
  });
});
