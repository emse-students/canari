/// <reference types="jest" />

/**
 * The resumable upload SESSION (WP-S1, docs/wiki/services/media-streaming-upload.md), its state in
 * the session store and the staged parts in the object store since slice 3 (docs/wiki/services/
 * media-service.md, "Slice 3: the upload sessions"), against the REAL budget machinery and the
 * memory store that has the Postgres store's semantics. Two services over ONE store are two
 * replicas; a replica whose boot is killed is a process that died.
 *
 * WHAT IS PINNED, each because the opposite is a plausible mistake:
 *  - a part is its own object under a key per ATTEMPT, so a re-sent part (the lost-answer retry that
 *    corrupts the chunk route's APPEND) leaves the blob identical and never tears the received copy;
 *  - no request body over 8 MiB, answered 413 BEFORE a byte is read;
 *  - ANY replica takes the next part, answers the status and runs the `complete`;
 *  - the budget is reserved ONCE at init, belongs to the session (it survives the boot that wrote
 *    it), and is released by complete, cancel, expiry or erasure - never left behind;
 *  - `complete` is exact (every part, the size, the header) and idempotent, and while one replica
 *    runs it no part is recorded and no disposal happens - until that replica's boot is dead;
 *  - nothing staged outlives its session: the disposal, the PUT that lost its session and the sweep
 *    each delete what is theirs.
 */
import { Readable } from 'stream';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PART_MAX_BYTES, UPLOAD_COMPLETING } from './upload-session';
import { UPLOAD_TICKET_MAX_MS, hashUploadTicket } from './upload-ticket';
import { erasedOwnerKey } from './erased-owners';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';
import { UPLOAD_STAGING_PREFIX, type StoredSession } from './upload-session-store';

process.env.MEDIA_CHAT_REEL_DAILY_BYTES = '100000';
process.env.MEDIA_UPLOAD_SESSION_MAX_OPEN = '4';
// The erased-owner record is keyed by an HMAC under this secret (erased-owners.ts).
process.env.MEDIA_ERASED_OWNER_SECRET ??= 'test-erasure-key';

// Loaded AFTER the env above: the daily budget is read once, at module load.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MediaService } = require('./media.service') as typeof import('./media.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { UploadSessionService } =
  require('./upload-session.service') as typeof import('./upload-session.service');
type Svc = import('./upload-session.service').UploadSessionService;

const SEG = 256;
const MAX = 1 << 30;

/** The 20 public header bytes for `plaintext` bytes cut in `SEG`-byte segments, and the stored size. */
function headerFor(plaintext: number, seg = SEG): { hex: string; total: number } {
  const h = Buffer.alloc(20);
  h.write('CANARIM', 0, 'ascii');
  h[7] = 1;
  h.writeUInt32BE(seg, 8);
  h.writeBigUInt64BE(BigInt(plaintext), 12);
  return {
    hex: h.toString('hex'),
    total: 20 + plaintext + Math.max(1, Math.ceil(plaintext / seg)) * 16,
  };
}

/** A blob that starts with its header and is otherwise deterministic noise, so offsets are visible. */
function blobFor(plaintext: number): { blob: Buffer; hex: string } {
  const { hex, total } = headerFor(plaintext);
  const blob = Buffer.alloc(total);
  Buffer.from(hex, 'hex').copy(blob, 0);
  for (let i = 20; i < total; i++) blob[i] = (i * 31 + 7) & 0xff;
  return { blob, hex };
}

const sliceOf = (blob: Buffer, partBytes: number, i: number) =>
  blob.subarray(i * partBytes, Math.min(blob.length, (i + 1) * partBytes));

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The object store every replica of one rig shares, with its failure switches and gates. */
interface ObjectStore {
  objects: Map<string, Buffer>;
  failStore: { value: boolean };
  /** The store WRITES the object, then answers an error (a timeout after the write). */
  failAfterWrite: { value: boolean };
  /** When set, `putConcatenated` waits on it after announcing itself (`entered`). */
  gate: { held: Promise<void> | null; entered: () => void };
}

interface Rig {
  svc: Svc;
  media: InstanceType<typeof MediaService>;
  meta: MediaIndex<object>;
  backend: MemoryIndexBackend<object>;
  store: ObjectStore;
  /** The registered objects (never a staged part). */
  readonly stored: Array<{ id: string; bytes: Buffer }>;
  /** The staged parts still in the store. */
  readonly staged: string[];
  registered: Array<{ id: string; size: number }>;
  /** Every warning either service logged: a swallowed cleanup failure is visible to a test. */
  warned: string[];
  /** Every error the session service logged: a swallowed failure is visible to a test. */
  errored: string[];
}

function objectStore(): ObjectStore {
  return {
    objects: new Map(),
    failStore: { value: false },
    failAfterWrite: { value: false },
    gate: { held: null, entered: () => {} },
  };
}

/**
 * A replica: a service over a replica of `backend`'s index and over `store`. With no arguments, a
 * fresh estate; with a rig's backend and store, another replica of that estate (a second container,
 * or the process that restarted).
 */
function rig(backend = new MemoryIndexBackend<object>(), store: ObjectStore = objectStore()): Rig {
  const registered: Rig['registered'] = [];
  const warned: string[] = [];
  const errored: string[] = [];
  const recordWarn = (msg: string) => void warned.push(msg);
  const media = Object.create(MediaService.prototype) as InstanceType<typeof MediaService>;
  const meta = memoryIndex<object>({}, {}, backend);
  const m = media as unknown as Record<string, unknown>;
  m.meta = meta;
  m.logger = { log: () => {}, warn: recordWarn, error: () => {}, debug: () => {} };
  const storage = {
    // The object store as the erasure and a refused registration reach it: a delete drops the copy.
    delete: async (id: string) => void store.objects.delete(id),
    putStagedPart: async (key: string, data: Buffer) => {
      await tick();
      store.objects.set(key, Buffer.from(data));
    },
    putConcatenated: async (id: string, keys: string[], size: number) => {
      store.gate.entered();
      if (store.gate.held) await store.gate.held;
      await tick();
      if (store.failStore.value) throw new Error('store down');
      const bytes = Buffer.concat(
        keys.map((k) => {
          const part = store.objects.get(k);
          if (!part) throw new Error(`no such key ${k}`);
          return part;
        })
      );
      expect(bytes.length).toBe(size);
      store.objects.set(id, bytes);
      if (store.failAfterWrite.value) throw new Error('store timed out after the write');
    },
    deleteStaged: async (keys: string[]) => {
      for (const k of keys) store.objects.delete(k);
    },
    listObjects: async (prefix = '') =>
      [...store.objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([id, b]) => ({ id, size: b.length, lastModifiedMs: 0 })),
  };
  m.storage = storage;
  const svc = new UploadSessionService(media, storage as never, meta as never);
  (svc as unknown as { logger: unknown }).logger = {
    log: () => {},
    warn: recordWarn,
    error: (msg: string) => void errored.push(msg),
    debug: () => {},
  };
  const real = media.registerUpload.bind(media);
  media.registerUpload = (async (
    id: string,
    o: string,
    c: never,
    size: number,
    cb: () => void,
    ...rest: never[]
  ) => {
    registered.push({ id, size });
    // Every argument forwarded: the stamp, and the date the erased-owner record compares.
    await (real as (...a: unknown[]) => Promise<void>)(id, o, c, size, cb, ...rest);
  }) as never;
  return {
    svc,
    media,
    meta,
    backend,
    store,
    get stored() {
      return [...store.objects.entries()]
        .filter(([k]) => !k.startsWith(UPLOAD_STAGING_PREFIX))
        .map(([id, bytes]) => ({ id, bytes }));
    },
    get staged() {
      return [...store.objects.keys()].filter((k) => k.startsWith(UPLOAD_STAGING_PREFIX));
    },
    registered,
    warned,
    errored,
  };
}

/** Another replica of `r`'s estate. `restart`: `r`'s process died first (its boot's lock is free). */
function replicaOf(r: Rig, restart = false): Rig {
  if (restart) r.backend.kill(r.meta.liveBootId);
  return rig(r.backend, r.store);
}

/** The session row as the store holds it: what a test ages or inspects. */
const row = (r: Rig, id: string) => r.backend.sessions.sessions.get(id) as StoredSession;

const put = (r: Rig, owner: string, id: string, i: number, data: Buffer, cl = data.length) =>
  r.svc.putPart(owner, id, i, Readable.from([data]), cl);

async function open(r: Rig, owner: string, plaintext: number, partBytes = 1024, cls?: 'chat-reel') {
  const { blob, hex } = blobFor(plaintext);
  const res = await r.svc.init(
    owner,
    { retentionClass: cls, totalBytes: blob.length, partBytes, header: hex },
    MAX
  );
  return { ...res, blob, hex };
}

async function fillAll(r: Rig, s: Awaited<ReturnType<typeof open>>, owner = 'alice') {
  for (const i of Array(s.totalParts).keys()) {
    await put(r, owner, s.uploadId, i, sliceOf(s.blob, 1024, i));
  }
}

/** Holds the store's concatenation until `release()`, so a test can act while `complete` is in it. */
function gateStore(r: Rig) {
  let release!: () => void;
  let entered!: () => void;
  const inside = new Promise<void>((resolve) => (entered = resolve));
  r.store.gate.held = new Promise<void>((resolve) => (release = resolve));
  r.store.gate.entered = entered;
  return {
    inside,
    release: () => {
      r.store.gate.held = null;
      release();
    },
  };
}

