/**
 * `MediaService.restoreExpired` - a device puts back, under the same id, a media the RETENTION took.
 *
 * The cases that matter are the REFUSALS: a deliberate deletion must never be undone by a re-upload,
 * wrong bytes must never be accepted, two restorers must never both write, and a tombstone that
 * changes while the bytes are stored must never be overridden.
 */
import { createHash } from 'crypto';
import { Readable } from 'stream';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { MediaService } from './media.service';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';

const ID = '11111111-1111-4111-8111-111111111111';
const BYTES = Buffer.alloc(64, 7);
const HASH = createHash('sha256').update(BYTES).digest('hex');

type Items = Record<string, Record<string, unknown>>;

function serviceWith(
  items: Items,
  stored: Map<string, Buffer> = new Map(),
  hooks: { beforePut?: () => Promise<void> } = {}
) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const backend = new MemoryIndexBackend<Record<string, unknown>>();
  const puts: string[] = [];
  const logs: string[] = [];
  const record = (line: string) => logs.push(line);
  Object.assign(service as unknown as Record<string, unknown>, {
    meta: memoryIndex(items, {}, backend),
    logger: { log: record, warn: record, error: record, debug: record },
    storage: {
      size: async (id: string) => (stored.has(id) ? 1 : null),
      get: async (id: string) => (stored.has(id) ? Readable.from([stored.get(id)]) : null),
      put: async (id: string, data: Buffer) => {
        await hooks.beforePut?.();
        puts.push(id);
        stored.set(id, data);
      },
      delete: async (id: string) => {
        stored.delete(id);
      },
    },
    readRetention: () => ({ idleFileDays: 90 }),
  });
  return { service, puts, logs, stored };
}

/** Rewrites the tombstone through the index, as another writer would. */
function changeTombstone(service: MediaService, patch: Record<string, unknown>): Promise<void> {
  const meta = (
    service as unknown as {
      meta: {
        section: (body: () => void) => Promise<void>;
        items: Items;
        putItem: (key: string, value: unknown) => void;
      };
    }
  ).meta;
  return meta.section(() => meta.putItem(ID, { ...meta.items[ID], ...patch }));
}

const tombstone = (reason: string, extra: Record<string, unknown> = {}) => ({
  createdAt: 1,
  lastAccessAt: 1,
  purgedAt: 5,
  purgeReason: reason,
  sha256: HASH,
  size: BYTES.length,
  ...extra,
});

