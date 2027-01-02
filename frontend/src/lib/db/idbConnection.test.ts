// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { IDBFactory, forceCloseDatabase as forceClose } from 'fake-indexeddb';
import { Log } from '$lib/utils/Log';
import { IdbConnection, IdbConnectionClosedError, idbLogName } from './idbConnection';
import { idbCommitted, idbRequest } from './outboxBlob';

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

/** Deletes `name` as another document would, failing if a connection here blocks it. */
function deleteFromElsewhere(name: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onblocked = () => reject(new Error('blocked by the cached connection'));
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '');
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

  it("classifies WebKit's UnknownError 'Connection to Indexed Database server lost' at the throw and reopens", async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const open = vi.spyOn(indexedDB, 'open');
    const real = IDBDatabase.prototype.transaction;
    let thrown = false;
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ) {
      if (!thrown) {
        thrown = true;
        throw new DOMException('Connection to Indexed Database server lost.', 'UnknownError');
      }
      return real.apply(this, args);
    });

    await put(conn, 'b', 2);

    expect(thrown).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(await get(conn, 'b')).toBe(2);
  });

  /** Makes `target.error` answer `error`, whatever fake-indexeddb assigns to it. */
  const failWith = (target: object, error: DOMException): void => {
    Object.defineProperty(target, 'error', { configurable: true, get: () => error, set: () => {} });
  };
  const serverLost = () =>
    new DOMException('Connection to Indexed Database server lost.', 'UnknownError');

  it.each([
    ['a request error', 'request'],
    ['a commit abort', 'abort'],
  ])('drops the connection when the server is lost on %s, and reopens next', async (_, path) => {
    const conn = connection();
    await put(conn, 'a', 1);
    const first = await conn.open();
    const warn = vi.spyOn(Log, 'w');
    const tx = await conn.transaction(STORE, 'readwrite');
    const done = idbCommitted(tx);
    const boom = serverLost();
    if (path === 'request') {
      // A duplicate key fails the request for real; only the error it carries is replaced.
      failWith(tx.objectStore(STORE).add(2, 'a'), boom);
    } else {
      failWith(tx, boom);
      tx.abort();
    }

    const failure = await done.catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(IdbConnectionClosedError);
    expect((failure as IdbConnectionClosedError).reason).toBe('server-lost');
    expect((failure as IdbConnectionClosedError).cause).toBe(boom);
    expect(warn).toHaveBeenCalledWith('idbConnection.serverLost', expect.anything());
    expect(await conn.open()).not.toBe(first);
    expect(await get(conn, 'a')).toBe(1);
  });

  it('negative guard: any other request failure keeps the connection and the raw error', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const first = await conn.open();
    const tx = await conn.transaction(STORE, 'readwrite');
    const done = idbCommitted(tx);
    tx.objectStore(STORE).add(2, 'a');

    const failure = await done.catch((e: unknown) => e);

    expect((failure as DOMException).name).toBe('ConstraintError');
    expect(await conn.open()).toBe(first);
  });

  it('types a lost server on a single request read through idbRequest', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const tx = await conn.transaction(STORE, 'readwrite');
    const req = tx.objectStore(STORE).add(2, 'a');
    failWith(req, serverLost());

    await expect(idbRequest(req)).rejects.toBeInstanceOf(IdbConnectionClosedError);
  });

  it('does not widen the class: an UnknownError with another text is rethrown untouched', async () => {
    const conn = connection();
    await put(conn, 'a', 1);
    const open = vi.spyOn(indexedDB, 'open');
    const boom = new DOMException('something else broke', 'UnknownError');
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw boom;
    });

    const failure = await conn.transaction(STORE, 'readonly').catch((e: unknown) => e);

    expect(failure).toBe(boom);
    expect(open).not.toHaveBeenCalled();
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
    expect((failure as IdbConnectionClosedError).reason).toBe('closed-again');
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

  it('lets a delete from another document complete, and never re-creates the deleted database', async () => {
    const name = `idb-conn-${n++}`;
    const conn = connection(name);
    await put(conn, 'a', 1);

    await deleteFromElsewhere(name);
    expect(conn.isOpen).toBe(false);
    expect(conn.isEnded).toBe(true);

    const failure = await conn.transaction(STORE, 'readwrite').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(IdbConnectionClosedError);
    expect((failure as IdbConnectionClosedError).reason).toBe('deleted');
    expect(await databaseNames()).not.toContain(name);

    // The owner readmits it (the account signed in again): it opens a fresh, empty database.
    conn.readmit();
    expect(await get(conn, 'a')).toBeUndefined();
    expect(await databaseNames()).toContain(name);
  });

  it('an owner close racing a transaction refuses it typed, and reopens nothing', async () => {
    const name = `idb-conn-${n++}`;
    const conn = connection(name);
    await put(conn, 'a', 1);
    const open = vi.spyOn(indexedDB, 'open');

    // The transaction holds the cached handle; the owner (a wipe) closes it before the begin.
    const racing = conn.transaction(STORE, 'readwrite').catch((e: unknown) => e);
    await conn.close();
    const failure = await racing;

    expect(failure).toBeInstanceOf(IdbConnectionClosedError);
    expect((failure as IdbConnectionClosedError).reason).toBe('closed-by-owner');
    expect(open).not.toHaveBeenCalled();
    expect(conn.isOpen).toBe(false);
    // The wipe's delete is not blocked by anything this connection holds.
    await deleteFromElsewhere(name);
    expect(await databaseNames()).not.toContain(name);
  });

  it('cuts an account id out of the database name a log line carries', () => {
    expect(idbLogName('CanariDBMls_0123456789abcdef-feed')).toBe('CanariDBMls_01234567...');
    expect(idbLogName('CanariDBLog')).toBe('CanariDBLog');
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

describe('closing with a transaction still running', () => {
  function logLike(name: string): IdbConnection {
    return new IdbConnection({
      name,
      version: 1,
      upgrade: (db) => void db.createObjectStore('s', { autoIncrement: true }),
    });
  }

  /** A transaction that never ends by itself: each answer places the next request. */
  async function neverEnding(conn: IdbConnection): Promise<{ tx: IDBTransaction; stop(): void }> {
    const tx = await conn.transaction('s', 'readwrite');
    let on = true;
    const next = () => {
      if (on) tx.objectStore('s').count().onsuccess = next;
    };
    next();
    return { tx, stop: () => void (on = false) };
  }

  const ending = (tx: IDBTransaction): Promise<string> =>
    new Promise((resolve) => {
      tx.addEventListener('complete', () => resolve('committed'));
      tx.addEventListener('abort', () => resolve('aborted'));
    });

  it('a plain close never waits for it, and lets it commit', async () => {
    const conn = logLike('CanariDB_close-plain');
    const held = await neverEnding(conn);
    const end = ending(held.tx);
    await conn.close(); // times the test out if it waited
    held.stop();
    await expect(end).resolves.toBe('committed');
  });

  it('a discard aborts it at once, and refuses every later transaction until a readmit', async () => {
    const conn = logLike('CanariDB_close-discard');
    const held = await neverEnding(conn);
    const end = ending(held.tx);
    void conn.close({ discard: true });
    held.stop();
    await expect(end).resolves.toBe('aborted');
    await expect(conn.transaction('s', 'readonly')).rejects.toMatchObject({ reason: 'discarded' });
    conn.readmit();
    await expect(conn.transaction('s', 'readonly')).resolves.toBeDefined();
  });

  it('a discard after a transaction aborted by its owner has nothing left to abort', async () => {
    const conn = logLike('CanariDB_close-aborted');
    const tx = await conn.transaction('s', 'readwrite');
    const end = ending(tx);
    tx.abort();
    await end;
    const abort = vi.spyOn(tx, 'abort');
    await conn.close({ discard: true });
    expect(abort).not.toHaveBeenCalled();
  });

  it('a discard while the open is in flight refuses the transaction waiting on it', async () => {
    const conn = logLike('CanariDB_close-opening');
    const racing = conn.transaction('s', 'readonly').catch((e: unknown) => e);
    await conn.close({ discard: true });
    expect(await racing).toMatchObject({ name: 'IdbConnectionClosedError' });
    expect(conn.isOpen).toBe(false);
    await expect(conn.transaction('s', 'readonly')).rejects.toMatchObject({ reason: 'discarded' });
  });
});
