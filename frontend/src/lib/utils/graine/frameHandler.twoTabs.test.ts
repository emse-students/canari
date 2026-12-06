// happy-dom ships no IndexedDB: the real backend, shared by name between the two "tabs" exactly as
// two documents of one origin share it.
import 'fake-indexeddb/auto';
import { IndexedDbStorage as SeedingStorage } from '$lib/db/indexeddb';
import type { IStorage, StoredGraineSession } from '$lib/db/types';
import { workspaceScope } from '$lib/mls-client/distributionScope';
import { toBase64 } from '$lib/utils/hex';
import type { IncomingSeed } from './wireSeed';

vi.mock('./graineMirror', () => ({ mirrorGraineSeed: vi.fn().mockResolvedValue(undefined) }));

/**
 * Two tabs, one session store: a late copy of a seed never raises a floor another tab lowered
 * (channel-encryption, "A floor written over one a repair lowered").
 *
 * `storeIncomingSeed` moves a held session's floor by a read-modify-write: it reads the row (or
 * its own cache, older still), and writes `{ ...existing, firstIndex }`. A copy written after
 * another document lowered the floor since that read used to put the higher floor back, costing
 * history the repair then asked for again. The write is a compare-and-swap on the floor it was
 * read at, in its own transaction; a refused write is judged again against the stored row.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const SEED = new Uint8Array(32).fill(7);
const SCOPE = workspaceScope('ws-1');

/** A received (v1, already held) session of `chan-1`, at `floor`. */
function held(floor: number): StoredGraineSession {
  return {
    workspaceId: 'ws-1',
    channelId: 'chan-1',
    sessionId: 'sess-1',
    senderId: 'bob',
    seedB64: toBase64(SEED),
    firstIndex: floor,
    createdAt: 1,
  };
}

/** The shared database, holding the session at `floor` - and the reader every assertion uses. */
async function database(dbName: string, floor: number): Promise<SeedingStorage> {
  const storage = new SeedingStorage(dbName);
  await storage.init();
  await storage.saveGraineSession(held(floor), KEY);
  return storage;
}

/** A copy of that session, as a repair or a relay delivers it, at `floor`. */
function copy(floor: number): IncomingSeed {
  return { channelId: 'chan-1', sessionId: 'sess-1', seed: SEED, firstIndex: floor, createdAt: 1 };
}

/** Where a tab is held: `reached` is called when its write is asked, which waits for `frozen`. */
interface WriteGate {
  reached: () => void;
  frozen: Promise<void>;
}

/**
 * One tab: its own copy of the Graine runtime (its own seed cache) and of the frame handler, over
 * its own connection to the shared database. `gate`, when given, holds every session write of this
 * tab - the freeze between a read and its write, made deterministic.
 */
async function tab(dbName: string, gate?: WriteGate) {
  vi.resetModules();
  const { IndexedDbStorage } = await import('$lib/db/indexeddb');
  const { setGraineRuntime } = await import('./runtime');
  const { storeIncomingSeed } = await import('./frameHandler');
  const real = new IndexedDbStorage(dbName);
  await real.init();
  const storage = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === 'saveGraineSession' && gate) {
        return async (...args: Parameters<IStorage['saveGraineSession']>) => {
          gate.reached();
          await gate.frozen;
          return target.saveGraineSession(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  setGraineRuntime({
    storage: storage as unknown as IStorage,
    deviceKey: () => KEY,
    userId: 'alice',
    mlsService: {} as never,
  });
  return {
    store: (seed: IncomingSeed) => storeIncomingSeed('ws-1', 'Carol', seed, 'g-1', SCOPE),
  };
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('a late copy of a seed, written after another tab lowered its floor', () => {
  it('does not raise the floor back: refused at the write, judged again, nothing lost', async () => {
    const dbName = 'graine-floor-two-tabs';
    const shared = await database(dbName, 50);

    // The late tab reads the row at 50, then freezes before its write of a copy at 40.
    let resume!: () => void;
    const frozen = new Promise<void>((r) => (resume = r));
    let reached!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    const late = await tab(dbName, { reached, frozen });
    const lateWrite = late.store(copy(40));
    // The late tab's read is done and its write is asked - and held.
    await atWrite;

    // Meanwhile the repairing tab lowers the floor to 10.
    const repairing = await tab(dbName);
    expect((await repairing.store(copy(10))).outcome).toBe('stored');
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);

    // The late tab resumes with the floor it read. Its 40 must not land over the 10.
    resume();
    expect((await lateWrite).outcome).toBe('already-held');
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('a stale CACHE of the floor is refused the same way, and the copy judged against the store', async () => {
    const dbName = 'graine-floor-stale-cache';
    const shared = await database(dbName, 50);

    // The late tab met the session at 50 earlier: its cache says 50.
    const late = await tab(dbName);
    expect((await late.store(copy(60))).outcome).toBe('already-held');

    const repairing = await tab(dbName);
    expect((await repairing.store(copy(10))).outcome).toBe('stored');

    // A copy at 40 is lower than the cached 50, higher than the stored 10.
    expect((await late.store(copy(40))).outcome).toBe('already-held');
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
  });

  it('still lowers the floor when nobody moved it in between, and lowers it past a lowered one', async () => {
    const dbName = 'graine-floor-quiet';
    const shared = await database(dbName, 50);

    const one = await tab(dbName);
    const other = await tab(dbName);
    expect((await one.store(copy(30))).outcome).toBe('stored');
    // The other tab never read the row: it reads 30 now, and a lower copy lands over it.
    expect((await other.store(copy(5))).outcome).toBe('stored');
    // The first tab's cache says 30, the store 5: a copy at 0 is refused once, re-judged, stored.
    expect((await one.store(copy(0))).outcome).toBe('stored');
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(0);
  });
});
