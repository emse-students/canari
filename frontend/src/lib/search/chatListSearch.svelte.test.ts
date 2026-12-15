import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serializeEnvelope } from '$lib/envelope';
import type { StoredMessage } from '$lib/db/types';
import type { HeldConversation } from '$lib/utils/chat/heldConversations';
import { LocalMessageIndex, discardLocalMessageIndex } from './localMessageIndex';
import { discussionsProvider } from './providers';
import { ChatListSearch } from './chatListSearch.svelte';
import type { DiscussionsWiring } from './wiring';
import type { SearchHit } from './types';
import { SERVER_PACE_MS } from './pacing';
import { TransportFailureError } from '$lib/utils/transportFailure';

/**
 * THE CHAT LIST'S FILTER FIELD runs the universal search's own Discussions provider: names first,
 * then message contents, on the device. These tests drive the REAL provider and index through the
 * field's state, so the ranking asserted is the one users get.
 */
afterEach(() => discardLocalMessageIndex('test teardown'));

function held(id: string, displayName: string, type: 'direct' | 'group' = 'direct') {
  return {
    meta: { id, name: displayName, lifecycle: 'active', updatedAt: 0 },
    contactId: type === 'direct' ? `peer-${id}` : '',
    displayName,
    displayNameResolved: true,
    unnamedGroup: false,
    conversationType: type,
    isReady: true,
    unreadCount: 0,
    imageMediaId: null,
    order: { id, messages: [], lastMessageAt: 0, hasRealMessage: true },
  } as HeldConversation;
}

/** Reads batches until the proof that nothing is left: what a reader who asks for more does. */ async function drain(
  index: LocalMessageIndex
): Promise<void> {
  for (let i = 0; i < 1000 && !index.exhausted; i++) await index.advance();
  await Promise.resolve();
}
const message = (conversationId: string, id: string, s: string, timestamp: number) =>
  ({
    id,
    conversationId,
    senderId: 'u-a',
    content: serializeEnvelope({ kind: 'text', text: s }),
    timestamp,
  }) as StoredMessage;

function field() {
  const conversations = [held('g-1', 'Gala'), held('g-2', 'Bureau', 'group')];
  const store = new Map([['g-2', [message('g-2', 'm-1', 'on prepare le gala', 5)]]]);
  const index = new LocalMessageIndex(
    {
      conversationIds: async () => conversations.map((c) => c.meta.id),
      readPage: async (id, limit, before) => {
        const all = [...(store.get(id) ?? [])].sort((a, b) => a.timestamp - b.timestamp);
        const upto = before ? all.filter((m) => m.timestamp < before.orderAt) : all;
        return upto.slice(-limit).map((m) => ({
          ...m,
          pageKey: { orderAt: m.timestamp, id: m.id, provisional: false },
        }));
      },
      readMessagesByIds: async (id, ids) =>
        (store.get(id) ?? []).filter((msg) => ids.includes(msg.id)),
    },
    () => {}
  );
  const close = vi.fn();
  const wire = vi.fn(async (): Promise<DiscussionsWiring> => ({
    provider: discussionsProvider({
      conversations: async () => conversations,
      index: () => index,
      selfLabels: () => ['notes'],
      open: () => {},
    }),
    close,
  }));
  return { search: new ChatListSearch(wire), wire, close, index };
}

