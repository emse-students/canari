/**
 * The live segments' own store (slice 4; live replays WP-R3, docs/wiki/live-replays.md, D2: replays are
 * never in backups). What is load-bearing:
 *  - a segment is stored, read and deleted in the live node (`garage-live`), never in the object store
 *    the backup reads - and that store REFUSES a `live/` key, so no path can put one there;
 *  - two stores over one node are two replicas: each serves, trims and purges what the other wrote;
 *  - the purge's proof (a re-listing that answers 0) and the reaper's folder listing hold on a
 *    delimiter listing, so a live with no object left is not listed;
 *  - the boot moves what a build before the slice left on the `live_segments` volume into the node,
 *    once, never over a newer object, keeping what it cannot move;
 *  - the boot drain empties what an older release left in the object store, and only that prefix;
 *  - the storage panel's live line is read from this store, and a `live/` key in the bucket is an
 *    accusation (`untracked`), not a live segment.
 * The node is a map (`FakeLiveNode`); the volume is a real temporary directory; the object store a stub.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough, Readable } from 'stream';
import { LiveSegmentStore, type LiveObjectClient } from './live-segment-store';
import { LiveSegmentsService } from './live-segments.service';
import { MediaService } from './media.service';
import type { StorageService, StoredObject } from './storage.service';
import { memoryIndex } from './media-index-memory';

const LIVE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SEG_A = '33333333-3333-4333-8333-333333333333';
const SEG_B = '44444444-4444-4444-8444-444444444444';
const CHAT_BLOB = '55555555-5555-4555-8555-555555555555';

const quiet = <T>(svc: T): T => {
  (svc as unknown as { logger: unknown }).logger = {
    log: () => {},
    debug: () => {},
    warn: () => {},
    error: () => {},
  };
  return svc;
};

/** The object store as a map, with a switch that makes every call fail like an outage. */
function objectStore(initial: Record<string, string> = {}) {
  const objects = new Map(Object.entries(initial).map(([k, v]) => [k, Buffer.from(v)]));
  const state = { down: false };
  const stub = {
    listObjects: async (prefix = ''): Promise<StoredObject[]> => {
      if (state.down) throw new Error('garage unreachable');
      return [...objects.entries()]
        .filter(([id]) => id.startsWith(prefix))
        .map(([id, data]) => ({ id, size: data.length, lastModifiedMs: null }));
    },
    delete: async (id: string) => void objects.delete(id),
  };
  return { objects, state, stub: stub as unknown as StorageService };
}

/**
 * The live node as a map: what Garage answers for the calls the store makes, with the S3 error codes
 * (`NotFound` for a HEAD, `NoSuchKey` for a GET) and a delimiter listing. Two stores over ONE node
 * are two replicas.
 */
class FakeLiveNode implements LiveObjectClient {
  readonly objects = new Map<string, Buffer>();
  buckets = new Set<string>();
  failPut = false;
  async bucketExists(bucket: string) {
    return this.buckets.has(bucket);
  }
  async makeBucket(bucket: string) {
    this.buckets.add(bucket);
  }
  async putObject(_b: string, key: string, data: Buffer) {
    if (this.failPut) throw new Error('garage-live unreachable');
    this.objects.set(key, Buffer.from(data));
  }
  async statObject(_b: string, key: string) {
    const o = this.objects.get(key);
    if (!o) throw Object.assign(new Error('not found'), { code: 'NotFound' });
    return { size: o.length };
  }
  async getObject(_b: string, key: string) {
    const o = this.objects.get(key);
    if (!o) throw Object.assign(new Error('no key'), { code: 'NoSuchKey' });
    return Readable.from(o);
  }
  async removeObject(_b: string, key: string) {
    this.objects.delete(key);
  }
  listObjectsV2(_b: string, prefix: string, recursive: boolean) {
    const stream = new PassThrough({ objectMode: true });
    const seen = new Set<string>();
    for (const [name, data] of this.objects) {
      if (!name.startsWith(prefix)) continue;
      const rest = name.slice(prefix.length);
      if (!recursive && rest.includes('/')) {
        const folder = prefix + rest.slice(0, rest.indexOf('/') + 1);
        if (!seen.has(folder)) {
          seen.add(folder);
          stream.write({ prefix: folder, size: 0 });
        }
      } else {
        stream.write({ name, size: data.length, lastModified: new Date(0) });
      }
    }
    stream.end();
    return stream;
  }
}

