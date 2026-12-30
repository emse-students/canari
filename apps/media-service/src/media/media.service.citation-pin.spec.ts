/**
 * The reserve-before-write protocol of a group picture (backlog entry
 * `media-retention-reclaim-and-legacy`, item c): a writer pins the id BEFORE it writes its row, and
 * while the pin stands no delete is reserved or applied. The tests are the races between upload,
 * reference and sweep, each ordered by hand because the index section is the one ordering point.
 */
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';

const IMG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const USER = 'user-a';
const HOLDER = 'group-avatar';
const TOKEN = 'token-of-the-writer';

type Entry = Record<string, unknown>;

function serviceWith(items: Record<string, Entry>) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const deletedBlobs: string[] = [];
  const internals = service as unknown as Record<string, unknown>;
  internals.meta = memoryIndex(items);
  internals.storage = {
    delete: (id: string) => {
      deletedBlobs.push(id);
      return Promise.resolve();
    },
  };
  internals.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  return { service, items, deletedBlobs };
}

const publicImage = (extra: Entry = {}): Entry => ({
  createdAt: 1,
  lastAccessAt: 1,
  publicAsset: true,
  publicUploadedBy: USER,
  contentType: 'image/webp',
  ...extra,
});

describe('citation pins', () => {
  it('pins only a public image its uploader names', async () => {
    const { service, items } = serviceWith({
      [IMG]: publicImage(),
      [OTHER]: publicImage({ publicUploadedBy: 'someone-else' }),
    });
    const out = await service.pinPublicAssets([IMG, OTHER, 'constructor'], USER, HOLDER, TOKEN);
    expect(out).toEqual({ pinned: [IMG], refused: [OTHER, 'constructor'] });
    expect(items[IMG].citationPins).toEqual([
      { holder: HOLDER, token: TOKEN, at: expect.any(Number) },
    ]);
    expect(items[OTHER].citationPins).toBeUndefined();
  });

  it('refuses to pin an object a delete already tombstoned (the delete ran first)', async () => {
    const { service } = serviceWith({ [IMG]: publicImage() });
    await service.removePublicAssets([IMG]);
    expect(await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN)).toEqual({
      pinned: [],
      refused: [IMG],
    });
  });

  it('a pin that ran first makes the drain reservation refuse, the sweep deletes nothing', async () => {
    const { service, deletedBlobs, items } = serviceWith({ [IMG]: publicImage() });
    await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN);
    const reserved = await service.reserveAssetDeletes([IMG], 'drain-token-1');
    expect(reserved).toEqual({ reserved: [], gone: [], refused: [], pinned: [IMG] });
    expect(items[IMG].deleteReservation).toBeUndefined();
    // Even a delete that skips the reservation (no token) is refused while the pin stands.
    expect(await service.removePublicAssets([IMG])).toMatchObject({
      deleted: [],
      reservationLost: [IMG],
    });
    expect(deletedBlobs).toEqual([]);
  });

  it('a reservation that ran first is cancelled by the pin: the delete is refused', async () => {
    const { service, deletedBlobs, items } = serviceWith({ [IMG]: publicImage() });
    await service.reserveAssetDeletes([IMG], 'drain-token-1');
    expect(items[IMG].deleteReservation).toBe('drain-token-1');
    await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN);
    expect(items[IMG].deleteReservation).toBeUndefined();
    expect(await service.removePublicAssets([IMG], { token: 'drain-token-1' })).toMatchObject({
      deleted: [],
      reservationLost: [IMG],
    });
    expect(deletedBlobs).toEqual([]);
  });

  it('after the writer released its pin, the drain may reserve and delete again', async () => {
    const { service, deletedBlobs } = serviceWith({ [IMG]: publicImage() });
    await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN);
    expect((await service.releaseCitationPins([IMG], TOKEN)).released).toEqual([IMG]);
    expect((await service.reserveAssetDeletes([IMG], 'drain-token-2')).reserved).toEqual([IMG]);
    await service.removePublicAssets([IMG], { token: 'drain-token-2' });
    expect(deletedBlobs).toEqual([IMG]);
  });

  it('release answers only the pins it really held, and another token releases nothing', async () => {
    const { service, items } = serviceWith({ [IMG]: publicImage() });
    await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN);
    expect((await service.releaseCitationPins([IMG], 'not-the-writer')).released).toEqual([]);
    expect(items[IMG].citationPins).toHaveLength(1);
    expect((await service.releaseCitationPins([IMG], TOKEN)).released).toEqual([IMG]);
    // A second release (the reaper already took it) is the "pin lost" answer.
    expect(await service.releaseCitationPins([IMG], TOKEN)).toEqual({
      released: [],
      tombstoned: [],
    });
    expect(items[IMG].citationPins).toBeUndefined();
  });

  it('two writers pin the same image without overwriting each other', async () => {
    const { service, items } = serviceWith({ [IMG]: publicImage() });
    await service.pinPublicAssets([IMG], USER, HOLDER, 'writer-one-token');
    await service.pinPublicAssets([IMG], USER, HOLDER, 'writer-two-token');
    await service.releaseCitationPins([IMG], 'writer-one-token');
    expect(items[IMG].citationPins).toHaveLength(1);
    expect((await service.reserveAssetDeletes([IMG], 'drain-token-3')).pinned).toEqual([IMG]);
  });

  it('lists only the holder pins older than the bound (the reaper nominates, never decides)', async () => {
    const { service } = serviceWith({
      [IMG]: publicImage({
        citationPins: [
          { holder: HOLDER, token: 'old-token-1', at: Date.now() - 3_600_000 },
          { holder: 'other-holder', token: 'old-token-2', at: Date.now() - 3_600_000 },
        ],
      }),
      [OTHER]: publicImage({
        citationPins: [{ holder: HOLDER, token: 'fresh-token', at: Date.now() }],
      }),
    });
    expect(await service.listCitationPins(HOLDER, 15 * 60_000, 50)).toEqual([
      { mediaId: IMG, token: 'old-token-1', at: expect.any(Number) },
    ]);
  });

  it('an account erasure wins over a pin: the tombstone carries none, the writer reads "not held"', async () => {
    const { service, items, deletedBlobs } = serviceWith({ [IMG]: publicImage() });
    await service.pinPublicAssets([IMG], USER, HOLDER, TOKEN);
    (service as unknown as { survivesAccountDeletion: () => boolean }).survivesAccountDeletion =
      () => false;
    await service.removeAllOwnedBy(USER);
    expect(deletedBlobs).toEqual([IMG]);
    expect(items[IMG].citationPins).toBeUndefined();
    // The designed reason is named: the object is a tombstone, not a broken bound.
    expect(await service.releaseCitationPins([IMG], TOKEN)).toEqual({
      released: [],
      tombstoned: [IMG],
    });
    expect(await service.pinPublicAssets([IMG], USER, HOLDER, 'a-later-token')).toEqual({
      pinned: [],
      refused: [IMG],
    });
  });
});
