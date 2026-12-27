/// <reference types="jest" />

/**
 * THE MEDIA INDEX'S SECTIONS (media-index.ts; docs/wiki/services/media-state-postgres.md, "Moving the state to Postgres (owner, 2026-12-05)"). Over the in-memory store, which has the Postgres store's semantics; the same
 * properties against a real database are in `media-index.integration.spec.ts`.
 *
 * Pinned, each because the opposite is a plausible mistake:
 *  - the map cannot be read or written outside a section, and an entry cannot be edited in place;
 *  - a body that throws, or returns a promise, keeps nothing and commits nothing;
 *  - two replicas over one store see each other's writes AND removals at their next section;
 *  - the sections of one replica run one at a time, in call order;
 *  - the boot refuses a database with no `import` mark (the legacy JSON index is no longer read), and
 *    starts fresh only on an EMPTY one when asked (the local stack and the CI boot);
 *  - removal rows are reaped past the horizon, never the one holding the highest seq, and a replica
 *    behind the reap reloads whole.
 */
import { Logger } from '@nestjs/common';
import {
  IndexKeyError,
  IndexOutsideSectionError,
  LedgerNotLoadedError,
  LivenessLostError,
  MediaIndex,
  FRESH_START_DIGEST,
  ImportMarkMissingError,
  judgeImportMark,
} from './media-index';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';

type Entry = { ownerId?: string; lastAccessAt?: number; purgedAt?: number };

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const DIGEST = 'a'.repeat(64);

/** What the index logged, by level: captured, never printed, and an ERROR fails the case. */
let logged: Record<'log' | 'warn' | 'error' | 'debug', string[]>;
beforeEach(() => {
  logged = { log: [], warn: [], error: [], debug: [] };
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest
      .spyOn(Logger.prototype, level)
      .mockImplementation((...args: unknown[]) => void logged[level].push(String(args[0])));
  }
});
afterEach(() => {
  jest.restoreAllMocks();
  if (logged.error.length > 0)
    throw new Error(`the index logged an ERROR: ${logged.error.join(' | ')}`);
});

/** A booted replica over `backend`; `freshStart` is the local stack's flag. */
async function replica(
  backend: MemoryIndexBackend<Entry>,
  freshStart = false
): Promise<MediaIndex<Entry>> {
  const index = new MediaIndex<Entry>(backend);
  await index.boot(freshStart);
  return index;
}

describe('a section is the only door', () => {
  it('refuses a read or a write of the map outside a section', () => {
    const index = memoryIndex<Entry>({ [A]: { ownerId: 'alice' } });
    expect(() => index.items[A]).toThrow(IndexOutsideSectionError);
    expect(() => Object.keys(index.items)).toThrow(IndexOutsideSectionError);
    expect(() => {
      index.items[B] = {};
    }).toThrow(IndexOutsideSectionError);
    expect(() => {
      index.erasedOwners[DIGEST] = 1;
    }).toThrow(IndexOutsideSectionError);
  });

  it('refuses a key that is not the shape its column holds, through either door', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const index = memoryIndex<Entry>({}, {}, backend);
    for (const write of [
      () => index.putItem('__proto__', {}),
      () => index.putItem('not-a-uuid', {}),
      () => {
        index.items['constructor'] = {};
      },
      () => index.putErasedOwner('alice', 1),
      // The column is a Postgres uuid: an uppercase spelling is another key for the same row.
      () => index.putItem('AAAAAAAA-1111-4111-8111-111111111111', {}),
    ]) {
      await expect(index.section(write)).rejects.toThrow(IndexKeyError);
    }
    expect(backend.commits).toBe(0);
    await index.section(() => index.putItem(A, { ownerId: 'alice' }));
    expect(index.committedCopy().items).toEqual({ [A]: { ownerId: 'alice' } });
  });

  it('refuses an in-place edit of an entry: a change is an assignment the section sees', async () => {
    const index = memoryIndex<Entry>({ [A]: { ownerId: 'alice', lastAccessAt: 1 } });
    await expect(
      index.section(() => {
        (index.items[A] as { lastAccessAt: number }).lastAccessAt = 2;
      })
    ).rejects.toThrow(TypeError);
    expect(index.committedCopy().items[A].lastAccessAt).toBe(1);
  });

  it('keeps nothing and commits nothing when the body throws', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const index = memoryIndex<Entry>({ [A]: { ownerId: 'alice' } }, {}, backend);
    await expect(
      index.section(() => {
        index.items[A] = { ownerId: 'bob' };
        index.items[B] = { ownerId: 'bob' };
        delete index.items[A];
        index.erasedOwners[DIGEST] = 5;
        throw new Error('refused');
      })
    ).rejects.toThrow('refused');
    expect(index.committedCopy()).toEqual({
      items: { [A]: { ownerId: 'alice' } },
      erasedOwners: {},
    });
    expect(backend.commits).toBe(0);
    // The queue is not poisoned: the next section runs and commits.
    await index.section(() => {
      index.items[C] = { ownerId: 'carol' };
    });
    expect(backend.commits).toBe(1);
  });

  it('refuses a body that returns a promise, keeping nothing it changed', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const index = memoryIndex<Entry>({}, {}, backend);
    await expect(
      index.section(() => {
        index.items[A] = {};
        return Promise.resolve();
      })
    ).rejects.toThrow('must be synchronous');
    expect(index.committedCopy().items).toEqual({});
    expect(backend.commits).toBe(0);
  });

  it('commits nothing for a section that only reads, or sets a key back to what it held', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const index = memoryIndex<Entry>({ [A]: { ownerId: 'alice' } }, {}, backend);
    const seen = await index.section(() => {
      const before = index.items[A];
      index.items[A] = { ownerId: 'bob' };
      index.items[A] = before;
      return Object.keys(index.items);
    });
    expect(seen).toEqual([A]);
    expect(backend.commits).toBe(0);
  });
});

