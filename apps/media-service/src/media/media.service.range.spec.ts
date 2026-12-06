/**
 * `MediaService.openDownload` - one segment of a blob at a time (CanaReels R2).
 *
 * What these cases hold: a part is read FROM THE STORE as a part (never the whole object sliced
 * here), a range past the end is how a truncated blob is seen, the retention tombstone answers a
 * part exactly as it answers the whole, and the access clock moves once per OPENING rather than once
 * per megabyte. A read judges its entry in ONE section (expiry and read together), and its access
 * clock is a second one that can fail without failing the read, and never revives an entry removed
 * while the bytes were read.
 */
import { Readable } from 'stream';
import { MediaService } from './media.service';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_PURGED = '33333333-3333-4333-8333-333333333333';
const UUID_MISSING = '44444444-4444-4444-8444-444444444444';

type MetaEntry = {
  createdAt: number;
  lastAccessAt: number;
  purgedAt?: number;
  purgeReason?: string;
};

type ServiceInternals = {
  meta: MediaIndex<MetaEntry>;
  storage: {
    get: (id: string) => Promise<unknown>;
    size: (id: string) => Promise<number | null>;
    getRange: (id: string, offset: number, length: number) => Promise<unknown>;
  };
  logger: {
    warn: (m: string) => void;
    log: (m: string) => void;
    debug: (m: string) => void;
    error: (m: string) => void;
  };
};

function streamOf(bytes: Buffer): Readable {
  return Readable.from([bytes]);
}

const BLOB = Buffer.from(Array.from({ length: 100 }, (_, i) => i));

function serviceWith(items: Record<string, MetaEntry>) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const internals = service as unknown as ServiceInternals;
  const reads: { kind: 'whole' | 'range'; offset?: number; length?: number }[] = [];
  const backend = new MemoryIndexBackend<MetaEntry>();
  /** Every section the service ran, and a switch making every WRITING section fail. */
  const sections = { count: 0, refusingWrites: false };
  const transact = backend.transact.bind(backend);
  backend.transact = (since, body, ledgerOf) => {
    sections.count += 1;
    return transact(
      since,
      (changes) => {
        const writes = body(changes);
        if (sections.refusingWrites && writes.items.length > 0) {
          throw new Error('database unreachable');
        }
        return writes;
      },
      ledgerOf
    );
  };
  internals.meta = memoryIndex(items, {}, backend);
  /** Runs while a whole object is read: what another request does meanwhile. */
  const duringRead = { run: async () => {} };
  internals.storage = {
    get: async (id) => {
      reads.push({ kind: 'whole' });
      await duringRead.run();
      return id === UUID_A ? streamOf(BLOB) : null;
    },
    size: (id) => Promise.resolve(id === UUID_A ? BLOB.length : null),
    getRange: (id, offset, length) => {
      reads.push({ kind: 'range', offset, length });
      return Promise.resolve(
        id === UUID_A ? streamOf(BLOB.subarray(offset, offset + length)) : null
      );
    },
  };
  const errored: string[] = [];
  internals.logger = {
    warn: () => {},
    log: () => {},
    debug: () => {},
    error: (m) => void errored.push(m),
  };
  return {
    service,
    internals,
    reads,
    persisted: () => backend.commits,
    items,
    sections,
    errored,
    duringRead,
  };
}

/** The opened download read to its end, in the shape these cases were written in. */
async function downloadBuffered(service: MediaService, id: string, range: string | undefined) {
  const opened = await service.openDownload(id, range);
  if (opened.status !== 'ok') return opened;
  const chunks: Buffer[] = [];
  for await (const chunk of opened.stream as AsyncIterable<Buffer>) chunks.push(chunk);
  return { ...opened, stream: undefined, data: Buffer.concat(chunks) };
}