/** The media index as of the rig's last section: what a spec asserts on. */
function committed(r: Rig) {
  return (r.meta as unknown as MediaIndex<{ ownerId?: string }>).committedCopy();
}

/**
 * Bytes the member has reserved and not yet registered, as the next ledger section reads them (the
 * one that deletes the reservation of a session that ended) - what any replica would count - and as
 * this replica sees them, which must agree.
 */
async function reserved(r: Rig, owner = 'alice'): Promise<number> {
  await r.meta.section(() => undefined, { ledger: true });
  const key = erasedOwnerKey(owner);
  const sum = (rows: Iterable<{ kind: string; ownerKey: string; bytes: number }>) => {
    let total = 0;
    for (const x of rows) if (x.kind === 'chat-reel' && x.ownerKey === key) total += x.bytes;
    return total;
  };
  const stored = sum(r.backend.ledger.values());
  expect(sum(r.meta.ledgerCopy())).toBe(stored);
  return stored;
}

describe('init', () => {
  it('opens a session: a row, nothing staged yet', async () => {
    const r = rig();
    const s = await open(r, 'alice', 5000);
    expect(s.totalParts).toBe(Math.ceil(s.blob.length / 1024));
    expect(row(r, s.uploadId)).toMatchObject({ ownerId: 'alice', totalBytes: s.blob.length });
    expect(r.staged).toEqual([]);
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({
      received: [],
      partBytes: 1024,
    });
  });

  it.each([
    ['a header whose length disagrees with totalBytes', { totalBytes: 9999 }, BadRequestException],
    ['a part size over 8 MiB', { partBytes: PART_MAX_BYTES + 1 }, PayloadTooLargeException],
    ['a part size under the floor', { partBytes: 10 }, BadRequestException],
    ['a non-integer total', { totalBytes: 12.5 }, BadRequestException],
    ['a header that is not hex', { header: 'zz' }, BadRequestException],
    ['a header with the wrong magic', { header: '00'.repeat(20) }, BadRequestException],
  ])('refuses %s', async (_why, override, error) => {
    const r = rig();
    const { blob, hex } = blobFor(3000);
    await expect(
      r.svc.init(
        'alice',
        { totalBytes: blob.length, partBytes: 1024, header: hex, ...override },
        MAX
      )
    ).rejects.toThrow(error);
    expect(r.backend.sessions.sessions.size).toBe(0);
  });

  it('refuses a total over the ceiling with a 413 and opens nothing', async () => {
    const r = rig();
    const { blob, hex } = blobFor(3000);
    await expect(
      r.svc.init('alice', { totalBytes: blob.length, partBytes: 1024, header: hex }, 100)
    ).rejects.toThrow(PayloadTooLargeException);
    expect(r.backend.sessions.sessions.size).toBe(0);
  });

  it('caps the open sessions per owner across TWO replicas, concurrent inits included', async () => {
    const one = rig();
    const two = replicaOf(one);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => open(i % 2 ? two : one, 'alice', 2000))
    );
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(4);
    const refused = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as HttpException).getStatus()).toBe(429);
    // Another member is unaffected.
    await expect(open(two, 'bob', 2000)).resolves.toBeDefined();
  });
});

describe('parts: one object per attempt, so a retry is harmless', () => {
  it('assembles a blob from parts sent concurrently and out of order, byte for byte', async () => {
    const r = rig();
    const s = await open(r, 'alice', 5000);
    const order = [...Array(s.totalParts).keys()].reverse();
    await Promise.all(order.map((i) => put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i))));
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([
      ...Array(s.totalParts).keys(),
    ]);
    const { mediaId } = await r.svc.complete('alice', s.uploadId);
    expect(r.stored).toHaveLength(1);
    expect(r.stored[0].id).toBe(mediaId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
    // The staged parts went with the completion.
    expect(r.staged).toEqual([]);
  });

  it('ANY replica takes the next part, answers the status and completes', async () => {
    const one = rig();
    const two = replicaOf(one);
    const s = await open(one, 'alice', 3000, 1024, 'chat-reel');
    await put(one, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await put(two, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1));
    expect((await one.svc.status('alice', s.uploadId)).received).toEqual([0, 1]);
    for (const i of [...Array(s.totalParts).keys()].slice(2)) {
      await put(i % 2 ? one : two, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    const { mediaId } = await two.svc.complete('alice', s.uploadId);
    expect(two.stored).toEqual([{ id: mediaId, bytes: s.blob }]);
    // A repeat on the other replica answers from the memo.
    expect(await one.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
    expect(one.stored).toHaveLength(1);
    expect(await reserved(one)).toBe(0);
  });

  it('a part sent twice - the answer was lost - leaves the blob identical, counted once, and no copy behind', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    // The retry, sequential and then two at once: the last recorded wins, the other is deleted.
    await put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1));
    await Promise.all([
      put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1)),
      put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1)),
    ]);
    expect((await r.svc.status('alice', s.uploadId)).received).toHaveLength(s.totalParts);
    expect(r.staged).toHaveLength(s.totalParts);
    await r.svc.complete('alice', s.uploadId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
    expect(r.staged).toEqual([]);
  });

  it('a part interrupted midway is answered 408 (temporary, never a refusal), stores nothing, and the resend completes it', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    const half = sliceOf(s.blob, 1024, 0);
    const broken = new Readable({
      read() {
        this.push(half.subarray(0, 300));
        this.destroy(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      },
    });
    // A 400 is what the client reads as refused FOR GOOD (it drops the file); a cut is temporary.
    const err = await r.svc.putPart('alice', s.uploadId, 0, broken, 1024).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.REQUEST_TIMEOUT);
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([]);
    expect(r.staged).toEqual([]);
    await fillAll(r, s);
    await r.svc.complete('alice', s.uploadId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
  });

  it('a RE-SENT part cut midway leaves the received copy in place: the session stays completable', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    const broken = new Readable({
      read() {
        this.push(Buffer.alloc(300, 0xee));
        this.destroy(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      },
    });
    await expect(r.svc.putPart('alice', s.uploadId, 1, broken, 1024)).rejects.toThrow(
      'Part body was interrupted'
    );
    expect((await r.svc.status('alice', s.uploadId)).received).toContain(1);
    await r.svc.complete('alice', s.uploadId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
  });

  it('refuses a body over 8 MiB with a 413 BEFORE reading a byte', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    const read = jest.fn();
    const body = new Readable({ read });
    await expect(r.svc.putPart('alice', s.uploadId, 0, body, PART_MAX_BYTES + 1)).rejects.toThrow(
      PayloadTooLargeException
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a missing Content-Length (411), a wrong one (400) and a lying stream (413)', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    const part0 = sliceOf(s.blob, 1024, 0);
    await expect(
      r.svc.putPart('alice', s.uploadId, 0, Readable.from([part0]), undefined)
    ).rejects.toMatchObject({ status: 411 });
    await expect(put(r, 'alice', s.uploadId, 0, part0.subarray(0, 100))).rejects.toThrow(
      BadRequestException
    );
    await expect(put(r, 'alice', s.uploadId, 0, Buffer.alloc(2000))).rejects.toThrow(
      PayloadTooLargeException
    );
    // Declares the right length, sends more: the guard refuses the byte past the declaration.
    await expect(put(r, 'alice', s.uploadId, 0, Buffer.alloc(2000), 1024)).rejects.toThrow(
      PayloadTooLargeException
    );
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([]);
    expect(r.staged).toEqual([]);
  });

  it('the last part carries the remainder, not a full part', async () => {
    const r = rig();
    const s = await open(r, 'alice', 1100);
    const last = s.totalParts - 1;
    await expect(put(r, 'alice', s.uploadId, last, Buffer.alloc(1024))).rejects.toThrow(
      PayloadTooLargeException
    );
    await expect(
      put(r, 'alice', s.uploadId, last, sliceOf(s.blob, 1024, last))
    ).resolves.toBeDefined();
  });

  it.each([-1, 99, 1.5, NaN])('refuses part index %s', async (index) => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await expect(
      r.svc.putPart('alice', s.uploadId, index, Readable.from([Buffer.alloc(1024)]), 1024)
    ).rejects.toThrow(BadRequestException);
  });
});

