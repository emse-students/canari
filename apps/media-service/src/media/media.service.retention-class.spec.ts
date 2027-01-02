/**
 * The retention classes - what the idle sweep may take, and what each class keeps from erasure.
 *
 * THE SWEEP IS AN ALLOWLIST, and the cases below are built to fail if it ever becomes a denylist
 * again. Until 2026-10-01 it deleted every idle object that no exemption named, and an
 * association's vault document - uploaded with no class, because nobody had thought of it - was
 * swept on production: the row stayed, the vault key answered, and the download answered 410.
 * So the load-bearing assertions are the ones about objects NOBODY classified: an unclassified
 * entry, an unknown class name, an entry re-created after an index loss - all of them are kept.
 *
 * The other weight is `removeAllOwnedBy`: exemption from the idle sweep is not exemption from
 * erasure. An archived post photo goes with its uploader's account; a vault document does not,
 * because it belongs to the association.
 */
import { Readable } from 'stream';
import { Logger } from '@nestjs/common';
import { MediaService, isRetentionClass } from './media.service';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';
import type { MediaIndex } from './media-index';

beforeAll(() => Logger.overrideLogger(false));

// Moving an object into `ephemeral` stamps the idle window in force: 45 days here, so the stamp
// is told apart from the 90 days of the constant.
beforeEach(() => {
  jest
    .spyOn(MediaService.prototype, 'readRetention')
    .mockReturnValue({ chatReelDays: 30, idleFileDays: 45, mediaTombstoneDays: 90 });
});
afterEach(() => jest.restoreAllMocks());

// The account erasure keys its erased-owner record with this secret (erased-owners.ts).
process.env.MEDIA_ERASED_OWNER_SECRET ??= 'test-erasure-key';

const UUID_CHAT = '11111111-1111-4111-8111-111111111111';
const UUID_ARCHIVE = '22222222-2222-4222-8222-222222222222';
const UUID_PURGED = '33333333-3333-4333-8333-333333333333';
const UUID_UNKNOWN = '44444444-4444-4444-8444-444444444444';
const UUID_DOCUMENT = '55555555-5555-4555-8555-555555555555';
const UUID_UNCLASSIFIED = '66666666-6666-4666-8666-666666666666';
const UUID_LOGO = '77777777-7777-4777-8777-777777777777';

type Entry = {
  createdAt: number;
  lastAccessAt: number;
  purgedAt?: number;
  purgeReason?: string;
  publicAsset?: boolean;
  retentionClass?: string;
  ownerId?: string;
  contentType?: string;
  size?: number;
  idleRetentionMs?: number;
};

type ServiceInternals = {
  meta: MediaIndex<Entry>;
  storage: {
    delete: (id: string) => Promise<void>;
    size: (id: string) => Promise<number | null>;
    get: (id: string) => Promise<unknown>;
    listObjects: () => Promise<Array<{ id: string; size: number; lastModifiedMs: number | null }>>;
  };
  logger: {
    log: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };
  purgeExpiredMedia: () => Promise<void>;
  sweepIntervalMs: number;
  unindexedLogged: Set<string>;
};

/** A readable stream of `bytes`, which is all `readStreamToBuffer` asks of storage. */
function streamOf(bytes: Buffer) {
  return Readable.from([bytes]);
}

/**
 * A service over an index holding the planted metadata, and a recording storage stub. Storage
 * holds every planted id until the service deletes it, so a download after a sweep reads what the
 * sweep actually left.
 */
function serviceWith(items: Record<string, Entry>): {
  service: MediaService;
  deleted: string[];
} {
  const service = Object.create(MediaService.prototype) as MediaService;
  const deleted: string[] = [];
  const internals = service as unknown as ServiceInternals;
  internals.meta = memoryIndex(items);
  internals.storage = {
    delete: (id: string) => {
      deleted.push(id);
      return Promise.resolve();
    },
    size: (id: string) => Promise.resolve(id in items && !deleted.includes(id) ? 10 : null),
    get: (id: string) =>
      Promise.resolve(
        id in items && !deleted.includes(id) ? streamOf(Buffer.from('ciphertext')) : null
      ),
    listObjects: () =>
      Promise.resolve(
        Object.keys(items)
          .filter((id) => !deleted.includes(id))
          .map((id) => ({ id, size: 10, lastModifiedMs: Date.now() }))
      ),
  };
  // The constructor is bypassed, so the Logger it would have built is not there. Silent rather
  // than piped to the console: a spec that prints teaches its reader to skip the line that matters.
  internals.logger = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as never;
  internals.unindexedLogged = new Set();
  internals.sweepIntervalMs = 60_000;
  return { service, deleted };
}

