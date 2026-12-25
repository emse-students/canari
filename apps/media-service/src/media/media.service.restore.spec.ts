/**
 * `MediaService.restoreExpired` - a device puts back, under the same id, a media the RETENTION took.
 *
 * The cases that matter are the REFUSALS: a deliberate deletion must never be undone by a re-upload,
 * and a second upload must never be a second write.
 */
import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { MediaService } from './media.service';
import { MemoryIndexBackend, memoryIndex } from './media-index-memory';

const ID = '11111111-1111-4111-8111-111111111111';
const BYTES = Buffer.alloc(64, 7);

type Items = Record<string, Record<string, unknown>>;

function serviceWith(items: Items, stored: Set<string> = new Set()) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const backend = new MemoryIndexBackend<Record<string, unknown>>();
  const puts: string[] = [];
  const logs: string[] = [];
  const record = (line: string) => logs.push(line);
  Object.assign(service as unknown as Record<string, unknown>, {
    meta: memoryIndex(items, {}, backend),
    restoring: new Set<string>(),
    logger: { log: record, warn: record, error: record, debug: record },
    storage: {
      size: async (id: string) => (stored.has(id) ? 1 : null),
      put: async (id: string) => {
        puts.push(id);
        stored.add(id);
      },
      delete: async (id: string) => {
        stored.delete(id);
      },
    },
    readRetention: () => ({ idleFileDays: 90 }),
  });
  return { service, puts, logs };
}

const tombstone = (reason: string, extra: Record<string, unknown> = {}) => ({
  createdAt: 1,
  lastAccessAt: 1,
  purgedAt: 5,
  purgeReason: reason,
  ...extra,
});

describe('MediaService.restoreExpired', () => {
  it.each(['retention_expired', 'reel_expired'])(
    'restores a media purged by time (%s) as an ownerless ephemeral entry',
    async (reason) => {
      const items: Items = { [ID]: tombstone(reason, { size: BYTES.length }) };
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

  it('refuses bytes of another length than the tombstone recorded', async () => {
    const items: Items = { [ID]: tombstone('retention_expired', { size: BYTES.length + 1 }) };
    const { service, puts } = serviceWith(items);
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).rejects.toBeInstanceOf(
      UnprocessableEntityException
    );
    expect(puts).toEqual([]);
  });

  it('is idempotent: a second upload answers already, with no second write', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const { service, puts } = serviceWith(items);

    await expect(service.restoreExpired(ID, BYTES, 'member-1')).resolves.toBe('restored');
    await expect(service.restoreExpired(ID, BYTES, 'member-2')).resolves.toBe('already');

    expect(puts).toEqual([ID]);
  });

  it('never overwrites a blob another replica already put back', async () => {
    const items: Items = { [ID]: tombstone('retention_expired') };
    const { service, puts } = serviceWith(items, new Set([ID]));
    await expect(service.restoreExpired(ID, BYTES, 'member-1')).resolves.toBe('already');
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
  it('keeps the ciphertext size (what a re-upload is checked against) and no owner', async () => {
    const items: Items = {
      [ID]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral', ownerId: 'o', size: 64 },
    };
    const { service } = serviceWith(items);

    await expect(service.openDownload(ID, undefined)).resolves.toEqual({ status: 'purged' });

    expect(items[ID].purgeReason).toBe('retention_expired');
    expect(items[ID].size).toBe(64);
    expect(items[ID].ownerId).toBeUndefined();
  });
});

describe('MediaService.restorableIds (the touch answer)', () => {
  it('names only the ids purged by time whose delete is not owed', async () => {
    const A = '22222222-2222-4222-8222-222222222222';
    const B = '33333333-3333-4333-8333-333333333333';
    const C = '44444444-4444-4444-8444-444444444444';
    const D = '55555555-5555-4555-8555-555555555555';
    const { service } = serviceWith({
      [ID]: tombstone('retention_expired'),
      [A]: tombstone('reel_expired'),
      [B]: tombstone('manual_delete'),
      [C]: tombstone('retention_expired', { deletePending: true }),
      [D]: { createdAt: 1, lastAccessAt: 1 },
    });

    await expect(service.restorableIds([ID, A, B, C, D, 'nonsense'])).resolves.toEqual([ID, A]);
  });
});
