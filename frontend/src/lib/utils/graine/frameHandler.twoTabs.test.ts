// happy-dom ships no IndexedDB: the real backend, shared by name between the two "tabs" exactly as
// two documents of one origin share it.
import 'fake-indexeddb/auto';
import { IndexedDbStorage as SeedingStorage } from '$lib/db/indexeddb';
import type { IStorage, StoredGraineSession } from '$lib/db/types';
import { workspaceScope } from '$lib/mls-client/distributionScope';
import { toBase64 } from '$lib/utils/hex';
import type { IncomingSeed } from './wireSeed';

vi.mock('./graineMirror', () => ({ mirrorGraineSeed: vi.fn().mockResolvedValue(undefined) }));
// A NEW session is admitted only once its endorsement is verified (section 21), which needs the key
// group's tree; that check has its own tests. Here every endorsement holds, so what is exercised is
// what two documents do with one admitted session.
const checkSeedEndorsement = vi.hoisted(() => vi.fn());
vi.mock('./endorsement', () => ({ checkSeedEndorsement }));

/**
 * Two tabs, one session store: a late copy of a seed never raises a floor another tab lowered or
 * admitted lower (channel-encryption, "A floor written over one a repair lowered").
 *
 * `storeIncomingSeed` writes a received session by read-modify-writes: a first save after a read
 * that found nothing, a lower floor after a read of the row (or of its own cache, older still). A
 * copy written after another document stored one since that read used to put the higher floor
 * back, costing history the repair then asked for again. Each write is a compare-and-swap on what
 * was read - insert-if-absent, or the floor it was read at - in its own transaction; a refused
 * write is judged again against the stored row, so the lower floor wins in either order.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const OTHER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(6)));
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

/**
 * The shared database, holding the session at `floor` when one is given (sealed under `key`) - and
 * the reader every assertion uses.
 */
async function database(dbName: string, floor?: number, key = KEY): Promise<SeedingStorage> {
  const storage = new SeedingStorage(dbName);
  await storage.init();
  if (floor !== undefined) await storage.saveGraineSession(held(floor), key);
  return storage;
}

/** A NEW v2 session of `chan-1`, minted by bob, as its distribution or a repair delivers it. */
function minted(floor: number): IncomingSeed {
  return {
    ...copy(floor),
    v2: {
      minterUserId: 'bob',
      minterDeviceId: 'dev-b',
      signingPublicKey: new Uint8Array(32).fill(3),
      endorsement: new Uint8Array(64).fill(4),
    },
  };
}

/** A write held between its tab's read and its put: `atWrite` resolves once it is held. */
function heldWrite(when?: WriteGate['when']) {
  let resume!: () => void;
  const frozen = new Promise<void>((r) => (resume = r));
  let reached!: () => void;
  const atWrite = new Promise<void>((r) => (reached = r));
  return { gate: { reached, frozen, when }, atWrite, resume };
}

/** A copy of that session, as a repair or a relay delivers it, at `floor`. */
function copy(floor: number): IncomingSeed {
  return { channelId: 'chan-1', sessionId: 'sess-1', seed: SEED, firstIndex: floor, createdAt: 1 };
}

/**
 * Where a tab is held: `reached` is called when its write is asked, which waits for `frozen`.
 * `when` picks WHICH writes are held (every one when absent), by the arguments they are asked with.
 */
interface WriteGate {
  reached: () => void;
  frozen: Promise<void>;
  when?: (args: Parameters<IStorage['saveGraineSession']>) => boolean;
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
          if (!gate.when || gate.when(args)) {
            gate.reached();
            await gate.frozen;
          }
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
    /** Signs this tab into another account: its runtime now names `next`. */
    switchTo: (next: IStorage) =>
      setGraineRuntime({
        storage: next,
        deviceKey: () => KEY,
        userId: 'dave',
        mlsService: {} as never,
      }),
  };
}