/** Older than any retention window this service will ever be configured with. */
const LONG_IDLE = Date.now() - 400 * 24 * 60 * 60 * 1000;

const idle = (extra: Partial<Entry> = {}): Entry => ({
  createdAt: LONG_IDLE,
  lastAccessAt: LONG_IDLE,
  ...extra,
});

describe('retention class: the idle sweep is an ALLOWLIST', () => {
  it('takes an idle ephemeral object and NOTHING else', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ retentionClass: 'ephemeral' }),
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }),
      [UUID_DOCUMENT]: idle({ retentionClass: 'association' }),
      [UUID_UNCLASSIFIED]: idle(),
      // A class this build has never heard of: written by a future version, or by hand.
      [UUID_UNKNOWN]: idle({ retentionClass: 'something-new' }),
      [UUID_LOGO]: idle({ publicAsset: true, contentType: 'image/webp' }),
    };
    const { service, deleted } = serviceWith(items);

    await (service as unknown as ServiceInternals).purgeExpiredMedia();

    expect(deleted).toEqual([UUID_CHAT]);
    expect(items[UUID_CHAT].purgeReason).toBe('retention_expired');
    for (const kept of [UUID_ARCHIVE, UUID_DOCUMENT, UUID_UNCLASSIFIED, UUID_UNKNOWN, UUID_LOGO]) {
      expect(items[kept].purgedAt).toBeUndefined();
    }
    // The class is still on what was kept.
    expect(items[UUID_DOCUMENT].retentionClass).toBe('association');
  });

  it('leaves an ephemeral object inside the window alone', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: { createdAt: LONG_IDLE, lastAccessAt: Date.now(), retentionClass: 'ephemeral' },
    };
    const { service, deleted } = serviceWith(items);

    await (service as unknown as ServiceInternals).purgeExpiredMedia();

    expect(deleted).toEqual([]);
  });

  it('never answers `purged` for an association document, however long it sat unopened', async () => {
    // The production failure end to end: an idle vault document, then a download. `download()`
    // judges its own entry by the sweep's predicate, so this is the real path the 410 took.
    const items: Record<string, Entry> = {
      [UUID_DOCUMENT]: idle({ retentionClass: 'association', ownerId: 'officer' }),
    };
    const { service, deleted } = serviceWith(items);

    const result = await service.openDownload(UUID_DOCUMENT, undefined);

    expect(result.status).toBe('ok');
    expect(deleted).toEqual([]);
    expect(items[UUID_DOCUMENT].purgedAt).toBeUndefined();
    // The read refreshed the clock and kept the class.
    expect(items[UUID_DOCUMENT].retentionClass).toBe('association');
    expect(items[UUID_DOCUMENT].lastAccessAt).toBeGreaterThan(LONG_IDLE);
  });

  it('never answers `purged` for an UNCLASSIFIED object either - a forgotten class is kept', async () => {
    const items: Record<string, Entry> = { [UUID_UNCLASSIFIED]: idle() };
    const { service } = serviceWith(items);

    expect((await service.openDownload(UUID_UNCLASSIFIED, undefined)).status).toBe('ok');
  });

  it('a read of an object with NO index entry serves it and does not mint an unclassified entry', async () => {
    // Register C6: a served read used to re-create a lost entry through the access clock - no
    // class, no owner, no size - and 436 such entries were found in production. The bytes are still
    // served (they are the member's); the index just must not grow a row nobody can classify.
    const items: Record<string, Entry> = {};
    const { service } = serviceWith(items);
    (service as unknown as ServiceInternals).storage.size = () => Promise.resolve(10);
    (service as unknown as ServiceInternals).storage.get = () =>
      Promise.resolve(streamOf(Buffer.from('ciphertext')));

    const result = await service.openDownload(UUID_UNCLASSIFIED, undefined);

    expect(result.status).toBe('ok');
    expect(items[UUID_UNCLASSIFIED]).toBeUndefined();
  });

  it('lists ONLY the live, non-public, classless entries, in id order, in pages', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ retentionClass: 'ephemeral' }),
      [UUID_ARCHIVE]: idle(),
      [UUID_PURGED]: idle({ purgedAt: 1 }),
      [UUID_DOCUMENT]: idle({ retentionClass: 'association' }),
      [UUID_UNCLASSIFIED]: idle(),
      [UUID_LOGO]: idle({ publicAsset: true, contentType: 'image/webp' }),
    };
    const { service } = serviceWith(items);

    const first = await service.listUnclassified(undefined, 1);
    expect(first.map((e) => e.mediaId)).toEqual([UUID_ARCHIVE]);
    const next = await service.listUnclassified(UUID_ARCHIVE, 10);
    expect(next.map((e) => e.mediaId)).toEqual([UUID_UNCLASSIFIED]);
  });

  it('lists only the entries a read re-created (no size): an old client upload stays out of scope', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: idle({ size: 1234 }),
      [UUID_UNCLASSIFIED]: idle(),
    };
    const { service } = serviceWith(items);

    const page = await service.listUnclassified(undefined, 10);

    expect(page.map((e) => e.mediaId)).toEqual([UUID_UNCLASSIFIED]);
  });

  it('with onlyIfUnclassified, an entry classified since the listing keeps its class', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }),
      [UUID_UNCLASSIFIED]: idle(),
    };
    const { service } = serviceWith(items);

    const changed = await service.setRetentionClass(
      [UUID_ARCHIVE, UUID_UNCLASSIFIED],
      'ephemeral',
      true
    );

    expect(changed).toBe(1);
    expect(items[UUID_ARCHIVE].retentionClass).toBe('archive');
    expect(items[UUID_UNCLASSIFIED].retentionClass).toBe('ephemeral');
  });

  it('without the guard, a class change still applies as before', async () => {
    const items: Record<string, Entry> = { [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }) };
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_ARCHIVE], 'ephemeral')).toBe(1);
  });

  it('reports a read with no index entry ONCE per id, not on every read', async () => {
    const items: Record<string, Entry> = {};
    const { service } = serviceWith(items);
    const error = jest.fn();
    (service as unknown as ServiceInternals).logger.error = error;
    (service as unknown as ServiceInternals).storage.size = () => Promise.resolve(10);
    (service as unknown as ServiceInternals).storage.get = () =>
      Promise.resolve(streamOf(Buffer.from('ciphertext')));

    await service.openDownload(UUID_UNCLASSIFIED, undefined);
    await service.openDownload(UUID_UNCLASSIFIED, undefined);

    expect(error).toHaveBeenCalledTimes(1);
  });

  it('counts kept objects on their own lines, never as overdue', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ retentionClass: 'ephemeral' }),
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }),
      [UUID_DOCUMENT]: idle({ retentionClass: 'association' }),
      [UUID_UNCLASSIFIED]: idle(),
    };
    const { service } = serviceWith(items);

    const stats = await service.getStorageStats([]);

    // Only the ephemeral object is a verdict on the sweep.
    expect(stats.overdueCount).toBe(1);
    expect(stats.archiveCount).toBe(1);
    expect(stats.associationCount).toBe(1);
    expect(stats.unclassifiedCount).toBe(1);
  });
});

