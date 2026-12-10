import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IStorage, StoredMessage } from '$lib/db/types';
import { serializeEnvelope } from '$lib/envelope';
import { observeMessageWrites } from '$lib/db/messageWrites';
import { foldQuery } from './rank';
import {
  LocalMessageIndex,
  discardLocalMessageIndex,
  PAGE_MESSAGES,
  indexableText,
  openLocalMessageIndex,
  type MessageIndexSource,
} from './localMessageIndex';
import { openIndex } from './localIndexRegistry';

/**
 * The universal search's local message index: built from the device's store through its decrypting
 * reads, held in memory only, kept true by the store's own writes (never a clock), and wiped at
 * sign-out. `auth.searchIndex.test.ts` holds the sign-out half end to end.
 */
const text = (s: string) => serializeEnvelope({ kind: 'text', text: s });

function row(conversationId: string, id: string, content: string, timestamp: number) {
  return { id, conversationId, senderId: 'u-a', content, timestamp } as StoredMessage;
}

function fakeSource(store: Map<string, StoredMessage[]>) {
  const pages: string[] = [];
  const idReads: string[] = [];
  const source: MessageIndexSource = {
    conversationIds: async () => [...store.keys()],
    // The store's own contract: the newest `limit` rows below `before`, oldest first, keyed.
    readPage: async (id, limit, before) => {
      pages.push(id);
      const rows = [...(store.get(id) ?? [])]
        .sort((x, y) => x.timestamp - y.timestamp)
        .filter((r) => !before || r.timestamp < before.orderAt);
      return rows
        .slice(-limit)
        .map((r) => ({ ...r, pageKey: { orderAt: r.timestamp, id: r.id, provisional: false } }));
    },
    readMessagesByIds: async (id, ids) => {
      idReads.push(`${id}:${ids.join(',')}`);
      return (store.get(id) ?? []).filter((m) => ids.includes(m.id));
    },
  };
  return { source, pages, idReads };
}

/** Reads batches until the proof that nothing is left: what a reader who asks for more does. */
async function drain(index: LocalMessageIndex): Promise<void> {
  for (let i = 0; i < 1000 && !index.exhausted; i++) await index.advance();
  await Promise.resolve();
}