describe('complete', () => {
  it('refuses while a part is missing, naming how many, and gives its claim back', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(ConflictException);
    expect(r.stored).toHaveLength(0);
    expect(row(r, s.uploadId).completingBoot).toBeNull();
    await expect(put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1))).resolves.toBeDefined();
  });

  it('refuses a staged header that is not the declared one (422)', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    for (const i of Array(s.totalParts).keys()) {
      const part = Buffer.from(sliceOf(s.blob, 1024, i));
      if (i === 0) part[3] ^= 0xff;
      await put(r, 'alice', s.uploadId, i, part);
    }
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(UnprocessableEntityException);
    expect(r.stored).toHaveLength(0);
  });

  it('is idempotent: a later repeat answers the same id and stores once', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    const a = await r.svc.complete('alice', s.uploadId);
    const c = await r.svc.complete('alice', s.uploadId);
    expect(c.mediaId).toBe(a.mediaId);
    expect(r.stored).toHaveLength(1);
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId: a.mediaId });
  });

  it('a second complete racing the first ON THE SAME REPLICA awaits it and answers the same id (never a 409)', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const first = r.svc.complete('alice', s.uploadId);
    await g.inside;
    const second = r.svc.complete('alice', s.uploadId);
    const third = r.svc.complete('alice', s.uploadId);
    await tick();
    g.release();
    const [a, b, c] = await Promise.all([first, second, third]);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(r.stored).toHaveLength(1);
    expect(r.registered).toHaveLength(1);
    expect(await reserved(r)).toBe(0);
  });

  it('a racing complete shares the failure of the first, and a later one starts afresh', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    r.store.failStore.value = true;
    const g = gateStore(r);
    const first = r.svc.complete('alice', s.uploadId);
    await g.inside;
    const second = r.svc.complete('alice', s.uploadId);
    g.release();
    await expect(first).rejects.toThrow(HttpException);
    await expect(second).rejects.toThrow(HttpException);
    r.store.failStore.value = false;
    await expect(r.svc.complete('alice', s.uploadId)).resolves.toBeDefined();
  });

  it('a complete racing one on ANOTHER replica is a 409 carrying the typed code, never a message to parse', async () => {
    const one = rig();
    const s = await open(one, 'alice', 3000);
    await fillAll(one, s);
    const two = replicaOf(one);
    const g = gateStore(one);
    const first = one.svc.complete('alice', s.uploadId);
    await g.inside;
    const err = await two.svc.complete('alice', s.uploadId).catch((e: HttpException) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as HttpException).getResponse()).toMatchObject({ code: UPLOAD_COMPLETING });
    g.release();
    const { mediaId } = await first;
    // Once the first one wrote its memo, the other replica answers it.
    expect(await two.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
  });

  it('a store failure leaves the session open and completable, its reservation held', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    r.store.failStore.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(HttpException);
    expect(await reserved(r)).toBe(s.blob.length);
    r.store.failStore.value = false;
    await expect(r.svc.complete('alice', s.uploadId)).resolves.toBeDefined();
    expect(await reserved(r)).toBe(0);
  });

  it('refuses another member on every route (403) and an unknown session (404)', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await expect(r.svc.status('mallory', s.uploadId)).rejects.toThrow(ForbiddenException);
    await expect(r.svc.complete('mallory', s.uploadId)).rejects.toThrow(ForbiddenException);
    await expect(r.svc.cancel('mallory', s.uploadId)).rejects.toThrow(ForbiddenException);
    await expect(put(r, 'mallory', s.uploadId, 0, Buffer.alloc(1024))).rejects.toThrow(
      ForbiddenException
    );
    await expect(r.svc.status('alice', '11111111-1111-4111-8111-111111111111')).rejects.toThrow(
      NotFoundException
    );
    await expect(r.svc.status('alice', '../../etc/passwd')).rejects.toThrow(BadRequestException);
  });
});

describe('a claim belongs to a LIVE boot: a dead one is taken over, never waited for', () => {
  it("a replica that died mid-complete leaves a claim the other replica's part, complete and cancel take over", async () => {
    const one = rig();
    const s = await open(one, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(one, s);
    // `one` claimed the session, then its process died with the claim on the row.
    row(one, s.uploadId).completingBoot = one.meta.liveBootId;
    const two = replicaOf(one, true);

    await expect(put(two, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).resolves.toBeDefined();
    const { mediaId } = await two.svc.complete('alice', s.uploadId);
    expect(two.stored).toEqual([{ id: mediaId, bytes: s.blob }]);
    expect(await reserved(two)).toBe(0);
  });

  it('a live claim refuses a part (409) and a cancel (409), both typed, and the part it lost is deleted', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    const staged = r.staged.length;
    const completing = { code: UPLOAD_COMPLETING };
    const part = await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0)).catch(
      (e: HttpException) => e
    );
    expect(part).toBeInstanceOf(ConflictException);
    expect((part as HttpException).getResponse()).toMatchObject(completing);
    expect(r.staged).toHaveLength(staged);
    const cancel = await r.svc.cancel('alice', s.uploadId).catch((e: HttpException) => e);
    expect(cancel).toBeInstanceOf(ConflictException);
    expect((cancel as HttpException).getResponse()).toMatchObject(completing);
    g.release();
    const { mediaId } = await done;
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
    expect(await reserved(r)).toBe(0);
  });

  it('a PUT after completion is 409, its object deleted', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    await r.svc.complete('alice', s.uploadId);
    const err = await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0)).catch(
      (e: HttpException) => e
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect(r.staged).toEqual([]);
  });
});

describe('a claim this boot could not give back is recovered by a fact, never waited for', () => {
  /** A store whose first releaseCompletion fails, as a database blip after a failed store. */
  function failReleaseOnce(r: Rig) {
    const sessions = r.backend.sessions;
    const real = sessions.releaseCompletion.bind(sessions);
    let failed = false;
    sessions.releaseCompletion = async (id: string, bootId: number) => {
      if (!failed) {
        failed = true;
        throw new Error('database blip');
      }
      return real(id, bootId);
    };
  }

  /** A session whose complete failed at the store and whose claim could not be given back. */
  async function stuck() {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    failReleaseOnce(r);
    r.store.failStore.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(HttpException);
    r.store.failStore.value = false;
    // THE FAILURE BRANCH IS LOUD AND THE CLAIM STILL NAMES THIS (LIVE) BOOT.
    expect(r.errored.some((m) => m.includes('was not given back'))).toBe(true);
    expect(row(r, s.uploadId).completingBoot).toBe(r.meta.liveBootId);
    return { r, s };
  }

  it('the next complete of the same replica takes its own leftover back and completes', async () => {
    const { r, s } = await stuck();
    const { mediaId } = await r.svc.complete('alice', s.uploadId);
    expect(r.stored).toEqual([{ id: mediaId, bytes: s.blob }]);
    expect(r.warned.some((m) => m.includes('freed a claim this boot left behind'))).toBe(true);
  });

  it('the next part takes it back, so the member can go on', async () => {
    const { r, s } = await stuck();
    await expect(put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).resolves.toBeDefined();
    expect(row(r, s.uploadId).completingBoot).toBeNull();
  });

  it('a cancel takes it back, so the session is not stuck until a restart', async () => {
    const { r, s } = await stuck();
    await r.svc.cancel('alice', s.uploadId);
    expect(r.backend.sessions.sessions.has(s.uploadId)).toBe(false);
    expect(await reserved(r)).toBe(0);
  });

  it("never frees ANOTHER live replica's claim: its part is still refused", async () => {
    const one = rig();
    const s = await open(one, 'alice', 3000);
    await fillAll(one, s);
    const g = gateStore(one);
    const done = one.svc.complete('alice', s.uploadId);
    await g.inside;
    const two = replicaOf(one);
    await expect(put(two, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).rejects.toThrow(
      ConflictException
    );
    expect(row(one, s.uploadId).completingBoot).toBe(one.meta.liveBootId);
    g.release();
    await done;
  });

  it('a complete whose claim cannot be freed is not retried for ever: the refusal stands', async () => {
    const { r, s } = await stuck();
    // Another boot now holds a LIVE claim: this replica must not touch it.
    const other = replicaOf(r);
    row(r, s.uploadId).completingBoot = other.meta.liveBootId;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(ConflictException);
    expect(row(r, s.uploadId).completingBoot).toBe(other.meta.liveBootId);
  });
});

describe('the account erasure', () => {
  it("ends every open session of the erased owner, releases its budget, and leaves another member's", async () => {
    const r = rig();
    const a1 = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const a2 = await open(r, 'alice', 2000, 1024, 'chat-reel');
    const b1 = await open(r, 'bob', 2000, 1024, 'chat-reel');
    await put(r, 'alice', a1.uploadId, 0, sliceOf(a1.blob, 1024, 0));
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(2);
    expect(await reserved(r)).toBe(0);
    expect(r.staged).toEqual([]);
    await expect(r.svc.status('alice', a1.uploadId)).rejects.toThrow(NotFoundException);
    await expect(r.svc.status('alice', a2.uploadId)).rejects.toThrow(NotFoundException);
    await expect(r.svc.status('bob', b1.uploadId)).resolves.toBeDefined();
    // A retry of the fan-out finds nothing left.
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(0);
  });

  it('ends a session that completed too: its memo serves nobody now, and its row names the owner', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    await r.svc.complete('alice', s.uploadId);
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(1);
    expect(r.backend.sessions.sessions.size).toBe(0);
  });
});

/**
 * AN ERASED OWNER REGISTERS NOTHING (docs/wiki/services/media-reclaim-and-erasure.md#an-erased-owner-registers-nothing-2026-11-24).
 * The erasure here is the route's: the objects first (which records it), then the sessions.
 */