describe('retention class: account deletion', () => {
  it('REACHES an archived object - a post photo goes with the account that uploaded it', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: {
        createdAt: LONG_IDLE,
        lastAccessAt: Date.now(),
        retentionClass: 'archive',
        ownerId: 'departing-member',
      },
    };
    const { service, deleted } = serviceWith(items);

    const result = await service.removeAllOwnedBy('departing-member');

    expect(result).toEqual({ deleted: 1, failed: 0 });
    expect(deleted).toEqual([UUID_ARCHIVE]);
    expect(items[UUID_ARCHIVE].purgeReason).toBe('manual_delete');
  });

  it('SKIPS an association document - the vault outlives the officer who uploaded to it', async () => {
    const items: Record<string, Entry> = {
      [UUID_DOCUMENT]: {
        createdAt: LONG_IDLE,
        lastAccessAt: Date.now(),
        retentionClass: 'association',
        ownerId: 'departing-member',
      },
    };
    const { service, deleted } = serviceWith(items);

    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 0, failed: 0 });
    expect(deleted).toEqual([]);
    // ... but it is no longer attributed to the erased account.
    expect(items[UUID_DOCUMENT].ownerId).toBe('[deleted]');
  });

  it('still SKIPS a public asset - a logo outlives the member who uploaded it', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: {
        createdAt: LONG_IDLE,
        lastAccessAt: Date.now(),
        publicAsset: true,
        contentType: 'image/webp',
        ownerId: 'departing-member',
      },
    };
    const { service, deleted } = serviceWith(items);

    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 0, failed: 0 });
    expect(deleted).toEqual([]);
  });
});

