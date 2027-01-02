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
// TWO CLOSES ARE NOT THE SYSTEM'S, AND NEITHER REOPENS. A close by the OWNER (`close()`: a wipe, a
// sign-out) is told apart from the system's by durable state, never timing: a generation counter
// read when the transaction began, so a transaction that raced the owner's close is refused typed
// instead of re-creating the database the owner is about to delete. A DELETE by another document
// (`versionchange` with `newVersion === null`) ENDS the connection by default: every later open is
// refused until the owner readmits it (`IdbConnection.readmit`), because an `indexedDB.open` CREATES
// a database it does not find, and a store reopened after a wipe would bring back what was wiped.
//
// A BLOCKED OPEN REJECTS, IT DOES NOT WAIT. Before this helper only the message store handled
// `onblocked`; the small stores' opens simply never settled while another tab held an older
// version. They all sit at their first schema version, so a block needs a future upgrade with a
// stale tab open - and a rejected open is a typed failure the caller already handles, where a hung
// one stalled the send path with nothing logged.
//
// See docs/wiki/frontend/offline-and-weak-network.md section 13.10.
// ---------------------------------------------------------------------------

/**
 * Why a connection refused a transaction - a type the caller branches on, never a message.
 *
 * - `closed`: found closed at the throw; the cache is dropped and the NEXT call reopens.
 *   {@link IdbConnection.transaction} answers it itself by reopening once.
 * - `server-lost`: WebKit lost its IndexedDB server during a transaction already begun
 *   ({@link classifyIdbFailure}); that operation failed, the NEXT one reopens.
 * - `closed-again`: the one reopen was closed too, before its first transaction - the system is
 *   refusing the store, not merely suspending the page.
 * - `closed-by-owner`: the owner's `close()` landed while this transaction was being begun.
 * - `deleted`: another document deleted the database; nothing reopens it until a readmit.
 * - `discarded`: the owner closed it with {@link IdbCloseOptions.discard}; nothing reopens it until
 *   a readmit.
 */
export type IdbClosedReason =
  | 'closed'
  | 'server-lost'
  | 'closed-again'
  | 'closed-by-owner'
  | 'deleted'
  | 'discarded';

/** How an owner closes a connection. */
export interface IdbCloseOptions {
  /**
   * The database is about to be deleted: ABORT the transactions still running, and refuse every
   * later open. A closed connection stays open until its transactions end, and a `deleteDatabase`
   * asked meanwhile is `blocked` (read in Chrome 159); an aborted one blocks nothing, so the delete
   * may follow at once, with nothing waited for.
   */
  readonly discard?: boolean;
}

/**
 * The connection is closed (or closing), classified where the platform says so - at the throw of
 * `db.transaction()`, or on a request or commit of a transaction already begun - and carrying WHY as
 * {@link IdbClosedReason}.
 */
export class IdbConnectionClosedError extends Error {
  constructor(
    readonly dbName: string,
    readonly reason: IdbClosedReason,
    cause: unknown
  ) {
    super(`the IndexedDB connection to ${idbLogName(dbName)} is closed (${reason})`, { cause });
    this.name = 'IdbConnectionClosedError';
  }
}

/**
 * What a `versionchange` asks of this document's connection: `close` (let go; the next call
 * reopens), `end` (let go and refuse every open until {@link IdbConnection.readmit}) or `keep`.
 */
export type IdbVersionChangeAnswer = 'close' | 'end' | 'keep';

/**
 * A database name as a log line may carry it: an account id in the name is cut to its first eight
 * characters, as every other log line of the app does (the in-app log does not redact ids).
 */
export function idbLogName(name: string): string {
  return name.replace(/_([^_]{8})[^_]+$/, '_$1...');
}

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
   * Another document is upgrading (`newVersion` set) or deleting (`null`) the database. Without the
   * hook an upgrade is answered `close` and a delete `end` - both let a wipe's `deleteDatabase`
   * complete instead of blocking on this connection, and a deleted database is never re-created by
   * this document. The hook does its own logging and side effects (a reload).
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

/**
 * The text of WebKit's second closed-connection shape: an `UnknownError` raised when the web
 * content process lost its IndexedDB server (iOS Safari, the home-screen web app, after a long
 * suspension). WebKit gives it no distinct name, so name AND text together are the only discriminator
 * the platform offers.
 */
const WEBKIT_SERVER_LOST_TEXT = 'Connection to Indexed Database server lost';

/** True for {@link WEBKIT_SERVER_LOST_TEXT}'s shape, whichever path raised it. */
function isServerLost(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { name, message } = e as { name?: unknown; message?: unknown };
  return (
    name === 'UnknownError' &&
    typeof message === 'string' &&
    message.includes(WEBKIT_SERVER_LOST_TEXT)
  );
}

/**
 * The failure of a request or a commit, typed when it is WebKit's lost server: the same
 * {@link IdbConnectionClosedError} the throw path raises. Every other failure (a full disk, a
 * constraint, an abort) is returned untouched. The connection itself is dropped by the
 * {@link IdbConnection} that began the transaction, not here.
 */
