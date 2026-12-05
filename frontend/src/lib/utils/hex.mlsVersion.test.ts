// @vitest-environment happy-dom
import {
  tagMlsSnapshot,
  propagateMlsSnapshotVersion,
  mlsSnapshotVersion,
  seedMlsSnapshotSeq,
  saveMlsStateEncrypted,
  loadMlsState,
  MLS_STATE_ENCRYPTED_KEY,
  MLS_STATE_VERSION_KEY,
  MLS_STATE_WRITER_KEY,
} from './hex';

// Tauri runtime detection must be false so saveMlsStateEncrypted takes the IndexedDB path.
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));

/**
 * Minimal in-memory IndexedDB fake covering the single-store read-modify-write the MLS
 * persistence uses: one object store, get/put by key, ordered request callbacks, tx.oncomplete.
 * Faithful enough to exercise the write-if-newer guard without pulling in fake-indexeddb.
 */
function installFakeIndexedDb(): Map<string, unknown> {
  const store = new Map<string, unknown>();

  function makeStore() {
    return {
      get(key: string) {
        const req: {
          result: unknown;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = { result: undefined, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = store.get(key);
          req.onsuccess?.();
        });
        return req;
      },
      count(key: string) {
        const req: {
          result: number;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = { result: 0, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = store.has(key) ? 1 : 0;
          req.onsuccess?.();
        });
        return req;
      },
      put(value: unknown, key: string) {
        store.set(key, value);
        return { onsuccess: null, onerror: null };
      },
      delete() {
        return { onsuccess: null, onerror: null };
      },
    };
  }

  function makeTx() {
    const tx: {
      objectStore: () => ReturnType<typeof makeStore>;
      oncomplete: (() => void) | null;
      onerror: (() => void) | null;
    } = { objectStore: makeStore, oncomplete: null, onerror: null };
    // Complete in a later TASK, as a real transaction does: every request the caller placed in this
    // task (after however many microtask hops) has answered first.
    setTimeout(() => tx.oncomplete?.(), 0);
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

  return store;
}

describe('MLS snapshot versioning helpers', () => {
  it('tags snapshots with a strictly increasing version', () => {
    const a = tagMlsSnapshot(new Uint8Array([1]));
    const b = tagMlsSnapshot(new Uint8Array([2]));
    const va = mlsSnapshotVersion(a)!;
    const vb = mlsSnapshotVersion(b)!;
    expect(vb).toBeGreaterThan(va);
  });

  it('propagates a version from a plain snapshot to its encrypted bytes', () => {
    const plain = tagMlsSnapshot(new Uint8Array([1]));
    const encrypted = new Uint8Array([9, 9]);
    propagateMlsSnapshotVersion(plain, encrypted);
    expect(mlsSnapshotVersion(encrypted)).toBe(mlsSnapshotVersion(plain));
  });

  it('returns undefined for untagged bytes', () => {
    expect(mlsSnapshotVersion(new Uint8Array([7]))).toBeUndefined();
  });

  it('seedMlsSnapshotSeq raises the counter so the next tag exceeds the seed', () => {
    seedMlsSnapshotSeq(1_000_000);
    const tagged = tagMlsSnapshot(new Uint8Array([0]));
    expect(mlsSnapshotVersion(tagged)!).toBeGreaterThan(1_000_000);
  });
});

describe('saveMlsStateEncrypted write-if-newer (IndexedDB)', () => {
  let store: Map<string, unknown>;

  // The module caches its IDBDatabase promise, so the fake must be installed once and the backing
  // store cleared between tests rather than reinstalled (a new store would be orphaned).
  beforeAll(() => {
    store = installFakeIndexedDb();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    store.clear();
    seedMlsSnapshotSeq(2_000_000); // isolate versions from the helper tests above
  });

  it('writes a newer tagged snapshot and records its version', async () => {
    const fresh = tagMlsSnapshot(new Uint8Array([1, 2, 3]));
    expect(await saveMlsStateEncrypted('user-1', fresh)).toBe('written');
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([1, 2, 3]));
    expect(store.get(MLS_STATE_VERSION_KEY)).toBe(mlsSnapshotVersion(fresh));
  });

  it("skips an older write behind THIS document's own newer one, as superseded and silently", async () => {
    const older = tagMlsSnapshot(new Uint8Array([1]));
    const newer = tagMlsSnapshot(new Uint8Array([2]));
    // The newer snapshot reaches disk first; the older (slower) flush must then be skipped.
    await saveMlsStateEncrypted('user-1', newer);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // ANSWERED, so a write that must land itself (a device key change) can still fail on it, while
    // a checkpoint reads it as covered: the stored blob is a later capture of this same document.
    expect(await saveMlsStateEncrypted('user-1', older)).toBe('superseded');
    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    warn.mockRestore();
    log.mockRestore();
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([2]));
    expect(store.get(MLS_STATE_VERSION_KEY)).toBe(mlsSnapshotVersion(newer));
  });

  it("refuses an older write behind ANOTHER document's blob as stale", async () => {
    await saveMlsStateEncrypted('user-1', tagMlsSnapshot(new Uint8Array([1])));
    // Another tab, whose counter ran further, writes after us.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([9]));
    store.set(MLS_STATE_VERSION_KEY, 3_000_000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await saveMlsStateEncrypted('user-1', tagMlsSnapshot(new Uint8Array([2])))).toBe(
      'stale'
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([9]));
  });

  /**
   * THE LATCH IS DECIDED AT THE PUT, AND SET BY THE REFUSAL ITSELF. A refused rotation's checkpoint
   * (`endOnRefusal`) and a flight of the same document captured just after it are both in the
   * database's queue. Checked only before the write started, the flight would be decided by the
   * guard alone - and the latch must not depend on the guard's answer.
   */
  it("a refusal as stale that ends the document makes its next queued write 'ended', nothing stored", async () => {
    // Another document's state, which this one never loaded.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([9]));
    store.set(MLS_STATE_VERSION_KEY, 3_000_000);
    let ended = false;
    const latch = {
      isEnded: () => ended,
      endOnRefusal: () => {
        ended = true;
      },
    };
    const rotation = tagMlsSnapshot(new Uint8Array([1]));
    const flight = tagMlsSnapshot(new Uint8Array([2]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Both started before either answers: the flight passed any start check long ago.
    const outcomes = await Promise.all([
      saveMlsStateEncrypted('user-1', rotation, latch),
      saveMlsStateEncrypted('user-1', flight, { isEnded: latch.isEnded }),
    ]);
    warn.mockRestore();

    expect(outcomes).toEqual(['stale', 'ended']);
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([9]));
    expect(store.get(MLS_STATE_VERSION_KEY)).toBe(3_000_000);
  });

  it('stores nothing when the lead left the tab while the checkpoint was sealing - read at the put', async () => {
    // A hidden leader handed the lead to a visible tab (or was frozen) between the capture and the
    // put: the tab that leads now loads the state on disk, so this put landing after would fork it.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([9]));
    store.set(MLS_STATE_VERSION_KEY, 1);
    let leads = true;
    const capture = tagMlsSnapshot(new Uint8Array([1]));
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const write = saveMlsStateEncrypted('user-1', capture, {
      isEnded: () => false,
      holdsNoLead: () => !leads,
    });
    leads = false; // the lead leaves after the write started, before its transaction reads the latch
    expect(await write).toBe('follower-tab');
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([9]));
    expect(store.get(MLS_STATE_VERSION_KEY)).toBe(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('the lead left this tab'));
    info.mockRestore();
  });

  it('forgets its own version after an untagged write, whose bytes it cannot vouch for', async () => {
    const older = tagMlsSnapshot(new Uint8Array([1]));
    const newer = tagMlsSnapshot(new Uint8Array([2]));
    await saveMlsStateEncrypted('user-1', newer);
    await saveMlsStateEncrypted('user-1', new Uint8Array([5])); // a restore: the version stays
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await saveMlsStateEncrypted('user-1', older)).toBe('stale');
    warn.mockRestore();
  });

  /**
   * ON `console.warn` RATHER THAN `console.log`: a refused write is a state that is not on disk.
   * WHICH WRITES OVERLAPPED IS THE FINDING, so the line names the refused capture's path, the stored
   * record, and what this document's state descends from.
   */
  it("an older write behind another document's blob reads as stale, accuses, and names both sides", async () => {
    const mine = tagMlsSnapshot(new Uint8Array([2]), 'the-new-path');
    await saveMlsStateEncrypted('user-1', mine);
    store.set(MLS_STATE_VERSION_KEY, 3_000_000); // a build that keeps no writer record wrote after us
    const older = tagMlsSnapshot(new Uint8Array([1]), 'the-old-path');

    const said: string[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((...a) => void said.push(a.join(' ')));
    expect(await saveMlsStateEncrypted('user-1', older)).toBe('stale');
    spy.mockRestore();

    expect(said.join(' | ')).toContain('stale');
    expect(said.join(' | ')).toContain('the-old-path');
    expect(said.join(' | ')).toContain('v3000000');
  });

  /**
   * A VERSION MUST CROSS AN AWAIT BY PROPAGATION, NEVER BY A FRESH TAG.
   *
   * The key-package path handed a snapshot to a worker, kept it for up to 30 s, and tagged the
   * result when it came back - dating a stale capture to now. A checkpoint captured DURING that
   * window then carried a lower number and was refused against it, so the guard dropped the fresher
   * state and kept the older one. This pins the shape rather than the call site.
   */
  it('a derived blob tagged AFTER an await outranks a fresher capture - propagation is the fix', async () => {
    const captured = tagMlsSnapshot(new Uint8Array([1]), 'slow-path capture');
    // ... time passes, and a checkpoint of genuinely newer state is captured and written ...
    const fresher = tagMlsSnapshot(new Uint8Array([2]), 'checkpoint');
    await saveMlsStateEncrypted('user-1', fresher);

    // The wrong way: the slow path's result is numbered when it comes back.
    const lateTagged = tagMlsSnapshot(new Uint8Array([3]), 'slow-path result');
    expect(mlsSnapshotVersion(lateTagged)!).toBeGreaterThan(mlsSnapshotVersion(fresher)!);
    await saveMlsStateEncrypted('user-1', lateTagged);
    // The older state won, which is exactly the inversion the guard exists to prevent.
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([3]));

    // The right way: the result carries the CAPTURE's number, so the fresher checkpoint outranks it.
    const propagated = propagateMlsSnapshotVersion(captured, new Uint8Array([4]));
    expect(mlsSnapshotVersion(propagated)!).toBeLessThan(mlsSnapshotVersion(fresher)!);
  });

  it('always writes untagged bytes (restore / migration have no concurrency)', async () => {
    await saveMlsStateEncrypted('user-1', new Uint8Array([5, 5]));
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([5, 5]));
  });

  /**
   * A ZERO-LENGTH STATE IS AN ABSENT STATE, AND ONLY ONE OF THE TWO RUNTIMES SAID SO.
   *
   * `load_mls_state` on the native side guards `res.length > 0` before returning bytes; the
   * IndexedDB path resolved `req.result ?? null` and then tested the result for truthiness - and an
   * empty `Uint8Array` is truthy. So a web device whose stored state had been written short (an
   * interrupted flush, a quota failure) reported a state that EXISTS and is empty.
   *
   * What that costs is not cosmetic. The caller sets `noFreshStart: !!bytes`, whose whole purpose is
   * to stop a device with real history from silently starting over - so an empty state armed the
   * guard against itself: init is handed zero bytes and forbidden to start fresh, and the login
   * fails with no path back. The same damage on the phone re-enrols cleanly.
   */
  it('treats a zero-length stored state as ABSENT, like the native path does', async () => {
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array(0));
    expect(await loadMlsState('user-empty')).toBeNull();
  });

  it('loadMlsState seeds the counter from the stored version', async () => {
    const tagged = tagMlsSnapshot(new Uint8Array([8]));
    await saveMlsStateEncrypted('user-2', tagged);
    const storedVersion = store.get(MLS_STATE_VERSION_KEY) as number;
    await loadMlsState('user-2');
    // After seeding from the stored version, the next tag must exceed it.
    const next = tagMlsSnapshot(new Uint8Array([9]));
    expect(mlsSnapshotVersion(next)!).toBeGreaterThan(storedVersion);
  });
});

