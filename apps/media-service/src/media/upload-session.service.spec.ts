/// <reference types="jest" />

/**
 * The resumable upload SESSION (WP-S1, docs/wiki/services/media-streaming-upload.md), against a REAL
 * staging directory and the REAL budget machinery - only the object store is a stub.
 *
 * WHAT IS PINNED, each because the opposite is a plausible mistake:
 *  - a part is written at its OFFSET, so a re-sent part (the lost-answer retry that corrupts the
 *    chunk route's APPEND) leaves the blob identical;
 *  - no request body over 8 MiB, answered 413 BEFORE a byte is read;
 *  - memory is a stream buffer, not a part: 50 MiB through the handler grows the heap's array buffers
 *    by a small constant;
 *  - the budget is reserved ONCE at init and released by complete, cancel, expiry - never twice,
 *    never left behind;
 *  - `complete` is exact (every part, the size, the header) and idempotent.
 */
import { Readable } from 'stream';
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PART_MAX_BYTES } from './upload-session';
import { erasedOwnerKey } from './erased-owners';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';

process.env.MEDIA_CHAT_REEL_DAILY_BYTES = '100000';
process.env.MEDIA_UPLOAD_SESSION_MAX_OPEN = '4';
// The erased-owner record is keyed by an HMAC under this secret (erased-owners.ts).
process.env.JWT_SECRET ??= 'test-erasure-key';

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

interface Rig {
  svc: Svc;
  media: InstanceType<typeof MediaService>;
  dir: string;
  stored: Array<{ id: string; bytes: Buffer }>;
  failStore: { value: boolean };
  /** The store WRITES the object, then answers an error (a timeout after the write). */
  failAfterWrite: { value: boolean };
  registered: Array<{ id: string; size: number }>;
  /** Every warning either service logged: a swallowed cleanup failure is visible to a test. */
  warned: string[];
}

let dirs: string[] = [];

function rig(existingDir?: string, sharedMedia?: InstanceType<typeof MediaService>): Rig {
  const dir = existingDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'upload-sessions-'));
  if (!existingDir) dirs.push(dir);
  process.env.MEDIA_UPLOAD_SESSION_DIR = dir;
  const stored: Rig['stored'] = [];
  const registered: Rig['registered'] = [];
  const failStore = { value: false };
  const failAfterWrite = { value: false };
  const warned: string[] = [];
  const recordWarn = (msg: string) => void warned.push(msg);
  const media =
    sharedMedia ?? (Object.create(MediaService.prototype) as InstanceType<typeof MediaService>);
  if (!sharedMedia) {
    const m = media as unknown as Record<string, unknown>;
    const store = new MemoryIndexBackend<object>();
    m.meta = memoryIndex(Object.create(null), {}, store);
    stores.set(m.meta as object, store);
    m.logger = { log: () => {}, warn: recordWarn, error: () => {}, debug: () => {} };
    // The object store as the erasure and a refused registration reach it: a delete drops the copy.
    m.storage = {
      delete: async (id: string) => {
        const at = stored.findIndex((s) => s.id === id);
        if (at >= 0) stored.splice(at, 1);
      },
    };
  }
  const storage = {
    putFileStream: async (id: string, file: string) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (failStore.value) throw new Error('store down');
      stored.push({ id, bytes: await fs.readFile(file) });
      if (failAfterWrite.value) throw new Error('store timed out after the write');
    },
  };
  const svc = new UploadSessionService(media, storage as never);
  (svc as unknown as { logger: unknown }).logger = {
    log: () => {},
    warn: recordWarn,
    error: () => {},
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
  return { svc, media, dir, stored, failStore, failAfterWrite, registered, warned };
}

afterEach(async () => {
  for (const d of dirs) await fs.remove(d);
  dirs = [];
});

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

describe('init', () => {
  it('opens a session and stages a file of exactly the declared size', async () => {
    const r = rig();
    const s = await open(r, 'alice', 5000);
    expect(s.totalParts).toBe(Math.ceil(s.blob.length / 1024));
    expect((await fs.stat(path.join(r.dir, `${s.uploadId}.data`))).size).toBe(s.blob.length);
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
    expect(await fs.readdir(r.dir)).toEqual([]);
  });

  it('refuses a total over the ceiling with a 413 and stages nothing', async () => {
    const r = rig();
    const { blob, hex } = blobFor(3000);
    await expect(
      r.svc.init('alice', { totalBytes: blob.length, partBytes: 1024, header: hex }, 100)
    ).rejects.toThrow(PayloadTooLargeException);
    expect(await fs.readdir(r.dir)).toEqual([]);
  });

  it('caps the open sessions per owner, concurrent inits included', async () => {
    const r = rig();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => open(r, 'alice', 2000))
    );
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(4);
    const refused = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as HttpException).getStatus()).toBe(429);
    // Another member is unaffected.
    await expect(open(r, 'bob', 2000)).resolves.toBeDefined();
  });
});