/** Lets the writes noted run to their end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

afterEach(() => {
  discardLocalMessageIndex('test teardown');
});

describe('indexableText', () => {
  it('drops a notice stored as plain text under the system sender', () => {
    const notice = { ...row('g', '1', 'Alice a ajouté un appareil', 1), senderId: 'system' };
    expect(indexableText(notice)).toBeNull();
    expect(indexableText({ ...notice, senderId: 'SYSTEM' })).toBeNull();
  });

  it('never makes a device-added line a hit, whatever the query', () => {
    const line = {
      ...row('g', '9', 'Jolan BOUDIN a ajouté un appareil', 1),
      senderId: 'system',
    };
    expect(indexableText(line)).toBeNull();
  });

  it('keeps what a reader wrote and drops what the app drew', () => {
    expect(indexableText(row('g', '1', text('Le gala'), 1))).toBe('Le gala');
    expect(indexableText({ ...row('g', '1', text('Le gala'), 1), isDeleted: true })).toBeNull();
    expect(
      indexableText(row('g', '1', serializeEnvelope({ kind: 'system', text: 'A a ajouté B' }), 1))
    ).toBeNull();
    expect(
      indexableText(
        row(
          'g',
          '1',
          serializeEnvelope({
            kind: 'poll',
            question: 'Quel jour ?',
            options: [
              { id: 'a', label: 'lundi' },
              { id: 'b', label: 'mardi' },
            ],
            multipleChoice: false,
            endsAt: null,
          }),
          1
        )
      )
    ).toBe('Quel jour ?');
  });
});

describe('LocalMessageIndex', () => {
  it('reads the most recent conversations first and answers every typed word', async () => {
    const store = new Map([
      ['g-1', [row('g-1', 'a', text('Réunion budget lundi'), 10), row('g-1', 'b', text('ok'), 20)]],
      ['g-2', [row('g-2', 'c', text('le budget de la réunion'), 30)]],
    ]);
    const { source, pages } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    await drain(index);
    expect(pages).toEqual(['g-1', 'g-2']);
    const found = index.search(foldQuery('reunion BUDGET'), 10);
    expect(found.total).toBe(2);
    expect(found.hits.map((h) => h.id).sort()).toEqual(['a', 'c']);
    expect(index.search(foldQuery('reunion'), 1)).toMatchObject({ total: 2 });
    index.discard();
  });

  it('reads NOTHING until asked, and one batch per ask - the stop is a proof, not a clock', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `g-${i}`);
    const store = new Map(
      ids.map((id) => [
        id,
        Array.from({ length: 150 }, (_, i) => row(id, `${id}-${i}`, text('mot'), i + 1)),
      ])
    );
    const { source, pages } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    expect(pages).toEqual([]);
    expect(index.exhausted).toBe(false);
    await index.advance();
    // 150-message conversations: a batch of 400 reads three of the six, newest conversation first.
    expect(pages).toEqual(['g-0', 'g-1', 'g-2']);
    expect(index.size).toBe(450);
    expect(index.exhausted).toBe(false);
    await index.advance();
    expect(pages).toEqual(['g-0', 'g-1', 'g-2', 'g-3', 'g-4', 'g-5']);
    expect(index.exhausted).toBe(true);
    // Exhausted: asking again reads nothing.
    await index.advance();
    expect(pages).toHaveLength(6);
    index.discard();
  });

  it("gives a huge conversation's newest messages in the FIRST batch, never its whole history", async () => {
    const huge = Array.from({ length: 1000 }, (_, i) =>
      row(
        'g-1',
        `m-${i}`,
        text(i === 999 ? 'dernier mot' : i === 0 ? 'premier mot' : 'bruit'),
        i + 1
      )
    );
    const { source, pages } = fakeSource(new Map([['g-1', huge]]));
    const index = new LocalMessageIndex(source, () => {});
    await index.advance();
    expect(pages).toHaveLength(2);
    expect(index.size).toBe(PAGE_MESSAGES * 2);
    expect(index.search(foldQuery('dernier'), 5).total).toBe(1);
    // The oldest message is not read yet: the proof that the answer is partial is not exhausted.
    expect(index.search(foldQuery('premier'), 5).total).toBe(0);
    expect(index.exhausted).toBe(false);
    await drain(index);
    expect(index.search(foldQuery('premier'), 5).total).toBe(1);
    // Five full pages, then an empty one: a full page never proves the history ended.
    expect(pages).toHaveLength(6);
    index.discard();
  });

  it('APPENDS what a later batch finds: the hits already shown keep their place', async () => {
    const store = new Map([
      // The first conversation holds an OLD match, the second (less recently active) a NEWER one.
      [
        'g-1',
        [
          ...Array.from({ length: 400 }, (_, i) => row('g-1', `a${i}`, text('x'), i)),
          row('g-1', 'old', text('mot'), 1),
        ],
      ],
      ['g-2', [row('g-2', 'newer', text('mot'), 9999)]],
    ]);
    const { source } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    await index.advance();
    const before = index.search(foldQuery('mot'), 10).hits.map((h) => h.id);
    await drain(index);
    const after = index.search(foldQuery('mot'), 10).hits.map((h) => h.id);
    // Sorted by time alone, 'newer' would now sit above 'old': it is appended instead.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toEqual([...before, 'newer']);
    index.discard();
  });

  it('tells the search once per batch, and once more when nothing was left', async () => {
    const store = new Map([['g-1', [row('g-1', 'a', text('mot'), 1)]]]);
    const changed = vi.fn();
    const index = new LocalMessageIndex(fakeSource(store).source, () => {}, changed);
    await index.advance();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(index.exhausted).toBe(true);
    await index.advance();
    expect(changed).toHaveBeenCalledTimes(2);
    index.discard();
  });

  it('logs every batch', async () => {
    const lines: string[] = [];
    const store = new Map([['g-1', [row('g-1', 'a', text('mot'), 1)]]]);
    const index = new LocalMessageIndex(fakeSource(store).source, (l) => lines.push(l));
    await index.advance();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[SEARCH\] local index batch: 1 page\(s\) read, 1 message\(s\)/);
    index.discard();
  });

  it('re-reads ONLY the rows a store write named - never the conversation again', async () => {
    const store = new Map([
      ['g-1', [row('g-1', 'a', text('avant'), 10), row('g-1', 'z', text('ancien'), 5)]],
      ['g-2', [row('g-2', 'b', text('rien'), 20)]],
    ]);
    const { source, pages, idReads } = fakeSource(store);
    const changed = vi.fn();
    const index = new LocalMessageIndex(source, () => {}, changed);
    await drain(index);
    changed.mockClear();
    const raw = {
      updateMessage: async () => {
        store.set('g-1', [
          row('g-1', 'a', text('après la modification'), 10),
          row('g-1', 'z', text('ancien'), 5),
        ]);
      },
    } as unknown as IStorage;
    await observeMessageWrites(raw).updateMessage('g-1', 'a', {}, 'k');
    await settle();
    expect(pages).toEqual(['g-1', 'g-2']);
    expect(idReads).toEqual(['g-1:a']);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(index.exhausted).toBe(true);
    expect(index.search(foldQuery('avant'), 5).total).toBe(0);
    expect(index.search(foldQuery('modification'), 5).total).toBe(1);
    expect(index.search(foldQuery('ancien'), 5).total).toBe(1);
    index.discard();
  });

  it('a write never makes the index read pages by itself', async () => {
    const store = new Map([
      ['g-1', [row('g-1', 'a', text('un'), 10)]],
      ['g-2', [row('g-2', 'b', text('deux'), 20)]],
    ]);
    const { source, pages } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    await index.advance();
    index.discard();
    const fresh = new LocalMessageIndex(source, () => {});
    pages.length = 0;
    // Before the first read a write is ignored: the scan reads the store as it stands.
    fresh.noteWrite([{ conversationId: 'g-2', ids: ['b'] }]);
    await settle();
    expect(pages).toEqual([]);
    fresh.discard();
  });

  it('forgets a message deleted after it was read', async () => {
    const store = new Map([['g-1', [row('g-1', 'a', text('secret effacé'), 10)]]]);
    const { source } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    await drain(index);
    expect(index.search(foldQuery('secret'), 5).total).toBe(1);
    const raw = {
      deleteMessage: async () => {
        store.set('g-1', []);
      },
    } as unknown as IStorage;
    await observeMessageWrites(raw).deleteMessage('g-1', 'a');
    await settle();
    expect(index.search(foldQuery('secret'), 5).total).toBe(0);
    index.discard();
  });

  it('reads a write landing DURING a batch before the search is told', async () => {
    const store = new Map([['g-1', [row('g-1', 'a', text('un'), 10)]]]);
    let index: LocalMessageIndex | null = null;
    const idReads: string[] = [];
    let first = true;
    const source: MessageIndexSource = {
      conversationIds: async () => ['g-1'],
      readPage: async (id) => {
        if (first) {
          first = false;
          store.set('g-1', [row('g-1', 'a', text('un'), 10), row('g-1', 'b', text('deux'), 11)]);
          index?.noteWrite([{ conversationId: id, ids: ['b'] }]);
        }
        return store.get(id) ?? [];
      },
      readMessagesByIds: async (id, ids) => {
        idReads.push(`${id}:${ids.join(',')}`);
        return (store.get(id) ?? []).filter((m) => ids.includes(m.id));
      },
    };
    index = new LocalMessageIndex(source, () => {});
    await drain(index);
    expect(idReads).toEqual(['g-1:b']);
    expect(index.search(foldQuery('deux'), 5).total).toBe(1);
    index.discard();
  });

  it('forgets a conversation no longer covered, and reads everything again after a clear', async () => {
    const store = new Map([
      ['g-1', [row('g-1', 'a', text('mot'), 10)]],
      ['g-2', [row('g-2', 'b', text('mot'), 20)]],
    ]);
    const { source, pages } = fakeSource(store);
    const index = new LocalMessageIndex(source, () => {});
    await drain(index);
    store.delete('g-2');
    await index.advance();
    expect(index.search(foldQuery('mot'), 5).total).toBe(1);
    index.noteWrite('all');
    await settle();
    expect(index.exhausted).toBe(false);
    await drain(index);
    expect(pages).toEqual(['g-1', 'g-2', 'g-1']);
    index.discard();
  });

  it('a conversation whose read failed shows what was read, says so, and a write retries it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail = true;
    const store = new Map([['g-1', [row('g-1', 'a', text('enfin'), 1)]]]);
    const source: MessageIndexSource = {
      conversationIds: async () => ['g-1'],
      readPage: async (id) => {
        if (fail) throw new Error('locked');
        return store.get(id) ?? [];
      },
      readMessagesByIds: async () => [],
    };
    const index = new LocalMessageIndex(source, () => {});
    await drain(index);
    expect(error).toHaveBeenCalledOnce();
    // A failed conversation does not keep the scan running (no loop over it)...
    expect(index.exhausted).toBe(true);
    expect(index.search(foldQuery('enfin'), 5).total).toBe(0);
    // ...and the next write reads it again.
    fail = false;
    index.noteWrite([{ conversationId: 'g-1', ids: ['b'] }]);
    await settle();
    await drain(index);
    expect(index.search(foldQuery('enfin'), 5).total).toBe(1);
    index.discard();
    error.mockRestore();
  });
});

describe('the one index of the realm', () => {
  it('is shared while open and forgets every message when discarded', async () => {
    const store = new Map([['g-1', [row('g-1', 'a', text('secret'), 1)]]]);
    const { source } = fakeSource(store);
    const index = openLocalMessageIndex('u-1', source, () => {});
    expect(openLocalMessageIndex('u-1', source, () => {})).toBe(index);
    await drain(index);
    expect(index.size).toBe(1);
    expect(discardLocalMessageIndex('signed out')).toBe(true);
    expect(index.size).toBe(0);
    expect(index.search(foldQuery('secret'), 5).total).toBe(0);
    expect(openIndex('u-1')).toBeNull();
    expect(discardLocalMessageIndex('again')).toBe(false);
  });

  it('stops listening to the store once discarded', async () => {
    const changed = vi.fn();
    const index = openLocalMessageIndex('u-1', fakeSource(new Map()).source, () => {}, changed);
    await drain(index);
    changed.mockClear();
    discardLocalMessageIndex('search closed');
    const raw = { deleteMessage: async () => {} } as unknown as IStorage;
    await observeMessageWrites(raw).deleteMessage('g-1', 'a');
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    expect(index.isDiscarded).toBe(true);
  });

  it('is never handed to another account: the one held is discarded', async () => {
    const store = new Map([['g-1', [row('g-1', 'a', text('secret'), 1)]]]);
    const first = openLocalMessageIndex('u-1', fakeSource(store).source, () => {});
    await drain(first);
    const second = openLocalMessageIndex('u-2', fakeSource(new Map()).source, () => {});
    expect(second).not.toBe(first);
    expect(first.isDiscarded).toBe(true);
    expect(first.size).toBe(0);
    expect(second.search(foldQuery('secret'), 5).total).toBe(0);
  });
});