describe('MediaService.restoreExpired', () => {
  it.each(['retention_expired', 'reel_expired'])(
    'restores a media purged by time (%s) as an ownerless ephemeral entry',
    async (reason) => {
      const items: Items = { [ID]: tombstone(reason) };
      const { service, puts } = serviceWith(items);

      await expect(service.restoreExpired(ID, BYTES, 'member-1')).resolves.toBe('restored');

      expect(puts).toEqual([ID]);
      expect(items[ID].purgedAt).toBeUndefined();
      expect(items[ID].retentionClass).toBe('ephemeral');
      expect(items[ID].ownerId).toBeUndefined();
      expect(items[ID].size).toBe(BYTES.length);
    }
  );

  it.each(['manual_delete', 'reel_deleted', 'reel_moderated'])(
    'refuses a deliberate deletion (%s), writing nothing',
    async (reason) => {
      const items: Items = { [ID]: tombstone(reason) };
      const { service, puts } = serviceWith(items);

      await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(puts).toEqual([]);
      expect(items[ID].purgedAt).toBe(5);
    }
  );

  it('refuses an id with no tombstone (never stored, or trimmed)', async () => {
    const { service, puts } = serviceWith({});
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(puts).toEqual([]);
  });

  it('refuses while the delete of the object is still owed', async () => {
    const items: Items = { [ID]: tombstone('retention_expired', { deletePending: true }) };
    const { service, puts } = serviceWith(items);
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(puts).toEqual([]);
  });

  it('refuses a tombstone with NO hash (written before hashes existed): cache-only', async () => {
    const items: Items = { [ID]: tombstone('retention_expired', { sha256: undefined }) };
    const { service, puts } = serviceWith(items);
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(puts).toEqual([]);
  });

  it('refuses same-length bytes that hash differently (garbage poisoning)', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const { service, puts } = serviceWith(items);
    await expect(
      service.restoreExpired(ID, Buffer.alloc(BYTES.length, 9), 'attacker')
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(puts).toEqual([]);
    expect(items[ID].purgedAt).toBe(5);
  });

  it('is idempotent: a second upload answers already, with no second write', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const { service, puts } = serviceWith(items);

    await expect(service.restoreExpired(ID, BYTES, 'member-1')).resolves.toBe('restored');
    await expect(service.restoreExpired(ID, BYTES, 'member-2')).resolves.toBe('already');

    expect(puts).toEqual([ID]);
  });

  it('two concurrent restores with an empty store: exactly one stores, the other is refused', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { service, puts } = serviceWith(items, new Map(), { beforePut: () => gate });

    const first = service.restoreExpired(ID, BYTES, 'member-1');
    const second = service.restoreExpired(ID, BYTES, 'member-2');
    await expect(second).rejects.toBeInstanceOf(ConflictException);
    release();
    await expect(first).resolves.toBe('restored');

    expect(puts).toEqual([ID]);
  });

  it('never restores moderated content when the tombstone changes while the bytes are stored', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const stored = new Map<string, Buffer>();
    let late!: (patch: Record<string, unknown>) => Promise<void>;
    const { service, puts } = serviceWith(items, stored, {
      // A moderator's purge lands between the first judgement and the registration.
      beforePut: () => late({ purgeReason: 'reel_moderated' }),
    });
    late = (patch) => changeTombstone(service, patch);

    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      ForbiddenException
    );

    expect(puts).toEqual([ID]);
    expect(stored.has(ID)).toBe(false);
    expect(items[ID].purgedAt).toBe(5);
    expect(items[ID].retentionClass).toBeUndefined();
  });

  it('does the same when a delete becomes owed meanwhile', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const stored = new Map<string, Buffer>();
    let late!: (patch: Record<string, unknown>) => Promise<void>;
    const { service } = serviceWith(items, stored, {
      beforePut: () => late({ deletePending: true }),
    });
    late = (patch) => changeTombstone(service, patch);
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(stored.has(ID)).toBe(false);
  });

  it('never overwrites a blob the store already holds', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const { service, puts } = serviceWith(items, new Map([[ID, Buffer.alloc(1)]]));
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      ConflictException
    );
    expect(puts).toEqual([]);
  });

  it('refuses a malformed id before touching the index', async () => {
    const { service } = serviceWith({});
    await expect(service.restoreExpired('../x', BYTES, 'member-1')).rejects.toThrow(
      'Invalid mediaId'
    );
  });
});

describe('the tombstone a purge by time leaves', () => {
  it('keeps the size and the ciphertext hash, and no owner', async () => {
    const items: Items = {
      [ID]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral', ownerId: 'o', size: 64 },
    };
    const { service } = serviceWith(items, new Map([[ID, BYTES]]));

    await expect(service.openDownload(ID, undefined)).resolves.toEqual({ status: 'purged' });

    expect(items[ID].purgeReason).toBe('retention_expired');
    expect(items[ID].size).toBe(64);
    expect(items[ID].sha256).toBe(HASH);
    expect(items[ID].ownerId).toBeUndefined();
  });

  it('leaves no hash when the object cannot be read: not restorable, the purge still happens', async () => {
    const items: Items = {
      [ID]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral', size: 64 },
    };
    const { service } = serviceWith(items);
    await service.openDownload(ID, undefined);
    expect(items[ID].purgedAt).toBeDefined();
    expect(items[ID].sha256).toBeUndefined();
  });
});

describe('MediaService.restorableIds (the touch answer)', () => {
  it('names only the ids purged by time, hashed, whose delete is not owed', async () => {
    const A = '22222222-2222-4222-8222-222222222222';
    const B = '33333333-3333-4333-8333-333333333333';
    const C = '44444444-4444-4444-8444-444444444444';
    const D = '55555555-5555-4555-8555-555555555555';
    const E = '66666666-6666-4666-8666-666666666666';
    const { service } = serviceWith({
      [ID]: tombstone('retention_expired'),
      [A]: tombstone('reel_expired'),
      [B]: tombstone('manual_delete'),
      [C]: tombstone('retention_expired', { deletePending: true }),
      [D]: { createdAt: 1, lastAccessAt: 1 },
      [E]: tombstone('retention_expired', { sha256: undefined }),
    });

    await expect(service.restorableIds([ID, A, B, C, D, E, 'nonsense'])).resolves.toEqual([ID, A]);
  });
});
