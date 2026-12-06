import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyRowWriteFailure,
  ConversationRefusedError,
  mergeMessagesIsolated,
  RowRefusedError,
  saveMessagesIfAbsentIsolated,
} from './rowWriteFailure';
import { IndexedDbStorage } from './indexeddb';
import type { StoredMessage } from './types';

/**
 * A ROW THE STORE REFUSES FOR WHAT IT IS IS POISON; ANYTHING ELSE IS TRANSIENT (reviews of #3851).
 * Decided by a TYPE the store raises at the refused request (`RowRefusedError`) - never by a message,
 * and never by a `DOMException` name read off whatever reached the writer: `crypto.subtle.importKey`
 * raises `DataError` for an empty device key, which is not a refused row.
 */
describe('classifyRowWriteFailure', () => {
  it.each(['DataError', 'DataCloneError'])(
    'a row the store refused at its own request with %s is poison',
    (name) => {
      const refused = new RowRefusedError('row-1', new DOMException('refused', name));
      expect(refused.domName).toBe(name);
      expect(classifyRowWriteFailure(refused)).toBe('poison');
    }
  );

  it.each(['QuotaExceededError', 'AbortError', 'TransactionInactiveError', 'UnknownError'])(
    'a refused row whose refusal is %s - a failure a retry may pass - is transient',
    (name) => {
      expect(
        classifyRowWriteFailure(new RowRefusedError('row-1', new DOMException('refused', name)))
      ).toBe('transient');
    }
  );

  it('a BARE DataError (a key import with an empty device key) or DataCloneError is transient: not raised at a row', () => {
    expect(classifyRowWriteFailure(new DOMException('empty key', 'DataError'))).toBe('transient');
    expect(classifyRowWriteFailure(new DOMException('conversation row', 'DataCloneError'))).toBe(
      'transient'
    );
  });

  it('never reads a message: an untyped error or a string NAMING a poison class is transient', () => {
    expect(classifyRowWriteFailure(new Error('DataError: bad key'))).toBe('transient');
    expect(classifyRowWriteFailure('saveMessagesIfAbsent error: DataCloneError')).toBe('transient');
    expect(classifyRowWriteFailure(null)).toBe('transient');
    expect(classifyRowWriteFailure(undefined)).toBe('transient');
  });
});

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
let dbCounter = 0;

describe('IndexedDbStorage raises RowRefusedError at the refused row, and nothing of its batch lands', () => {
  it('a row whose key the store cannot take rejects the write with RowRefusedError(DataError)', async () => {
    const storage = new IndexedDbStorage(`row-refused-${dbCounter++}`);
    await storage.init();
    const good = {
      id: 'good-row',
      conversationId: 'c1',
      senderId: 'peer',
      content: 'fine',
      timestamp: 1_700_000_000_000,
    } as StoredMessage;
    // An object is not a valid IndexedDB key: the `add` of this row throws `DataError` synchronously.
    const bad = { ...good, id: { not: 'a key' } as unknown as string };

    const write = storage.saveMessagesIfAbsent([good, bad], KEY);

    await expect(write).rejects.toBeInstanceOf(RowRefusedError);
    const refusal = (await write.catch((e: unknown) => e)) as RowRefusedError;
    expect(refusal.domName).toBe('DataError');
    expect(classifyRowWriteFailure(refusal)).toBe('poison');
    // Aborted whole: the good row of the same write did not land half a batch.
    const read = await storage.getMessagesByIds('c1', ['good-row'], KEY);
    expect(read.rows.size).toBe(0);
  });
});

/**
 * A WRITER THAT HANDS OVER A PAGE LOSES ONE ROW, NEVER THE PAGE (third review of #3851): the archive
 * replay and a re-key write a page with `saveMessagesIfAbsent`, which the store aborts whole when it
 * refuses one row of it.
 */
describe('saveMessagesIfAbsentIsolated', () => {
  const row = (id: unknown) =>
    ({
      id,
      conversationId: 'c1',
      senderId: 'peer',
      content: 'fine',
      timestamp: 1_700_000_000_000,
    }) as StoredMessage;

  it('a page holding a poison row stores every other row and says the poison one at ERROR', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new IndexedDbStorage(`row-isolated-${dbCounter++}`);
    await storage.init();

    const written = await saveMessagesIfAbsentIsolated(
      storage,
      [row('first'), row({ not: 'a key' }), row('last')],
      KEY,
      'a test page'
    );

    expect([...written].sort()).toEqual(['first', 'last']);
    const read = await storage.getMessagesByIds('c1', ['first', 'last'], KEY);
    expect([...read.rows.keys()].sort()).toEqual(['first', 'last']);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('POISON ROW'),
      expect.any(RowRefusedError)
    );
    vi.restoreAllMocks();
  });

  it('a transient failure is thrown as before - the caller answers it', async () => {
    const quota = new DOMException('full', 'QuotaExceededError');
    const storage = { saveMessagesIfAbsent: vi.fn().mockRejectedValue(quota) };

    await expect(
      saveMessagesIfAbsentIsolated(storage, [row('a'), row('b')], KEY, 'a test page')
    ).rejects.toBe(quota);
    expect(storage.saveMessagesIfAbsent).toHaveBeenCalledTimes(1);
  });
});

/**
 * A MERGE LOSES ONE ROW, NEVER THE BATCH (review of #4505): the archive walk's known rows and its
 * post-save mutations are merged as a batch, which a store refusing one row refused whole - and the
 * walk kept that batch for every checkpoint, refusing each one for good.
 */
describe('mergeMessagesIsolated', () => {
  const poisonOf = (rowId: string) =>
    new RowRefusedError(rowId, Object.assign(new Error('refused'), { name: 'DataCloneError' }));

  it('merges every row but the poison one, and says that one at ERROR', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = {
      mergeMessages: vi.fn(async (_c: string, ids: readonly string[]) => {
        if (ids.includes('bad')) throw poisonOf('bad');
        return new Set(ids);
      }),
    };

    const { merged, dropped } = await mergeMessagesIsolated(
      storage,
      'c1',
      ['a', 'bad', 'b'],
      (row) => row,
      KEY,
      'a test merge'
    );

    expect([...merged].sort()).toEqual(['a', 'b']);
    expect([...dropped]).toEqual(['bad']);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('POISON ROW bad'),
      expect.any(RowRefusedError)
    );
    vi.restoreAllMocks();
  });

  it('a transient failure is thrown as it came, once', async () => {
    const busy = new Error('busy');
    const storage = { mergeMessages: vi.fn().mockRejectedValue(busy) };
    await expect(
      mergeMessagesIsolated(storage, 'c1', ['a', 'b'], (row) => row, KEY, 'a test merge')
    ).rejects.toBe(busy);
    expect(storage.mergeMessages).toHaveBeenCalledTimes(1);
  });
});

describe('IndexedDbStorage.saveConversation types a value it cannot take', () => {
  it('rejects with ConversationRefusedError(DataCloneError), never as a transient failure', async () => {
    const storage = new IndexedDbStorage(`conversation-refused-${dbCounter++}`);
    await storage.init();
    // A function cannot be cloned: the `put` throws `DataCloneError` synchronously.
    const conv = {
      id: 'c1',
      name: 'c',
      lifecycle: 'ready',
      updatedAt: 1,
      localReadSeed: 0,
      unclonable: () => undefined,
    } as never;

    const refused = await storage.saveConversation(conv).then(
      () => null,
      (e: unknown) => e
    );

    expect(refused).toBeInstanceOf(ConversationRefusedError);
    expect((refused as ConversationRefusedError).refusal).toBe('DataCloneError');
  });
});
