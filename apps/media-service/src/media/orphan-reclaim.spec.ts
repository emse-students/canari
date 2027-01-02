/**
 * The orphan reclaim: ONLY a recorded decision deletes (a settled tombstone); an object with no
 * index entry is re-registered as unclassified, never deleted; a live entry, an upload in flight and
 * an owed delete are left alone.
 */
import { Readable } from 'stream';
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';
import {
  ORPHAN_MAX_PER_RUN,
  orphanGraceMs,
  planOrphanReclaim,
  type IndexVerdict,
} from './orphan-reclaim';

const NOW = 1_800_000_000_000;
const OLD = NOW - orphanGraceMs() - 1000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const obj = (n: number, lastModifiedMs: number | null = OLD, size = 10) => ({
  id: id(n),
  size,
  lastModifiedMs,
});

describe('orphanGraceMs', () => {
  const saved = process.env.MEDIA_UPLOAD_SESSION_TTL_MS;
  afterEach(() => {
    if (saved === undefined) delete process.env.MEDIA_UPLOAD_SESSION_TTL_MS;
    else process.env.MEDIA_UPLOAD_SESSION_TTL_MS = saved;
  });

  it('is twice the upload-session window, so it follows the setting', () => {
    process.env.MEDIA_UPLOAD_SESSION_TTL_MS = String(3 * 60 * 60 * 1000);
    expect(orphanGraceMs()).toBe(6 * 60 * 60 * 1000);
  });
});

describe('planOrphanReclaim', () => {
  it('plans an old untracked object for REGISTRATION and a settled tombstone for deletion', () => {
    const verdicts: Record<string, IndexVerdict> = {
      [id(1)]: 'absent',
      [id(2)]: 'tombstone',
      [id(3)]: 'live',
      [id(4)]: 'tombstone-owed',
    };
    const plan = planOrphanReclaim(
      [obj(1), obj(2), obj(3), obj(4)],
      (i) => verdicts[i] ?? 'absent',
      NOW
    );
    expect(plan.toDelete.map((d) => d.id)).toEqual([id(2)]);
    expect(plan.toRegister.map((d) => d.id)).toEqual([id(1)]);
  });

  it('counts every object it does not plan, by cause', () => {
    const verdicts: Record<string, IndexVerdict> = {
      [id(3)]: 'live',
      [id(4)]: 'tombstone-owed',
    };
    const plan = planOrphanReclaim(
      [
        obj(1, null),
        obj(2, NOW - 1000),
        obj(3),
        obj(4),
        { id: 'live/x', size: 1, lastModifiedMs: OLD },
      ],
      (i) => verdicts[i] ?? 'absent',
      NOW
    );
    expect(plan.ignored).toEqual({ notMediaId: 1, undated: 1, young: 1, live: 1, deleteOwed: 1 });
  });

  it('never plans an untracked object for deletion', () => {
    const plan = planOrphanReclaim([obj(1), obj(2)], () => 'absent', NOW);
    expect(plan.toDelete).toEqual([]);
    expect(plan.toRegister).toHaveLength(2);
  });

  it('touches nothing younger than the grace window (an upload in flight)', () => {
    const plan = planOrphanReclaim([obj(1, NOW - 1000)], () => 'absent', NOW);
    expect(plan.toDelete).toEqual([]);
    expect(plan.toRegister).toEqual([]);
  });

  it('touches no undated object, staging part or live segment', () => {
    const plan = planOrphanReclaim(
      [
        obj(1, null),
        { id: `uploads/${id(2)}/part-1`, size: 1, lastModifiedMs: OLD },
        { id: `live/${id(3)}/seg`, size: 1, lastModifiedMs: OLD },
      ],
      () => 'absent',
      NOW
    );
    expect(plan.toDelete).toEqual([]);
    expect(plan.toRegister).toEqual([]);
  });

  it('caps one run and counts the rest as deferred', () => {
    const objects = Array.from({ length: ORPHAN_MAX_PER_RUN + 3 }, (_, n) => obj(n));
    const plan = planOrphanReclaim(objects, () => 'tombstone', NOW);
    expect(plan.toDelete).toHaveLength(ORPHAN_MAX_PER_RUN);
    expect(plan.deferred).toBe(3);
  });
});

