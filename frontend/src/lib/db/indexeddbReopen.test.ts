// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDbStorage } from './indexeddb';
import { IdbConnectionClosedError } from './idbConnection';
import type { StoredMessage } from './types';

/**
 * THE OPERATION A CLOSING CONNECTION REFUSED IS RETRIED ON THE NEW CONNECTION - once, never lost,
 * never doubled.
 *
 * The web message store's methods used to take their handle from `ensureDb()` and begin on it, so
 * the one operation that met a connection the system had closed (close-pending flag set, no `close`
 * event yet: the iPhone log) was refused. Every method now begins through `IdbConnection.transaction()`,
 * which reopens ONCE at the throw. The close below is `db.close()` on the live handle, which sets that
 * flag and fires nothing - the exact window the event cannot cover.
 */
const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const C = 'conversation-reopen';
let n = 0;

const msg = (id: string, content = id): StoredMessage => ({
  id,
  conversationId: C,
  senderId: 'alice',
  content,
  timestamp: 1_000,
});

type Reach = {
  connection: { open(): Promise<IDBDatabase>; begin: (...args: unknown[]) => IDBTransaction };
};

async function store(): Promise<IndexedDbStorage> {
  const storage = new IndexedDbStorage(`reopen-${Date.now()}-${n++}`);
  await storage.init();
  // Warm the cache so the close below hits a connection the store already holds.
  await storage.saveConversation({ id: C, name: 'c', lifecycle: 'active', updatedAt: 1 });
  return storage;
}

/** The system's close reaching the page BEFORE its event: the flag is set, nothing is delivered. */
async function closeSilently(storage: IndexedDbStorage): Promise<void> {
  (await (storage as unknown as Reach).connection.open()).close();
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('IndexedDbStorage over a connection closed before its event', () => {
  it('a READ is answered on the reopened connection', async () => {
    const storage = await store();
    await storage.saveMessages([msg('m1', 'hello')], KEY);

    await closeSilently(storage);

    expect((await storage.getMessages(C, KEY)).map((m) => m.content)).toEqual(['hello']);
    await storage.close();
  });

  it('a WRITE commits once on the reopened connection - not lost, not doubled', async () => {
    const storage = await store();
    const open = vi.spyOn(indexedDB, 'open');

    await closeSilently(storage);
    await storage.saveMessages([msg('m1')], KEY);

    expect(open).toHaveBeenCalledTimes(1);
    expect(await storage.countMessages(C)).toBe(1);
    expect((await storage.getMessages(C, KEY)).map((m) => m.id)).toEqual(['m1']);
    await storage.close();
  });

  it('an add-if-absent is applied exactly once: it reports the row written, and a repeat finds it held', async () => {
    const storage = await store();

    await closeSilently(storage);
    const first = await storage.saveMessagesIfAbsent([msg('m1')], KEY);
    const again = await storage.saveMessagesIfAbsent([msg('m1')], KEY);

    expect([...first]).toEqual(['m1']);
    expect([...again]).toEqual([]);
    expect(await storage.countMessages(C)).toBe(1);
    await storage.close();
  });

  it('a delete and a write on another object store are carried out too', async () => {
    const storage = await store();
    await storage.saveMessages([msg('m1'), msg('m2')], KEY);

    await closeSilently(storage);
    await storage.deleteMessage(C, 'm1');
    await closeSilently(storage);
    await storage.savePendingGroupExit({ groupId: 'g1', kind: 'leave', requestedAt: 5 });

    expect((await storage.getMessages(C, KEY)).map((m) => m.id)).toEqual(['m2']);
    expect(await storage.getPendingGroupExits()).toEqual([
      { groupId: 'g1', kind: 'leave', requestedAt: 5 },
    ]);
    await storage.close();
  });

  it('one refused operation costs ONE extra begin, and its work runs on the second only', async () => {
    const storage = await store();
    await closeSilently(storage);
    const connection = (storage as unknown as Reach).connection;
    const begin = vi.spyOn(connection, 'begin');

    await storage.saveMessages([msg('m1')], KEY);

    // The refused begin (closing handle) and the one that carried the write.
    expect(begin).toHaveBeenCalledTimes(2);
    expect(begin.mock.results.filter((r) => r.type === 'return')).toHaveLength(1);
    expect(await storage.countMessages(C)).toBe(1);
    await storage.close();
  });

  it('a method of several transactions asks again for each, so a close before it loses nothing', async () => {
    const storage = await store();
    await storage.saveMessages([msg('m1')], KEY);

    await closeSilently(storage);
    await storage.moveMessages(C, 'conversation-other', ['m1'], KEY);

    expect(await storage.countMessages(C)).toBe(0);
    expect(await storage.countMessages('conversation-other')).toBe(1);
    await storage.close();
  });

  it('a connection closed again before its first transaction is refused typed, never retried in a loop', async () => {
    const storage = await store();
    const connection = (storage as unknown as Reach).connection;
    await closeSilently(storage);
    const realOpen = connection.open.bind(connection);
    // The reopened handle is closed too, before the store can begin on it.
    vi.spyOn(connection, 'open').mockImplementation(async () => {
      const db = await realOpen();
      db.close();
      return db;
    });

    await expect(storage.saveMessages([msg('m1')], KEY)).rejects.toMatchObject({
      name: 'IdbConnectionClosedError',
      reason: 'closed-again',
    });
    await expect(storage.countMessages(C)).rejects.toBeInstanceOf(IdbConnectionClosedError);
  });
});