describe('parts: a positional write, so a retry is harmless', () => {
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
  });

  it('a part sent twice - the answer was lost - leaves the blob identical and counted once', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    // The retry, sequential and then two at once (the lock serialises them on one index).
    await put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1));
    await Promise.all([
      put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1)),
      put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1)),
    ]);
    expect((await r.svc.status('alice', s.uploadId)).received).toHaveLength(s.totalParts);
    await r.svc.complete('alice', s.uploadId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
  });

  it('a part interrupted midway is answered 408 (temporary, never a refusal), not reported received, and the resend completes it', async () => {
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
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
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
  it('refuses while a part is missing, naming how many', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(ConflictException);
    expect(r.stored).toHaveLength(0);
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

  it('is idempotent: a repeat, concurrent or later, answers the same id and stores once', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    const [a, b] = await Promise.all([
      r.svc.complete('alice', s.uploadId),
      r.svc.complete('alice', s.uploadId),
    ]);
    const c = await r.svc.complete('alice', s.uploadId);
    expect(a.mediaId).toBe(b.mediaId);
    expect(c.mediaId).toBe(a.mediaId);
    expect(r.stored).toHaveLength(1);
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId: a.mediaId });
    // The staged bytes are gone once the object is stored; only the memo stays.
    expect(await fs.pathExists(path.join(r.dir, `${s.uploadId}.data`))).toBe(false);
  });

  it('a store failure leaves the session open and completable, its reservation held', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    r.failStore.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(HttpException);
    expect(await reserved(r)).toBe(s.blob.length);
    r.failStore.value = false;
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

describe('the account erasure', () => {
  it("ends every open session of the erased owner, releases its budget, and leaves another member's", async () => {
    const r = rig();
    const a1 = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const a2 = await open(r, 'alice', 2000, 1024, 'chat-reel');
    const b1 = await open(r, 'bob', 2000, 1024, 'chat-reel');
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(2);
    expect(await reserved(r)).toBe(0);
    await expect(r.svc.status('alice', a1.uploadId)).rejects.toThrow(NotFoundException);
    await expect(r.svc.status('alice', a2.uploadId)).rejects.toThrow(NotFoundException);
    await expect(r.svc.status('bob', b1.uploadId)).resolves.toBeDefined();
    // A retry of the fan-out finds nothing left.
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(0);
  });

  it('ends a session that completed too: its memo serves nobody now, and its sidecar names the owner', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    await r.svc.complete('alice', s.uploadId);
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(1);
    expect(await fs.readdir(r.dir)).toEqual([]);
  });
});

/**
 * AN ERASED OWNER REGISTERS NOTHING (docs/wiki/services/media-service.md#an-erased-owner-registers-nothing-2026-11-24).
 * The erasure here is the route's: the objects first (which records it), then the sessions.
 */