describe('MediaService.openDownload', () => {
  it('records the access BEFORE the store is opened, and logs a stream error nobody is piping yet', async () => {
    const { service, internals, reads, sections } = serviceWith({
      [UUID_A]: { createdAt: 1_000, lastAccessAt: 1_000 },
    });
    const warnings: string[] = [];
    internals.logger.warn = (m: string) => void warnings.push(m);
    const { PassThrough } = await import('stream');
    const stream = new PassThrough();
    let sectionsWhenOpened = -1;
    internals.storage.get = async () => {
      sectionsWhenOpened = sections.count;
      reads.push({ kind: 'whole' });
      return stream;
    };
    const sectionsBefore = sections.count;
    const opened = await service.openDownload(UUID_A, undefined);
    expect(opened.status).toBe('ok');
    // The access clock's section ran before the object was opened.
    expect(sectionsWhenOpened).toBeGreaterThan(sectionsBefore + 1);
    // A store reset while nothing reads the stream yet: logged, and the process is still here.
    stream.destroy(new Error('reset in the gap'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(warnings.some((w) => w.includes('reset in the gap'))).toBe(true);
  });

  const OLD = 1_000;

  it('serves the whole object when no range is asked, as download always did', async () => {
    const { service } = serviceWith({ [UUID_A]: { createdAt: OLD, lastAccessAt: OLD } });
    const result = await downloadBuffered(service, UUID_A, undefined);
    expect(result).toMatchObject({ status: 'ok', size: 100, range: null });
    expect(result.status === 'ok' && result.data.equals(BLOB)).toBe(true);
  });

  it('reads a part from the store as a part, and names the whole size', async () => {
    const { service, reads } = serviceWith({ [UUID_A]: { createdAt: OLD, lastAccessAt: OLD } });
    const result = await downloadBuffered(service, UUID_A, 'bytes=20-29');
    expect(result).toMatchObject({ status: 'ok', size: 100, range: { start: 20, end: 29 } });
    expect(result.status === 'ok' && [...result.data]).toEqual(
      Array.from({ length: 10 }, (_, i) => 20 + i)
    );
    expect(reads).toEqual([{ kind: 'range', offset: 20, length: 10 }]);
  });

  it('clamps a range past the end - the reader opens with "header and a whole segment"', async () => {
    const { service } = serviceWith({ [UUID_A]: { createdAt: OLD, lastAccessAt: OLD } });
    const result = await downloadBuffered(service, UUID_A, 'bytes=0-1048595');
    expect(result).toMatchObject({ status: 'ok', range: { start: 0, end: 99 } });
  });

  it('answers unsatisfiable for a range that starts past the end - a truncated blob', async () => {
    const { service, reads } = serviceWith({ [UUID_A]: { createdAt: OLD, lastAccessAt: OLD } });
    expect(await downloadBuffered(service, UUID_A, 'bytes=100-199')).toEqual({
      status: 'unsatisfiable',
      size: 100,
    });
    expect(reads).toEqual([]);
  });

  it('answers purged for a part of a purged object, exactly as for the whole', async () => {
    const { service } = serviceWith({
      [UUID_PURGED]: {
        createdAt: OLD,
        lastAccessAt: OLD,
        purgedAt: OLD,
        purgeReason: 'retention_expired',
      },
    });
    expect(await downloadBuffered(service, UUID_PURGED, 'bytes=0-9')).toEqual({ status: 'purged' });
  });

  it('answers not found for an object the store does not hold', async () => {
    const { service } = serviceWith({});
    expect(await downloadBuffered(service, UUID_MISSING, 'bytes=0-9')).toEqual({
      status: 'not_found',
    });
  });

  it('classifies a whole download: tombstone is purged, no object and no entry is not_found', async () => {
    // The two answers the client tells apart (410 -> expired, 404 -> not-found, both permanent and
    // never retried). A tombstone trimmed after its own window leaves nothing to tell a purge from
    // an id that never existed, so that case is a 404 by construction, not by a lost file.
    const { service } = serviceWith({
      [UUID_PURGED]: {
        createdAt: OLD,
        lastAccessAt: OLD,
        purgedAt: OLD,
        purgeReason: 'retention_expired',
      },
    });
    expect(await service.download(UUID_PURGED)).toEqual({ status: 'purged' });
    expect(await service.download(UUID_MISSING)).toEqual({ status: 'not_found' });
  });

  it('moves the access clock on the opening part only, not on every segment', async () => {
    const { service, persisted, items } = serviceWith({
      [UUID_A]: { createdAt: OLD, lastAccessAt: OLD },
    });
    await downloadBuffered(service, UUID_A, 'bytes=40-49');
    expect(items[UUID_A].lastAccessAt).toBe(OLD);
    expect(persisted()).toBe(0);

    await downloadBuffered(service, UUID_A, 'bytes=0-9');
    expect(items[UUID_A].lastAccessAt).toBeGreaterThan(OLD);
    expect(persisted()).toBe(1);
  });

  it('refuses an id that is not a UUID before touching the store', async () => {
    const { service, reads } = serviceWith({});
    await expect(downloadBuffered(service, '../etc/passwd', 'bytes=0-9')).rejects.toThrow(
      'Invalid mediaId'
    );
    expect(reads).toEqual([]);
  });

  it('judges its entry in ONE section, and moves the clock in one more', async () => {
    const { service, sections } = serviceWith({ [UUID_A]: { createdAt: OLD, lastAccessAt: OLD } });
    await downloadBuffered(service, UUID_A, undefined);
    expect(sections.count).toBe(2);
    sections.count = 0;
    await downloadBuffered(service, UUID_A, 'bytes=40-49');
    expect(sections.count).toBe(1);
    sections.count = 0;
    await service.download(UUID_A);
    expect(sections.count).toBe(2);
  });

  it('serves the bytes when the access clock cannot be written, and says so at ERROR', async () => {
    const { service, sections, errored, items } = serviceWith({
      [UUID_A]: { createdAt: OLD, lastAccessAt: OLD },
    });
    sections.refusingWrites = true;
    const result = await downloadBuffered(service, UUID_A, undefined);
    expect(result).toMatchObject({ status: 'ok', size: 100 });
    expect(items[UUID_A].lastAccessAt).toBe(OLD);
    expect(
      errored.some((e) => e.includes('served, but its access clock could not be written'))
    ).toBe(true);
  });

  it('does not revive an entry removed while its bytes were read', async () => {
    const { service, internals, duringRead, items } = serviceWith({
      [UUID_A]: { createdAt: OLD, lastAccessAt: OLD },
    });
    duringRead.run = () =>
      internals.meta.section(() => {
        delete internals.meta.items[UUID_A];
      });
    expect(await service.download(UUID_A)).toMatchObject({ status: 'ok' });
    expect(items[UUID_A]).toBeUndefined();
  });
});
