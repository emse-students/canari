import { vi } from 'vitest';

/**
 * An in-memory IndexedDB for the MLS store's tests: one object store behind every database name, so
 * two `utils/hex` module instances (two documents) share one disk.
 *
 * FAITHFUL WHERE THE VERSION GUARD DEPENDS ON IT:
 * - requests of one transaction answer in the order they were placed, each in its own microtask;
 * - transactions are SERIALISED: a transaction's requests start only once the previous transaction
 *   completed, as read-write transactions on one store do;
 * - a transaction completes in a later TASK, once every request it placed - including those placed
 *   from a success callback - has answered;
 * - a request can be made to FAIL ({@link FakeMlsIndexedDb.failNextGetOf}): its `onerror` fires,
 *   then the transaction's `onerror`, and nothing it would have written is kept.
 */
export interface FakeMlsIndexedDb {
  store: Map<string, unknown>;
  /** The next `get` of `key` fails, and with it its transaction. */
  failNextGetOf(key: string): void;
}

/** Installs the fake as `indexedDB` (undo with `vi.unstubAllGlobals()`). */
export function installFakeMlsIndexedDb(): FakeMlsIndexedDb {
  const store = new Map<string, unknown>();
  const failing = new Set<string>();
  let tail: Promise<void> = Promise.resolve();

  function makeTx() {
    let release!: () => void;
    const done = new Promise<void>((r) => (release = r));
    const ready = tail;
    tail = tail.then(() => done);
    let pending = 0;
    let failed = false;
    let finished = false;
    const staged = new Map<string, unknown>();
    type End = 'complete' | 'abort' | 'error';
    const ends: Record<End, Array<(event: Event) => void>> = { complete: [], abort: [], error: [] };
    const tx: {
      objectStore: () => ReturnType<typeof makeStore>;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
      onabort: (() => void) | null;
      addEventListener: (type: End, listener: (event: Event) => void) => void;
      error: unknown;
    } = {
      objectStore: () => makeStore(),
      oncomplete: null,
      onerror: null,
      onabort: null,
      addEventListener: (type, listener) => void ends[type].push(listener),
      error: null,
    };

    const settleLater = () => {
      setTimeout(() => {
        if (finished || pending > 0) return;
        finished = true;
        const fire = (type: End) => {
          for (const listener of ends[type]) listener({ type, target: tx } as unknown as Event);
        };
        if (failed) {
          fire('error');
          tx.onerror?.();
          // As a real engine: a transaction that failed ends with `abort`.
          fire('abort');
        } else {
          for (const [k, v] of staged) {
            if (v === undefined) store.delete(k);
            else store.set(k, v);
          }
          tx.oncomplete?.();
          fire('complete');
        }
        release();
      }, 0);
    };

    function request<T>(answer: () => T, key: string) {
      const req: {
        result: T | undefined;
        error: unknown;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = { result: undefined, error: null, onsuccess: null, onerror: null };
      pending++;
      void ready.then(() =>
        queueMicrotask(() => {
          if (failing.delete(key)) {
            failed = true;
            req.error = new Error(`fake IndexedDB: the get of ${key} failed`);
            tx.error = req.error;
            req.onerror?.();
          } else if (!failed) {
            req.result = answer();
            req.onsuccess?.();
          }
          pending--;
          settleLater();
        })
      );
      return req;
    }

    const read = (key: string) => (staged.has(key) ? staged.get(key) : store.get(key));

    function makeStore() {
      return {
        get: (key: string) => request(() => read(key), key),
        count: (key: string) => request(() => (read(key) === undefined ? 0 : 1), `count:${key}`),
        put(value: unknown, key: string) {
          staged.set(key, value);
          return { onsuccess: null, onerror: null };
        },
        delete(key: string) {
          staged.set(key, undefined);
          return { onsuccess: null, onerror: null };
        },
      };
    }

    // A transaction that places no request still completes, after the one before it.
    void ready.then(() => settleLater());
    return tx;
  }

  vi.stubGlobal('indexedDB', {
    open() {
      const req: {
        result: { transaction: () => ReturnType<typeof makeTx>; createObjectStore: () => void };
        onupgradeneeded: ((event: { oldVersion: number }) => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: { transaction: makeTx, createObjectStore: () => {} },
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ oldVersion: 0 });
        req.onsuccess?.();
      });
      return req;
    },
  });

  return {
    store,
    failNextGetOf: (key: string) => void failing.add(key),
  };
}