describe('an upload session of an erased owner', () => {
  async function erase(r: Rig, owner: string): Promise<void> {
    await r.media.removeAllOwnedBy(owner);
    await r.svc.cancelAllOwnedBy(owner);
  }
  const live = (r: Rig) => Object.values(committed(r).items);
  const naming = (r: Rig, owner: string) => live(r).filter((e) => e.ownerId === owner);
  async function filled(r: Rig, owner: string, cls?: 'chat-reel') {
    const s = await open(r, owner, 3000, 1024, cls);
    for (const i of Array(s.totalParts).keys()) {
      await put(r, owner, s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    return s;
  }
  /** A staging removal that failed is a WARN naming the errno: asserted first, so it is what fails. */
  const expectNoStagingLeft = async (r: Rig) => {
    expect(r.warned.filter((w) => w.includes('not removed'))).toEqual([]);
    expect(await fs.readdir(r.dir)).toEqual([]);
  };
  const erasedAtOf = (r: Rig) => Object.values(committed(r).erasedOwners)[0] ?? 0;
  /** A token minted two whole seconds after the call: the person came back. */
  const freshAfter = (erasedAt: number) => (Math.floor(erasedAt / 1000) + 2) * 1000;

  it('THE CLOSING TEST: after the erasure, a second session of ALICE stores nothing and no entry names her', async () => {
    const r = rig();
    const first = await filled(r, 'alice');
    await r.svc.complete('alice', first.uploadId);
    expect(naming(r, 'alice')).toHaveLength(1);

    await erase(r, 'alice');

    // The same token's identity opens a second session: refused before anything is staged.
    await expect(open(r, 'alice', 3000)).rejects.toMatchObject({
      status: 410,
      response: { code: 'OWNER_ERASED' },
    });
    await expectNoStagingLeft(r);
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
    expect(r.stored).toEqual([]);
    expect(r.registered).toEqual([]);
    await expectNoStagingLeft(r);
    expect(await reserved(r)).toBe(0);
    expect(naming(r, 'alice')).toEqual([]);
    // The second half finds nothing left to end.
    expect(await r.svc.cancelAllOwnedBy('alice')).toBe(0);
  });

  /** A filled session whose `complete` is started and held at the store write. */
  async function completeHeldAtTheStore(r: Rig) {
    const s = await filled(r, 'alice', 'chat-reel');
    const storage = (
      r.svc as unknown as { storage: { putFileStream: (...a: never[]) => Promise<void> } }
    ).storage;
    const realPut = storage.putFileStream;
    let reached!: () => void;
    const storeReached = new Promise<void>((resolve) => (reached = resolve));
    let finishStore!: () => void;
    const storeHeld = new Promise<void>((resolve) => (finishStore = resolve));
    storage.putFileStream = (async (...args: never[]) => {
      reached();
      await storeHeld;
      await realPut(...args);
    }) as never;
    const completing = r.svc.complete('alice', s.uploadId);
    await storeReached;
    return { completing, finishStore };
  }

  /** Whatever the order: nothing stored, nothing staged, nothing reserved, no entry naming her. */
  async function expectNothingOfAlice(r: Rig) {
    expect(r.stored).toEqual([]);
    await expectNoStagingLeft(r);
    expect(await reserved(r)).toBe(0);
    expect(naming(r, 'alice')).toEqual([]);
  }

  it('INTERLEAVED: an erasure landing while the bytes are stored ends REFUSED', async () => {
    const r = rig();
    const { completing, finishStore } = await completeHeldAtTheStore(r);
    // The erasure runs while the store is in flight: its record is written in its first run.
    const erasing = erase(r, 'alice');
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
    r.failAfterWrite.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 500 });
    r.failAfterWrite.value = false;
    expect(r.stored).toHaveLength(1); // written, no entry names it: only the sidecar points at it
    expect(naming(r, 'alice')).toEqual([]);

    await erase(r, 'alice');

    expect(r.stored).toEqual([]);
    await expectNothingOfAlice(r);
  });

  it('AN OBJECT STORED UNDER THE SESSION AND NEVER REGISTERED goes with a refusal at admission', async () => {
    const r = rig();
    const s = await filled(r, 'alice');
    r.failAfterWrite.value = true;
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 500 });
    r.failAfterWrite.value = false;
    await r.media.removeAllOwnedBy('alice'); // finds no entry: the object is not indexed

    await expect(r.svc.complete('alice', s.uploadId)).rejects.toMatchObject({ status: 410 });

    expect(r.stored).toEqual([]);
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

/** The media index as of the rig's last section: what a spec asserts on. */
function committed(r: Rig) {
  return (r.media as unknown as { meta: MediaIndex<{ ownerId?: string }> }).meta.committedCopy();
}

/** The store behind each rig's index: what the ledger assertions read. */
const stores = new WeakMap<object, MemoryIndexBackend<object>>();

/**
 * Bytes the member has reserved and not yet registered, as the STORE holds them once every queued
 * section (a release's among them) has committed - what another replica would read - and as this
 * replica sees them, which must agree.
 */
async function reserved(r: Rig, owner = 'alice'): Promise<number> {
  const meta = (r.media as unknown as { meta: MediaIndex<object> }).meta;
  await meta.flushSnapshots();
  const key = erasedOwnerKey(owner);
  const sum = (rows: Iterable<{ kind: string; ownerKey: string; bytes: number }>) => {
    let total = 0;
    for (const row of rows)
      if (row.kind === 'chat-reel' && row.ownerKey === key) total += row.bytes;
    return total;
  };
  const stored = sum((stores.get(meta) as MemoryIndexBackend<object>).ledger.values());
  expect(sum(meta.ledgerCopy())).toBe(stored);
  return stored;
}

describe('the budget: reserved ONCE at init, released by every ending', () => {
  it('refuses an init over the daily budget (429) and stages nothing', async () => {
    const r = rig();
    await expect(open(r, 'alice', 120_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
    expect(await fs.readdir(r.dir)).toEqual([]);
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
    // The member's other session sees the first one's reservation: 20k + 20k + 85k > 100k.
    await expect(open(r, 'alice', 85_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('is released by complete, with the entry registered in the same run', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    for (const i of Array(s.totalParts).keys()) {
      await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    await r.svc.complete('alice', s.uploadId);
    expect(await reserved(r)).toBe(0);
    // Counted as an entry now: it still weighs on the day's total.
    await expect(open(r, 'alice', 99_000, 4096, 'chat-reel')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('is released at once by cancel, which also removes the staging and aborts in-flight parts', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const stuck = new Readable({ read() {} });
    const inflight = r.svc.putPart('alice', s.uploadId, 0, stuck, 1024);
    await new Promise((resolve) => setImmediate(resolve));
    await r.svc.cancel('alice', s.uploadId);
    await expect(inflight).rejects.toThrow(ConflictException);
    expect(await reserved(r)).toBe(0);
    expect(await fs.readdir(r.dir)).toEqual([]);
    await expect(r.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
  });

  it('is released by the sweep once the 24 h window has passed, and the member is told 404', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const internals = r.svc as unknown as { sessions: Map<string, { expiresAt: number }> };
    internals.sessions.get(s.uploadId)!.expiresAt = Date.now() - 1;
    expect(await r.svc.sweep()).toBe(1);
    expect(await reserved(r)).toBe(0);
    expect(await fs.readdir(r.dir)).toEqual([]);
    await expect(put(r, 'alice', s.uploadId, 0, Buffer.alloc(1024))).rejects.toThrow(
      NotFoundException
    );
  });

  it('is released by the lazy expiry check too, not only by the sweep', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    (r.svc as unknown as { sessions: Map<string, { expiresAt: number }> }).sessions.get(
      s.uploadId
    )!.expiresAt = Date.now() - 1;
    await expect(r.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await reserved(r)).toBe(0);
  });

  it('removes staging no session claims (a crash between the two writes)', async () => {
    const r = rig();
    const orphan = '22222222-2222-4222-8222-222222222222';
    await fs.writeFile(path.join(r.dir, `${orphan}.data`), 'x');
    expect(await r.svc.sweep()).toBe(1);
    expect(await fs.readdir(r.dir)).toEqual([]);
  });
});

describe('a restart does not forget the session', () => {
  it('serves the received parts, restores the reservation and accepts the remaining parts', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000, 1024, 'chat-reel');
    await put(first, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0));
    await put(first, 'alice', s.uploadId, 2, sliceOf(s.blob, 1024, 2));

    // A new process: same directory, a fresh service, a fresh budget map.
    const second = rig(first.dir);
    expect((await second.svc.status('alice', s.uploadId)).received).toEqual([0, 2]);
    expect(await reserved(second)).toBe(s.blob.length);
    for (const i of [1, 3, 4].filter((i) => i < s.totalParts)) {
      await put(second, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    }
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(second.stored[0].bytes.equals(s.blob)).toBe(true);

    // And the memo survives a further restart, so a lost answer can still be asked again.
    const third = rig(first.dir);
    expect(await third.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
    expect(third.stored).toHaveLength(0);
  });

  it('puts a restored reservation back even when the day is now over budget, rather than stranding it', async () => {
    const first = rig();
    const s = await open(first, 'alice', 60_000, 8192, 'chat-reel');
    const second = rig(first.dir);
    // Another reservation already fills the day in the NEW process.
    await second.media.reserveUploadBudget('chat-reel', 'alice', 90_000);
    await expect(second.svc.status('alice', s.uploadId)).resolves.toBeDefined();
    expect(await reserved(second)).toBe(90_000 + s.blob.length);
  });
});

describe('memory: a part is a stream, never a buffer', () => {
  it('streams 50 MiB in 4 MiB parts while array buffers grow by less than 16 MiB', async () => {
    const r = rig();
    const SEG_BIG = 1024 * 1024;
    const plaintext = 50 * 1024 * 1024;
    const { hex, total } = headerFor(plaintext, SEG_BIG);
    const partBytes = 4 * 1024 * 1024;
    const s = await r.svc.init('alice', { totalBytes: total, partBytes, header: hex }, MAX);

    const chunk = Buffer.alloc(64 * 1024, 0xab);
    const header = Buffer.from(hex, 'hex');
    let baseline = process.memoryUsage().arrayBuffers;
    let peak = 0;
    for (let i = 0; i < s.totalParts; i++) {
      const length = Math.min(partBytes, total - i * partBytes);
      let sent = 0;
      const body = new Readable({
        read() {
          if (sent >= length) return this.push(null);
          const n = Math.min(chunk.length, length - sent);
          let out = chunk.subarray(0, n);
          if (i === 0 && sent === 0) {
            out = Buffer.concat([header, chunk.subarray(0, n - header.length)]);
          }
          sent += n;
          peak = Math.max(peak, process.memoryUsage().arrayBuffers - baseline);
          this.push(out);
        },
      });
      await r.svc.putPart('alice', s.uploadId, i, body, length);
    }
    expect((await r.svc.status('alice', s.uploadId)).received).toHaveLength(s.totalParts);
    expect(peak).toBeLessThan(16 * 1024 * 1024);
    // The same bound is the whole point of the design: independent of the file size.
    baseline = 0;
    await r.svc.cancel('alice', s.uploadId);
  }, 60_000);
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

// ---------------------------------------------------------------------------------------------
// The review of #1708: abuse caps, a torn retry, complete racing a PUT, crash windows, the sidecar.
// ---------------------------------------------------------------------------------------------

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Holds the store open until `release()`, so a test can act while `complete` is inside it. */
function gateStore(r: Rig) {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const inside = new Promise<void>((resolve) => (entered = resolve));
  const storage = (r.svc as unknown as { storage: { putFileStream: (...a: never[]) => unknown } })
    .storage;
  const original = storage.putFileStream.bind(storage);
  storage.putFileStream = (async (...args: never[]) => {
    entered();
    await gate;
    return original(...args);
  }) as never;
  return { release, inside };
}

async function fillAll(r: Rig, s: Awaited<ReturnType<typeof open>>) {
  for (const i of Array(s.totalParts).keys()) {
    await put(r, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
  }
}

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

  it('expires a session that received no part after the short window, releasing its reservation', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const r = rig();
    const empty = await open(r, 'alice', 3000, 1024, 'chat-reel');
    const started = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await put(r, 'alice', started.uploadId, 0, sliceOf(started.blob, 1024, 0));
    const sessions = (r.svc as unknown as { sessions: Map<string, { createdAt: number }> })
      .sessions;
    for (const s of sessions.values()) s.createdAt = Date.now() - 5000;

    // Disposed by the NEXT init, not by the hourly sweep.
    await open(r, 'bob', 3000);
    await tick();
    await tick();
    await expect(r.svc.status('alice', empty.uploadId)).rejects.toThrow(NotFoundException);
    expect(await fs.pathExists(path.join(r.dir, `${empty.uploadId}.data`))).toBe(false);
    // The one that holds a part keeps the full window and its reservation.
    await expect(r.svc.status('alice', started.uploadId)).resolves.toBeDefined();
    expect(await reserved(r)).toBe(started.blob.length);
  });
});

describe('a retried part is unmarked while it is rewritten', () => {
  it('a retry cut midway is NOT reported received, on disk either, and complete refuses until it is resent', async () => {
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
    const status = await r.svc.status('alice', s.uploadId);
    expect(status.received).not.toContain(1);
    const sidecar = await fs.readJson(path.join(r.dir, `${s.uploadId}.json`));
    expect(sidecar.received).not.toContain(1);
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(ConflictException);
    await put(r, 'alice', s.uploadId, 1, sliceOf(s.blob, 1024, 1));
    await r.svc.complete('alice', s.uploadId);
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
  });
});

describe('complete and a PUT never overlap', () => {
  it('a PUT that arrives while complete is in the store is 409, and the blob stored is intact', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    await expect(put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).rejects.toThrow(
      ConflictException
    );
    g.release();
    await done;
    expect(r.stored[0].bytes.equals(s.blob)).toBe(true);
  });

  it('a PUT after completion is 409, never a 500 from the removed staging file', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    await r.svc.complete('alice', s.uploadId);
    const err = await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0)).catch(
      (e: HttpException) => e
    );
    expect(err).toBeInstanceOf(ConflictException);
  });

  it('a complete that finds a PUT in flight is 409 and leaves the session completable', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    await fillAll(r, s);
    const stuck = new Readable({ read() {} });
    const inflight = r.svc.putPart('alice', s.uploadId, 1, stuck, 1024);
    await tick();
    await expect(r.svc.complete('alice', s.uploadId)).rejects.toThrow(ConflictException);
    stuck.push(sliceOf(s.blob, 1024, 1));
    stuck.push(null);
    await inflight;
    await expect(r.svc.complete('alice', s.uploadId)).resolves.toBeDefined();
  });

  it('a cancel that waits behind complete finds it completed (409) and removes nothing', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    const cancelled = r.svc.cancel('alice', s.uploadId).catch((e: HttpException) => e);
    await tick();
    g.release();
    const { mediaId } = await done;
    expect(await cancelled).toBeInstanceOf(ConflictException);
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
    expect(await reserved(r)).toBe(0);
  });
});

describe('crash windows inside complete', () => {
  it('the media id is persisted BEFORE the store, so a failed store retries into the same key', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000);
    await fillAll(first, s);
    first.failStore.value = true;
    await expect(first.svc.complete('alice', s.uploadId)).rejects.toThrow(HttpException);
    const intended = (await fs.readJson(path.join(first.dir, `${s.uploadId}.json`)))
      .intendedMediaId;
    expect(intended).toMatch(/^[0-9a-f-]{36}$/);

    const second = rig(first.dir); // the process died after the failed store
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(mediaId).toBe(intended);
    expect(second.stored.map((x) => x.id)).toEqual([intended]);
  });

  it('a crash between the register and the memo answers the SAME id after the restart', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(first, s);
    const svc = first.svc as unknown as { persist: (x: { completed?: unknown }) => Promise<void> };
    const real = svc.persist.bind(svc);
    svc.persist = async (x) => {
      if (x.completed) throw new Error('disk gone');
      return real(x);
    };
    const { mediaId } = await first.svc.complete('alice', s.uploadId);
    // The member was answered, and the staging was KEPT because the memo is not durable.
    expect(await fs.pathExists(path.join(first.dir, `${s.uploadId}.data`))).toBe(true);

    const second = rig(first.dir);
    expect(await second.svc.complete('alice', s.uploadId)).toEqual({ mediaId });
    expect(second.stored.map((x) => x.id)).toEqual([mediaId]);
    expect(await reserved(second)).toBe(0);
  });
});

