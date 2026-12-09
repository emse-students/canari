/**
 * The orphan reclaim: what it may delete (an allowlist read from the index and the store), what it
 * must keep (a referenced object, an upload in flight), and when it refuses (an untrusted index).
 */
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';
import {
  ORPHAN_GRACE_MS,
  ORPHAN_MAX_PER_RUN,
  planOrphanReclaim,
  type IndexVerdict,
} from './orphan-reclaim';

const NOW = 1_800_000_000_000;
const OLD = NOW - ORPHAN_GRACE_MS - 1000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const obj = (n: number, lastModifiedMs: number | null = OLD, size = 10) => ({
  id: id(n),
  size,
  lastModifiedMs,
});

describe('planOrphanReclaim', () => {
  it('plans an old untracked object and a settled tombstone, and keeps the live one', () => {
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
    expect(plan.toDelete.map((d) => [d.id, d.kind])).toEqual([
      [id(1), 'untracked'],
      [id(2), 'tombstoned'],
    ]);
    expect(plan.refused).toBeNull();
  });

  it('does not delete an object younger than the grace window (an upload in flight)', () => {
    const plan = planOrphanReclaim([obj(1, NOW - 1000)], () => 'absent', NOW);
    expect(plan.toDelete).toEqual([]);
  });

  it('does not delete an undated object, a staging part or a live segment', () => {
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
  });

  it('caps one run and counts the rest as deferred', () => {
    const objects = Array.from({ length: ORPHAN_MAX_PER_RUN + 3 }, (_, n) => obj(n));
    const verdict = (i: string): IndexVerdict => (i === id(0) ? 'absent' : 'live');
    // Mostly live objects: the breaker stays quiet, only id(0) is an orphan.
    expect(planOrphanReclaim(objects, verdict, NOW).toDelete).toHaveLength(1);
    const plan = planOrphanReclaim(
      objects,
      (i) => (Number(i.slice(-12)) % 100 === 0 ? 'tombstone' : 'live'),
      NOW
    );
    expect(plan.toDelete.length + plan.deferred).toBe(plan.tombstoned.count);
  });

  it('refuses when most of the bucket has no entry (an index that did not load)', () => {
    const objects = Array.from({ length: 100 }, (_, n) => obj(n));
    const plan = planOrphanReclaim(objects, () => 'absent', NOW);
    expect(plan.refused).toMatch(/not trusted/);
  });
});

function serviceWith(
  items: Record<string, Record<string, unknown>>,
  stored: ReturnType<typeof obj>[]
) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const deleted: string[] = [];
  const failing = new Set<string>();
  const internals = service as unknown as Record<string, unknown>;
  internals.meta = memoryIndex(items);
  internals.storage = {
    listObjects: () => Promise.resolve(stored),
    delete: (i: string) => {
      if (failing.has(i)) return Promise.reject(new Error('store down'));
      deleted.push(i);
      return Promise.resolve();
    },
  };
  internals.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  return { service, deleted, failing };
}

describe('MediaService.reclaimOrphans', () => {
  const live = { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' };

  it('dry-run reports and deletes nothing', async () => {
    const { service, deleted } = serviceWith({ [id(2)]: live }, [obj(1), obj(2)]);
    const out = await service.reclaimOrphans(false, NOW);
    expect(out.untracked.count).toBe(1);
    expect(out.deleted).toBe(0);
    expect(deleted).toEqual([]);
  });

  it('apply does not delete a referenced object, only the orphan', async () => {
    const { service, deleted } = serviceWith({ [id(2)]: live, [id(3)]: live }, [
      obj(1),
      obj(2),
      obj(3),
    ]);
    const out = await service.reclaimOrphans(true, NOW);
    expect(deleted).toEqual([id(1)]);
    expect(out.deleted).toBe(1);
  });

  it('a failed delete is counted, logged, and found again by the next run', async () => {
    const { service, deleted, failing } = serviceWith({ [id(2)]: live, [id(3)]: live }, [
      obj(1),
      obj(2),
      obj(3),
    ]);
    failing.add(id(1));
    const first = await service.reclaimOrphans(true, NOW);
    expect(first.failed).toBe(1);
    expect(deleted).toEqual([]);
    failing.clear();
    const second = await service.reclaimOrphans(true, NOW);
    expect(deleted).toEqual([id(1)]);
    expect(second.deleted).toBe(1);
  });

  it('refuses to apply when the breaker trips', async () => {
    const stored = Array.from({ length: 100 }, (_, n) => obj(n));
    const { service, deleted } = serviceWith({}, stored);
    const out = await service.reclaimOrphans(true, NOW);
    expect(out.applied).toBe(false);
    expect(deleted).toEqual([]);
  });
});