/** Lets the pending search settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the chat list filter', () => {
  it('lists conversation NAMES before message contents while typing', async () => {
    const { search, index } = field();
    await drain(index);
    search.setQuery('gala');
    await settle();
    expect(search.active).toBe(true);
    expect(search.hits.map((h) => h.key)).toEqual(['conversation/g-1', 'message/g-2/m-1']);
  });

  it('keeps only the latest answer when an older one lands last', async () => {
    const answers: ((hits: SearchHit[]) => void)[] = [];
    const search = new ChatListSearch(async () => ({
      provider: {
        section: 'discussions',
        source: 'device',
        search: () => new Promise((resolve) => answers.push((hits) => resolve({ hits }))),
      },
      close: () => {},
    }));
    const hit = (title: string) => ({ key: title, title }) as SearchHit;
    search.setQuery('ga');
    await settle();
    search.setQuery('gal');
    await settle();
    expect(answers).toHaveLength(2);
    answers[1]([hit('second')]);
    await settle();
    answers[0]([hit('first')]);
    await settle();
    expect(search.hits.map((h) => h.title)).toEqual(['second']);
  });

  it('filters again at every keystroke', async () => {
    const { search, index } = field();
    await drain(index);
    search.setQuery('gala');
    search.setQuery('bure');
    await settle();
    expect(search.hits.map((h) => h.title)).toEqual(['Bureau']);
  });

  it('wires again on the next keystroke after a wiring that failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const ok = field();
    await drain(ok.index);
    const real = await ok.wire();
    const search = new ChatListSearch(async () => {
      if (++calls === 1) throw new Error('no store');
      return real;
    });
    search.setQuery('ga');
    await settle();
    expect(search.failed).toBe(true);
    search.setQuery('gala');
    await settle();
    expect(calls).toBe(2);
    expect(search.failed).toBe(false);
    expect(search.hits.length).toBeGreaterThan(0);
    search.clear();
    await settle();
    error.mockRestore();
  });

  it('re-asks when the index reads further, and does nothing after a clear', async () => {
    const calls: string[] = [];
    let notify = () => {};
    const search = new ChatListSearch(async (cb) => {
      notify = cb;
      return {
        provider: {
          section: 'discussions',
          source: 'device',
          search: async ({ query }) => {
            calls.push(query);
            return { hits: [] };
          },
        },
        close: () => {},
      };
    });
    search.setQuery('gala');
    await settle();
    expect(calls).toEqual(['gala']);
    notify();
    await settle();
    expect(calls).toEqual(['gala', 'gala']);
    search.clear();
    notify();
    await settle();
    expect(calls).toHaveLength(2);
  });

  it('clearing empties the results and drops the decrypted index', async () => {
    const { search, close, index } = field();
    await drain(index);
    search.setQuery('gala');
    await settle();
    search.setQuery('');
    await settle();
    expect(search.active).toBe(false);
    expect(search.hits).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('says it failed rather than showing an empty answer', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const search = new ChatListSearch(async () => ({
      provider: {
        section: 'discussions',
        source: 'device',
        search: async () => {
          throw new Error('boom');
        },
      },
      close: () => {},
    }));
    search.setQuery('gala');
    await settle();
    expect(search.failed).toBe(true);
    expect(search.hits).toEqual([]);
    error.mockRestore();
  });

  describe('the people with no conversation yet', () => {
    // The directory is asked once typing pauses: every step below ends with a pause, so each step
    // is one paced request (the burst test below is the one that does not pause between keys).
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS);
    };

    it('a burst of keystrokes asks the directory ONCE, for the last words, after the pause', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      for (const w of ['m', 'ma', 'mar', 'mart', 'marti', 'martin']) {
        search.setQuery(w);
        await vi.advanceTimersByTimeAsync(SERVER_PACE_MS - 1);
      }
      expect(calls).toEqual([]);
      expect(search.peopleLoading).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.map((c) => c.words)).toEqual(['martin']);
    });

    it('clear() during a pending pause leaves peopleLoading false and asks nothing', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      search.setQuery('ma');
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS - 1);
      expect(search.peopleLoading).toBe(true);
      search.clear();
      expect(search.peopleLoading).toBe(false);
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS * 3);
      expect(calls).toEqual([]);
      expect(search.peopleLoading).toBe(false);
    });

    it('an index re-run for the words already answered neither re-arms the pause nor shows the spinner', async () => {
      let onChanged = () => {};
      const calls: string[] = [];
      const search = new ChatListSearch(async (changed) => {
        onChanged = changed;
        return {
          provider: {
            section: 'discussions',
            source: 'device',
            search: async () => ({ hits: [] }),
          },
          people: {
            section: 'people',
            source: 'server',
            search: (async ({ query }: { query: string }) => {
              calls.push(query);
              return { hits: [{ key: 'bob', title: 'Bob' }] };
            }) as never,
          },
          close: () => {},
        };
      });
      search.setQuery('bo');
      await settle();
      expect(search.people.map((h) => h.key)).toEqual(['bob']);
      onChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(search.peopleLoading).toBe(false);
      expect(search.people.map((h) => h.key)).toEqual(['bob']);
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS * 3);
      expect(calls).toEqual(['bo']);
    });

    it('emptying the field before the pause ends asks nothing', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      search.setQuery('ma');
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS - 1);
      search.setQuery('');
      await vi.advanceTimersByTimeAsync(SERVER_PACE_MS * 3);
      expect(calls).toEqual([]);
    });

    const wiringWith = (people: ReturnType<typeof vi.fn>) =>
      new ChatListSearch(async () => ({
        provider: { section: 'discussions', source: 'device', search: async () => ({ hits: [] }) },
        people: { section: 'people', source: 'server', search: people as never },
        close: () => {},
      }));

    it('asks once for the words, keeps them across a re-run, and skips a one-letter query', async () => {
      const people = vi.fn(async () => ({ hits: [{ key: 'bob', title: 'Bob' }] }));
      const search = wiringWith(people);
      search.setQuery('b');
      await settle();
      expect(people).not.toHaveBeenCalled();
      expect(search.people).toEqual([]);
      search.setQuery('bo');
      await settle();
      search.setQuery('bo');
      await settle();
      expect(people).toHaveBeenCalledTimes(1);
      expect(search.people.map((h) => h.key)).toEqual(['bob']);
      search.clear();
      expect(search.people).toEqual([]);
    });

    /** A people provider whose requests stay pending until the test answers them. */
    function pending() {
      const calls: { words: string; answer: (keys: string[]) => void }[] = [];
      const people = vi.fn(
        ({ query }: { query: string }) =>
          new Promise((resolve) => {
            calls.push({
              words: query,
              answer: (keys) => resolve({ hits: keys.map((key) => ({ key, title: key })) }),
            });
          })
      );
      return { calls, people };
    }

    it('is single-flight: six keystrokes while a request is pending ask twice, the last for the latest words', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      for (const w of ['m', 'ma', 'mar', 'mart', 'marti', 'martin']) {
        search.setQuery(w);
        await settle();
      }
      expect(calls.map((c) => c.words)).toEqual(['ma']);
      calls[0].answer(['stale']);
      await settle();
      expect(calls.map((c) => c.words)).toEqual(['ma', 'martin']);
      // The answer for the old words is never shown.
      expect(search.people).toEqual([]);
      calls[1].answer(['martin']);
      await settle();
      expect(search.people.map((h) => h.key)).toEqual(['martin']);
      expect(people).toHaveBeenCalledTimes(2);
    });

    it('drops the rows of the old words at once: a tap cannot start a DM with someone who no longer matches', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      search.setQuery('bo');
      await settle();
      calls[0].answer(['bobby']);
      await settle();
      expect(search.people.map((h) => h.key)).toEqual(['bobby']);
      search.setQuery('bob');
      expect(search.people).toEqual([]);
      await settle();
      // 'bob' is pending, so 'bobby' (matched 'bo') must not be offered meanwhile.
      expect(search.people).toEqual([]);
      calls[1].answer(['bob']);
      await settle();
      expect(search.people.map((h) => h.key)).toEqual(['bob']);
    });

    it('the people are asked in parallel: a slow directory never delays the device rows', async () => {
      const { calls, people } = pending();
      const search = new ChatListSearch(async () => ({
        provider: {
          section: 'discussions',
          source: 'device',
          search: async () => ({ hits: [{ key: 'c', title: 'c' }] }),
        },
        people: { section: 'people', source: 'server', search: people as never },
        close: () => {},
      }));
      search.setQuery('al');
      await settle();
      expect(search.hits.map((h) => h.key)).toEqual(['c']);
      expect(search.people).toEqual([]);
      expect(calls).toHaveLength(1);
    });

    it('typing then backspacing during an in-flight request still lists the people of the final words', async () => {
      const { calls, people } = pending();
      const search = wiringWith(people);
      search.setQuery('ab');
      await settle();
      calls[0].answer(['abel']);
      await settle();
      search.setQuery('abc');
      await settle();
      search.setQuery('ab');
      await settle();
      // 'abc' is still out: its answer is for words that moved on, and 'ab' is asked next.
      calls[1].answer(['abc']);
      await settle();
      expect(calls.map((c) => c.words)).toEqual(['ab', 'abc', 'ab']);
      calls[2].answer(['abel']);
      await settle();
      expect(search.people.map((h) => h.key)).toEqual(['abel']);
    });

    it('an offline reader is not logged as an error', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const search = wiringWith(
        vi.fn(async () => {
          throw new TransportFailureError(new TypeError('x'));
        })
      );
      search.setQuery('bo');
      await settle();
      expect(search.people).toEqual([]);
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it('a failing people search leaves the conversations answer standing', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const search = wiringWith(
        vi.fn(async () => {
          throw new Error('503');
        })
      );
      search.setQuery('bo');
      await settle();
      expect(search.failed).toBe(false);
      expect(search.people).toEqual([]);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });
});
