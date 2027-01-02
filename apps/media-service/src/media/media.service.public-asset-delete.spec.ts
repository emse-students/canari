/**
 * `MediaService.removePublicAssets` - the delete social-service calls for a form question's image
 * no form cites any more. It takes ids from another service, so what it REFUSES is the point: only
 * an object stored as a public asset is deleted, whatever else the caller names.
 */
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';

const PUBLIC = '11111111-1111-4111-8111-111111111111';
const PRIVATE = '22222222-2222-4222-8222-222222222222';
const UNKNOWN = '33333333-3333-4333-8333-333333333333';
const GONE = '44444444-4444-4444-8444-444444444444';
const VAULT2 = '77777777-7777-4777-8777-777777777777';
const FORM_FILE = '55555555-5555-4555-8555-555555555555';

type Entry = Record<string, unknown>;

function serviceWith(items: Record<string, Entry>) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const deletedBlobs: string[] = [];
  const internals = service as unknown as Record<string, unknown>;
  internals.meta = memoryIndex(items);
  const control = { failDelete: false, seenAtDelete: [] as unknown[] };
  internals.storage = {
    delete: (id: string) => {
      // What the index says at the moment the bytes go: the tombstone must already be there.
      control.seenAtDelete.push({ ...items[id] });
      if (control.failDelete) return Promise.reject(new Error('store down'));
      deletedBlobs.push(id);
      return Promise.resolve();
    },
  };
  internals.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  return { service, deletedBlobs, items, control };
}

describe('MediaService.removePublicAssets', () => {
  it('deletes a public asset and leaves a manual_delete tombstone', async () => {
    const { service, deletedBlobs, items } = serviceWith({
      [PUBLIC]: { createdAt: 1, lastAccessAt: 2, publicAsset: true, contentType: 'image/webp' },
    });
    expect(await service.removePublicAssets([PUBLIC])).toEqual({
      deleted: [PUBLIC],
      refused: [],
      reservationLost: [],
    });
    expect(deletedBlobs).toEqual([PUBLIC]);
    expect(items[PUBLIC]).toMatchObject({ purgeReason: 'manual_delete', createdAt: 1 });
    expect(items[PUBLIC].publicAsset).toBeUndefined();
  });

  it('refuses a private object, a form file, an unindexed id and a non-uuid, touching no blob', async () => {
    const { service, deletedBlobs } = serviceWith({
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' },
      [FORM_FILE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'form-file' },
    });
    const out = await service.removePublicAssets([PRIVATE, FORM_FILE, UNKNOWN, 'constructor']);
    expect(out.deleted).toEqual([]);
    expect(out.refused).toEqual([PRIVATE, FORM_FILE, UNKNOWN, 'constructor']);
    expect(deletedBlobs).toEqual([]);
  });

  it('answers deleted for an id already tombstoned, keeping the tombstone as it was', async () => {
    const tomb = { createdAt: 1, lastAccessAt: 1, purgedAt: 5, purgeReason: 'retention_expired' };
    const { service, deletedBlobs, items } = serviceWith({ [GONE]: { ...tomb } });
    expect(await service.removePublicAssets([GONE])).toEqual({
      deleted: [GONE],
      refused: [],
      reservationLost: [],
    });
    expect(deletedBlobs).toEqual([]);
    expect(items[GONE]).toEqual(tomb);
  });

  it('deletes a vault document only when the caller widens the allowlist', async () => {
    const VAULT = '66666666-6666-4666-8666-666666666666';
    const { service, deletedBlobs } = serviceWith({
      [VAULT]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'association' },
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' },
    });
    expect(await service.removePublicAssets([VAULT])).toEqual({
      deleted: [],
      refused: [VAULT],
      reservationLost: [],
    });
    const out = await service.removePublicAssets([VAULT, PRIVATE], { includeVault: true });
    expect(out).toEqual({ deleted: [VAULT], refused: [PRIVATE], reservationLost: [] });
    expect(deletedBlobs).toEqual([VAULT]);
  });
});

