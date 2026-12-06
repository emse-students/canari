/// <reference types="jest" />

/**
 * THE MEDIA INDEX'S SECTIONS (media-index.ts; docs/wiki/services/media-service.md, "Moving the state
 * to Postgres"). Over the in-memory store, which has the Postgres store's semantics; the same
 * properties against a real database are in `media-index.integration.spec.ts`.
 *
 * Pinned, each because the opposite is a plausible mistake:
 *  - the map cannot be read or written outside a section, and an entry cannot be edited in place;
 *  - a body that throws, or returns a promise, keeps nothing and commits nothing;
 *  - two replicas over one store see each other's writes AND removals at their next section;
 *  - the sections of one replica run one at a time, in call order;
 *  - the rollback snapshot holds committed state under the watermark that names it;
 *  - at boot, a JSON index written by a build without Postgres is imported as the truth ONCE (the
 *    `import` mark, so a crash before the next snapshot, or a second replica, never re-imports it),
 *    when Postgres holds nothing after the last snapshot (an import counting as one); over rows it
 *    never saw it is MERGED against the base beside it, and refused at ERROR only with no base. One
 *    written by this build is not, one AHEAD of Postgres (a restore) is kept aside at ERROR under a
 *    name that never overwrites, and an unreadable one refuses the boot;
 *  - removal rows are reaped past the horizon, never the one holding the highest seq, and a replica
 *    behind the reap reloads whole; kept-aside files are reaped past the same horizon.
 */
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import {
  IndexKeyError,
  IndexOutsideSectionError,
  LedgerNotLoadedError,
  LivenessLostError,
  MediaIndex,
  baseFileOf,
  importVerdict,
} from './media-index';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';

type Entry = { ownerId?: string; lastAccessAt?: number; purgedAt?: number };

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const E = '55555555-5555-4555-8555-555555555555';
const DIGEST = 'a'.repeat(64);

const dirs: string[] = [];
function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-index-'));
  dirs.push(dir);
  return path.join(dir, 'media_metadata.json');
}
afterAll(() => {
  for (const dir of dirs) fs.removeSync(dir);
});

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

/** The kept-aside files of `file` of one kind, by name. */
function asides(file: string, kind: string): string[] {
  const prefix = `${path.basename(file)}.${kind}-`;
  return fs
    .readdirSync(path.dirname(file))
    .filter((name) => name.startsWith(prefix))
    .map((name) => path.join(path.dirname(file), name));
}

/** A booted replica over `backend`, with an optional snapshot file. */
async function replica(
  backend: MemoryIndexBackend<Entry>,
  file: string | null = null
): Promise<MediaIndex<Entry>> {
  // A tombstone is a removal in all but name, as the service says (media.service.ts).
  const index = new MediaIndex<Entry>(backend, file, undefined, (e) => Boolean(e.purgedAt));
  await index.boot();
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

describe('the rollback snapshot', () => {
  it('holds the committed state under the watermark that names it, written through a temp file', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
    for (const n of [1, 2, 3]) {
      await index.section(() => {
        index.items[A] = { lastAccessAt: n };
      });
    }
    await index.flushSnapshots();
    expect(await fs.readJson(file)).toEqual({
      items: { [A]: { lastAccessAt: 3 } },
      erasedOwners: {},
      postgresSeq: index.watermark,
    });
    // The base beside it holds the same bytes: what a rollback started from, for the roll-forward.
    expect(await fs.readJson(baseFileOf(file))).toEqual(await fs.readJson(file));
    expect(await fs.pathExists(`${file}.tmp`)).toBe(false);
  });

  it('is not written for a section that changed nothing', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
    // The boot writes one (what a rollback reads from then on); a section that wrote nothing does not.
    expect(await fs.readJson(file)).toEqual({ items: {}, erasedOwners: {}, postgresSeq: 0 });
    await fs.remove(file);
    await index.section(() => Object.keys(index.items));
    await index.flushSnapshots();
    expect(await fs.pathExists(file)).toBe(false);
  });
});