/**
 * TWO DOCUMENTS OF ONE PROFILE - two tabs - and the store they share (2026-12-05).
 *
 * The snapshot counter is one per document, seeded from the stored version at load, so two tabs
 * that loaded the same state both tag the next number. The guard used to compare those numbers: the
 * second tab's write was dropped as a "collision", and its NEXT write - one number higher - landed
 * over the first tab's, so the outcome depended on which counter happened to run further. Across
 * documents it is now a compare-and-swap on the writer record: a write lands only on the stored
 * state its client descends from.
 */
describe('the version guard across two documents (two tabs)', () => {
  type Hex = typeof import('./hex');
  let store: Map<string, unknown>;

  /** A fresh module instance is a fresh document: its own counter, its own writer id, its own base. */
  async function openDocument(): Promise<Hex> {
    vi.resetModules();
    return import('./hex');
  }

  /** What a login does: read the stored state, then load it into the client. */
  async function signIn(doc: Hex, userId: string): Promise<void> {
    const bytes = await doc.loadMlsState(userId);
    if (bytes) doc.adoptLoadedMlsState(userId, bytes);
  }

  beforeAll(() => {
    store = installFakeIndexedDb();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    store.clear();
    // A state an older build wrote: a plain version, no writer record.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([0]));
    store.set(MLS_STATE_VERSION_KEY, 3294);
  });

  it('the TAB-4 collision: both tabs tag the same number, the first lands, the second is refused - and a higher number later does not win', async () => {
    const tabA = await openDocument();
    const tabB = await openDocument();
    await signIn(tabA, 'user-1');
    await signIn(tabB, 'user-1');

    const a1 = tabA.tagMlsSnapshot(new Uint8Array([1]), 'tab-a');
    const b1 = tabB.tagMlsSnapshot(new Uint8Array([2]), 'tab-b');
    // THE COLLISION ITSELF: two counters seeded from one stored version reach the same number.
    expect(tabA.mlsSnapshotVersion(a1)).toBe(3295);
    expect(tabB.mlsSnapshotVersion(b1)).toBe(3295);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await tabA.saveMlsStateEncrypted('user-1', a1)).toBe('written');
    expect(await tabB.saveMlsStateEncrypted('user-1', b1)).toBe('stale');

    // Tab B's counter runs ahead of tab A's. Compared as numbers, its write would now land over tab
    // A's state, which tab B never loaded; as a compare-and-swap it is refused, and said ONCE.
    for (let i = 0; i < 5; i++) tabB.tagMlsSnapshot(new Uint8Array([0]), 'tab-b');
    const b2 = tabB.tagMlsSnapshot(new Uint8Array([3]), 'tab-b');
    expect(tabB.mlsSnapshotVersion(b2)!).toBeGreaterThan(3295);
    expect(await tabB.saveMlsStateEncrypted('user-1', b2)).toBe('stale');
    expect(warn).toHaveBeenCalledTimes(1);

    // Tab A, whose state the disk holds, keeps writing.
    const a2 = tabA.tagMlsSnapshot(new Uint8Array([4]), 'tab-a');
    expect(await tabA.saveMlsStateEncrypted('user-1', a2)).toBe('written');
    warn.mockRestore();
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([4]));
  });

  it('a tab that loads the state another tab wrote may replace it - the hand-over of the lead', async () => {
    const tabA = await openDocument();
    await signIn(tabA, 'user-1');
    // Tab A's counter runs far ahead before it writes.
    for (let i = 0; i < 50; i++) tabA.tagMlsSnapshot(new Uint8Array([0]), 'tab-a');
    expect(
      await tabA.saveMlsStateEncrypted('user-1', tabA.tagMlsSnapshot(new Uint8Array([1]), 'tab-a'))
    ).toBe('written');

    // Tab B loads what tab A wrote (a promotion reloads it) and writes from it.
    const tabB = await openDocument();
    await signIn(tabB, 'user-1');
    const b1 = tabB.tagMlsSnapshot(new Uint8Array([2]), 'tab-b');
    expect(await tabB.saveMlsStateEncrypted('user-1', b1)).toBe('written');
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([2]));

    // And tab A, whose state is no longer the stored one's ancestor, is refused whatever its number.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await tabA.saveMlsStateEncrypted('user-1', tabA.tagMlsSnapshot(new Uint8Array([3]), 'tab-a'))
    ).toBe('stale');
    warn.mockRestore();
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([2]));
  });

  it('a read that no client loads adopts nothing: re-reading the state of another tab does not license overwriting it', async () => {
    const tabA = await openDocument();
    const tabB = await openDocument();
    await signIn(tabA, 'user-1');
    await signIn(tabB, 'user-1');
    expect(
      await tabA.saveMlsStateEncrypted('user-1', tabA.tagMlsSnapshot(new Uint8Array([1]), 'tab-a'))
    ).toBe('written');

    // An export, an absence check: the bytes are read and never loaded into the client of tab B.
    await tabB.loadMlsState('user-1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await tabB.saveMlsStateEncrypted('user-1', tabB.tagMlsSnapshot(new Uint8Array([2]), 'tab-b'))
    ).toBe('stale');
    warn.mockRestore();
  });

  it('a capture tagged before the state was loaded does not land on it', async () => {
    const tab = await openDocument();
    const early = tab.tagMlsSnapshot(new Uint8Array([1]), 'before-load');
    // Seeding raises the counter, so the stored version is below the early tag: only the floor of
    // the adoption can refuse it.
    store.set(MLS_STATE_VERSION_KEY, 0);
    await signIn(tab, 'user-1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await tab.saveMlsStateEncrypted('user-1', early)).toBe('stale');
    warn.mockRestore();
    expect(
      await tab.saveMlsStateEncrypted('user-1', tab.tagMlsSnapshot(new Uint8Array([2]), 'after'))
    ).toBe('written');
  });

  it('a write of a build that keeps no writer record makes the stored state one this tab does not descend from', async () => {
    const tab = await openDocument();
    await signIn(tab, 'user-1');
    expect(
      await tab.saveMlsStateEncrypted('user-1', tab.tagMlsSnapshot(new Uint8Array([1]), 'tab'))
    ).toBe('written');
    expect(store.get(MLS_STATE_WRITER_KEY)).toMatchObject({ version: 3295 });
    // The older build writes the state and the plain version only: the record no longer names it.
    store.set(MLS_STATE_ENCRYPTED_KEY, new Uint8Array([7]));
    store.set(MLS_STATE_VERSION_KEY, 3296);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      await tab.saveMlsStateEncrypted('user-1', tab.tagMlsSnapshot(new Uint8Array([2]), 'tab'))
    ).toBe('stale');
    warn.mockRestore();
    expect(store.get(MLS_STATE_ENCRYPTED_KEY)).toEqual(new Uint8Array([7]));
  });

  it('a store that holds no state takes any write: nothing on disk can be lost', async () => {
    const tab = await openDocument();
    // A removed state (a PIN reset) leaves its version behind, and no client loaded anything.
    store.delete(MLS_STATE_ENCRYPTED_KEY);
    expect(
      await tab.saveMlsStateEncrypted('user-1', tab.tagMlsSnapshot(new Uint8Array([1]), 'fresh'))
    ).toBe('written');
  });
});