let root: string;
let node: FakeLiveNode;
const saved = process.env.LIVE_SEGMENTS_DIR;
const savedKey = [process.env.GARAGE_ACCESS_KEY_ID, process.env.GARAGE_SECRET_ACCESS_KEY];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-store-spec-'));
  process.env.LIVE_SEGMENTS_DIR = root;
  process.env.GARAGE_ACCESS_KEY_ID = 'GKtestkeytestkey';
  process.env.GARAGE_SECRET_ACCESS_KEY = 'testsecrettestsecret';
  node = new FakeLiveNode();
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.LIVE_SEGMENTS_DIR;
  else process.env.LIVE_SEGMENTS_DIR = saved;
  process.env.GARAGE_ACCESS_KEY_ID = savedKey[0];
  process.env.GARAGE_SECRET_ACCESS_KEY = savedKey[1];
});

/** A store (one replica) over the shared fake node, booted. */
async function store(): Promise<LiveSegmentStore> {
  const s = quiet(new LiveSegmentStore());
  s.useClient(node);
  await s.onModuleInit();
  return s;
}

const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    : [];

const readAll = async (stream: Readable): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString();
};

describe('LiveSegmentStore', () => {
  it('stores a segment in the live node, writes no file, and reads it back whole', async () => {
    const s = await store();
    const key = `live/${LIVE}/${SEG_A}`;
    await s.put(key, Buffer.from('sealed'), 6);
    expect([...node.objects.keys()]).toEqual([key]);
    expect(filesUnder(root)).toEqual([]);
    expect(await s.size(key)).toBe(6);
    expect(await readAll((await s.get(key))!)).toBe('sealed');
    expect(await s.size(`live/${LIVE}/${SEG_B}`)).toBeNull();
    expect(await s.get(`live/${LIVE}/${SEG_B}`)).toBeNull();
  });

  it('creates the bucket at boot only when it is missing', async () => {
    await store();
    expect(node.buckets.has('canari-live')).toBe(true);
    const made = jest.spyOn(node, 'makeBucket');
    await store();
    expect(made).not.toHaveBeenCalled();
  });

  it('two replicas over one node see each others segments, trims and purges', async () => {
    const one = await store();
    const two = await store();
    await one.put(`live/${LIVE}/${SEG_A}`, Buffer.from('a'), 1);
    expect(await readAll((await two.get(`live/${LIVE}/${SEG_A}`))!)).toBe('a');
    await two.delete(`live/${LIVE}/${SEG_A}`);
    expect(await one.size(`live/${LIVE}/${SEG_A}`)).toBeNull();
    expect(await one.listPrefixes('live/')).toEqual([]);
  });

  it('logs and rethrows a failed store, so the caller never counts it', async () => {
    const s = new LiveSegmentStore();
    s.useClient(node);
    const errors: string[] = [];
    (s as unknown as { logger: unknown }).logger = {
      log: () => {},
      debug: () => {},
      warn: () => {},
      error: (m: string) => errors.push(m),
    };
    node.failPut = true;
    await expect(s.put(`live/${LIVE}/${SEG_A}`, Buffer.from('x'), 1)).rejects.toThrow(
      /unreachable/
    );
    expect(errors.join('\n')).toMatch(/\[LIVE_STORE\].*not stored/);
  });

  it('refuses a key outside live/, a key that walks out, and a size that lies', async () => {
    const s = await store();
    await expect(s.put(CHAT_BLOB, Buffer.from('x'), 1)).rejects.toThrow(/live\//);
    await expect(s.put(`live/../${CHAT_BLOB}`, Buffer.from('x'), 1)).rejects.toThrow(/refused/);
    await expect(s.put(`live/${SEG_A}`, Buffer.from('x'), 1)).rejects.toThrow(/refused/);
    await expect(s.put(`live/${LIVE}/x/${SEG_A}`, Buffer.from('x'), 1)).rejects.toThrow(/refused/);
    await expect(s.delete(`live/${SEG_A}`)).rejects.toThrow(/refused/);
    await expect(s.put(`live/${LIVE}/${SEG_A}`, Buffer.from('xy'), 1)).rejects.toThrow(/declared/);
    expect(node.objects.size).toBe(0);
  });

  it('deletes idempotently, and a live with no object left is no longer listed', async () => {
    const s = await store();
    await s.put(`live/${LIVE}/${SEG_A}`, Buffer.from('a'), 1);
    await s.put(`live/${LIVE}/${SEG_B}`, Buffer.from('b'), 1);
    await s.delete(`live/${LIVE}/${SEG_A}`);
    expect(await s.listPrefixes('live/')).toEqual([`live/${LIVE}/`]);
    await s.delete(`live/${LIVE}/${SEG_B}`);
    await s.delete(`live/${LIVE}/${SEG_B}`);
    expect(await s.listPrefixes('live/')).toEqual([]);
  });

  it('lists every segment under a prefix with its size, and one folder per live', async () => {
    const s = await store();
    await s.put(`live/${LIVE}/${SEG_A}`, Buffer.from('aa'), 2);
    await s.put(`live/${LIVE}/${SEG_B}`, Buffer.from('b'), 1);
    await s.put(`live/${OTHER}/${SEG_A}`, Buffer.from('ccc'), 3);
    const all = await s.listObjects('live/');
    expect(Object.fromEntries(all.map((o) => [o.id, o.size]))).toEqual({
      [`live/${LIVE}/${SEG_A}`]: 2,
      [`live/${LIVE}/${SEG_B}`]: 1,
      [`live/${OTHER}/${SEG_A}`]: 3,
    });
    expect((await s.listObjects(`live/${OTHER}/`)).map((o) => o.id)).toEqual([
      `live/${OTHER}/${SEG_A}`,
    ]);
    expect((await s.listPrefixes('live/')).sort()).toEqual(
      [`live/${LIVE}/`, `live/${OTHER}/`].sort()
    );
    await expect(s.listPrefixes('')).rejects.toThrow(/live\//);
    await expect(s.listObjects('')).rejects.toThrow(/live\//);
  });
});

describe('the legacy live_segments volume', () => {
  const seed = (rel: string, body: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };

  it('is moved into the live node at boot, file and folder removed, nothing left behind', async () => {
    seed(`live/${LIVE}/${SEG_A}`, 'old-a');
    seed(`live/${LIVE}/${SEG_B}`, 'old-b');
    seed(`live/${OTHER}/${SEG_A}`, 'old-c');
    seed('.staging/half', 'x');
    await store();
    expect(await readAll(Readable.from(node.objects.get(`live/${LIVE}/${SEG_A}`)!))).toBe('old-a');
    expect(node.objects.size).toBe(3);
    expect(filesUnder(root)).toEqual([]);
    expect(fs.existsSync(path.join(root, 'live', LIVE))).toBe(false);
  });

  it('never overwrites a segment the node already holds, and a second boot finds nothing', async () => {
    node.objects.set(`live/${LIVE}/${SEG_A}`, Buffer.from('newer'));
    seed(`live/${LIVE}/${SEG_A}`, 'older');
    const s = await store();
    expect(node.objects.get(`live/${LIVE}/${SEG_A}`)!.toString()).toBe('newer');
    expect(filesUnder(root)).toEqual([]);
    await expect(s.importLegacyVolume()).resolves.toEqual({
      imported: 0,
      skipped: 0,
      alreadyMoved: 0,
      failed: 0,
    });
  });

  it('keeps a file the node refused for the next boot, logs it, and still boots', async () => {
    seed(`live/${LIVE}/${SEG_A}`, 'old-a');
    node.failPut = true;
    const s = new LiveSegmentStore();
    s.useClient(node);
    const errors: string[] = [];
    (s as unknown as { logger: unknown }).logger = {
      log: () => {},
      debug: () => {},
      warn: () => {},
      error: (m: string) => errors.push(m),
    };
    await s.onModuleInit();
    expect(filesUnder(root)).toEqual([`live/${LIVE}/${SEG_A}`]);
    expect(errors.join('\n')).toMatch(/kept for the next boot/);
    node.failPut = false;
    await expect(s.importLegacyVolume()).resolves.toMatchObject({ imported: 1, failed: 0 });
    expect(filesUnder(root)).toEqual([]);
  });

  it('counts a file another replica moved first as already moved, not as a failure', async () => {
    seed(`live/${LIVE}/${SEG_A}`, 'old-a');
    const spy = jest
      .spyOn(fs.promises, 'readFile')
      .mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    const s = new LiveSegmentStore();
    s.useClient(node);
    const errors: string[] = [];
    (s as unknown as { logger: unknown }).logger = {
      log: () => {},
      debug: () => {},
      warn: () => {},
      error: (m: string) => errors.push(m),
    };
    const result = await s.importLegacyVolume();
    spy.mockRestore();
    expect(result).toEqual({ imported: 0, skipped: 0, alreadyMoved: 1, failed: 0 });
    expect(errors).toEqual([]);
  });

  it('leaves a file that is not exactly live/<folder>/<name>, or not a file, alone', async () => {
    seed('live/stray-file-at-top', 'x');
    fs.mkdirSync(path.join(root, 'live', LIVE, 'a-directory'), { recursive: true });
    seed(`live/${LIVE}/${SEG_A}`, 'ok');
    await store();
    expect([...node.objects.keys()]).toEqual([`live/${LIVE}/${SEG_A}`]);
    expect(filesUnder(root)).toEqual(['live/stray-file-at-top']);
    expect(fs.existsSync(path.join(root, 'live', LIVE, 'a-directory'))).toBe(true);
  });
});

describe('LiveSegmentsService over the live store', () => {
  it('purges one live and proves it by a re-listing, and the reaper no longer sees its folder', async () => {
    const svc = quiet(new LiveSegmentsService(await store(), objectStore().stub));
    await svc.store(LIVE, SEG_A, Buffer.from('a'));
    await svc.store(LIVE, SEG_B, Buffer.from('b'));
    await svc.store(OTHER, SEG_A, Buffer.from('c'));
    expect((await svc.listLives()).sort()).toEqual([LIVE, OTHER].sort());
    await expect(svc.purge(LIVE)).resolves.toEqual({ deleted: 2, failed: 0, remaining: 0 });
    expect(await svc.listLives()).toEqual([OTHER]);
    expect((await svc.listSegments()).map((o) => o.id)).toEqual([`live/${OTHER}/${SEG_A}`]);
  });

  it('writes nothing to the backed-up object store', async () => {
    const objects = objectStore({ [CHAT_BLOB]: 'chat' });
    const svc = quiet(new LiveSegmentsService(await store(), objects.stub));
    await svc.store(LIVE, SEG_A, Buffer.from('a'));
    expect([...objects.objects.keys()]).toEqual([CHAT_BLOB]);
  });

  it('drains the live/ objects an older release left in the object store, and nothing else', async () => {
    const objects = objectStore({
      [`live/${LIVE}/${SEG_A}`]: 'old',
      [`live/${OTHER}/${SEG_B}`]: 'old',
      [CHAT_BLOB]: 'chat',
      // Under live/ but not the shape a release wrote (an allowlist, not a prefix): kept.
      [`live/${LIVE}/not-a-segment`]: 'other',
      [`live/ABCDEF01-1111-4111-8111-111111111111/${SEG_A}`]: 'other',
      [`live/${LIVE}/${SEG_A}/deeper`]: 'other',
    });
    const svc = quiet(new LiveSegmentsService(await store(), objects.stub));
    await expect(svc.drainObjectStore()).resolves.toBe(2);
    expect([...objects.objects.keys()].sort()).toEqual(
      [
        CHAT_BLOB,
        `live/${LIVE}/not-a-segment`,
        `live/ABCDEF01-1111-4111-8111-111111111111/${SEG_A}`,
        `live/${LIVE}/${SEG_A}/deeper`,
      ].sort()
    );
    await expect(svc.drainObjectStore()).resolves.toBe(0);
  });

  it('logs a failed drain and lets the boot go on', async () => {
    const objects = objectStore({ [`live/${LIVE}/${SEG_A}`]: 'old' });
    objects.state.down = true;
    const svc = new LiveSegmentsService(await store(), objects.stub);
    const errors: string[] = [];
    (svc as unknown as { logger: unknown }).logger = {
      log: () => {},
      error: (m: string) => errors.push(m),
    };
    await expect(svc.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(errors.join('\n')).toMatch(/\[LIVE_STORE\].*failed/);
  });
});

describe('the storage panel live line', () => {
  it('is read from the live store, and a live/ key in the bucket is untracked, not a segment', async () => {
    const service = Object.create(MediaService.prototype) as MediaService;
    const internals = service as unknown as Record<string, unknown>;
    internals.meta = memoryIndex({});
    internals.storage = {
      listObjects: async () => [{ id: `live/${LIVE}/${SEG_A}`, size: 7, lastModifiedMs: null }],
    };
    internals.sweepIntervalMs = 60_000;
    const stats = await service.getStorageStats([
      { id: `live/${OTHER}/${SEG_A}`, size: 5, lastModifiedMs: null },
      { id: `live/${OTHER}/${SEG_B}`, size: 6, lastModifiedMs: null },
    ]);
    expect(stats.liveSegmentCount).toBe(2);
    expect(stats.liveSegmentBytes).toBe(11);
    expect(stats.untrackedCount).toBe(1);
    expect(stats.totalBytes).toBe(7);
  });
});