describe('account deletion is retried until it is complete', () => {
  it('fails the call when the tombstone cannot be written after the delete, and the retry ends it', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: {
        createdAt: LONG_IDLE,
        lastAccessAt: Date.now(),
        retentionClass: 'archive',
        ownerId: 'departing-member',
      },
    };
    const { service, deleted } = serviceWith(items);
    const internals = service as unknown as ServiceInternals;
    // The database refuses the first section that writes a tombstone, as an outage would.
    const backend = new MemoryIndexBackend<Entry>();
    const transact = backend.transact.bind(backend);
    let refuseTombstone = true;
    backend.transact = (since, body, ledgerOf) =>
      transact(
        since,
        (changes) => {
          const writes = body(changes);
          if (refuseTombstone && writes.items.some(([, entry]) => entry?.purgedAt)) {
            refuseTombstone = false;
            throw new Error('database unreachable');
          }
          return writes;
        },
        ledgerOf
      );
    internals.meta = memoryIndex(items, {}, backend);

    // The blob is gone, the index write failed: the call fails and the queue retries.
    await expect(service.removeAllOwnedBy('departing-member')).rejects.toThrow(
      'database unreachable'
    );
    // Nothing recorded the delete, so the entry is still live and the retry finds it again: the
    // delete is repeated (a store delete of a missing object succeeds) and the tombstone written.
    expect(items[UUID_ARCHIVE].purgedAt).toBeUndefined();
    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 1, failed: 0 });
    expect(deleted).toEqual([UUID_ARCHIVE, UUID_ARCHIVE]);
    expect(items[UUID_ARCHIVE].purgedAt).toBeDefined();
  });

  it('leaves an object whose delete FAILED live, so the next call removes it', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: {
        createdAt: LONG_IDLE,
        lastAccessAt: Date.now(),
        retentionClass: 'archive',
        ownerId: 'departing-member',
      },
    };
    const { service, deleted } = serviceWith(items);
    const internals = service as unknown as ServiceInternals;
    const working = internals.storage.delete;
    internals.storage.delete = () => Promise.reject(new Error('bucket unreachable'));

    // The first pass fails - and does NOT mark the object purged, which is what stranded it before.
    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 0, failed: 1 });
    expect(items[UUID_ARCHIVE].purgedAt).toBeUndefined();

    // The erasure queue's retry finds it again and finishes the job.
    internals.storage.delete = working;
    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 1, failed: 0 });
    expect(deleted).toEqual([UUID_ARCHIVE]);

    // And a third call - the queue's final pass - has nothing left to do.
    expect(await service.removeAllOwnedBy('departing-member')).toEqual({ deleted: 0, failed: 0 });
  });
});

describe('MediaService.remove', () => {
  it('keeps the tombstone of an object the sweep already took', async () => {
    // A member who meets the loss deletes the dead row; that must not rewrite WHY it was gone.
    const items: Record<string, Entry> = {
      [UUID_PURGED]: idle({ purgedAt: 1234, purgeReason: 'retention_expired' }),
    };
    const { service } = serviceWith(items);

    await service.remove(UUID_PURGED);

    expect(items[UUID_PURGED].purgedAt).toBe(1234);
    expect(items[UUID_PURGED].purgeReason).toBe('retention_expired');
  });

  it('tombstones a live object as a manual delete', async () => {
    const items: Record<string, Entry> = {
      [UUID_DOCUMENT]: idle({ retentionClass: 'association' }),
    };
    const { service, deleted } = serviceWith(items);

    await service.remove(UUID_DOCUMENT);

    expect(deleted).toEqual([UUID_DOCUMENT]);
    expect(items[UUID_DOCUMENT].purgeReason).toBe('manual_delete');
  });
});