describe('the delete reservation protocol', () => {
  const TOKEN = 'drain-token-0001';
  const live = { createdAt: 1, lastAccessAt: 2, publicAsset: true, publicUploadedBy: 'alice' };

  it('a preview answers what a reservation would, through the same allowlist, and writes nothing', async () => {
    const { service, items } = serviceWith({
      [PUBLIC]: { ...live },
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' },
      [GONE]: { createdAt: 1, lastAccessAt: 1, purgedAt: 5, purgeReason: 'manual_delete' },
    });
    const out = await service.previewAssetDeletes([PUBLIC, PRIVATE, GONE, UNKNOWN]);
    expect(items[PUBLIC].deleteReservation).toBeUndefined();
    expect(out).toEqual(await service.reserveAssetDeletes([PUBLIC, PRIVATE, GONE, UNKNOWN], TOKEN));
  });

  it('reserve marks the allowlisted ids, answers gone for a tombstone and refused for the rest', async () => {
    const { service, items } = serviceWith({
      [PUBLIC]: { ...live },
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' },
      [GONE]: { createdAt: 1, lastAccessAt: 1, purgedAt: 5, purgeReason: 'manual_delete' },
    });
    const out = await service.reserveAssetDeletes([PUBLIC, PRIVATE, GONE, UNKNOWN], TOKEN);
    expect(out).toEqual({
      reserved: [PUBLIC],
      gone: [GONE],
      refused: [PRIVATE, UNKNOWN],
      pinned: [],
    });
    expect(items[PUBLIC].deleteReservation).toBe(TOKEN);
    expect(items[PRIVATE].deleteReservation).toBeUndefined();
  });

  it('a delete under the matching token goes, and the tombstone is written BEFORE the bytes', async () => {
    const { service, deletedBlobs, items, control } = serviceWith({ [PUBLIC]: { ...live } });
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    const out = await service.removePublicAssets([PUBLIC], { token: TOKEN });
    expect(out.deleted).toEqual([PUBLIC]);
    expect(deletedBlobs).toEqual([PUBLIC]);
    expect(control.seenAtDelete[0]).toMatchObject({
      purgedAt: expect.any(Number),
      deletePending: true,
    });
    expect(items[PUBLIC].deletePending).toBeUndefined();
    expect(items[PUBLIC].deleteReservation).toBeUndefined();
  });

  it('a citation clears the reservation: the late delete is REFUSED and the bytes stay', async () => {
    const { service, deletedBlobs, items } = serviceWith({ [PUBLIC]: { ...live } });
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    const cited = await service.ownedPublicBy([PUBLIC], 'alice');
    expect(cited.owned).toEqual([PUBLIC]);
    expect(items[PUBLIC].deleteReservation).toBeUndefined();
    const out = await service.removePublicAssets([PUBLIC], { token: TOKEN });
    expect(out).toEqual({ deleted: [], refused: [], reservationLost: [PUBLIC] });
    expect(deletedBlobs).toEqual([]);
    expect(items[PUBLIC].purgedAt).toBeUndefined();
  });

  it('a citation of someone else is refused and leaves the reservation alone', async () => {
    const { service, items } = serviceWith({ [PUBLIC]: { ...live } });
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    expect((await service.ownedPublicBy([PUBLIC], 'mallory')).refused).toEqual([PUBLIC]);
    expect(items[PUBLIC].deleteReservation).toBe(TOKEN);
  });

  it('a delete under another token, or a token with no reservation, is refused', async () => {
    const { service, deletedBlobs } = serviceWith({ [PUBLIC]: { ...live } });
    expect((await service.removePublicAssets([PUBLIC], { token: TOKEN })).reservationLost).toEqual([
      PUBLIC,
    ]);
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    const other = await service.removePublicAssets([PUBLIC], { token: 'someone-else-9' });
    expect(other.reservationLost).toEqual([PUBLIC]);
    expect(deletedBlobs).toEqual([]);
  });

  it('a delete that was tombstoned and then fails in the store stays OWED, never resurrected', async () => {
    const { service, items, control } = serviceWith({ [PUBLIC]: { ...live } });
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    control.failDelete = true;
    const out = await service.removePublicAssets([PUBLIC], { token: TOKEN });
    expect(out.deleted).toEqual([PUBLIC]);
    expect(items[PUBLIC]).toMatchObject({ deletePending: true, purgeReason: 'manual_delete' });
    // A later citation finds a tombstone: refused, the object cannot come back.
    expect((await service.ownedPublicBy([PUBLIC], 'alice')).refused).toEqual([PUBLIC]);
  });

  it('release drops only the named token reservations', async () => {
    const { service, items } = serviceWith({ [PUBLIC]: { ...live }, [VAULT2]: { ...live } });
    await service.reserveAssetDeletes([PUBLIC], TOKEN);
    await service.reserveAssetDeletes([VAULT2], 'other-token-77');
    expect(await service.releaseAssetReservations([PUBLIC, VAULT2], TOKEN)).toBe(1);
    expect(items[PUBLIC].deleteReservation).toBeUndefined();
    expect(items[VAULT2].deleteReservation).toBe('other-token-77');
  });
});

describe('MediaService.listPublicImages', () => {
  it('lists only live public images, ordered, and pages with after', async () => {
    const { service } = serviceWith({
      [PUBLIC]: { createdAt: 1, lastAccessAt: 1, publicAsset: true, contentType: 'image/webp' },
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral' },
      [GONE]: { createdAt: 1, lastAccessAt: 1, publicAsset: true, purgedAt: 3 },
    });
    expect(await service.listPublicImages(undefined, 10)).toEqual([
      { mediaId: PUBLIC, createdAt: 1 },
    ]);
    expect(await service.listPublicImages(PUBLIC, 10)).toEqual([]);
  });
});
