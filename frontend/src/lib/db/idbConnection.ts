import { Log } from '$lib/utils/Log';

// ---------------------------------------------------------------------------
// ONE OWNER FOR EVERY CACHED IndexedDB CONNECTION.
//
// WHY. Every IndexedDB store of the app used to cache its `IDBDatabase` promise for the lifetime of
// the page and never ask whether the connection was still alive. The SYSTEM may close a connection
// under a page that is still running: iOS does it to a WebView suspended for hours (a 1.8.3 iPhone
// log, after ~8 h in the background), and a browser does it when site data is cleared. The cached
// handle then answers every `db.transaction()` with `InvalidStateError: ... The database connection
// is closing` until a cold start - and on the send path that is EVERY message: the send ratchet's
// count (`noteFrameEmitted`) does not commit, so no frame is posted, and a queued media's bytes
// (`OutboxBlobStore.put`) are refused.
//
// THE MECHANISM, AND WHY IT TERMINATES. A connection is dropped from the cache the moment it is
// known closed - its `close` event (the system's forced close), its `versionchange` event (another
// document upgrading or deleting the database), or a `db.transaction()` that throws because the
// connection is closing. The last one is the window the event cannot cover: the close-pending flag
// is set before the `close` event is delivered, so a transaction asked in between throws. That throw
// is classified WHERE IT HAPPENS, as {@link IdbConnectionClosedError}, and {@link IdbConnection.transaction}
// answers it by reopening EXACTLY ONCE: a fresh connection that is closed again before its first
// transaction is a store the system refuses, and that is reported typed, never retried. No clock,
// no loop.
//
// See docs/wiki/frontend/offline-and-weak-network.md section 13.10.
// ---------------------------------------------------------------------------

/**
 * A `db.transaction()` was refused because the connection is closed (or closing). Classified at the
 * throw from the DOMException's NAME - a type, never its message - so no caller reads prose.
 *
 * Reaching a caller, it means the connection was reopened once and the fresh one was closed again
 * before its first transaction: the store is being refused by the system, not merely suspended.
 */
export class IdbConnectionClosedError extends Error {
  constructor(
    readonly dbName: string,
    cause: unknown
  ) {
    super(`the IndexedDB connection to ${dbName} is closed`, { cause });
    this.name = 'IdbConnectionClosedError';
  }
}

/** What a `versionchange` asks of this document's connection. */
export type IdbVersionChangeAnswer = 'close' | 'keep';

/** The database one {@link IdbConnection} owns: its name, its schema and its lifecycle hooks. */
export interface IdbConnectionSpec {
  /** The database name. */
  readonly name: string;
  /** The schema version this build asks for. */
  readonly version: number;
  /**
   * The schema migration, run inside the `versionchange` transaction of an open that needs one.
   * `oldVersion` is 0 on a database that did not exist.
   */
  upgrade(
    db: IDBDatabase,
    tx: IDBTransaction,
    oldVersion: number,
    event: IDBVersionChangeEvent
  ): void;
  /**
   * Another document is upgrading (`newVersion` set) or deleting (`null`) the database. Answer
   * `close` to let go - the default, which lets a wipe's `deleteDatabase` complete instead of
   * blocking on this connection - or `keep`. The hook does its own logging and side effects (a
   * reload); the connection is closed and dropped after it returns `close`.
   */
  onVersionChange?(event: IDBVersionChangeEvent): IdbVersionChangeAnswer;
  /**
   * The open is BLOCKED by another document holding an older version. Returns the error the open
   * rejects with; without it the open rejects with a plain error naming the database.
   */
  onBlocked?(): Error;
  /** Wraps a failed open's error; without it the request's own error is rethrown. */
  openError?(cause: DOMException | null): Error;
  /** A connection opened (a registry that must reach every open connection adds itself here). */
  onOpen?(): void;
  /** The connection was dropped, by a close, a system close or a versionchange. */
  onDrop?(): void;
}

/** True for the refusal of a `db.transaction()` on a connection that is closed or closing. */
function isClosedConnectionThrow(e: unknown): boolean {
  return (
    typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'InvalidStateError'
  );
}

/**
 * The cached connection to ONE database, reopened when the system closes it.
 *
 * Never hands out a connection known closed: the cache is dropped on `close`, on `versionchange`
 * (when answered `close`) and on a classified closed throw. {@link transaction} is the entry point
 * every store should use; {@link open} is for a caller that must hold the handle across its own
 * synchronous code (a migration of a store that cannot be rewritten in one change).
 */
export class IdbConnection {
  private pending: Promise<IDBDatabase> | null = null;
  private live: IDBDatabase | null = null;