describe('two replicas over one store', () => {
  it("see each other's writes and removals at their next section, never before", async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const two = await replica(backend);

    await one.section(() => {
      one.items[A] = { ownerId: 'alice' };
      one.erasedOwners[DIGEST] = 42;
    });
    // `two` has not looked: its last committed view is the empty boot.
    expect(two.committedCopy().items).toEqual({});
    expect(await two.section(() => [two.items[A], two.erasedOwners[DIGEST]])).toEqual([
      { ownerId: 'alice' },
      42,
    ]);

    await two.section(() => {
      delete two.items[A];
      delete two.erasedOwners[DIGEST];
    });
    expect(await one.section(() => [A in one.items, DIGEST in one.erasedOwners])).toEqual([
      false,
      false,
    ]);
    expect(one.watermark).toBe(two.watermark);
  });

  it('a check and its write in one section cannot be split by the other replica', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const two = await replica(backend);
    // Both register "the first claim of A" at once; exactly one wins, because the second section
    // applies the first one's row before its body runs.
    const claim = (index: MediaIndex<Entry>, owner: string) =>
      index.section(() => {
        if (A in index.items) return false;
        index.items[A] = { ownerId: owner };
        return true;
      });
    const results = await Promise.all([claim(one, 'alice'), claim(two, 'bob')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const owner = (await one.section(() => one.items[A])).ownerId;
    expect((await two.section(() => two.items[A])).ownerId).toBe(owner);
  });
});

describe('the sections of one replica', () => {
  it('run one at a time, in call order', async () => {
    const index = memoryIndex<Entry>({});
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) =>
        index.section(() => {
          order.push(n);
          index.items[A] = { lastAccessAt: n };
        })
      )
    );
    expect(order).toEqual([1, 2, 3]);
    expect(index.committedCopy().items[A].lastAccessAt).toBe(3);
  });
});

describe('the boot gate on the import mark', () => {
  it('refuses at the boot a database that has the rows but no import mark, naming the fix', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    await replica(backend);
    backend.marks.import = null;
    await expect(replica(backend)).rejects.toThrow(ImportMarkMissingError);
    await expect(replica(backend)).rejects.toThrow(/no .import. mark/);
  });

  it('refuses an EMPTY database with no mark when fresh start was not asked (an estate)', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    backend.marks.import = null;
    await expect(replica(backend)).rejects.toThrow(ImportMarkMissingError);
    expect(backend.marks.import).toBeNull();
  });

  it('starts fresh on an EMPTY database when asked (the local stack and the CI boot), writing the mark', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    backend.marks.import = null;
    const index = await replica(backend, true);
    expect(index.watermark).toBe(0);
    expect(backend.marks.import?.digest).toBe(FRESH_START_DIGEST);
    // The mark is durable: the next boot, flag off, is judged like an estate's and passes.
    await replica(backend);
  });

  it('never starts fresh over rows: a missing mark with rows is refused even when fresh start is asked', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const first = await replica(backend);
    await first.section(() => {
      first.items[A] = { ownerId: 'alice' };
    });
    backend.marks.import = null;
    await expect(replica(backend, true)).rejects.toThrow(ImportMarkMissingError);
  });

  it('judges by the one shared gate', () => {
    expect(judgeImportMark({ markPresent: true, maxSeq: 9 }, false)).toBe('present');
    expect(judgeImportMark({ markPresent: false, maxSeq: 0 }, true)).toBe('fresh-start');
    expect(() => judgeImportMark({ markPresent: false, maxSeq: 0 }, false)).toThrow(
      ImportMarkMissingError
    );
    expect(() => judgeImportMark({ markPresent: false, maxSeq: 3 }, true)).toThrow(
      ImportMarkMissingError
    );
  });

  it('boots with a mark, loading the rows another replica committed', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    await one.section(() => {
      one.items[A] = { ownerId: 'alice' };
    });
    const two = await replica(backend);
    expect(two.committedCopy().items).toEqual({ [A]: { ownerId: 'alice' } });
  });
});