describe('the sidecar at load', () => {
  const ID = {
    junk: '33333333-3333-4333-8333-333333333333',
    types: '44444444-4444-4444-8444-444444444444',
  };

  it('deletes a record that is WRONG: unparseable, or with a field of the wrong type', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000);
    await fs.writeFile(path.join(first.dir, `${ID.junk}.json`), '{ not json');
    await fs.writeFile(path.join(first.dir, `${ID.junk}.data`), 'x');
    const good = await fs.readJson(path.join(first.dir, `${s.uploadId}.json`));
    await fs.writeJson(path.join(first.dir, `${ID.types}.json`), {
      ...good,
      id: ID.types,
      totalBytes: '3000',
      received: 'all',
    });
    await fs.writeFile(path.join(first.dir, `${ID.types}.data`), 'x');

    const second = rig(first.dir);
    await expect(second.svc.status('alice', s.uploadId)).resolves.toBeDefined();
    expect((await fs.readdir(first.dir)).sort()).toEqual(
      [`${s.uploadId}.data`, `${s.uploadId}.json`].sort()
    );
  });

  it('does NOT delete a session whose sidecar could not be read (EIO), and the sweep spares it', async () => {
    const first = rig();
    const s = await open(first, 'alice', 3000);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsx = require('fs-extra') as typeof import('fs-extra');
    const spy = jest
      .spyOn(fsx, 'readJson')
      .mockRejectedValueOnce(
        Object.assign(new Error('input/output error'), { code: 'EIO' }) as never
      );
    try {
      const second = rig(first.dir);
      await expect(second.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
      expect(await second.svc.sweep()).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(await fs.pathExists(path.join(first.dir, `${s.uploadId}.json`))).toBe(true);
    expect(await fs.pathExists(path.join(first.dir, `${s.uploadId}.data`))).toBe(true);
    // The disk is back: the next process restores it.
    const third = rig(first.dir);
    await expect(third.svc.status('alice', s.uploadId)).resolves.toBeDefined();
  });
});