describe('isRetentionClass', () => {
  it('accepts the three classes and nothing else', () => {
    expect(isRetentionClass('ephemeral')).toBe(true);
    expect(isRetentionClass('archive')).toBe(true);
    expect(isRetentionClass('association')).toBe(true);
    expect(isRetentionClass(null)).toBe(false);
    expect(isRetentionClass(undefined)).toBe(false);
    expect(isRetentionClass('__proto__')).toBe(false);
  });
});

describe('MediaService.setRetentionClass', () => {
  it('classifies live entries and reports how many actually changed', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: { createdAt: 1, lastAccessAt: 1 },
      [UUID_ARCHIVE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'archive' },
    };
    const { service } = serviceWith(items);

    // Only the unclassified one is a change; re-applying a class it already holds is not.
    expect(await service.setRetentionClass([UUID_CHAT, UUID_ARCHIVE], 'archive')).toBe(1);
    expect(items[UUID_CHAT].retentionClass).toBe('archive');
  });

  it('releases an archived entry onto the idle window, which then sweeps it', async () => {
    const items: Record<string, Entry> = { [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }) };
    const { service, deleted } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_ARCHIVE], 'ephemeral')).toBe(1);
    expect(items[UUID_ARCHIVE].retentionClass).toBe('ephemeral');

    // The release is not a delete: the object goes when the ordinary clock says so, not before.
    expect(deleted).toEqual([]);
    await (service as unknown as ServiceInternals).purgeExpiredMedia();
    expect(deleted).toEqual([UUID_ARCHIVE]);
  });

  it('stamps the idle window in force on an object moved into ephemeral, and leaves a stamped one alone', async () => {
    const STAMPED = 7 * 24 * 60 * 60 * 1000;
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }),
      [UUID_CHAT]: idle({ retentionClass: 'ephemeral', idleRetentionMs: STAMPED }),
    };
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_ARCHIVE, UUID_CHAT], 'ephemeral')).toBe(1);
    expect(items[UUID_ARCHIVE].idleRetentionMs).toBe(45 * 24 * 60 * 60 * 1000);
    expect(items[UUID_CHAT].idleRetentionMs).toBe(STAMPED);
  });

  it('replaces a stale stamp on an archive entry with the current window', async () => {
    const items: Record<string, Entry> = {
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive', idleRetentionMs: 1000 }),
    };
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_ARCHIVE], 'ephemeral')).toBe(1);
    expect(items[UUID_ARCHIVE].idleRetentionMs).toBe(45 * 24 * 60 * 60 * 1000);
  });

  it('refuses the batch and mutates NOTHING when the retention read throws', async () => {
    jest.spyOn(MediaService.prototype, 'readRetention').mockImplementation(() => {
      throw new Error('retention not held');
    });
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ retentionClass: 'archive' }),
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive' }),
    };
    const { service } = serviceWith(items);

    await expect(service.setRetentionClass([UUID_CHAT, UUID_ARCHIVE], 'ephemeral')).rejects.toThrow(
      'retention not held'
    );
    expect(items[UUID_CHAT].retentionClass).toBe('archive');
    expect(items[UUID_ARCHIVE].retentionClass).toBe('archive');
    expect(items[UUID_ARCHIVE].idleRetentionMs).toBeUndefined();
  });

  it('answers 0, not an error, when every object of the batch is skipped and the read would throw', async () => {
    const read = jest.spyOn(MediaService.prototype, 'readRetention').mockImplementation(() => {
      throw new Error('retention not held');
    });
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ retentionClass: 'ephemeral' }),
      [UUID_LOGO]: idle({ publicAsset: true, contentType: 'image/webp' }),
    };
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_CHAT, UUID_LOGO], 'ephemeral')).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('stamps nothing when the object moves to another class', async () => {
    const items: Record<string, Entry> = { [UUID_UNCLASSIFIED]: idle({}) };
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_UNCLASSIFIED], 'archive')).toBe(1);
    expect(items[UUID_UNCLASSIFIED].idleRetentionMs).toBeUndefined();
  });

  it('never makes a public asset sweepable', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: idle({ publicAsset: true, contentType: 'image/webp' }),
    };
    const { service, deleted } = serviceWith(items);

    expect(await service.setRetentionClass([UUID_CHAT], 'ephemeral')).toBe(0);
    await (service as unknown as ServiceInternals).purgeExpiredMedia();
    expect(deleted).toEqual([]);
  });

  it('never revives a tombstone and never invents an entry', async () => {
    const items: Record<string, Entry> = {
      [UUID_PURGED]: {
        createdAt: 1,
        lastAccessAt: 1,
        purgedAt: 2,
        purgeReason: 'retention_expired',
      },
    };
    const { service } = serviceWith(items);

    // A row legitimately cites an object swept before any of this existed. Classifying it would
    // resurrect an entry the retention decision already closed.
    expect(await service.setRetentionClass([UUID_PURGED, UUID_UNKNOWN], 'association')).toBe(0);
    expect(items[UUID_PURGED].retentionClass).toBeUndefined();
    expect(items[UUID_UNKNOWN]).toBeUndefined();
  });

  it('ignores ids that are not UUIDs rather than writing them into the index', async () => {
    const items: Record<string, Entry> = {};
    const { service } = serviceWith(items);

    expect(await service.setRetentionClass(['__proto__', '../etc/passwd'], 'archive')).toBe(0);
    expect(Object.keys(items)).toEqual([]);
  });
});