function serviceWith(
  items: Record<string, Record<string, unknown>>,
  stored: ReturnType<typeof obj>[],
  heads: Record<string, Buffer> = {}
) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const deleted: string[] = [];
  const failing = new Set<string>();
  const internals = service as unknown as Record<string, unknown>;
  internals.meta = memoryIndex(items);
  internals.storage = {
    listObjects: () => Promise.resolve(stored),
    getRange: (i: string) =>
      Promise.resolve(heads[i] ? Readable.from([heads[i]]) : Readable.from([Buffer.alloc(12, 7)])),
    delete: (i: string) => {
      if (failing.has(i)) return Promise.reject(new Error('store down'));
      deleted.push(i);
      return Promise.resolve();
    },
  };
  internals.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  return { service, deleted, failing, items };
}

describe('MediaService.reclaimOrphans', () => {
  const live = { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' };
  const tomb = { createdAt: 1, lastAccessAt: 1, purgedAt: 5, purgeReason: 'retention_expired' };

  it('dry-run reports and changes nothing', async () => {
    const { service, deleted, items } = serviceWith({ [id(2)]: live, [id(3)]: { ...tomb } }, [
      obj(1),
      obj(2),
      obj(3),
    ]);
    const out = await service.reclaimOrphans(false, NOW);
    expect(out.untracked.count).toBe(1);
    expect(out.tombstoned.count).toBe(1);
    expect(out.deleted + out.registered).toBe(0);
    expect(deleted).toEqual([]);
    expect(items[id(1)]).toBeUndefined();
  });

  it('apply registers an entry-less object as unclassified and does NOT delete it', async () => {
    const { service, deleted, items } = serviceWith({ [id(2)]: live }, [obj(1, OLD, 42), obj(2)]);
    const out = await service.reclaimOrphans(true, NOW);
    expect(deleted).toEqual([]);
    expect(out.registered).toBe(1);
    expect(items[id(1)]).toMatchObject({ size: 42, createdAt: OLD, lastAccessAt: NOW });
    expect(items[id(1)].publicAsset).toBeUndefined();
    expect(items[id(1)].retentionClass).toBeUndefined();
    expect(items[id(1)].purgedAt).toBeUndefined();
  });

  it('apply NEVER makes a re-registered image public: a signature proves a format, not a class', async () => {
    // A form file is a plaintext image that is private; its bytes look exactly like a public one.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
    const { service, items } = serviceWith({}, [obj(1, OLD, 42), obj(2, OLD, 42)], {
      [id(1)]: jpeg,
      [id(2)]: webp,
    });
    await service.reclaimOrphans(true, NOW);
    for (const n of [1, 2]) {
      expect(items[id(n)].publicAsset).toBeUndefined();
      expect(items[id(n)].contentType).toBeUndefined();
      expect(items[id(n)].publicUploadedBy).toBeUndefined();
    }
  });

  it('apply deletes a settled tombstone and never a live or owed one', async () => {
    const { service, deleted } = serviceWith(
      { [id(1)]: { ...tomb }, [id(2)]: live, [id(3)]: { ...tomb, deletePending: true } },
      [obj(1), obj(2), obj(3)]
    );
    const out = await service.reclaimOrphans(true, NOW);
    expect(deleted).toEqual([id(1)]);
    expect(out.deleted).toBe(1);
  });

  it('a failed delete is counted, logged, and found again by the next run', async () => {
    const { service, deleted, failing } = serviceWith({ [id(1)]: { ...tomb } }, [obj(1)]);
    failing.add(id(1));
    const first = await service.reclaimOrphans(true, NOW);
    expect(first.failed).toBe(1);
    expect(deleted).toEqual([]);
    failing.clear();
    const second = await service.reclaimOrphans(true, NOW);
    expect(deleted).toEqual([id(1)]);
    expect(second.deleted).toBe(1);
  });
});