export function classifyIdbFailure(error: unknown, dbName: string): unknown {
  return isServerLost(error) ? new IdbConnectionClosedError(dbName, 'server-lost', error) : error;
}

/**
 * True for the refusal of a `db.transaction()` on a connection that is closed or closing.
 *
 * `InvalidStateError` is also what `transaction()` throws while an upgrade transaction runs on the
 * connection - which never happens here: a connection is handed out only after `onsuccess`, when its
 * upgrade has finished, so the name names the closed connection and nothing else. WebKit's other
 * shape ({@link isServerLost}) leaves as the typed {@link IdbConnectionClosedError} too: no consumer
 * reads the platform's text.
 */
function isClosedConnectionThrow(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  return (e as { name?: unknown }).name === 'InvalidStateError' || isServerLost(e);
}

/**
 * The cached connection to ONE database, reopened when the system closes it.
 *
 * Never hands out a connection known closed: the cache is dropped on `close`, on `versionchange`
 * (when answered `close`) and on a classified closed throw. {@link transaction} is the entry point
 * EVERY store uses (the web message store too, since 2026-12-06); {@link open} hands out the raw
 * handle for a caller that needs the database itself rather than a transaction (a test, a version
 * probe) and cannot retry anything.
 */
export class IdbConnection {
  private pending: Promise<IDBDatabase> | null = null;
  private live: IDBDatabase | null = null;
  /** Bumped by every owner `close()`: a transaction begun under an older value raced it. */
  private ownerCloses = 0;
  /**
   * Why no open is allowed until {@link readmit}: another document deleted the database (answered
   * `end`), or the owner discarded it. `null` while opens are allowed.
   */
  private ended: 'deleted' | 'discarded' | null = null;
  /** The transactions begun here that have neither committed nor aborted. */
  private readonly running = new Set<IDBTransaction>();

  constructor(private readonly spec: IdbConnectionSpec) {}

  /** The database name, for a caller's own log lines. */
  get name(): string {
    return this.spec.name;
  }

  /** Whether a connection is open and not known closed (an open in flight does not count). */
  get isOpen(): boolean {
    return this.live !== null;
  }

  /** Whether the database was deleted or discarded and this connection refuses to reopen it. */
  get isEnded(): boolean {
    return this.ended !== null;
  }

  /**
   * The owner says the database may be opened again after a delete ended this connection (the
   * account was signed in here again). Nothing else clears {@link isEnded}.
   */
  readmit(): void {
    if (!this.ended) return;
    Log.i('idbConnection.readmit', { db: idbLogName(this.spec.name) });
    this.ended = null;
  }

