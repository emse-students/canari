/**
 * THE NATIVE STORE TYPES A ROW REFUSAL AT THE THROW (review of #4505), as IndexedDB types its own:
 * the SQL plugin rejects with its error rendered as text, and the SQLite result code it carries -
 * never the prose - says whether the row itself is refused (a constraint, a type mismatch, a value
 * too big: the same row fails at every retry) or the write failed in a way a retry may pass. Without
 * it every SQLite refusal read as transient, and a writer that keeps transient failures - the
 * archive walk's buffer - refused every checkpoint for good.
 */
import { SqliteStorage } from './sqlite';
import {
  ConversationRefusedError,
  RowRefusedError,
  classifyRowWriteFailure,
  sqliteRefusalOf,
} from './rowWriteFailure';
import type { ConversationMeta, StoredMessage } from './types';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
/** What the plugin rejects with: sqlx's rendering, the extended result code in parentheses. */
const NOT_NULL =
  'error returned from database: (code: 1299) NOT NULL constraint failed: messages.x';
const BUSY = 'error returned from database: (code: 5) database is locked';

const message = {
  id: 'm-1',
  conversationId: 'g-1',
  senderId: 'peer',
  content: 'hello',
  timestamp: 1,
} as StoredMessage;

/** A store whose every statement is refused with `failure`. */
function storeRefusing(failure: string) {
  const storage = new SqliteStorage('u');
  (storage as unknown as { db: unknown }).db = {
    execute: vi.fn().mockRejectedValue(failure),
    select: vi.fn().mockResolvedValue([]),
  };
  return storage;
}

describe('sqliteRefusalOf', () => {
  it('names a refusal of the row itself by its primary result code', () => {
    expect(sqliteRefusalOf(NOT_NULL)).toBe('SQLITE_CONSTRAINT');
    expect(sqliteRefusalOf('(code: 2067) UNIQUE constraint failed')).toBe('SQLITE_CONSTRAINT');
    expect(sqliteRefusalOf('(code: 20) datatype mismatch')).toBe('SQLITE_MISMATCH');
    expect(sqliteRefusalOf('(code: 18) string or blob too big')).toBe('SQLITE_TOOBIG');
  });

  it('reads anything else as transient - a busy store, a full disk, no code at all', () => {
    expect(sqliteRefusalOf(BUSY)).toBeNull();
    expect(sqliteRefusalOf('(code: 13) database or disk is full')).toBeNull();
    expect(sqliteRefusalOf(new Error('constraint failed, said in prose only'))).toBeNull();
  });
});

describe('SqliteStorage - a refused row is typed at the throw', () => {
  it('saveMessagesIfAbsent: a constraint refusal is a poison RowRefusedError', async () => {
    const refused = await storeRefusing(NOT_NULL)
      .saveMessagesIfAbsent([message], KEY)
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(refused).toBeInstanceOf(RowRefusedError);
    expect((refused as RowRefusedError).rowId).toBe('m-1');
    expect(classifyRowWriteFailure(refused)).toBe('poison');
  });

  it('saveMessagesIfAbsent: a busy store stays transient', async () => {
    const failed = await storeRefusing(BUSY)
      .saveMessagesIfAbsent([message], KEY)
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(failed).toBe(BUSY);
    expect(classifyRowWriteFailure(failed)).toBe('transient');
  });

  it('mergeMessages: a refused rewrite of the row is a poison RowRefusedError', async () => {
    const storage = storeRefusing(NOT_NULL);
    vi.spyOn(storage as unknown as { readRows: () => unknown }, 'readRows').mockResolvedValue({
      rows: new Map([['m-1', { msg: message, rev: 0, stamp: 'iv' }]]),
      unreadable: new Set(),
    });
    const refused = await storage
      .mergeMessages('g-1', ['m-1'], (row) => ({ ...row, content: 'edited' }), KEY)
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(refused).toBeInstanceOf(RowRefusedError);
    expect(classifyRowWriteFailure(refused)).toBe('poison');
  });

  it('saveConversation: a constraint refusal is a ConversationRefusedError, a busy store is not', async () => {
    const conv = { id: 'g-1', name: 'g', lifecycle: 'active', updatedAt: 1 } as ConversationMeta;
    await expect(storeRefusing(NOT_NULL).saveConversation(conv)).rejects.toBeInstanceOf(
      ConversationRefusedError
    );
    await expect(storeRefusing(BUSY).saveConversation(conv)).rejects.toBe(BUSY);
  });
});