describe('observatory aggregates read through the live index', () => {
  it('feeds the observatory from the same pass as the class lines, with no identity in it', async () => {
    const items: Record<string, Entry> = {
      [UUID_CHAT]: {
        createdAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
        lastAccessAt: Date.now(),
        retentionClass: 'ephemeral',
        ownerId: 'member-who-must-not-leak',
      },
      [UUID_ARCHIVE]: idle({ retentionClass: 'archive', ownerId: 'member-who-must-not-leak' }),
      [UUID_UNCLASSIFIED]: idle(),
      [UUID_PURGED]: { createdAt: LONG_IDLE, lastAccessAt: LONG_IDLE, purgedAt: Date.now() },
    };
    const { service } = serviceWith(items);

    const { observatory } = await service.getStorageStats([]);

    // The tombstone is in no aggregate; the three live objects are.
    expect(observatory.byKind.reduce((n, k) => n + k.count, 0)).toBe(3);
    expect(observatory.owners.count).toBe(1);
    // One owner is below the minimum cohort: no percentile that would be that person's total.
    expect(observatory.owners.percentiles).toBeNull();
    expect(observatory.owners.unattributedCount).toBe(1);
    // The ephemeral object is due a window after its last read, so it is in a future bucket.
    expect(observatory.expiry.find((e) => e.bucket === 'overdue')?.count).toBe(0);
    expect(observatory.expiry.reduce((n, e) => n + e.count, 0)).toBe(1);
    expect(JSON.stringify(observatory)).not.toContain('member-who-must-not-leak');
  });
});

describe('observatory expiry reads the sweep own clock', () => {
  type Due = {
    isDue: (entry: Entry, now: number) => boolean;
    dueAtOf: (e: Entry) => number | null;
  };
  const due = () => serviceWith({}).service as unknown as Due;
  const NOW = 1_800_000_000_000;

  it('a written chat hold due exactly now is NOT due: the comparison is strict', () => {
    const entry = {
      createdAt: NOW - 1000,
      lastAccessAt: NOW - 1000,
      retentionClass: 'reel',
      holds: { post: false, chat: { heldAt: NOW - 1000, dueAt: NOW } },
    } as unknown as Entry;
    const service = due();
    expect(service.dueAtOf(entry)).toBe(NOW);
    expect(service.isDue(entry, NOW)).toBe(false);
    expect(service.isDue(entry, NOW + 1)).toBe(true);
  });

  it('a sweepable entry with no timestamp has no due time (NaN) and is NOT due, as before', () => {
    const entry = { retentionClass: 'ephemeral' } as unknown as Entry;
    const service = due();
    expect(Number.isNaN(service.dueAtOf(entry))).toBe(true);
    expect(service.isDue(entry, NOW)).toBe(false);
  });

  it('counts it as unknown in the observatory, not as a far-off expiry', async () => {
    const { service } = serviceWith({
      [UUID_CHAT]: { retentionClass: 'ephemeral', ownerId: 'x' } as unknown as Entry,
    });
    const { observatory } = await service.getStorageStats([]);
    expect(observatory.expiry.find((e) => e.bucket === 'unknown')?.count).toBe(1);
    expect(observatory.expiry.find((e) => e.bucket === 'later')?.count).toBe(0);
  });
});
