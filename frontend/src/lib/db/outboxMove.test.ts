/**
 * `moveOutboxEntries` and `getOutboxEntryGroup` on BOTH real stores - SQLite through `node:sqlite`
 * running the production schema and statements, IndexedDB through fake-indexeddb - plus the durable
 * "deleted here" mark on IndexedDB. The outbox follows a re-keyed DM through these two calls, so the
 * contract is proved on the stores, not on a stub.
 */
import 'fake-indexeddb/auto';
import { IndexedDbStorage } from './indexeddb';
import { SqliteStorage } from './sqlite';
import type { ConversationMeta, IStorage, OutboxEntry } from './types';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
let n = 0;

const entry = (id: string, conversationId: string, sentAt: number): OutboxEntry => ({
  id,
  conversationId,
  sentAt,
  kind: 'text',
  text: `text ${id}`,
  status: 'pending',
  attempts: 2,
  nextAttemptAt: 5_000,
  createdAt: sentAt,
});

async function sqlite(): Promise<IStorage> {
  const engine = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(':memory:');
  const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');
  const db = {
    execute: async (sql: string, params: unknown[] = []) => {
      engine.prepare(positional(sql)).run(...(params as never[]));
    },
    select: async (sql: string, params: unknown[] = []) =>
      engine.prepare(positional(sql)).all(...(params as never[])),
    close: async () => undefined,
  };
  vi.doMock('@tauri-apps/plugin-sql', () => ({ default: { load: async () => db } }));
  const storage = new SqliteStorage(`sqlite-outbox-move-${n++}`);
  await storage.init();
  return storage;
}

async function indexedDb(): Promise<IStorage> {
  const storage = new IndexedDbStorage(`idb-outbox-move-${Date.now()}-${n++}`);
  await storage.init();
  return storage;
}

const conversation = (id: string, lifecycle: ConversationMeta['lifecycle'] = 'active') =>
  ({ id, name: 'Group', lifecycle, updatedAt: 1 }) as ConversationMeta;

describe.each([
  ['SQLite', sqlite],
  ['IndexedDB', indexedDb],
] as const)('%s - moveOutboxEntries and getOutboxEntryGroup', (_name, open) => {
  afterEach(() => {
    vi.doUnmock('@tauri-apps/plugin-sql');
  });

  it('moves every row of the old group, returns the ids oldest first, clears the held clock', async () => {
    const storage = await open();
    // Saved out of order, with an id tie on the same sentAt: the order is (sentAt, id).
    await storage.saveOutboxEntry(entry('c', 'g1', 300), KEY);
    await storage.saveOutboxEntry(entry('b', 'g1', 100), KEY);
    await storage.saveOutboxEntry(entry('a', 'g1', 100), KEY);
    await storage.saveOutboxEntry(entry('z', 'other', 50), KEY);

    expect(await storage.moveOutboxEntries('g1', 'g2')).toEqual(['a', 'b', 'c']);

    const rows = await storage.getOutboxQueue(KEY);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    for (const id of ['a', 'b', 'c']) {
      expect(byId[id]).toMatchObject({
        conversationId: 'g2',
        nextAttemptAt: 0,
        attempts: 2,
        text: `text ${id}`,
      });
    }
    expect(byId.a.sentAt).toBe(100);
    expect(byId.c.sentAt).toBe(300);
    // A row of another group is untouched, clock included.
    expect(byId.z).toMatchObject({ conversationId: 'other', nextAttemptAt: 5_000 });
    expect(await storage.getOutboxEntryGroup('a')).toBe('g2');
    expect(await storage.getOutboxEntryGroup('z')).toBe('other');
  });

  it('is idempotent: a second move of the same pair moves nothing', async () => {
    const storage = await open();
    await storage.saveOutboxEntry(entry('a', 'g1', 100), KEY);
    expect(await storage.moveOutboxEntries('g1', 'g2')).toEqual(['a']);
    expect(await storage.moveOutboxEntries('g1', 'g2')).toEqual([]);
    expect(await storage.getOutboxEntryGroup('a')).toBe('g2');
  });

  it('an empty move, and a move onto itself, answer [] and change nothing', async () => {
    const storage = await open();
    await storage.saveOutboxEntry(entry('a', 'g1', 100), KEY);
    expect(await storage.moveOutboxEntries('nobody', 'g2')).toEqual([]);
    expect(await storage.moveOutboxEntries('g1', 'g1')).toEqual([]);
    expect(await storage.getOutboxEntryGroup('a')).toBe('g1');
    expect((await storage.getOutboxQueue(KEY))[0].nextAttemptAt).toBe(5_000);
  });

  it('getOutboxEntryGroup answers null for a row that does not exist', async () => {
    const storage = await open();
    expect(await storage.getOutboxEntryGroup('missing')).toBeNull();
    await storage.saveOutboxEntry(entry('a', 'g1', 100), KEY);
    await storage.deleteOutboxEntry('a');
    expect(await storage.getOutboxEntryGroup('a')).toBeNull();
  });
});

describe('IndexedDB - the durable "deleted here" mark', () => {
  it('deleteConversation writes it and a non-removed save ends it', async () => {
    const storage = await indexedDb();
    expect(await storage.wasConversationDeleted?.('g1')).toBe(false);
    await storage.saveConversation(conversation('g1'));
    await storage.deleteConversation('g1');
    expect(await storage.wasConversationDeleted?.('g1')).toBe(true);
    await storage.saveConversation(conversation('g1'));
    expect(await storage.wasConversationDeleted?.('g1')).toBe(false);
  });

  it('a removed stub keeps the mark, and a merge that inserts ends it', async () => {
    const storage = await indexedDb();
    await storage.deleteConversation('g1');
    await storage.saveConversation(conversation('g1', 'removed'));
    expect(await storage.wasConversationDeleted?.('g1')).toBe(true);
    await storage.deleteConversation('g2');
    await storage.mergeConversation(conversation('g2'));
    expect(await storage.wasConversationDeleted?.('g2')).toBe(false);
  });

  it('an account reset clears the marks and leaves the rest of storeMeta', async () => {
    const storage = await indexedDb();
    await storage.deleteConversation('g1');
    const incarnationBefore = await (storage as IndexedDbStorage).messageStoreIncarnation();
    await storage.clear();
    expect(await storage.wasConversationDeleted?.('g1')).toBe(false);
    {
      expect(await (storage as IndexedDbStorage).messageStoreIncarnation()).toBe(incarnationBefore);
    }
  });
});