describe('the boot', () => {
  it('imports a JSON index written by a build without Postgres as the truth, removals included', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const before = await replica(backend);
    await before.section(() => {
      before.items[A] = { ownerId: 'stale' };
      before.items[C] = { ownerId: 'gone-since' };
    });
    // A rollback: the build without Postgres started from the last snapshot, which held every row.
    await backend.markSnapshot(before.watermark);
    const file = tmpFile();
    await fs.writeJson(file, {
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' }, 'not-a-uuid': {} },
      erasedOwners: { [DIGEST]: 7, short: 1 },
    });

    const booted = await replica(backend, file);
    expect(booted.committedCopy()).toEqual({
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' } },
      erasedOwners: { [DIGEST]: 7 },
    });
    // The replica that was already running learns of the import, the removal of C included.
    expect(await before.section(() => ({ ...before.items }))).toEqual({
      [A]: { ownerId: 'alice' },
      [B]: { ownerId: 'bob' },
    });
    // The import and what it could not read are both said.
    expect(
      logged.warn.some((w) => w.includes('imported as the truth: 3 row(s) written, 1 removed'))
    ).toBe(true);
    expect(logged.warn.some((w) => w.includes('2 unreadable row(s), not imported'))).toBe(true);
    // The boot stamped the file: it is no longer a candidate import.
    expect((await fs.readJson(file)).postgresSeq).toBe(booted.watermark);
  });

  it('imports a file once: a restart that finds it again (the snapshot never landed) reverts nothing', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    const unstamped = { items: { [A]: { ownerId: 'alice' } }, erasedOwners: {} };
    await fs.writeJson(file, unstamped);
    const first = await replica(backend, file);
    await first.section(() => {
      first.items[B] = { ownerId: 'bob' };
      delete first.items[A];
    });
    await first.flushSnapshots();
    // A SIGKILL before the boot's snapshot landed, or a disk that refused it: the same bytes again.
    await fs.writeJson(file, unstamped);

    const second = await replica(backend, file);
    expect(second.committedCopy().items).toEqual({ [B]: { ownerId: 'bob' } });
    expect(backend.marks.import?.seq).toBe(1);
    expect(logged.log.some((l) => l.includes('the one already imported (same digest)'))).toBe(true);
    // A second replica booting on the same pre-Postgres file at once imports nothing either.
    await fs.writeJson(file, unstamped);
    const third = await replica(backend, file);
    expect(third.committedCopy().items).toEqual({ [B]: { ownerId: 'bob' } });
  });

  it('refuses at ERROR, with NO base, a file that would revert rows committed after the last snapshot', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    // A replica with no snapshot file: its rows were never covered by a snapshot (seq 0), as when
    // every snapshot write failed. No asynchronous snapshot write can move the mark under the test.
    const running = await replica(backend);
    await running.section(() => {
      running.items[A] = { ownerId: 'alice' };
    });
    await running.section(() => {
      running.items[B] = { ownerId: 'bob' };
    });
    // A rollback started from an older file and wrote its own, unstamped.
    await fs.writeJson(file, { items: { [C]: { ownerId: 'carol' } }, erasedOwners: {} });

    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({
      [A]: { ownerId: 'alice' },
      [B]: { ownerId: 'bob' },
    });
    const refusal = logged.error.find((e) => e.includes('NOT imported, Postgres stays the index'));
    expect(refusal).toContain('2 row(s) committed after the last snapshot written (seq 0');
    const [aside] = asides(file, 'refused');
    expect(aside).toMatch(new RegExp(`refused-${booted.watermark}-\\d+$`));
    expect(await fs.readJson(aside)).toEqual({
      items: { [C]: { ownerId: 'carol' } },
      erasedOwners: {},
    });
    expect(backend.marks.import).toBeNull();
    logged.error = [];
  });

  it('keeps aside at ERROR a stamped file AHEAD of Postgres (a restore paired an older database)', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    await fs.writeJson(file, { items: { [A]: {} }, erasedOwners: {}, postgresSeq: 9 });
    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({});
    expect(
      logged.error.some((e) => e.includes('a restore paired a database older than the file'))
    ).toBe(true);
    const [aside] = asides(file, 'ahead-of-postgres');
    expect((await fs.readJson(aside)).postgresSeq).toBe(9);
    expect((await fs.readJson(file)).postgresSeq).toBe(0);
    logged.error = [];
  });

  it('never overwrites a kept-aside file: a name already taken refuses the boot', async () => {
    const file = tmpFile();
    await fs.writeJson(file, { items: {}, erasedOwners: {}, postgresSeq: 9 });
    jest.spyOn(Date, 'now').mockReturnValue(1_000);
    await fs.writeJson(`${file}.ahead-of-postgres-0-1000`, { evidence: true });
    const index = new MediaIndex<Entry>(new MemoryIndexBackend<Entry>(), file);
    await expect(index.boot()).rejects.toThrow('refusing to boot rather than overwrite it');
    expect(await fs.readJson(`${file}.ahead-of-postgres-0-1000`)).toEqual({ evidence: true });
  });

  it('MERGES a rollback over rows it never saw: its own changes applied, the others kept', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    const running = await replica(backend, file);
    await running.section(() => {
      running.items[A] = { ownerId: 'alice' };
      running.items[B] = { ownerId: 'bob' };
    });
    await running.close();
    // Rows the snapshot never held: a replica writing no file commits E after it.
    const other = await replica(backend);
    await other.section(() => {
      other.items[E] = { ownerId: 'erin' };
    });
    // The rollback started from the snapshot, removed A, added D, and wrote its own file.
    await fs.writeJson(file, {
      items: { [B]: { ownerId: 'bob' }, [D]: { ownerId: 'dan' } },
      erasedOwners: {},
    });

    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({
      [B]: { ownerId: 'bob' },
      [D]: { ownerId: 'dan' },
      [E]: { ownerId: 'erin' },
    });
    expect(
      logged.warn.some((w) =>
        w.includes('merged: what it changed from its base, 1 row(s) written, 1 removed')
      )
    ).toBe(true);
    expect(backend.marks.import?.digest).toBeDefined();
  });

  it('imports, not refuses, after an import whose boot snapshot never landed and a rollback', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    // The first import, then a crash before the boot's snapshot: no base, the file still unstamped.
    await backend.boot({
      items: { [A]: { ownerId: 'alice' } },
      erasedOwners: {},
      digest: 'first',
      readBase: () => null,
      isGone: () => false,
    });
    // The rollback read that file and wrote G.
    await fs.writeJson(file, {
      items: { [A]: { ownerId: 'alice' }, [B]: { ownerId: 'bob' } },
      erasedOwners: {},
    });
    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({
      [A]: { ownerId: 'alice' },
      [B]: { ownerId: 'bob' },
    });
    expect(logged.warn.some((w) => w.includes('imported as the truth'))).toBe(true);
  });

  it('does not import a JSON index this build wrote (it carries postgresSeq)', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    const first = await replica(backend, file);
    await first.section(() => {
      first.items[A] = { ownerId: 'alice' };
    });
    await first.flushSnapshots();
    const older = await fs.readJson(file);
    await first.section(() => {
      delete first.items[A];
    });
    await first.flushSnapshots();
    // A crash before the second snapshot landed: the file is older than the rows, and not the truth.
    await fs.writeJson(file, older);

    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({});
    expect(logged.log.some((l) => l.includes('written by a Postgres build, not imported'))).toBe(
      true
    );
  });

  it('refuses to boot over an unreadable JSON index rather than import it as empty', async () => {
    const file = tmpFile();
    await fs.writeFile(file, '{ "items": ');
    const index = new MediaIndex<Entry>(new MemoryIndexBackend<Entry>(), file);
    await expect(index.boot()).rejects.toThrow('unreadable - refusing to boot');
  });

  it('judges an unstamped file by the marks, one rule for both stores', () => {
    const fresh = { maxSeq: 0, importedDigest: null, snapshotSeq: 0 };
    expect(importVerdict('d1', fresh, false)).toBe('import');
    expect(importVerdict('d1', { ...fresh, maxSeq: 5, importedDigest: 'd1' }, true)).toBe(
      'already-imported'
    );
    const ahead = { maxSeq: 6, importedDigest: 'd1', snapshotSeq: 5 };
    expect(importVerdict('d2', { ...ahead, maxSeq: 5 }, true)).toBe('import');
    expect(importVerdict('d2', ahead, true)).toBe('merge');
    expect(importVerdict('d2', ahead, false)).toBe('refused');
  });

  it('boots empty with no file', async () => {
    const index = await replica(new MemoryIndexBackend<Entry>(), tmpFile());
    expect(index.committedCopy()).toEqual({ items: {}, erasedOwners: {} });
    expect(index.watermark).toBe(0);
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

describe('the snapshot written before an exit (liveness lost)', () => {
  it('waits for the write in flight on the same temp files, and nothing is queued after it', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
    // Every write of the snapshot pair, start and end, and the queued writer held inside its write
    // (the ES module namespace of fs-extra cannot be spied on; the pair's one writer can).
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inFlight = new Promise<void>((resolve) => (entered = resolve));
    const seam = index as unknown as { writeSnapshotFiles(state: unknown): Promise<void> };
    const write = seam.writeSnapshotFiles.bind(index);
    let writes = 0;
    jest.spyOn(seam, 'writeSnapshotFiles').mockImplementation(async (state) => {
      const n = ++writes;
      events.push(`start ${n}`);
      if (n === 1) {
        entered();
        await gate;
      }
      await write(state);
      events.push(`end ${n}`);
    });

    await index.section(() => {
      index.items[A] = { lastAccessAt: 1 };
    });
    await inFlight;
    const exit = index.snapshotBeforeExit();
    // A section committed after the loss queues no write of its own: the exit write carries it.
    await index.section(() => {
      index.items[B] = { lastAccessAt: 2 };
    });
    expect(logged.debug.some((line) => line.includes('snapshot not queued'))).toBe(true);
    release();
    await exit;
    await index.flushSnapshots();

    // Two writers, one after the other: never interleaved on the temp files, and no third.
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    const main = await fs.readJson(file);
    expect(main).toEqual({
      items: { [A]: { lastAccessAt: 1 }, [B]: { lastAccessAt: 2 } },
      erasedOwners: {},
      postgresSeq: index.watermark,
    });
    expect(await fs.readJson(baseFileOf(file))).toEqual(main);
    expect(await fs.pathExists(`${file}.tmp`)).toBe(false);
    expect(await fs.pathExists(`${baseFileOf(file)}.tmp`)).toBe(false);
  });
});

describe('close', () => {
  it('awaits the sections in flight, then writes their snapshot', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
    const pending = index.section(() => {
      index.items[A] = { ownerId: 'alice' };
    });
    await index.close();
    await pending;
    expect((await fs.readJson(file)).items).toEqual({ [A]: { ownerId: 'alice' } });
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

describe('kept-aside index files', () => {
  it('are reaped past the horizon, a younger one kept', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
    const old = `${file}.refused-3-${Date.now() - 10_000}`;
    const young = `${file}.ahead-of-postgres-4-${Date.now()}`;
    await fs.writeJson(old, {});
    await fs.writeJson(young, {});
    await index.reapRemovals(5_000);
    expect(await fs.pathExists(old)).toBe(false);
    expect(await fs.pathExists(young)).toBe(true);
    expect(await fs.pathExists(file)).toBe(true);
  });
});

describe('a roll-forward merge never undoes a removal Postgres committed after the base', () => {
  /** A replica writing the snapshot pair, a second writing none (the commits a rollback never sees). */
  async function staged() {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    const running = await replica(backend, file);
    await running.section(() => {
      running.items[A] = { ownerId: 'alice', lastAccessAt: 1 };
      running.items[B] = { ownerId: 'bob', lastAccessAt: 1 };
      running.erasedOwners[DIGEST] = 100;
    });
    await running.close();
    const base = await fs.readJson(baseFileOf(file));
    const other = await replica(backend);
    return { backend, file, base, other };
  }

  it('an erasure (a tombstone, a raised record) wins over the rollback touching the entry', async () => {
    const { backend, file, base, other } = await staged();
    // Committed after the base, then an unclean stop: no snapshot names it.
    await other.section(() => {
      other.items[A] = { lastAccessAt: 1, purgedAt: 5 };
      other.erasedOwners[DIGEST] = 200;
    });
    // The rollback touched A's clock (bringing alice back) and dropped the record.
    await fs.writeJson(file, {
      items: { ...base.items, [A]: { ownerId: 'alice', lastAccessAt: 9 } },
      erasedOwners: {},
    });
    const booted = await replica(backend, file);
    expect(booted.committedCopy().items[A]).toEqual({ lastAccessAt: 1, purgedAt: 5 });
    expect(booted.committedCopy().erasedOwners).toEqual({ [DIGEST]: 200 });
  });

  it('a record raised by the rollback is raised; never lowered', async () => {
    const { backend, file, base, other } = await staged();
    await other.section(() => {
      other.erasedOwners[DIGEST] = 200;
    });
    await fs.writeJson(file, { items: base.items, erasedOwners: { [DIGEST]: 150 } });
    expect((await replica(backend, file)).committedCopy().erasedOwners).toEqual({ [DIGEST]: 200 });
    // The same file again is already imported; a rollback that RAISED it wins.
    await fs.writeJson(file, { items: base.items, erasedOwners: { [DIGEST]: 300 } });
    expect((await replica(backend, file)).committedCopy().erasedOwners).toEqual({ [DIGEST]: 300 });
  });

  it('a plain delete wins over the rollback touching the entry', async () => {
    const { backend, file, base, other } = await staged();
    await other.section(() => {
      delete other.items[B];
    });
    await fs.writeJson(file, {
      items: { ...base.items, [B]: { ownerId: 'bob', lastAccessAt: 9 } },
      erasedOwners: base.erasedOwners,
    });
    const booted = await replica(backend, file);
    expect(booted.committedCopy().items[B]).toBeUndefined();
    expect(booted.committedCopy().items[A]).toEqual({ ownerId: 'alice', lastAccessAt: 1 });
  });

  it('a crash between the two renames (base older than the file read) merges what the rollback did', async () => {
    const backend = new MemoryIndexBackend<Entry>();
    const file = tmpFile();
    const running = await replica(backend, file);
    await running.section(() => {
      running.items[A] = { lastAccessAt: 1 };
    });
    await running.flushSnapshots();
    const olderBase = await fs.readJson(baseFileOf(file));
    await running.section(() => {
      running.items[A] = { lastAccessAt: 2 };
    });
    await running.close();
    // The main file landed at the newer seq, the base did not: it is the older one.
    await fs.writeJson(baseFileOf(file), olderBase);
    const read = await fs.readJson(file);
    // The rollback read the newer main file and added C.
    await fs.writeJson(file, {
      items: { ...read.items, [C]: { lastAccessAt: 3 } },
      erasedOwners: {},
    });
    // A commit the snapshots never held (the merge's other side).
    const other = await replica(backend);
    await other.section(() => {
      other.items[B] = { lastAccessAt: 4 };
    });
    // Nothing was committed to A after the newer capture: its extra difference is a no-op.
    const booted = await replica(backend, file);
    expect(booted.committedCopy().items).toEqual({
      [A]: { lastAccessAt: 2 },
      [B]: { lastAccessAt: 4 },
      [C]: { lastAccessAt: 3 },
    });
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
    await one.flushSnapshots();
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
    await one.flushSnapshots();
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
    await one.flushSnapshots();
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
    await one.flushSnapshots();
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