beforeEach(() => {
  checkSeedEndorsement.mockReset();
  checkSeedEndorsement.mockResolvedValue({ kind: 'valid', source: 'tree' });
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
    const { gate, atWrite, resume } = heldWrite();
    const late = await tab(dbName, gate);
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

describe('one NEW session admitted by two tabs at two floors', () => {
  it.each([
    { first: 'the higher floor', lateFloor: 50, earlyFloor: 10, late: 'already-held' },
    { first: 'the lower floor', lateFloor: 10, earlyFloor: 50, late: 'stored' },
  ])(
    'ends at the lower floor whichever tab writes first ($first read first, written last)',
    async ({ lateFloor, earlyFloor, late: lateOutcome }) => {
      const dbName = `graine-admit-two-tabs-${lateFloor}`;
      const shared = await database(dbName);

      // The late tab finds nothing held, admits the session, then freezes before its first save.
      const { gate, atWrite, resume } = heldWrite();
      const late = await tab(dbName, gate);
      const lateWrite = late.store(minted(lateFloor));
      await atWrite;

      // Meanwhile the other tab admits the same session and saves it first.
      const early = await tab(dbName);
      expect((await early.store(minted(earlyFloor))).outcome).toBe('stored');

      // The late insert finds a row: refused, judged again as a copy of what is held.
      resume();
      expect((await lateWrite).outcome).toBe(lateOutcome);
      const stored = await shared.getGraineSession('sess-1', KEY);
      expect(stored?.firstIndex).toBe(10);
      // Still the minter's session, endorsement and all: a copy moves the floor and nothing else.
      expect(stored).toMatchObject({ senderId: 'bob', v2: { minterDeviceId: 'dev-b' } });
      expect(console.error).not.toHaveBeenCalled();
    }
  );

  it('replaces a row this device cannot open, rather than judging it again for ever', async () => {
    const dbName = 'graine-admit-unreadable';
    // Held, but sealed under a key this device no longer holds: every read answers "nothing".
    const shared = await database(dbName, 50, OTHER_KEY);

    const only = await tab(dbName);
    expect((await only.store(minted(20))).outcome).toBe('stored');
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(20);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('never opens under'));
  });

  it.each([
    { lateFloor: 50, earlyFloor: 10 },
    { lateFloor: 10, earlyFloor: 50 },
  ])(
    'two tabs replacing ONE unreadable row at $lateFloor (written last) and $earlyFloor end at the lower floor',
    async ({ lateFloor, earlyFloor }) => {
      const dbName = `graine-unreadable-two-tabs-${lateFloor}`;
      const shared = await database(dbName, 70, OTHER_KEY);

      // The late tab reads the row it cannot open, then freezes before replacing it.
      const { gate, atWrite, resume } = heldWrite();
      const late = await tab(dbName, gate);
      const lateWrite = late.store(minted(lateFloor));
      await atWrite;

      // Meanwhile the other tab replaces it first.
      const early = await tab(dbName);
      expect((await early.store(minted(earlyFloor))).outcome).toBe('stored');

      // The late replacement finds another seal than the one it read: refused, judged again as a
      // copy of the readable row now held.
      resume();
      await lateWrite;
      expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
      expect(console.error).not.toHaveBeenCalled();
    }
  );

  it('never brings back a row purged between its read and its replacement', async () => {
    const dbName = 'graine-unreadable-purged';
    const shared = await database(dbName, 70, OTHER_KEY);

    const { gate, atWrite, resume } = heldWrite();
    const late = await tab(dbName, gate);
    const lateWrite = late.store(minted(20));
    await atWrite;

    // The session is purged (a retention sweep, a community left) while the write is held.
    expect(await shared.deleteGraineSessions(['sess-1'])).toBe(1);
    // Whatever comes back must earn it through the whole admission again - which, this time,
    // the endorsement does not pass.
    checkSeedEndorsement.mockResolvedValue({ kind: 'refused', why: 'not endorsed' });

    resume();
    expect((await lateWrite).outcome).toBe('declined');
    expect(await shared.readGraineSession('sess-1', KEY)).toEqual({ kind: 'absent' });
    // Admitted once before the purge, judged again after it: the replacement wrote nothing.
    expect(checkSeedEndorsement).toHaveBeenCalledTimes(2);
  });
});

describe('the replacement of a row this device cannot open', () => {
  it('held at the REPLACING write while another tab replaces it lower, ends at the lower floor', async () => {
    const dbName = 'graine-unreadable-replacing-write';
    const shared = await database(dbName, 70, OTHER_KEY);

    // Held on the write that REPLACES the unreadable row, and on that write only: the conditional
    // replacement here, the plain put the earlier fallback made (asked with no condition).
    const { gate, atWrite, resume } = heldWrite(
      ([, , , , expect]) => expect === undefined || expect.kind === 'unreadable'
    );
    const late = await tab(dbName, gate);
    const lateWrite = late.store(minted(50));
    await atWrite;

    const early = await tab(dbName);
    expect((await early.store(minted(10))).outcome).toBe('stored');

    resume();
    await lateWrite;
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
  });

  it('is never decided by a failure that may pass: the row stays as it was', async () => {
    const dbName = 'graine-unreadable-transient';
    const shared = await database(dbName, 10);

    const only = await tab(dbName);
    const decrypt = vi
      .spyOn(crypto.subtle, 'decrypt')
      .mockRejectedValueOnce(new Error('the engine is busy'));
    await expect(only.store(minted(50))).rejects.toThrow('the engine is busy');
    decrypt.mockRestore();
    // Readable, at its floor, untouched: the copy at 50 replaced nothing.
    expect(await shared.getGraineSession('sess-1', KEY)).toEqual(held(10));
  });
});

describe('a refused write in a tab whose account changed meanwhile', () => {
  it("is never judged again into the next account's store", async () => {
    const dbName = 'graine-refused-switched';
    const shared = await database(dbName, 50);

    const { gate, atWrite, resume } = heldWrite();
    const late = await tab(dbName, gate);
    const lateWrite = late.store(copy(40));
    await atWrite;

    // Another tab lowers the floor, so the late write will be refused...
    const repairing = await tab(dbName);
    expect((await repairing.store(copy(10))).outcome).toBe('stored');
    // ...and the late tab's document signs into another account before it resumes.
    const next = {
      readGraineSession: vi.fn(),
      getGraineSession: vi.fn(),
      saveGraineSession: vi.fn(),
    };
    late.switchTo(next as unknown as IStorage);

    resume();
    await expect(lateWrite).rejects.toThrow('cannot judge seed sess-1 again');
    expect(next.readGraineSession).not.toHaveBeenCalled();
    expect(next.saveGraineSession).not.toHaveBeenCalled();
    expect((await shared.getGraineSession('sess-1', KEY))?.firstIndex).toBe(10);
  });
});
