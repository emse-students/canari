/**
 * The member's daily upload bound: what one member may upload in a rolling 24 hours, every class and
 * every upload route together (docs/wiki/services/media-service.md).
 *
 * Pinned, each because the opposite is a plausible mistake:
 *  - every upload records its size, whatever its class - the sum is read from the index;
 *  - the refusal is a 422 carrying a CODE (the status every released app stops on), and one WARN
 *    line with the member's day in it;
 *  - the bytes are RESERVED in the tick that checks them, and given back when the store refuses;
 *  - a refusal by the `chat-reel` budget leaves nothing reserved against the member's bound.
 */
import { HttpException, HttpStatus } from '@nestjs/common';
import { CHAT_REEL_OVER_BUDGET, MEMBER_UPLOAD_OVER_BUDGET, MediaService } from './media.service';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';
import { erasedOwnerKey } from './erased-owners';
import type { MediaIndex } from './media-index';

type Entry = {
  createdAt: number;
  lastAccessAt: number;
  purgedAt?: number;
  retentionClass?: string;
  ownerId?: string;
  size?: number;
};

type ServiceInternals = {
  meta: MediaIndex<Entry>;
  storage: Record<string, unknown>;
  logger: Record<'log' | 'debug' | 'warn' | 'error', (msg: string) => void>;
  uploadLocks: Map<string, Promise<void>>;
};

/** The store behind each service's index: what the ledger assertions read. */
const stores = new WeakMap<object, MemoryIndexBackend<Entry>>();

/**
 * The member-upload bytes reserved per owner pseudonym, as the STORE holds them once every queued
 * section (a release's among them) has committed - what another replica would read.
 */
async function memberReserved(internals: ServiceInternals): Promise<Map<string, number>> {
  await internals.meta.flushSnapshots();
  const out = new Map<string, number>();
  for (const row of (stores.get(internals.meta) as MemoryIndexBackend<Entry>).ledger.values()) {
    if (row.kind !== 'member-upload') continue;
    out.set(row.ownerKey, (out.get(row.ownerKey) ?? 0) + row.bytes);
  }
  return out;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DAY = 24 * 60 * 60 * 1000;

const stored = (
  ownerId: string,
  bytes: number,
  retentionClass?: string,
  ageMs = 60_000
): Entry => ({
  createdAt: Date.now() - ageMs,
  lastAccessAt: Date.now(),
  ownerId,
  size: bytes,
  ...(retentionClass ? { retentionClass } : {}),
});

/** A service over an index holding the planted metadata, and a recording storage stub. */
function serviceWith(items: Record<string, Entry>) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const put: number[] = [];
  const warned: string[] = [];
  const failPut = { value: false };
  const internals = service as unknown as ServiceInternals;
  const store = new MemoryIndexBackend<Entry>();
  internals.meta = memoryIndex(items, {}, store);
  stores.set(internals.meta, store);
  internals.storage = {
    // Yields first: the real store write is an await, the gap a concurrent upload slips through
    // when the bound is checked but not reserved.
    put: async (_id: string, _data: Buffer, size: number) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (failPut.value) throw new Error('store down');
      put.push(size);
    },
  };
  internals.logger = {
    log: () => {},
    debug: () => {},
    warn: (msg) => void warned.push(msg),
    error: () => {},
  };
  internals.uploadLocks = new Map();
  return { service, put, warned, failPut, internals };
}