  /**
   * The cached connection, opening one when none is cached or the cached one was dropped.
   * @throws IdbConnectionClosedError (`deleted`, `discarded`) once this connection has ended
   */
  open(): Promise<IDBDatabase> {
    if (this.ended) {
      return Promise.reject(new IdbConnectionClosedError(this.spec.name, this.ended, null));
    }
    if (this.pending) return this.pending;
    Log.d('idbConnection.open', { db: idbLogName(this.spec.name), version: this.spec.version });
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(
          new Error(`IndexedDB is not available in this runtime (${idbLogName(this.spec.name)})`)
        );
        return;
      }
      const req = indexedDB.open(this.spec.name, this.spec.version);
      req.onupgradeneeded = (event) => {
        this.spec.upgrade(req.result, req.transaction!, event.oldVersion, event);
      };
      req.onblocked = () => {
        Log.w('idbConnection.blocked', { db: idbLogName(this.spec.name) });
        reject(
          this.spec.onBlocked?.() ??
            new Error(`the open of ${idbLogName(this.spec.name)} is blocked by another document`)
        );
      };
      req.onsuccess = () => {
        const db = req.result;
        // Opened after this cache was dropped (a close raced the open): not ours to hand out.
        if (this.pending !== opening) {
          db.close();
          reject(new IdbConnectionClosedError(this.spec.name, 'closed-by-owner', null));
          return;
        }
        db.onclose = () => {
          Log.w('idbConnection.closedBySystem', {
            db: idbLogName(this.spec.name),
            note: 'the system closed this connection - the next transaction reopens it',
          });
          this.drop(db);
        };
        db.onversionchange = (event) => {
          const answer =
            this.spec.onVersionChange?.(event) ?? (event.newVersion === null ? 'end' : 'close');
          Log.i('idbConnection.versionchange', {
            db: idbLogName(this.spec.name),
            newVersion: event.newVersion,
            answer,
          });
          if (answer === 'keep') return;
          // Ended BEFORE the drop, so nothing the drop wakes can reopen in between.
          if (answer === 'end') this.ended = 'deleted';
          this.drop(db);
        };
        this.live = db;
        this.spec.onOpen?.();
        resolve(db);
      };
      req.onerror = () => {
        Log.w('idbConnection.openFailed', {
          db: idbLogName(this.spec.name),
          error: String(req.error),
        });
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
   * A transaction on the live connection. A connection the SYSTEM closed, found AT THE THROW, is
   * dropped and reopened ONCE; the fresh one refusing too surfaces `closed-again`. A close by the
   * owner during the call (`closed-by-owner`, `discarded`) and a delete (`deleted`) are refused,
   * never reopened.
   */
  async transaction(
    stores: string | string[],
    mode: IDBTransactionMode,
    options?: IDBTransactionOptions
  ): Promise<IDBTransaction> {
    // Read BEFORE the open: an owner close after this point is one this transaction raced.
    const generation = this.ownerCloses;
    const first = await this.open();
    try {
      return this.begin(first, stores, mode, options);
    } catch (e) {
      if (!(e instanceof IdbConnectionClosedError)) throw e;
      if (this.ended) throw new IdbConnectionClosedError(this.spec.name, this.ended, e);
      if (this.ownerCloses !== generation) {
        Log.d('idbConnection.closedByOwner', { db: idbLogName(this.spec.name), mode });
        throw new IdbConnectionClosedError(this.spec.name, 'closed-by-owner', e);
      }
      Log.w('idbConnection.reopen', {
        db: idbLogName(this.spec.name),
        mode,
        note: 'the cached connection was closed under this document - reopening it once',
      });
    }
    const second = await this.open();
    if (this.ownerCloses !== generation) {
      throw new IdbConnectionClosedError(this.spec.name, 'closed-by-owner', null);
    }
    try {
      return this.begin(second, stores, mode, options);
    } catch (e) {
      if (!(e instanceof IdbConnectionClosedError)) throw e;
      Log.w('idbConnection.closedAgain', {
        db: idbLogName(this.spec.name),
        note: 'the reopened connection was closed again before its first transaction',
      });
      throw new IdbConnectionClosedError(this.spec.name, 'closed-again', e.cause);
    }
  }

  /**
   * Releases the connection; a later call opens a new one, unless `discard` ended it. Safe on a
   * connection never opened. NEVER WAITS FOR A TRANSACTION: IndexedDB gives no bound on one ending,
   * and this runs on the sign-out and revocation paths.
   */
  async close({ discard = false }: IdbCloseOptions = {}): Promise<void> {
    // Before anything else, and synchronous: a caller that does not await gets both.
    if (discard) {
      this.ended ??= 'discarded';
      this.abortRunning();
    }
    // Counted even with nothing cached: a transaction between its open and its begin holds a handle.
    this.ownerCloses++;
    const pending = this.pending;
    if (!pending) return;
    Log.d('idbConnection.close', { db: idbLogName(this.spec.name) });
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

  /**
   * `db.transaction()` on a handle the caller already holds, its closed-connection refusal
   * classified at the throw: the cache is dropped and `closed` is thrown, so the NEXT call reopens.
   * {@link transaction} calls it for each attempt; private: a caller begins through {@link transaction}.
   */
  private begin(
    db: IDBDatabase,
    stores: string | string[],
    mode: IDBTransactionMode,
    options?: IDBTransactionOptions
  ): IDBTransaction {
    try {
      const tx = db.transaction(stores, mode, options);
      this.running.add(tx);
      const ended = () => void this.running.delete(tx);
      tx.addEventListener('complete', ended, { once: true });
      tx.addEventListener('abort', ended, { once: true });
      this.watchServerLost(db, tx, mode);
      return tx;
    } catch (e) {
      if (!isClosedConnectionThrow(e)) throw e;
      this.drop(db);
      throw new IdbConnectionClosedError(this.spec.name, 'closed', e);
    }
  }

  /**
   * WebKit's lost server can also surface AFTER `transaction()` returned: on a request (its `error`
   * bubbles to the transaction) or on the commit (`abort`). Either drops the cached connection, so
   * the next call opens a fresh one. Nothing is retried here: the failure stays the caller's.
   */
  private watchServerLost(db: IDBDatabase, tx: IDBTransaction, mode: IDBTransactionMode): void {
    const watch = (event: Event) => {
      const source = event.target as { error?: unknown } | null;
      if (!isServerLost(source?.error ?? tx.error)) return;
      // Said once per connection: its other transactions fail the same way, already dropped.
      if (this.live !== db) return;
      Log.w('idbConnection.serverLost', {
        db: idbLogName(this.spec.name),
        mode,
        on: event.type,
        note: 'the IndexedDB server was lost during a transaction - the next one reopens',
      });
      this.drop(db);
    };
    tx.addEventListener('error', watch);
    tx.addEventListener('abort', watch);
  }

  /** Aborts every transaction still running: their writes are part of what is being discarded. */
  private abortRunning(): void {
    if (this.running.size === 0) return;
    Log.d('idbConnection.abortRunning', {
      db: idbLogName(this.spec.name),
      running: this.running.size,
    });
    for (const tx of this.running) {
      try {
        tx.abort();
      } catch (e) {
        // Already committing or finished, its event not delivered yet: nothing left to abort.
        Log.d('idbConnection.abortRefused', {
          db: idbLogName(this.spec.name),
          error: String(e),
        });
      }
    }
    this.running.clear();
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