  constructor(private readonly spec: IdbConnectionSpec) {}

  /** The database name, for a caller's own log lines. */
  get name(): string {
    return this.spec.name;
  }

  /** Whether a connection is open and not known closed (an open in flight does not count). */
  get isOpen(): boolean {
    return this.live !== null;
  }

  /** The cached connection, opening one when none is cached or the cached one was dropped. */
  open(): Promise<IDBDatabase> {
    if (this.pending) return this.pending;
    Log.d('idbConnection.open', { db: this.spec.name, version: this.spec.version });
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error(`IndexedDB is not available in this runtime (${this.spec.name})`));
        return;
      }
      const req = indexedDB.open(this.spec.name, this.spec.version);
      req.onupgradeneeded = (event) => {
        this.spec.upgrade(req.result, req.transaction!, event.oldVersion, event);
      };
      req.onblocked = () => {
        Log.w('idbConnection.blocked', { db: this.spec.name });
        reject(
          this.spec.onBlocked?.() ??
            new Error(`the open of ${this.spec.name} is blocked by another document`)
        );
      };
      req.onsuccess = () => {
        const db = req.result;
        // Opened after this cache was dropped (a close raced the open): not ours to hand out.
        if (this.pending !== opening) {
          db.close();
          reject(new IdbConnectionClosedError(this.spec.name, null));
          return;
        }
        db.onclose = () => {
          Log.w('idbConnection.closedBySystem', {
            db: this.spec.name,
            note: 'the system closed this connection - the next transaction reopens it',
          });
          this.drop(db);
        };
        db.onversionchange = (event) => {
          const answer = this.spec.onVersionChange?.(event) ?? 'close';
          Log.d('idbConnection.versionchange', {
            db: this.spec.name,
            newVersion: event.newVersion,
            answer,
          });
          if (answer === 'close') this.drop(db);
        };
        this.live = db;
        this.spec.onOpen?.();
        resolve(db);
      };
      req.onerror = () => {
        Log.w('idbConnection.openFailed', { db: this.spec.name, error: String(req.error) });
        reject(this.spec.openError?.(req.error) ?? req.error);
      };
    });
    this.pending = opening;
    // A FAILED OPEN IS NOT REMEMBERED: the next call opens again. A blocked open that still succeeds
    // later finds the cache no longer its own and closes itself.
    opening.catch(() => {
      if (this.pending === opening) this.pending = null;
    });
    return opening;
  }

  /**
   * A transaction on the live connection. A connection found closed AT THE THROW is dropped and
   * reopened ONCE; the fresh one refusing too surfaces {@link IdbConnectionClosedError}.
   */
  async transaction(
    stores: string | string[],
    mode: IDBTransactionMode,
    options?: IDBTransactionOptions
  ): Promise<IDBTransaction> {
    const first = await this.open();
    try {
      return this.begin(first, stores, mode, options);
    } catch (e) {
      if (!(e instanceof IdbConnectionClosedError)) throw e;
      Log.w('idbConnection.reopen', {
        db: this.spec.name,
        mode,
        note: 'the cached connection was closed under this document - reopening it once',
      });
    }
    const second = await this.open();
    try {
      return this.begin(second, stores, mode, options);
    } catch (e) {
      if (e instanceof IdbConnectionClosedError) {
        Log.w('idbConnection.closedAgain', {
          db: this.spec.name,
          note: 'the reopened connection was closed again before its first transaction',
        });
      }
      throw e;
    }
  }

  /** Releases the connection; a later call opens a new one. Safe on a connection never opened. */
  async close(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    Log.d('idbConnection.close', { db: this.spec.name });
    this.pending = null;
    const db = this.live;
    this.live = null;
    if (db) {
      db.close();
      this.spec.onDrop?.();
      return;
    }
    // An open in flight: it sees the dropped cache on success and closes itself.
    await pending.then(
      () => undefined,
      () => undefined
    );
  }

  /** `db.transaction()`, its closed-connection refusal classified as a type at the throw. */
  private begin(
    db: IDBDatabase,
    stores: string | string[],
    mode: IDBTransactionMode,
    options?: IDBTransactionOptions
  ): IDBTransaction {
    try {
      return db.transaction(stores, mode, options);
    } catch (e) {
      if (!isClosedConnectionThrow(e)) throw e;
      this.drop(db);
      throw new IdbConnectionClosedError(this.spec.name, e);
    }
  }

  /** Forgets `db` if it is still the cached connection, and closes it. A stale event is ignored. */
  private drop(db: IDBDatabase): void {
    if (this.live !== db) return;
    this.live = null;
    this.pending = null;
    db.close();
    this.spec.onDrop?.();
  }
}
