// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory, forceCloseDatabase as forceClose } from 'fake-indexeddb';
import { IdbConnection, IdbConnectionClosedError } from './idbConnection';

/** The spec's forced close (the system closing a connection), typed for a DOM `IDBDatabase`. */
const forceCloseDatabase = (db: IDBDatabase): void => forceClose(db as never);

/**
 * A CONNECTION THE SYSTEM CLOSED IS NEVER HANDED OUT AGAIN.
 *
 * The defect (a 1.8.3 iPhone log): iOS closed the WebView's IndexedDB connections during a night in
 * the background, every store kept its cached handle, and every transaction threw `InvalidStateError`
 * until a cold start - no text sent, no media queued. The two ways the system's close reaches a page
 * are both exercised: the `close` event (`forceCloseDatabase`, the spec's forced close), and the
 * window BEFORE it, where the close-pending flag is set and `db.transaction()` throws (`db.close()`
 * on the cached handle, which sets the flag and fires nothing).
 */
const STORE = 'kv';
let n = 0;

function connection(name = `idb-conn-${n++}`): IdbConnection {
  return new IdbConnection({
    name,
    version: 1,
    upgrade: (db) => {
      db.createObjectStore(STORE);
    },
  });
}

/** Puts `value` under `key` and resolves once the transaction COMMITTED. */
async function put(conn: IdbConnection, key: string, value: unknown): Promise<void> {
  const tx = await conn.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(value, key);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

async function get(conn: IdbConnection, key: string): Promise<unknown> {
  const tx = await conn.transaction(STORE, 'readonly');
  return new Promise((resolve, reject) => {
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

describe('IdbConnection', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reopens a connection closed BEFORE its close event, at the throw, and the write commits', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const open = vi.spyOn(indexedDB, 'open');

    // The close-pending flag set, no event delivered: the exact state of the iPhone log.
    (await conn.open()).close();
    await put(conn, 'b', 2);

    expect(open).toHaveBeenCalledTimes(1);
    expect(await get(conn, 'a')).toBe(1);
    expect(await get(conn, 'b')).toBe(2);
    expect(conn.isOpen).toBe(true);
  });

  it('drops a connection on its close event, so the next transaction opens a fresh one', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const first = await conn.open();

    forceCloseDatabase(first);
    expect(conn.isOpen).toBe(false);
    await put(conn, 'b', 2);

    expect(await conn.open()).not.toBe(first);
    expect(await get(conn, 'b')).toBe(2);
  });

  it('reopens EXACTLY ONCE: a fresh connection closed again surfaces the typed error, no loop', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    (await conn.open()).close();
    // The system refuses the store: every connection it opens is closed before its first transaction.
    const realOpen = indexedDB.open.bind(indexedDB);
    const open = vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      const req = realOpen(name, version);
      req.addEventListener('success', () => req.result.close());
      return req;
    });

    const failure = await conn.transaction(STORE, 'readwrite').catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(IdbConnectionClosedError);
    expect((failure as IdbConnectionClosedError).dbName).toMatch(/^idb-conn-/);
    expect(open).toHaveBeenCalledTimes(1);
    expect(conn.isOpen).toBe(false);
  });

  it('rethrows a refusal that is not a closed connection untouched, and reopens nothing', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const open = vi.spyOn(indexedDB, 'open');

    const failure = await conn.transaction('no-such-store', 'readonly').catch((e: unknown) => e);

    expect((failure as DOMException).name).toBe('NotFoundError');
    expect(open).not.toHaveBeenCalled();
    expect(conn.isOpen).toBe(true);
  });

  it('lets a delete from another document complete instead of blocking on this connection', async () => {
    const name = `idb-conn-${n++}`;
    const conn = connection(name);
    await put(conn, 'a', 1);

    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onblocked = () => reject(new Error('blocked by the cached connection'));
      req.onsuccess = () => resolve();
    });

    expect(conn.isOpen).toBe(false);
  });

  it('a `keep` answer to a versionchange keeps the connection', async () => {
    const name = `idb-conn-${n++}`;
    const conn = new IdbConnection({
      name,
      version: 1,
      upgrade: (db) => {
        db.createObjectStore(STORE);
      },
      onVersionChange: () => 'keep',
    });
    await put(conn, 'a', 1);

    const blocked = await new Promise<boolean>((resolve) => {
      const req = indexedDB.deleteDatabase(name);
      req.onblocked = () => resolve(true);
      req.onsuccess = () => resolve(false);
    });

    expect(blocked).toBe(true);
    expect(conn.isOpen).toBe(true);
    await conn.close();
  });

  it('a stale close event of an earlier connection does not drop the one that replaced it', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const first = await conn.open();
    first.close();
    await put(conn, 'b', 2); // reopened at the throw
    const second = await conn.open();

    // The earlier connection's handler runs late: it must leave the live one alone.
    first.onclose?.call(first, new Event('close'));

    expect(conn.isOpen).toBe(true);
    expect(await conn.open()).toBe(second);
  });

  it('close() releases the connection and a later call opens a new one', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const first = await conn.open();

    await conn.close();
    expect(conn.isOpen).toBe(false);

    expect(await get(conn, 'a')).toBe(1);
    expect(await conn.open()).not.toBe(first);
  });
});