describe("the member's daily upload bound (2 GB)", () => {
  it('records the size of an upload of any class', async () => {
    const items: Record<string, Entry> = {};
    const { service } = serviceWith(items);

    const ephemeral = await service.upload(Buffer.alloc(100), 'member', 'ephemeral');
    const unclassified = await service.upload(Buffer.alloc(200), 'member', undefined);

    expect(items[ephemeral].size).toBe(100);
    expect(items[unclassified].size).toBe(200);
  });

  it('refuses with a 422 and its code the upload that would cross it, and stores nothing', async () => {
    const { service, put } = serviceWith({ a: stored('member', 2 * GB - MB, 'ephemeral') });

    const refused = service.upload(Buffer.alloc(2 * MB), 'member', 'archive');

    await expect(refused).rejects.toBeInstanceOf(HttpException);
    await expect(refused).rejects.toMatchObject({
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      response: { code: MEMBER_UPLOAD_OVER_BUDGET },
    });
    expect(put).toEqual([]);
  });

  it('accepts the upload that lands exactly on it', async () => {
    const { service, put } = serviceWith({ a: stored('member', 2 * GB - MB, 'ephemeral') });

    await service.upload(Buffer.alloc(MB), 'member', 'archive');

    expect(put).toEqual([MB]);
  });

  it("says the member's day in ONE warn line per refusal", async () => {
    const { service, warned } = serviceWith({
      a: stored('member', GB, 'ephemeral'),
      b: stored('member', GB, 'archive'),
    });

    await expect(service.upload(Buffer.alloc(10), 'member', undefined)).rejects.toMatchObject({
      response: { code: MEMBER_UPLOAD_OVER_BUDGET },
    });

    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('[MEMBER_UPLOAD_BUDGET]');
    expect(warned[0]).toContain(`2 uploads and ${2 * GB} bytes`);
    expect(warned[0]).toContain('10 more');
  });

  it("sums every class of the CALLER's last 24 hours, and nothing else", async () => {
    const { service, put } = serviceWith({
      // Somebody else's, the caller's own from two days ago, and one stored before sizes were kept.
      other: stored('someone-else', 2 * GB, 'ephemeral'),
      old: stored('member', 2 * GB, 'archive', 2 * DAY),
      unsized: { createdAt: Date.now(), lastAccessAt: Date.now(), ownerId: 'member' },
      // What counts: three classes of the caller, today.
      a: stored('member', GB, 'ephemeral'),
      b: stored('member', 512 * MB, 'reel'),
      c: stored('member', 511 * MB, undefined),
    });

    await service.upload(Buffer.alloc(MB), 'member', 'association');
    await expect(service.upload(Buffer.alloc(1), 'member', 'ephemeral')).rejects.toMatchObject({
      response: { code: MEMBER_UPLOAD_OVER_BUDGET },
    });

    expect(put).toEqual([MB]);
  });

  it('does not meter an upload that has no owner', async () => {
    const { service, put } = serviceWith({ a: stored('member', 2 * GB, 'ephemeral') });

    await service.upload(Buffer.alloc(MB), undefined, undefined);

    expect(put).toEqual([MB]);
  });
});

describe("the member's daily upload bound is RESERVED, not just checked", () => {
  it('lets exactly the uploads that fit through when they run CONCURRENTLY', async () => {
    const { service, put, internals } = serviceWith({
      a: stored('member', 2 * GB - 2 * MB, 'ephemeral'),
    });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => service.upload(Buffer.alloc(MB), 'member', 'ephemeral'))
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(put).toEqual([MB, MB]);
    expect((await memberReserved(internals)).size).toBe(0);
  });

  it('gives the bytes back when the store write fails', async () => {
    const { service, put, failPut, internals } = serviceWith({
      a: stored('member', 2 * GB - MB, 'ephemeral'),
    });
    failPut.value = true;
    await expect(service.upload(Buffer.alloc(MB), 'member', 'ephemeral')).rejects.toThrow(
      'store down'
    );
    expect((await memberReserved(internals)).size).toBe(0);

    failPut.value = false;
    await service.upload(Buffer.alloc(MB), 'member', 'ephemeral');

    expect(put).toEqual([MB]);
  });

  it('reserves nothing for an upload the chat-reel budget refuses', async () => {
    const { service, internals } = serviceWith({
      a: {
        ...stored('member', 499 * MB, 'chat-reel'),
      },
    });

    await expect(service.upload(Buffer.alloc(2 * MB), 'member', 'chat-reel')).rejects.toMatchObject(
      { response: { code: CHAT_REEL_OVER_BUDGET } }
    );

    expect((await memberReserved(internals)).size).toBe(0);
  });

  it("a session's reservation is the SESSION's: held while it is open, through its boot's death, released by its end", async () => {
    const { service, internals } = serviceWith({});
    const store = stores.get(internals.meta) as MemoryIndexBackend<Entry>;
    const sessionId = '0b5a7c1e-2f4d-4a8b-9c3d-5e6f7a8b9c0d';
    const now = Date.now();
    await store.sessions.insertUnderCaps(
      {
        id: sessionId,
        ownerId: 'member',
        totalBytes: MB,
        partBytes: MB,
        createdAt: now,
        expiresAt: now + DAY,
        touched: false,
        completingBoot: null,
        budgetPending: false,
      },
      { maxOpenPerOwner: 4, maxStagedBytes: GB, maxOwnerStagedBytes: GB, emptyTtlMs: DAY, now }
    );

    await service.reserveUploadBudget('ephemeral', 'member', MB, sessionId);
    // The boot that wrote it dies: the row stays, the session still being open.
    store.kill(internals.meta.liveBootId);
    const other = memoryIndex<Entry>({}, {}, store);
    await other.section(() => undefined, { ledger: true });
    expect((await memberReserved(internals)).get(erasedOwnerKey('member'))).toBe(MB);

    // The session ends (any replica): the next ledger section deletes the reservation.
    await store.sessions.remove(sessionId);
    await other.section(() => undefined, { ledger: true });
    expect((await memberReserved(internals)).size).toBe(0);
  });
});