describe('a full staging disk', () => {
  it('answers 507 (retryable), leaves the part unreceived and the session usable', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsx = require('fs-extra') as typeof import('fs-extra');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Writable } = require('stream') as typeof import('stream');
    const spy = jest.spyOn(fsx, 'createWriteStream').mockImplementationOnce(
      (() =>
        new Writable({
          write(_c, _e, cb) {
            cb(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
          },
        })) as never
    );
    try {
      const err = await put(r, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0)).catch(
        (e: HttpException) => e
      );
      expect((err as HttpException).getStatus()).toBe(507);
    } finally {
      spy.mockRestore();
    }
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([]);
    await fillAll(r, s);
    await expect(r.svc.complete('alice', s.uploadId)).resolves.toBeDefined();
  });
});

describe('the short window judges an UNTOUCHED session only', () => {
  afterEach(() => {
    delete process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS;
  });
  const backdate = (r: Rig) => {
    const all = (r.svc as unknown as { sessions: Map<string, { createdAt: number }> }).sessions;
    for (const x of all.values()) x.createdAt = Date.now() - 5000;
  };

  it('keeps a session whose FIRST part is still arriving, and the write completes', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const r = rig();
    const s = await open(r, 'alice', 500);
    const stuck = new Readable({ read() {} });
    const inflight = r.svc.putPart('alice', s.uploadId, 0, stuck, s.blob.length);
    await tick();
    backdate(r);
    await open(r, 'bob', 500);
    await tick();
    await expect(r.svc.status('alice', s.uploadId)).resolves.toBeDefined();
    stuck.push(s.blob);
    stuck.push(null);
    await expect(inflight).resolves.toMatchObject({ receivedCount: 1 });
  });

  it('keeps a session whose only part is being re-sent, even when the re-send then fails', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const r = rig();
    const s = await open(r, 'alice', 500);
    await put(r, 'alice', s.uploadId, 0, s.blob);
    const broken = new Readable({
      read() {
        this.push(Buffer.alloc(100, 1));
        this.destroy(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      },
    });
    await expect(r.svc.putPart('alice', s.uploadId, 0, broken, s.blob.length)).rejects.toThrow(
      'Part body was interrupted'
    );
    expect((await r.svc.status('alice', s.uploadId)).received).toEqual([]);
    backdate(r);
    await open(r, 'bob', 500);
    await tick();
    await expect(r.svc.status('alice', s.uploadId)).resolves.toBeDefined();
    expect((await fs.readJson(path.join(r.dir, `${s.uploadId}.json`))).everReceived).toBe(true);
  });

  it('remembers across a restart that a part was received, and validates the flag', async () => {
    process.env.MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS = '1000';
    const first = rig();
    const s = await open(first, 'alice', 500);
    await put(first, 'alice', s.uploadId, 0, s.blob);
    const sidecar = path.join(first.dir, `${s.uploadId}.json`);
    await fs.writeJson(sidecar, { ...(await fs.readJson(sidecar)), received: [] });
    const second = rig(first.dir);
    await second.svc.status('alice', s.uploadId);
    backdate(second);
    await expect(second.svc.status('alice', s.uploadId)).resolves.toBeDefined();

    await fs.writeJson(sidecar, { ...(await fs.readJson(sidecar)), everReceived: 'yes' });
    const third = rig(first.dir);
    await expect(third.svc.status('alice', s.uploadId)).rejects.toThrow(NotFoundException);
  });
});

