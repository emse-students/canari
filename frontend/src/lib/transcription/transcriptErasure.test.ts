import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeMessageWrites } from '$lib/db/messageWrites';
import type { IStorage } from '$lib/db/types';
import { bindTranscriptErasure, reconcileTranscripts, type NoteSource } from './transcriptErasure';
import {
  transcriptKey,
  type NoteId,
  type StoredTranscript,
  type TranscriptStore,
} from './transcriptCache';

/** A message store reduced to what the erasure and the write seam touch: rows by conversation and id. */
function fakeStore() {
  const rows = new Map<string, Map<string, { deleted?: boolean }>>();
  const put = (c: string, id: string, row: { deleted?: boolean } = {}) => {
    if (!rows.has(c)) rows.set(c, new Map());
    rows.get(c)!.set(id, row);
  };
  const storage = {
    saveMessage: async (m: { conversationId: string; id: string; deleted?: boolean }) =>
      put(m.conversationId, m.id, { deleted: m.deleted }),
    updateMessage: async (c: string, id: string, patch: { deleted?: boolean }) =>
      put(c, id, { ...rows.get(c)?.get(id), ...patch }),
    deleteMessage: async (c: string, id: string) => void rows.get(c)?.delete(id),
    deleteMessagesForConversation: async (c: string) => void rows.delete(c),
    deleteConversation: async (c: string) => void rows.delete(c),
    deleteOldMessages: async () => {
      for (const c of rows.values()) c.delete('old');
      return 1;
    },
    clear: async () => void rows.clear(),
  } as unknown as IStorage;
  const source: NoteSource = async (c, ids) =>
    new Map(
      ids.flatMap((id) => (rows.get(c)?.has(id) ? [[id, rows.get(c)!.get(id)!] as const] : []))
    );
  return { rows, put, storage: observeMessageWrites(storage), source };
}

function fakeTranscripts(initial: NoteId[]) {
  const held = new Map<string, StoredTranscript>(
    initial.map((n) => [transcriptKey(n), { ...n, text: 'texte' }])
  );
  const store: TranscriptStore = {
    all: async () => [...held.values()],
    forget: (n) => void held.delete(transcriptKey(n)),
  };
  return { held, store };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const A = { conversationId: 'c1', messageId: 'a' };
const B = { conversationId: 'c1', messageId: 'b' };
const OLD = { conversationId: 'c1', messageId: 'old' };
const OTHER = { conversationId: 'c2', messageId: 'z' };

describe('a transcript goes when its note goes - every path the store has', () => {
  let unbind: () => void;
  const ctx = (notes: NoteId[]) => {
    const m = fakeStore();
    const t = fakeTranscripts(notes);
    for (const n of notes) m.put(n.conversationId, n.messageId);
    unbind = bindTranscriptErasure(m.source, t.store);
    return { m, t };
  };
  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    unbind?.();
    vi.restoreAllMocks();
  });

  it('keeps the transcripts of notes that are still there', async () => {
    const { t } = ctx([A, B, OTHER]);
    await settle();
    expect(t.held.size).toBe(3);
  });

  it('my own delete of a message (deleteMessage)', async () => {
    const { m, t } = ctx([A, B]);
    await m.storage.deleteMessage('c1', 'a');
    await settle();
    expect([...t.held.keys()]).toEqual([transcriptKey(B)]);
  });

  it("the sender's delete for everyone and a moderation removal, which leave a tombstone", async () => {
    const { m, t } = ctx([A, B]);
    await (
      m.storage as unknown as { updateMessage: (c: string, id: string, p: object) => Promise<void> }
    ).updateMessage('c1', 'a', { deleted: true });
    await settle();
    expect([...t.held.keys()]).toEqual([transcriptKey(B)]);
  });

  it('expiry: the retention sweep (deleteOldMessages) names no conversation', async () => {
    const { m, t } = ctx([OLD, A, OTHER]);
    await m.storage.deleteOldMessages();
    await settle();
    expect([...t.held.keys()].sort()).toEqual([transcriptKey(A), transcriptKey(OTHER)].sort());
  });

  it('a conversation erased, left or purged (deleteMessagesForConversation, deleteConversation)', async () => {
    const first = ctx([A, B, OTHER]);
    await first.m.storage.deleteMessagesForConversation('c1');
    await settle();
    expect([...first.t.held.keys()]).toEqual([transcriptKey(OTHER)]);
    unbind();
    const second = ctx([A, OTHER]);
    await second.m.storage.deleteConversation('c2');
    await settle();
    expect([...second.t.held.keys()]).toEqual([transcriptKey(A)]);
  });

  it('the whole store cleared', async () => {
    const { m, t } = ctx([A, OTHER]);
    await m.storage.clear();
    await settle();
    expect(t.held.size).toBe(0);
  });

  it('a note deleted while nothing was listening is swept when the erasure binds', async () => {
    const m = fakeStore();
    const t = fakeTranscripts([A, B]);
    m.put('c1', 'b');
    unbind = bindTranscriptErasure(m.source, t.store);
    await settle();
    expect([...t.held.keys()]).toEqual([transcriptKey(B)]);
  });
});

describe('reconcileTranscripts', () => {
  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks nothing and erases nothing while no key is in hand', async () => {
    const t = fakeTranscripts([A]);
    expect(await reconcileTranscripts('sweep', async () => null, t.store)).toBe(0);
    expect(t.held.size).toBe(1);
  });

  it('erases the text of a conversation it could not read, the safe direction', async () => {
    const t = fakeTranscripts([A, OTHER]);
    const source: NoteSource = async (c) => {
      if (c === 'c1') throw new Error('store failed');
      return new Map([['z', {}]]);
    };
    expect(await reconcileTranscripts('sweep', source, t.store)).toBe(1);
    expect([...t.held.keys()]).toEqual([transcriptKey(OTHER)]);
  });

  it('reads only the rows a write named', async () => {
    const t = fakeTranscripts([A, B]);
    const asked: string[][] = [];
    await reconcileTranscripts(
      [{ conversationId: 'c1', ids: ['a'] }],
      async (_c, ids) => {
        asked.push([...ids]);
        return new Map([['a', {}]]);
      },
      t.store
    );
    expect(asked).toEqual([['a']]);
  });
});