describe('removal rows', () => {
  it('are reaped past the horizon, never the one holding the highest seq', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    let clock = 1_000_000;
    backend.now = () => clock;
    const index = await replica(backend);
    await index.section(() => {
      index.items[A] = {};
      index.items[B] = {};
      index.erasedOwners[DIGEST] = 1;
    });
    await index.section(() => {
      delete index.items[A];
      delete index.erasedOwners[DIGEST];
    });
    clock += 10;
    await index.section(() => {
      delete index.items[B];
    });
    clock += 100;
    // Within the horizon: nothing.
    expect(await index.reapRemovals(1_000)).toBe(0);
    // Past it: A and the erased-owner record, never B (the highest seq, which the next seq follows).
    expect(await index.reapRemovals(50)).toBe(2);
    expect([...backend.entries.keys()]).toEqual([B]);
    expect(backend.erased.size).toBe(0);
    expect(
      logged.log.some((l) => l.includes('2 removal row(s) older than the horizon reaped'))
    ).toBe(true);
    // The seq stays monotonic after a reap.
    const before = index.watermark;
    await index.section(() => {
      index.items[C] = {};
    });
    expect(index.watermark).toBe(before + 1);
  });
});

describe('close', () => {
  it('awaits the sections in flight, then releases the store', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const index = await replica(backend);
    const pending = index.section(() => {
      index.items[A] = { ownerId: 'alice' };
    });
    await index.close();
    await pending;
    expect(backend.entries.get(A)).toBeDefined();
  });
});

describe('a replica behind the reap', () => {
  it('reloads the whole index: a removal it never read and that was reaped is still seen', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    let clock = 1_000_000;
    backend.now = () => clock;
    const one = await replica(backend);
    const two = await replica(backend);
    await one.section(() => {
      one.items[A] = {};
      one.items[B] = {};
    });
    await two.section(() => Object.keys(two.items));
    await one.section(() => {
      delete one.items[A];
    });
    clock += 100;
    await one.section(() => {
      one.items[C] = {};
    });
    // A's removal row is reaped before `two` ever read it.
    expect(await one.reapRemovals(50)).toBe(1);
    expect(await two.section(() => Object.keys(two.items).sort())).toEqual([B, C]);
    expect(logged.warn.some((w) => w.includes('reloading the whole index'))).toBe(true);
    // Caught up: the next section is a delta again.
    logged.warn = [];
    await two.section(() => Object.keys(two.items));
    expect(logged.warn).toEqual([]);
  });
});