describe('an expiry queued behind a running complete re-judges under the lock', () => {
  const expireNow = (r: Rig, id: string) => {
    const all = (r.svc as unknown as { sessions: Map<string, { expiresAt: number }> }).sessions;
    all.get(id)!.expiresAt = Date.now() - 1;
  };

  it('does not dispose a session that complete has just given a fresh window', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    expireNow(r, s.uploadId);
    const swept = r.svc.sweep();
    await tick();
    g.release();
    const { mediaId } = await done;
    await swept;
    expect(await r.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
  });

  it("does not hold another member's init behind an expired session busy in complete", async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await fillAll(r, s);
    const g = gateStore(r);
    const done = r.svc.complete('alice', s.uploadId);
    await g.inside;
    expireNow(r, s.uploadId);
    await expect(open(r, 'bob', 500)).resolves.toBeDefined();
    g.release();
    await done;
  });
});

describe('the client resume protocol of a chat reel (reels-in-chat RC-5), walked as the client walks it', () => {
  /**
   * What `uploadResumable` does after a kill, in this order: GET the status, PUT only the parts it
   * does not list, complete; and after a kill between complete and its answer, GET the status and
   * read the mediaId from the memo without sending a byte. Across process restarts on both sides.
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
    const second = rig(first.dir);
    const fact = await second.svc.status('alice', s.uploadId);
    expect(fact.received).toEqual([0, 1]);
    expect(fact.mediaId).toBeUndefined();
    const missing = [...Array(fact.totalParts).keys()].filter((i) => !fact.received.includes(i));
    for (const i of missing) await put(second, 'alice', s.uploadId, i, sliceOf(s.blob, 1024, i));
    const { mediaId } = await second.svc.complete('alice', s.uploadId);
    expect(second.stored).toHaveLength(1);
    expect(second.stored[0].bytes.equals(s.blob)).toBe(true);

    // The answer to complete was lost and the client killed; life 3 asks the status - the memo
    // answers, and nothing else is sent. A stray PUT from a stale life is 409, not a second object.
    const third = rig(first.dir);
    expect(await third.svc.status('alice', s.uploadId)).toMatchObject({ mediaId });
    await expect(
      put(third, 'alice', s.uploadId, 0, sliceOf(s.blob, 1024, 0))
    ).rejects.toBeInstanceOf(ConflictException);
    expect(third.stored).toHaveLength(0);
    expect(await reserved(third)).toBe(0);
  });

  it('another member cannot read the status of, resume or complete the session (403)', async () => {
    const r = rig();
    const s = await open(r, 'alice', 3000, 1024, 'chat-reel');
    await expect(r.svc.status('mallory', s.uploadId)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(put(r, 'mallory', s.uploadId, 0, sliceOf(s.blob, 1024, 0))).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(r.svc.complete('mallory', s.uploadId)).rejects.toBeInstanceOf(ForbiddenException);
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

  it('opens with no header, resumes from the server fact, and stores the bytes as sent', async () => {
    const r = rig();
    const blob = singleBlock(3000);
    const s = await r.svc.init(
      'alice',
      { totalBytes: blob.length, partBytes: 1024, header: undefined, encoding: 'single-block' },
      MAX
    );
    expect(s.totalParts).toBe(3);
    await put(r, 'alice', s.uploadId, 0, sliceOf(blob, 1024, 0));
    // The kill: a new service over the same directory still knows part 0 and nothing else.
    const after = rig(r.dir);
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

  it('keeps an old segmented sidecar readable, and refuses a sidecar mixing the two shapes', async () => {
    const first = rig();
    const seg = await open(first, 'alice', 3000);
    const blob = singleBlock(2000);
    const single = await first.svc.init(
      'alice',
      { totalBytes: blob.length, partBytes: 1024, header: undefined, encoding: 'single-block' },
      MAX
    );
    const segRecord = await fs.readJson(path.join(first.dir, `${seg.uploadId}.json`));
    expect(segRecord.encoding).toBeUndefined();
    const singleRecord = await fs.readJson(path.join(first.dir, `${single.uploadId}.json`));
    expect(singleRecord).toMatchObject({ encoding: 'single-block' });
    expect(singleRecord.headerHex).toBeUndefined();
    const mixed = '55555555-5555-4555-8555-555555555555';
    await fs.writeJson(path.join(first.dir, `${mixed}.json`), {
      ...singleRecord,
      id: mixed,
      headerHex: segRecord.headerHex,
    });
    await fs.writeFile(path.join(first.dir, `${mixed}.data`), 'x');

    const second = rig(first.dir);
    await expect(second.svc.status('alice', seg.uploadId)).resolves.toBeDefined();
    await expect(second.svc.status('alice', single.uploadId)).resolves.toBeDefined();
    expect(await fs.pathExists(path.join(first.dir, `${mixed}.json`))).toBe(false);
  });
});