describe('an upload session of an erased owner', () => {
  async function erase(r: Rig, owner: string): Promise<void> {
    await r.media.removeAllOwnedBy(owner);
    await r.svc.cancelAllOwnedBy(owner);
  }
  const live = (r: Rig) => Object.values(committed(r).items);
  const naming = (r: Rig, owner: string) => live(r).filter((e) => e.ownerId === owner);
  // The clock is explicit: the erasure that follows an opening must be dated AFTER it, to the
  // millisecond `openedBeforeTheErasure` compares, so `filled` moves a fake clock forward by a fixed
  // step instead of sleeping and hoping the machine ticks.
  let skewMs = 0;
  beforeEach(() => {
    skewMs = 0;
    const realNow = Date.now.bind(Date);
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);
  });
  afterEach(() => jest.restoreAllMocks());
  async function filled(r: Rig, owner: string, cls?: 'chat-reel') {
    const s = await open(r, owner, 3000, 1024, cls);
    await fillAll(r, s, owner);
    skewMs += 1000;
    return s;
  }
  /** A staging removal that failed is a WARN: asserted first, so it is what fails. */
  const expectNoStagingLeft = (r: Rig) => {
    expect(r.warned.filter((w) => w.includes('not removed'))).toEqual([]);
    expect(r.staged).toEqual([]);
  };
  const erasedAtOf = (r: Rig) => Object.values(committed(r).erasedOwners)[0] ?? 0;
  /** A token minted two whole seconds after the call: the person came back. */
  const freshAfter = (erasedAt: number) => (Math.floor(erasedAt / 1000) + 2) * 1000;

  /** Whatever the order: nothing stored, nothing staged, nothing reserved, no entry naming her. */
  async function expectNothingOfAlice(r: Rig) {
    expect(r.stored).toEqual([]);
    expectNoStagingLeft(r);
    expect(await reserved(r)).toBe(0);
    expect(naming(r, 'alice')).toEqual([]);
  }

  it('THE CLOSING TEST: after the erasure, a second session of ALICE stores nothing and no entry names her', async () => {
    const r = rig();
    const first = await filled(r, 'alice');
    await r.svc.complete('alice', first.uploadId);
    expect(naming(r, 'alice')).toHaveLength(1);

    await erase(r, 'alice');

    // The same token's identity opens a second session: refused before anything is opened.
    await expect(open(r, 'alice', 3000)).rejects.toMatchObject({
      status: 410,
      response: { code: 'OWNER_ERASED' },
    });
    expectNoStagingLeft(r);
    expect(r.stored).toEqual([]);
    expect(naming(r, 'alice')).toEqual([]);
    // Another member is untouched.
    const bob = await filled(r, 'bob');
    await expect(r.svc.complete('bob', bob.uploadId)).resolves.toBeDefined();
  });

  it('a complete arriving between the two halves of the erasure is refused, stores nothing and cleans its parts', async () => {
    const r = rig();
    const s = await filled(r, 'alice', 'chat-reel');
    expect(await reserved(r)).toBe(s.blob.length);

    await r.media.removeAllOwnedBy('alice'); // the record is written; the sessions are not ended yet

    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({
      status: 410,
      response: { code: 'OWNER_ERASED' },
    });
    expect(r.registered).toEqual([]);
    await expectNothingOfAlice(r);
    // The second half finds nothing left to end.
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(0);
  });

  /** A filled session whose `complete` is started and held at the store write. */
  async function completeHeldAtTheStore(r: Rig) {
    await filled(r, 'alice', 'chat-reel');
    const id = [...r.backend.sessions.sessions.keys()][0];
    const g = gateStore(r);
    const completing = r.svc.complete('alice', id);
    await g.inside;
    return { completing, finishStore: g.release };
  }

  it('INTERLEAVED: an erasure landing while the bytes are stored ends REFUSED', async () => {
    const r = rig();
    const { completing, finishStore } = await completeHeldAtTheStore(r);
    // The erasure runs while the store is in flight: its record is written in its first section,
    // and the session it cannot end now (claimed by a live boot) is ended by the refused complete.
    const erasing = erase(r, 'alice');
    await tick();
    finishStore();
    await expect(completing).rejects.toMatchObject({ status: 410 });
    await erasing;
    await expectNothingOfAlice(r);
  });

  it('INTERLEAVED: an erasure landing after the registration ends ERASED', async () => {
    const r = rig();
    const { completing, finishStore } = await completeHeldAtTheStore(r);
    finishStore();
    await completing;
    expect(naming(r, 'alice')).toHaveLength(1);
    await erase(r, 'alice');
    await expectNothingOfAlice(r);
  });

  it('A PERSON WHO CAME BACK opens and completes a session with a token minted after the call', async () => {
    const r = rig();
    await erase(r, 'alice');
    const fresh = freshAfter(erasedAtOf(r));
    const { blob, hex } = blobFor(3000);
    const s = await r.svc.init(
      'alice',
      { totalBytes: blob.length, partBytes: 1024, header: hex },
      MAX,
      fresh
    );
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(blob, 1024, i));
    }
    const { mediaId } = await r.svc.complete('alice', s.uploadId, fresh);
    expect(r.stored.map((o) => o.id)).toEqual([mediaId]);
    expect(naming(r, 'alice')).toHaveLength(1);
  });

  it("a session OPENED before the call stays the erased account's, whoever's fresh token completes it", async () => {
    const r = rig();
    const s = await filled(r, 'alice');
    await r.media.removeAllOwnedBy('alice'); // the sessions are not ended yet
    await expect(
      r.svc.complete('alice', s.uploadId, freshAfter(erasedAtOf(r)))
    ).rejects.toMatchObject({ status: 410, response: { code: 'OWNER_ERASED' } });
    await expectNothingOfAlice(r);
  });

  it('AN OBJECT STORED UNDER THE SESSION AND NEVER REGISTERED goes with the erasure', async () => {
    const r = rig();
    const s = await filled(r, 'alice');
    r.store.failAfterWrite.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 500 });
    r.store.failAfterWrite.value = false;
    expect(r.stored).toHaveLength(1); // written, no entry names it: only the session row points at it
    expect(naming(r, 'alice')).toEqual([]);

    await erase(r, 'alice');

    await expectNothingOfAlice(r);
  });

  it('AN OBJECT STORED UNDER THE SESSION AND NEVER REGISTERED goes with a refusal at admission', async () => {
    const r = rig();
    const s = await filled(r, 'alice');
    r.store.failAfterWrite.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 500 });
    r.store.failAfterWrite.value = false;
    await r.media.removeAllOwnedBy('alice'); // finds no entry: the object is not indexed

    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 410 });

    await expectNothingOfAlice(r);
  });

  it('records a keyed PSEUDONYM of the owner, never the id', async () => {
    const r = rig();
    await r.media.removeAllOwnedBy('alice');
    const records = committed(r).erasedOwners;
    expect(Object.keys(records)).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain('alice');
  });
});