describe('the upload ledger (slice 2)', () => {
  const OWNER = 'c'.repeat(64);
  const LEDGER = { ledger: true } as const;

  /** A budget of `cap` bytes per owner judged in one section, as the service judges its own. */
  const reserveUnder = (index: MediaIndex<Entry>, cap: number, bytes: number) =>
    index.section(() => {
      const used = index.ledgerRows('member-upload', OWNER).reduce((sum, r) => sum + r.bytes, 0);
      if (used + bytes > cap) return null;
      return index.reserve('member-upload', OWNER, bytes, null);
    }, LEDGER);

  it('cannot be read or written outside a section, nor under a key that is not a pseudonym', async () => {
    const index = memoryIndex<Entry>();
    expect(() => index.ledgerRows('member-upload')).toThrow(IndexOutsideSectionError);
    expect(() => index.reserve('member-upload', OWNER, 1, null)).toThrow(IndexOutsideSectionError);
    await expect(
      index.section(() => index.reserve('member-upload', 'alice', 1, null), LEDGER)
    ).rejects.toThrow(IndexKeyError);
    // A section that did not ask for the ledger cannot touch it: it was not read.
    await expect(index.section(() => index.ledgerRows('member-upload'))).rejects.toThrow(
      LedgerNotLoadedError
    );
    await expect(
      index.section(() => index.reserve('member-upload', OWNER, 1, null))
    ).rejects.toThrow(LedgerNotLoadedError);
  });

  it('two replicas judge ONE budget: their reservations cannot both pass it', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const two = await replica(backend);
    const results = await Promise.all([reserveUnder(one, 10, 6), reserveUnder(two, 10, 6)]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect([...backend.ledger.values()].map((r) => r.bytes)).toEqual([6]);
  });

  it('a release in the section that reserved writes nothing; one outside it queues its own section', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    await one.section(() => one.reserve('chat-reel', OWNER, 5, null).release(), LEDGER);
    expect(backend.ledger.size).toBe(0);

    const held = (await reserveUnder(one, 10, 4)) as NonNullable<
      Awaited<ReturnType<typeof reserveUnder>>
    >;
    expect(backend.ledger.size).toBe(1);
    held.release();
    held.release();
    // This replica counts it released at once; the store, once the queued section commits.
    expect(one.ledgerCopy()).toEqual([]);
    await one.settle();
    expect(backend.ledger.size).toBe(0);
  });

  it('a release whose section fails is written by the next section, never lost', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const held = (await reserveUnder(one, 10, 4)) as NonNullable<
      Awaited<ReturnType<typeof reserveUnder>>
    >;
    const transact = backend.transact.bind(backend);
    const failing = jest
      .spyOn(backend, 'transact')
      .mockImplementationOnce(() => Promise.reject(new Error('database unreachable')));
    held.release();
    await one.settle();
    expect(backend.ledger.size).toBe(1);
    expect(logged.error).toEqual([expect.stringContaining('the next section of this replica')]);
    logged.error = [];
    failing.mockImplementation(transact);
    await one.section(() => undefined);
    expect(backend.ledger.size).toBe(0);
  });

  it('an insert whose section failed is deleted by the next one (its commit may have landed)', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const transact = backend.transact.bind(backend);
    // The commit lands, and its answer is lost.
    jest.spyOn(backend, 'transact').mockImplementationOnce(async (since, body, ledgerOf) => {
      await transact(since, body, ledgerOf);
      throw new Error('connection lost after COMMIT');
    });
    await expect(reserveUnder(one, 10, 4)).rejects.toThrow('connection lost after COMMIT');
    expect(backend.ledger.size).toBe(1);
    await one.section(() => undefined);
    expect(backend.ledger.size).toBe(0);
  });

  it("a dead boot's rows are released by the next section of a live one, at WARN; a live boot's are kept", async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const two = await replica(backend);
    await reserveUnder(one, 10, 6);
    // Alive: counted by the other replica, so its own reservation does not fit.
    expect(await reserveUnder(two, 10, 6)).toBeNull();
    expect(logged.warn).toEqual([]);

    backend.kill(one.liveBootId);
    expect(await reserveUnder(two, 10, 6)).not.toBeNull();
    expect([...backend.ledger.values()].map((r) => r.bootId)).toEqual([two.liveBootId]);
    expect(logged.warn).toEqual([
      expect.stringContaining(`1 ledger row(s) of boot(s) ${one.liveBootId} released`),
    ]);
  });

  it('only a section that asks for the ledger reads it; a release pending makes the next one read it', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const asked: Array<number | null> = [];
    const transact = backend.transact.bind(backend);
    jest.spyOn(backend, 'transact').mockImplementation((since, body, ledgerOf) => {
      asked.push(ledgerOf);
      return transact(since, body, ledgerOf);
    });
    await one.section(() => one.items[A]);
    const held = await one.section(() => one.reserve('chat-reel', OWNER, 1, null), LEDGER);
    expect(asked).toEqual([null, one.liveBootId]);
    held.release();
    await one.settle();
    // The release's own section read it (and checked the lock); a plain one after it does not.
    await one.section(() => one.items[A]);
    expect(asked).toEqual([null, one.liveBootId, one.liveBootId, null]);
    expect(backend.ledger.size).toBe(0);
  });

  it('releases outside a section are coalesced: one flushing section queued at a time', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const handles = await one.section(
      () => [1, 2, 3].map(() => one.reserve('member-upload', OWNER, 1, null)),
      LEDGER
    );
    const calls = jest.spyOn(backend, 'transact');
    for (const handle of handles) handle.release();
    await one.settle();
    expect(calls).toHaveBeenCalledTimes(1);
    expect(backend.ledger.size).toBe(0);
  });

  it('a replica whose OWN lock is free refuses every ledger section, and keeps serving the rest', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    backend.kill(one.liveBootId);
    await expect(reserveUnder(one, 10, 1)).rejects.toThrow(LivenessLostError);
    expect(backend.ledger.size).toBe(0);
    await one.section(() => {
      one.items[A] = { ownerId: 'alice' };
    });
    expect(backend.entries.get(A)?.value).toEqual({ ownerId: 'alice' });
  });

  it('an orderly stop releases its own rows, and nothing is reclaimed afterwards', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const one = await replica(backend);
    const two = await replica(backend);
    await reserveUnder(one, 10, 6);
    await one.close();
    expect(backend.ledger.size).toBe(0);
    expect(backend.liveBoots.has(one.liveBootId)).toBe(false);
    await two.section(() => undefined, LEDGER);
    expect(logged.warn).toEqual([]);
  });
});
