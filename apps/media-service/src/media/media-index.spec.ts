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
 *  - at boot, a JSON index written by a build without Postgres is imported as the truth, one written
 *    by this build is not, and an unreadable one refuses the boot.
 */
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { IndexKeyError, IndexOutsideSectionError, MediaIndex } from './media-index';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';

type Entry = { ownerId?: string; lastAccessAt?: number };

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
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

/** A booted replica over `backend`, with an optional snapshot file. */
async function replica(
  backend: MemoryIndexBackend<Entry>,
  file: string | null = null
): Promise<MediaIndex<Entry>> {
  const index = new MediaIndex<Entry>(backend, file);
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
    expect(await fs.pathExists(`${file}.tmp`)).toBe(false);
  });

  it('is not written for a section that changed nothing', async () => {
    const file = tmpFile();
    const index = await replica(new MemoryIndexBackend<Entry>(), file);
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

  it('boots empty with no file', async () => {
    const index = await replica(new MemoryIndexBackend<Entry>(), tmpFile());
    expect(index.committedCopy()).toEqual({ items: {}, erasedOwners: {} });
    expect(index.watermark).toBe(0);
  });
});