describe("the budget: reserved ONCE at init, the SESSION's, released by every ending", () => {
  it('refuses an init over the daily budget (429) and leaves no session row', async () => {
    const r = rig();
    await expect(open(r, 'alice', 120_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
    expect(r.backend.sessions.sessions.size).toBe(0);
    expect(await reserved(r)).toBe(0);
  });

  it('holds the reservation across parts, a retried part and a status call, never counting twice', async () => {
    const r = rig();
    const s = await open(r, 'alice', 20_000, 4096, 'chat-reel');
    expect(await reserved(r)).toBe(s.blob.length);
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 4096, 0));
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 4096, 0));
    await r.svc.status('alice', s.uploadId);
    expect(await reserved(r)).toBe(s.blob.length);
    // The member's other session, on ANOTHER replica, sees the first one's reservation.
    await expect(open(replicaOf(r), 'alice', 85_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('is released by complete; the entry weighs on the day from then on', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    await r.svc.complete('alice', s.uploadId);
    expect(await reserved(r)).toBe(0);
    await expect(open(r, 'alice', 99_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('is released by cancel, which also removes the staging', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await r.svc.cancel('alice', s.uploadId);
    expect(await reserved(r)).toBe(0);
    expect(r.staged).toEqual([]);
    await expect(r.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
  });

  it('a part whose session was cancelled while its bytes travelled is 409, its object deleted', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const stuck = new Readable({ read() {} });
    const inflight = r.svc.putPart('alice', s.uploadId, 0, stuck, 1024);
    await tick();
    await r.svc.cancel('alice', s.uploadId);
    stuck.push(sliceOf(s.blob, 1024, 0));
    stuck.push(null);
    await expect(inflight).rejects.toThrow(ConflictException);
    expect(r.staged).toEqual([]);
  });

  it('is released by the sweep once the 24 h window has passed, and the member is told 404', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    row(r, s.uploadId).expiresAt = Date.now() - 1;
    expect(await r.svc.sweep()).toBe(1);
    expect(await reserved(r)).toBe(0);
    expect(r.staged).toEqual([]);
    await expect(put(r, 'alice', s.uploadId, 0, Buffer.alloc(1024))).rejects.toThrow(
      NotFoundException
    );
  });

  it('is released by the lazy expiry check too, not only by the sweep', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    row(r, s.uploadId).expiresAt = Date.now() - 1;
    await expect(r.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
    for (let i = 0; i < 5; i++) await tick();
    expect(await reserved(r)).toBe(0);
  });

  it('survives the death of the boot that reserved it, and the restart serves the session', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000, 1024, 'chat-reel');
    await put(first, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await put(first, 'alice', s.uploadId, 2, sliceOf(s.blob, 1024, 2));

    const second = replicaOf(first, true);
    expect((await second.svc.status('alice', s.uploadId)).received).toEqual([0, 2]);
    expect(await reserved(second)).toBe(s.blob.length);
    for (const i of [1, 3, 4].filter((i) => i < s.totalParts)) {
      await put(second, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(second.stored).toEqual([{ id: mediaId, bytes: s.blob }]);

    // And the memo survives a further restart, so a lost answer can still be asked again.
    const third = replicaOf(second, true);
    expect(await third.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
    expect(third.stored).toHaveLength(1);
    expect(await reserved(third)).toBe(0);
  });
});

describe('the staging sweep judges an object by its SESSION', () => {
  it("removes the parts of a session that no longer exists, never a live session's", async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    // A replica died between storing a part and recording it, for a session since gone.
    const orphan = `${UPLOAD_STAGING_PREFIX}22222222-2222-4222-8222-222222222222/0-x`;
    r.store.objects.set(orphan, Buffer.alloc(10));
    expect(await r.svc.sweep()).toBe(1);
    expect(r.store.objects.has(orphan)).toBe(false);
    expect(r.staged).toHaveLength(1);
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([0]);
  });
});

describe('a session whose budget is still to be reserved weighs on its opener only', () => {
  const caps = {
    maxOpenPerOwner: 4,
    maxStagedBytes: 1500,
    maxOwnerStagedBytes: 10_000,
    emptyTtlMs: 60_000,
  };
  const pending = (id: string, owner: string, bytes: number): StoredSession => ({
    id,
    ownerId: owner,
    totalBytes: bytes,
    partBytes: 1024,
    createdAt: 1,
    expiresAt: 1_000_000,
    touched: false,
    completingBoot: null,
    budgetPending: true,
  });

  it("does not use up another member's share of the staging cap, and does use the opener's own count", async () => {
    const store = rig().backend.sessions;
    const a = '44444444-4444-4444-8444-444444444444';
    expect(await store.insertUnderCaps(pending(a, 'alice', 1000), { ...caps, now: 2 })).toBeNull();
    // Bob is not refused by a row that may vanish at once ...
    const b = '55555555-5555-4555-8555-555555555555';
    expect(await store.insertUnderCaps(pending(b, 'bob', 1000), { ...caps, now: 2 })).toBeNull();
    // ... while Alice's own second init counts her pending one.
    const a2 = '66666666-6666-4666-8666-666666666666';
    expect(
      await store.insertUnderCaps(pending(a2, 'alice', 600), { ...caps, now: 2 })
    ).toMatchObject({
      cap: 'staging',
    });
  });

  it('weighs on every member once its budget is settled', async () => {
    const store = rig().backend.sessions;
    const a = '44444444-4444-4444-8444-444444444444';
    await store.insertUnderCaps(pending(a, 'alice', 1000), { ...caps, now: 2 });
    await store.settleBudget(a);
    const b = '55555555-5555-4555-8555-555555555555';
    expect(await store.insertUnderCaps(pending(b, 'bob', 1000), { ...caps, now: 2 })).toMatchObject(
      {
        cap: 'staging',
      }
    );
  });

  it('is settled by init once the budget is reserved, and removed when it is refused', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    expect(row(r, s.uploadId).budgetPending).toBe(false);
    await expect(open(r, 'alice', 120_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
    expect(r.backend.sessions.sessions.size).toBe(1);
  });
});

describe('the memory a part holds is bounded by a budget over all the parts in flight', () => {
  afterEach(() => {
    delete process.env.MEDIA_UPLOAD_PART_BUFFER_BYTES;
  });

  it('a part over the budget waits UNREAD for a part to be stored, then goes', async () => {
    // Room for one 1 KiB part (2 KiB counted: the chunks, then the joined copy).
    process.env.MEDIA_UPLOAD_PART_BUFFER_BYTES = '2048';
    const r = rig();
    const s = await open(r, 'alice', 3000);
    const slow = new Readable({ read() {} });
    const first = r.svc.putPart('alice', s.uploadId, 0, slow, 1024);
    await tick();
    let secondRead = false;
    const body = new Readable({
      read() {
        secondRead = true;
        this.push(sliceOf(s.blob, 1024, 1));
        this.push(null);
      },
    });
    const second = r.svc.putPart('alice', s.uploadId, 1, body, 1024);
    await tick();
    await tick();
    expect(secondRead).toBe(false);
    slow.push(sliceOf(s.blob, 1024, 0));
    slow.push(null);
    await Promise.all([first, second]);
    expect(secondRead).toBe(true);
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([0, 1]);
  });

  it('gives its room back when the part fails, so the next part is not stuck behind it', async () => {
    process.env.MEDIA_UPLOAD_PART_BUFFER_BYTES = '2048';
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await expect(put(r, 'alice', s.uploadId, 0, Buffer.alloc(10), 1024)).rejects.toThrow(
      HttpException
    );
    await expect(put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).resolves.toBeDefined();
  });
});

describe('the controller declares no body-buffering interceptor on the session routes', () => {
  it('has no FileInterceptor on the part route (a part is the raw stream)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MediaController } =
      require('./media.controller') as typeof import('./media.controller');
    const handlerOf = (name: string) =>
      Object.getOwnPropertyDescriptor(MediaController.prototype, name)!.value as object;
    for (const name of [
      'initUploadSession',
      'putUploadPart',
      'uploadSessionStatus',
      'completeUploadSession',
      'cancelUploadSession',
    ] as const) {
      expect(Reflect.getMetadata('__interceptors__', handlerOf(name))).toBeUndefined();
    }
    // The control case: the legacy route DOES buffer, and the probe sees it.
    expect(Reflect.getMetadata('__interceptors__', handlerOf('appendChunk'))).toBeDefined();
  });
});

describe('over real HTTP: the controller reads Content-Length and pipes the request itself', () => {
  it('stores a part sent as a raw PUT, refuses a 9 MiB body with 413, and a bodyless length with 411', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http') as typeof import('http');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const crypto = require('crypto') as typeof import('crypto');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MediaController } =
      require('./media.controller') as typeof import('./media.controller');
    process.env.JWT_SECRET = 'test-secret';
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const signed = `${b64({ alg: 'HS256' })}.${b64({ sub: 'alice', exp: 4_000_000_000 })}`;
    const token = `${signed}.${crypto.createHmac('sha256', 'test-secret').update(signed).digest('base64url')}`;

    const r = rig();
    const s = await open(r, 'alice', 3000);
    const controller = new MediaController({} as never, r.svc, {} as never);
    const server = http.createServer((req, res) => {
      const index = /parts\/(\d+)/.exec(req.url ?? '')?.[1] ?? '0';
      controller
        .putUploadPart(s.uploadId, index, req as never)
        .then((out) => {
          res.statusCode = 200;
          res.end(JSON.stringify(out));
        })
        .catch((err: HttpException) => {
          res.statusCode = err.getStatus?.() ?? 500;
          res.end();
          req.resume();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as import('net').AddressInfo;
    const call = (i: number, body: Buffer) =>
      fetch(`http://127.0.0.1:${port}/parts/${i}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        body: new Uint8Array(body),
      });
    try {
      const ok = await call(0, sliceOf(s.blob, 1024, 0));
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ index: 0, receivedCount: 1 });
      expect((await r.svc.status('alice', s.uploadId)).received).toEqual([0]);
      expect((await call(1, Buffer.alloc(9 * 1024 * 1024))).status).toBe(413);
      expect((await r.svc.status('alice', s.uploadId)).received).toEqual([0]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('abuse: a session costs something even when no byte is sent', () => {
  afterEach(() => {
    delete process.env.MEDIA_UPLOAD_SESSION_MAX_OWNER_BYTES;
    delete process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS;
  });

  it('caps the bytes one member may declare across open sessions (429), without touching another member', async () => {
    const { blob } = blobFor(3000);
    process.env.MEDIA_UPLOAD_SESSION_MAX_OWNER_BYTES = String(blob.length * 2 + 1);
    const r = rig();
    await open(r, 'alice', 3000);
    await open(r, 'alice', 3000);
    const third = await open(r, 'alice', 3000).catch((e: HttpException) => e);
    expect((third as HttpException).getStatus()).toBe(429);
    await expect(open(r, 'bob', 3000)).resolves.toBeDefined();
  });

  it('expires a session no part ever reached after the short window, releasing its reservation', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const r = rig();
    const empty = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const started = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await put(r, 'alice', started.uploadId, 0, sliceOf(started.blob, 1024, 0));
    for (const s of r.backend.sessions.sessions.values()) s.createdAt = Date.now() - 5000;

    // Disposed by the NEXT init, not by the hourly sweep.
    await open(r, 'bob', 3000);
    for (let i = 0; i < 5; i++) await tick();
    await expect(r.svc.status('alice', empty.uploadId)).rejects.toThrow(NotFoundException);
    // The one a part reached keeps the full window and its reservation.
    await expect(r.svc.status('alice', started.uploadId)).resolves.toBeDefined();
    expect(await reserved(r)).toBe(started.blob.length);
  });

  it('a part that STARTED holds the session for its whole window, even when it then fails', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const r = rig();
    const s = await open(r, 'alice', 3000);
    const broken = new Readable({
      read() {
        this.destroy(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      },
    });
    await expect(r.svc.putPart('alice', s.uploadId, 0, broken, 1024)).rejects.toThrow(
      HttpException
    );
    row(r, s.uploadId).createdAt = Date.now() - 5000;
    await expect(r.svc.status('alice', s.uploadId)).resolves.toBeDefined();
  });
});

describe('crash windows inside complete', () => {
  it('the media id is written BEFORE the store, so a failed store retries into the same key on any replica', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000);
    await fillAll(first, s);
    first.store.failStore.value = true;
    await expect(first.svc.complete('alice', s.uploadId)).rejects.toThrow(HttpException);
    first.store.failStore.value = false;
    const intended = row(first, s.uploadId).intendedMediaId;
    expect(intended).toMatch(/^[0-9a-f-]{36}$/);

    const second = replicaOf(first, true); // the process died after the failed store
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(mediaId).toBe(intended);
    expect(second.stored.map((x) => x.id)).toEqual([intended]);
  });

  it('a memo that could not be written answers the SAME id on the retry, the parts kept until then', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(first, s);
    const sessions = first.backend.sessions;
    const real = sessions.finishCompletion.bind(sessions);
    sessions.finishCompletion = async () => {
      throw new Error('database gone');
    };
    const { mediaId } = await first.svc.complete('alice', s.uploadId);
    sessions.finishCompletion = real;
    // The member was answered, the failure is loud, and the parts were KEPT: the memo is not durable.
    expect(first.errored.some((m) => m.includes('its memo was not written'))).toBe(true);
    expect(first.staged).toHaveLength(s.totalParts);
    // THE BYTES COUNT ONCE: the reservation went with the entry's registration, so a memo that
    // failed leaves no reservation next to the entry the session registered.
    expect(await reserved(first)).toBe(0);

    const second = replicaOf(first, true);
    expect(await second.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
    expect(second.stored.map((x) => x.id)).toEqual([mediaId]);
    expect(second.staged).toEqual([]);
    expect(await reserved(second)).toBe(0);
  });
});

describe('an expiry never ends a session a live complete holds or has just renewed', () => {
  it('the sweep leaves a session claimed by a live boot, and its memo gets a fresh window', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    row(r, s.uploadId).expiresAt = Date.now() - 1;
    expect(await r.svc.sweep()).toBe(0);
    g.release();
    const { mediaId } = await done;
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
  });

  it("does not hold another member's init behind an expired session busy in complete", async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    row(r, s.uploadId).expiresAt = Date.now() - 1;
    await expect(open(r, 'bob', 500)).resolves.toBeDefined();
    g.release();
    await done;
  });
});

describe('the client resume protocol of a chat reel (reels-in-chat RC-5), walked as the client walks it', () => {
  /**
   * What `uploadResumable` does after a kill, in this order: GET the status, PUT only the parts it
   * does not list, complete; and after a kill between complete and its answer, GET the status and
   * read the mediaId from the memo without sending a byte. Across replicas and restarts.
   */
  it('a part cut mid-body, a server restart and a lost complete answer: every part stored once, one object, one reservation', async () => {
    const first = rig();
    const s = await open(first, 'alice', 6000, 1024, 'chat-reel');
    // Life 1 of the client: parts 0 and 1 land, part 2 is cut mid-body by the link.
    await put(first, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await put(first, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1));
    const cut = new Readable({
      read() {
        this.push(sliceOf(s.blob, 1024, 2).subarray(0, 100));
        this.destroy(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      },
    });
    await expect(first.svc.putPart('alice', s.uploadId, 2, cut, 1024)).rejects.toThrow(
      'Part body was interrupted'
    );

    // The server restarts meanwhile; life 2 of the client asks what it holds.
    const second = replicaOf(first, true);
    const fact = await second.svc.status('alice', s.uploadId);
    expect(fact.received).toEqual([0, 1]);
    expect(fact.mediaId).toBeUndefined();
    const missing = [...Array(fact.totalParts).keys()].filter((i) => !fact.received.includes(i));
    for (const i of missing) await put(second, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(second.stored).toEqual([{ id: mediaId, bytes: s.blob }]);

    // The answer to complete was lost and the client killed; life 3 asks the status - the memo
    // answers, and nothing else is sent. A stray PUT from a stale life is 409, not a second object.
    const third = replicaOf(second);
    expect(await third.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
    await expect(
      put(third, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))
    ).rejects.toBeInstanceOf(ConflictException);
    expect(third.stored).toHaveLength(1);
    expect(third.staged).toEqual([]);
    expect(await reserved(third)).toBe(0);
  });

  it('a cancelled session is 404 to the client, which then opens a new one - its budget given back first', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await r.svc.cancel('alice', s.uploadId);
    expect(await reserved(r)).toBe(0);
    await expect(r.svc.status('alice', s.uploadId)).rejects.toBeInstanceOf(NotFoundException);
    const again = await open(r, 'alice', 3000, 1024, 'chat-reel');
    expect(await reserved(r)).toBe(again.blob.length);
  });
});

describe('a single-block session (a post photo: ONE AES-GCM block, no public header)', () => {
  /** A single-block blob: opaque bytes, the last 16 standing for the tag. Nothing keyless to read. */
  const singleBlock = (bytes: number) => {
    const blob = Buffer.alloc(bytes);
    for (let i = 0; i < bytes; i++) blob[i] = (i * 13 + 5) & 0xff;
    return blob;
  };

  it('opens with no header, resumes on another replica, and stores the bytes as sent', async () => {
    const r = rig();
    const blob = singleBlock(3000);
    const s = await r.svc.init(
      'alice',
      { totalBytes: blob.length, partBytes: 1024, header: undefined, encoding: 'single-block' },
      MAX
    );
    expect(s.totalParts).toBe(3);
    expect(row(r, s.uploadId)).toMatchObject({ encoding: 'single-block' });
    expect(row(r, s.uploadId).headerHex).toBeUndefined();
    await put(r, 'alice', s.uploadId, 0, sliceOf(blob, 1024, 0));
    const after = replicaOf(r, true);
    expect(await after.svc.status('alice', s.uploadId)).toMatchObject({ received: [0] });
    await put(after, 'alice', s.uploadId, 1, sliceOf(blob, 1024, 1));
    await put(after, 'alice', s.uploadId, 2, sliceOf(blob, 1024, 2));
    const done = await after.svc.complete('alice', s.uploadId);
    expect(after.stored).toEqual([{ id: done.mediaId, bytes: blob }]);
  });

  it('refuses a header sent with it, a blob no longer than its tag, and an unknown encoding (400)', async () => {
    const r = rig();
    const { hex, total } = headerFor(3000);
    await expect(
      r.svc.init(
        'alice',
        { totalBytes: total, partBytes: 1024, header: hex, encoding: 'single-block' },
        MAX
      )
    ).rejects.toThrow(BadRequestException);
    await expect(
      r.svc.init(
        'alice',
        { totalBytes: 16, partBytes: 1024, header: undefined, encoding: 'single-block' },
        MAX
      )
    ).rejects.toThrow(BadRequestException);
    await expect(
      r.svc.init('alice', { totalBytes: total, partBytes: 1024, header: hex, encoding: 'zip' }, MAX)
    ).rejects.toThrow(BadRequestException);
    // The control: the same header under the default encoding opens.
    await expect(
      r.svc.init('alice', { totalBytes: total, partBytes: 1024, header: hex }, MAX)
    ).resolves.toMatchObject({ totalParts: Math.ceil(total / 1024) });
  });
});

/**
 * THE LEGACY CHUNK ROUTES (slice 3b): `upload/chunk/init`, `upload/chunk/:id`, `.../complete` and
 * `DELETE upload/chunk/:id`, byte-identical for the current client and staged in the object store
 * through the session rows instead of a replica's disk. Two services over one store are two replicas.
 */
describe('the legacy chunk routes', () => {
  const BIG = 1 << 20;
  const chunkOf = (n: number, seed = 1) => Buffer.alloc(n, seed);
  const init = (r: Rig, owner = 'alice', cls?: 'chat-reel', total?: number, max = BIG) =>
    r.svc.chunkInit(owner, cls, total, max, undefined);
  const append = (r: Rig, id: string, data: Buffer, owner = 'alice', max = BIG) =>
    r.svc.chunkAppend(owner, id, data, max);
  const complete = (r: Rig, id: string, owner = 'alice', cls?: 'chat-reel', max = BIG) =>
    r.svc.chunkComplete(owner, id, max, cls, undefined);

  it('assembles the chunks in the order they arrived, whichever replica took each one', async () => {
    const one = rig();
    const two = replicaOf(one);
    const id = await init(one);
    const a = chunkOf(300, 1);
    const b = chunkOf(500, 2);
    const c = chunkOf(100, 3);
    await append(one, id, a);
    await append(two, id, b);
    await append(one, id, c);
    // The `complete` lands on a THIRD replica that saw none of the chunks.
    const three = replicaOf(one);
    const mediaId = await complete(three, id);
    expect(three.stored).toEqual([{ id: mediaId, bytes: Buffer.concat([a, b, c]) }]);
    expect(three.registered).toEqual([{ id: mediaId, size: 900 }]);
    expect(three.staged).toEqual([]);
    expect(await reserved(three)).toBe(0);
  });

  it('a chunk whose record failed leaves no object, and its re-send leaves ONE copy', async () => {
    const r = rig();
    const id = await init(r);
    const data = chunkOf(200, 9);
    const rec = r.backend.sessions;
    const real = rec.appendChunkPart.bind(rec);
    let fail = true;
    rec.appendChunkPart = (async (...args: Parameters<typeof real>) => {
      if (fail) throw new Error('db down');
      return real(...args);
    }) as never;
    await expect(append(r, id, data)).rejects.toThrow(HttpException);
    // The object the request stored is deleted: nobody owns it.
    expect(r.staged).toEqual([]);
    expect(r.errored.some((e) => e.includes('could not be recorded'))).toBe(true);
    fail = false;
    await append(r, id, data);
    await append(r, id, chunkOf(50, 4));
    expect(r.staged).toHaveLength(2);
    const mediaId = await complete(r, id);
    expect(r.stored).toEqual([{ id: mediaId, bytes: Buffer.concat([data, chunkOf(50, 4)]) }]);
  });

  it('a repeated complete answers the same media id and stores nothing more', async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(100));
    const first = await complete(r, id);
    const again = await complete(replicaOf(r), id);
    expect(again).toBe(first);
    expect(r.registered).toHaveLength(1);
    expect(r.stored).toHaveLength(1);
    await expect(complete(r, id, 'mallory')).rejects.toThrow(ForbiddenException);
  });

  it('a complete asked while another replica assembles is the typed 409; in this process it is awaited', async () => {
    const one = rig();
    const two = replicaOf(one);
    const id = await init(one);
    await append(one, id, chunkOf(100));
    const g = gateStore(one);
    const running = complete(one, id);
    await g.inside;
    const err = await complete(two, id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as HttpException).getResponse()).toMatchObject({ code: UPLOAD_COMPLETING });
    // A chunk arriving at the other replica meanwhile is refused the same way and leaves no object.
    const before = one.staged.length;
    await expect(append(two, id, chunkOf(10))).rejects.toThrow(ConflictException);
    expect(one.staged).toHaveLength(before);
    const awaited = complete(one, id);
    g.release();
    expect(await awaited).toBe(await running);
    expect(one.registered).toHaveLength(1);
  });

  it('an abandoned upload is ended by its row: expiry by the sweep, objects deleted, budget released', async () => {
    const r = rig();
    const id = await init(r, 'alice', 'chat-reel', 5000);
    await append(r, id, chunkOf(1000));
    expect(await reserved(r)).toBe(5000);
    expect(r.staged).toHaveLength(1);
    row(r, id).expiresAt = Date.now() - 1;
    // Another replica's sweep ends it: the state is the row, not a timer in the replica that took it.
    expect(await replicaOf(r).svc.sweep()).toBe(1);
    expect(r.staged).toEqual([]);
    expect(await reserved(r)).toBe(0);
    await expect(append(r, id, chunkOf(1))).rejects.toThrow(NotFoundException);
    await expect(complete(r, id)).rejects.toThrow(NotFoundException);
  });

  it('an abandoned upload is ended by the lazy expiry check as well', async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(10));
    row(r, id).expiresAt = Date.now() - 1;
    await expect(append(r, id, chunkOf(10))).rejects.toThrow(NotFoundException);
    await tick();
    await tick();
    expect(r.staged).toEqual([]);
  });

  it('abort is owner-checked and idempotent, removes the chunks, and does not see a resumable session', async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(10));
    await expect(r.svc.chunkAbort('mallory', id)).rejects.toThrow(ForbiddenException);
    expect(r.staged).toHaveLength(1);
    expect(await r.svc.chunkAbort('alice', id)).toBe('removed');
    expect(r.staged).toEqual([]);
    expect(await replicaOf(r).svc.chunkAbort('alice', id)).toBe('absent');
    await expect(r.svc.chunkAbort('alice', '../../etc')).rejects.toThrow(BadRequestException);
    // The two route families share a table, not a protocol.
    const s = await open(r, 'alice', 3000);
    expect(await r.svc.chunkAbort('alice', s.uploadId)).toBe('absent');
    await expect(append(r, s.uploadId, chunkOf(1))).rejects.toThrow(NotFoundException);
    await expect(r.svc.status('alice', id)).rejects.toThrow(NotFoundException);
  });

  it('append and complete are owner-checked (403) and write nothing for another member', async () => {
    const r = rig();
    const id = await init(r);
    await expect(append(r, id, chunkOf(10), 'mallory')).rejects.toThrow(ForbiddenException);
    expect(r.staged).toEqual([]);
    await expect(complete(r, id, 'mallory')).rejects.toThrow(ForbiddenException);
    await expect(append(r, '22222222-2222-4222-8222-222222222222', chunkOf(1))).rejects.toThrow(
      NotFoundException
    );
  });

  it('a session over the cap is ended and answered 413, its chunk deleted', async () => {
    const r = rig();
    const id = await init(r, 'alice', undefined, undefined, 100);
    await append(r, id, chunkOf(60), 'alice', 100);
    await expect(append(r, id, chunkOf(60), 'alice', 100)).rejects.toThrow(
      PayloadTooLargeException
    );
    expect(r.staged).toEqual([]);
    expect(r.backend.sessions.sessions.has(id)).toBe(false);
  });

  it('a chat-reel declares its total at init, reserves it, and is capped to it', async () => {
    const r = rig();
    await expect(init(r, 'alice', 'chat-reel')).rejects.toThrow(BadRequestException);
    await expect(init(r, 'alice', 'chat-reel', BIG + 1)).rejects.toThrow(PayloadTooLargeException);
    const id = await init(r, 'alice', 'chat-reel', 1000);
    expect(await reserved(r)).toBe(1000);
    await append(r, id, chunkOf(900));
    await expect(append(r, id, chunkOf(200))).rejects.toThrow(PayloadTooLargeException);
    expect(await reserved(r)).toBe(0);
  });

  it('a chat-reel over the daily budget at init opens nothing', async () => {
    const r = rig();
    await expect(init(r, 'alice', 'chat-reel', 200_000, 1 << 30)).rejects.toThrow(HttpException);
    expect(r.backend.sessions.sessions.size).toBe(0);
    expect(await reserved(r)).toBe(0);
  });

  it('an unclassified upload is budgeted at complete; a refused complete ends the session', async () => {
    const r = rig();
    const id = await init(r, 'alice');
    await append(r, id, chunkOf(200));
    await expect(complete(r, id, 'alice', undefined, 100)).rejects.toThrow(
      PayloadTooLargeException
    );
    expect(r.staged).toEqual([]);
    expect(r.backend.sessions.sessions.has(id)).toBe(false);
    expect(r.registered).toEqual([]);
  });

  it('a store failure at complete leaves the session open and the retry stores into the same id', async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(100));
    r.store.failStore.value = true;
    await expect(complete(r, id)).rejects.toThrow(HttpException);
    expect(r.staged).toHaveLength(1);
    expect(row(r, id).completingBoot).toBeNull();
    r.store.failStore.value = false;
    const mediaId = await complete(replicaOf(r), id);
    expect(r.stored.map((x) => x.id)).toEqual([mediaId]);
  });

  it("the erasure ends an owner's chunk sessions and leaves another member's", async () => {
    const r = rig();
    const a = await init(r, 'alice', 'chat-reel', 1000);
    const b = await init(r, 'bob');
    await append(r, a, chunkOf(100));
    await append(r, b, chunkOf(100), 'bob');
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(1);
    expect(await reserved(r)).toBe(0);
    expect(r.staged).toHaveLength(1);
    await expect(append(r, a, chunkOf(1))).rejects.toThrow(NotFoundException);
    await expect(append(r, b, chunkOf(1), 'bob')).resolves.toBeUndefined();
  });

  it('a chunk session does not count against the resumable open-session cap', async () => {
    const r = rig();
    for (let i = 0; i < 6; i++) await init(r);
    await expect(open(r, 'alice', 2000)).resolves.toBeDefined();
  });

  /** The bytes the member's `member-upload` ledger rows hold, as any replica's next section reads them. */
  const memberHeld = async (r: Rig, owner = 'alice') =>
    r.meta.section(
      () =>
        r.meta.ledgerRows('member-upload', erasedOwnerKey(owner)).reduce((n, x) => n + x.bytes, 0),
      { ledger: true }
    );
  /** The member's day, filled to `left` bytes below the 2 GiB cap by a session of its own. */
  const fillDay = async (r: Rig, left: number) => {
    const filler = await init(r);
    await r.meta.section(
      () => {
        r.meta.reserve(
          'member-upload',
          erasedOwnerKey('alice'),
          2 * 1024 * 1024 * 1024 - left,
          null,
          filler
        );
      },
      { ledger: true }
    );
    return filler;
  };

  it('a complete whose boot died after reserving is finished by another replica, near the cap, without a second charge', async () => {
    const one = rig();
    await fillDay(one, 150);
    const id = await init(one);
    await append(one, id, chunkOf(100));
    // The first replica reserves its 100 bytes, enters the store and dies there for good.
    const g = gateStore(one);
    void complete(one, id).catch(() => undefined);
    await g.inside;
    expect(await memberHeld(one)).toBe(2 * 1024 * 1024 * 1024 - 150 + 100);
    // The dead boot's call stays suspended on the old gate for good; later callers pass.
    one.store.gate.held = null;
    const two = replicaOf(one, true);
    // Counted twice, 100 + 100 would be 50 over the cap: the member's own row must not refuse them.
    const mediaId = await complete(two, id);
    expect(two.registered).toEqual([{ id: mediaId, size: 100 }]);
    expect(two.stored.map((x) => x.id)).toEqual([mediaId]);
    expect(await memberHeld(two)).toBe(2 * 1024 * 1024 * 1024 - 150);
  });

  it('a complete claimed by a dead boot is taken over by fact, into the media id it had chosen', async () => {
    const one = rig();
    const id = await init(one);
    await append(one, id, chunkOf(40, 1));
    await append(one, id, chunkOf(60, 2));
    const g = gateStore(one);
    void complete(one, id).catch(() => undefined);
    await g.inside;
    const chosen = row(one, id).intendedMediaId;
    expect(chosen).toBeDefined();
    // While the first boot lives, the claim holds: the typed 409 for a second replica.
    await expect(complete(replicaOf(one), id)).rejects.toThrow(ConflictException);
    one.store.gate.held = null;
    const two = replicaOf(one, true);
    const mediaId = await complete(two, id);
    expect(mediaId).toBe(chosen);
    expect(two.stored).toEqual([
      { id: mediaId, bytes: Buffer.concat([chunkOf(40, 1), chunkOf(60, 2)]) },
    ]);
    expect(two.staged).toEqual([]);
    expect(row(two, id).completed?.mediaId).toBe(mediaId);
  });

  it('a ledger failure at complete is not a budget refusal: the session and its chunks stay for the retry', async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(100));
    const real = r.media.reserveUploadBudget.bind(r.media);
    let fail = true;
    r.media.reserveUploadBudget = (async (...args: Parameters<typeof real>) => {
      if (fail) throw new Error('ledger down');
      return real(...args);
    }) as never;
    await expect(complete(r, id)).rejects.toThrow('ledger down');
    expect(r.backend.sessions.sessions.has(id)).toBe(true);
    expect(r.staged).toHaveLength(1);
    fail = false;
    await expect(complete(r, id)).resolves.toBeDefined();
  });

  it('a budget refusal at complete (422) ends the session for good, chunks deleted', async () => {
    const r = rig();
    await fillDay(r, 50);
    const id = await init(r);
    await append(r, id, chunkOf(100));
    const err = await complete(r, id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(422);
    expect(r.backend.sessions.sessions.has(id)).toBe(false);
    expect(r.staged).toEqual([]);
  });

  it("the registration is told the session's own opening date", async () => {
    const r = rig();
    const id = await init(r);
    await append(r, id, chunkOf(100));
    const real = r.media.registerUpload.bind(r.media);
    const seen: unknown[] = [];
    r.media.registerUpload = (async (...a: Parameters<typeof real>) => {
      seen.push(a[7]);
      return real(...a);
    }) as never;
    await complete(r, id);
    expect(seen).toEqual([row(r, id).createdAt]);
  });

  it('a chunk whose record was written but whose answer was lost keeps its object', async () => {
    const r = rig();
    const id = await init(r);
    const sessions = r.backend.sessions;
    const real = sessions.appendChunkPart.bind(sessions);
    sessions.appendChunkPart = (async (...args: Parameters<typeof real>) => {
      await real(...args);
      throw new Error('connection reset after commit');
    }) as never;
    await expect(append(r, id, chunkOf(100))).rejects.toThrow(HttpException);
    // The committed row names the object: deleting it would leave a chunk that cannot be read.
    expect(r.staged).toHaveLength(1);
    sessions.appendChunkPart = real as never;
    expect(await complete(r, id)).toBeDefined();
    expect(r.stored[0].bytes).toHaveLength(100);
  });

  it('a chunk whose record failed and whose row cannot be re-read keeps its object and says so', async () => {
    const r = rig();
    const id = await init(r);
    const sessions = r.backend.sessions;
    const realGet = sessions.get.bind(sessions);
    let down = false;
    sessions.appendChunkPart = (async () => {
      down = true;
      throw new Error('db down');
    }) as never;
    sessions.get = (async (...args: Parameters<typeof realGet>) => {
      if (down) throw new Error('db still down');
      return realGet(...args);
    }) as never;
    await expect(append(r, id, chunkOf(100))).rejects.toThrow(HttpException);
    expect(r.staged).toHaveLength(1);
    expect(r.errored.some((e) => e.includes('could not be re-read'))).toBe(true);
  });

  it("a member's open chunk sessions are capped from the rows, across replicas, with the 429 of the resumable path", async () => {
    const one = rig();
    const two = replicaOf(one);
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await init(i % 2 ? two : one));
    const err = await init(one).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect(one.backend.sessions.sessions.size).toBe(8);
    // Another member is not held by it, and an abandoned session frees its slot.
    await expect(init(two, 'bob')).resolves.toBeDefined();
    await one.svc.chunkAbort('alice', ids[0]);
    await expect(init(two)).resolves.toBeDefined();
  });

  it('a completed or expired chunk session no longer holds a slot', async () => {
    const r = rig();
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await init(r));
    await append(r, ids[0], chunkOf(10));
    await complete(r, ids[0]);
    row(r, ids[1]).expiresAt = Date.now() - 1;
    await expect(init(r)).resolves.toBeDefined();
    await expect(init(r)).resolves.toBeDefined();
    await expect(init(r)).rejects.toThrow(HttpException);
  });
});

describe('the legacy chunk routes and an erased owner', () => {
  const BIG = 1 << 20;
  const erasedRefusal = { status: 410, response: { code: 'OWNER_ERASED' } };

  it('a chunk init stages nothing, and a complete of a session opened before removes its chunks', async () => {
    const r = rig();
    const id = await r.svc.chunkInit('alice', undefined, undefined, BIG, undefined);
    await r.svc.chunkAppend('alice', id, Buffer.alloc(16), BIG);
    expect(r.staged).toHaveLength(1);

    await r.media.removeAllOwnedBy('alice');

    await expect(
      r.svc.chunkInit('alice', undefined, undefined, BIG, undefined)
    ).rejects.toMatchObject(erasedRefusal);
    await expect(r.svc.chunkComplete('alice', id, BIG, undefined, undefined)).rejects.toMatchObject(
      erasedRefusal
    );
    expect(r.staged).toEqual([]);
    expect(r.stored).toEqual([]);
    expect(r.registered).toEqual([]);
    expect(r.backend.sessions.sessions.has(id)).toBe(false);
  });
});

describe('the upload ticket: what a phone sends parts with once the app is left', () => {
  const open = async (r: Rig, owner = 'alice', ticket: unknown = true) => {
    const { blob, hex } = blobFor(3000);
    const answer = await r.svc.init(
      owner,
      { totalBytes: blob.length, partBytes: 1024, header: hex, ticket },
      MAX
    );
    return { ...answer, blob };
  };
  const put = (r: Rig, ticket: string | undefined, id: string, blob: Buffer, i: number) => {
    const part = sliceOf(blob, 1024, i);
    return r.svc.putPartByTicket(ticket, id, i, Readable.from([part]), part.length);
  };

  it('is minted only when asked for, and only its hash is stored', async () => {
    const r = rig();
    const without = await open(r, 'alice', false);
    expect(without).not.toHaveProperty('ticket');
    // Only `true` asks: a string is not a request.
    expect(await open(r, 'alice', 'true')).not.toHaveProperty('ticket');
    const { ticket, uploadId } = await open(r);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = (await r.meta.sessions.get(uploadId))!.session;
    expect(row.ticketHash).toBe(hashUploadTicket(ticket!));
    expect(JSON.stringify(row)).not.toContain(ticket);
  });

  it('adds parts and reads which are held, and the opener completes what it sent', async () => {
    const r = rig();
    const { ticket, uploadId, totalParts, blob } = await open(r);
    for (let i = 0; i < totalParts; i++) await put(r, ticket, uploadId, blob, i);
    const held = await r.svc.statusByTicket(ticket, uploadId);
    expect(held.received).toEqual([...Array(totalParts).keys()]);
    const { mediaId } = await r.svc.complete('alice', uploadId);
    expect(r.stored.find((o) => o.id === mediaId)!.bytes.equals(blob)).toBe(true);
  });

  it('frees a ticketed session that received nothing after the short window', async () => {
    const r = rig();
    const { ticket, uploadId, expiresAt } = await open(r);
    const row = (await r.meta.sessions.get(uploadId))!.session;
    expect(expiresAt).toBe(row.createdAt + 15 * 60 * 1000);
    const now = jest.spyOn(Date, 'now').mockReturnValue(expiresAt);
    await expect(r.svc.statusByTicket(ticket, uploadId)).rejects.toThrow(NotFoundException);
    now.mockRestore();
  });

  it('holds it for its whole window once a first part arrived by ticket', async () => {
    const r = rig();
    const { ticket, uploadId, blob } = await open(r);
    await put(r, ticket, uploadId, blob, 0);
    const row = (await r.meta.sessions.get(uploadId))!.session;
    expect((await r.svc.statusByTicket(ticket, uploadId)).expiresAt).toBe(row.expiresAt);
  });

  it('opens no other session, and nothing without it', async () => {
    const r = rig();
    const mine = await open(r);
    const other = await open(r, 'bob');
    const none = await open(r, 'alice', false);
    for (const [ticket, id] of [
      [mine.ticket, other.uploadId],
      [mine.ticket, none.uploadId],
      ['x'.repeat(43), mine.uploadId],
      [undefined, mine.uploadId],
    ] as const) {
      await expect(put(r, ticket, id, mine.blob, 0)).rejects.toThrow(UnauthorizedException);
      await expect(r.svc.statusByTicket(ticket, id)).rejects.toThrow(UnauthorizedException);
    }
    expect(r.staged).toEqual([]);
  });

  it('lapses after 24 hours even if the session window is longer', async () => {
    const r = rig();
    const { ticket, uploadId } = await open(r);
    const row = (await r.meta.sessions.get(uploadId))!.session;
    const now = jest.spyOn(Date, 'now').mockReturnValue(row.createdAt + UPLOAD_TICKET_MAX_MS);
    // The session itself is held longer, as a configured window could.
    const store = r.meta.sessions as unknown as { sessions: Map<string, StoredSession> };
    store.sessions.get(uploadId)!.expiresAt = row.createdAt + 2 * UPLOAD_TICKET_MAX_MS;
    await expect(r.svc.statusByTicket(ticket, uploadId)).rejects.toThrow('Upload ticket expired');
    now.mockRestore();
  });

  it('dies with its session', async () => {
    const r = rig();
    const { ticket, uploadId, blob } = await open(r);
    await r.svc.cancel('alice', uploadId);
    await expect(put(r, ticket, uploadId, blob, 0)).rejects.toThrow(NotFoundException);
  });

  it('refuses a part of the wrong length, like the token route', async () => {
    const r = rig();
    const { ticket, uploadId } = await open(r);
    await expect(
      r.svc.putPartByTicket(ticket, uploadId, 0, Readable.from([Buffer.alloc(10)]), 10)
    ).rejects.toThrow(BadRequestException);
  });
});
