/**
 * `MediaService.ownedPublicBy` - the question a service asks before it cites a public image: did
 * this member upload it. And what the account erasure does to that record.
 */
import { MediaService } from './media.service';
import { memoryIndex } from './media-index-memory';

const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';
const NO_UPLOADER = '33333333-3333-4333-8333-333333333333';
const PRIVATE = '44444444-4444-4444-8444-444444444444';
const GONE = '55555555-5555-4555-8555-555555555555';
const ME = 'member-a';

type Entry = Record<string, unknown>;
const pub = (extra: Entry = {}): Entry => ({
  createdAt: 1,
  lastAccessAt: 1,
  publicAsset: true,
  contentType: 'image/webp',
  ...extra,
});

function serviceWith(items: Record<string, Entry>) {
  const service = Object.create(MediaService.prototype) as MediaService;
  const internals = service as unknown as Record<string, unknown>;
  internals.meta = memoryIndex(items);
  internals.storage = { delete: () => Promise.resolve() };
  internals.logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  return { service, items };
}

describe('MediaService.ownedPublicBy', () => {
  it('accepts only the public images the member uploaded', async () => {
    const { service } = serviceWith({
      [MINE]: pub({ publicUploadedBy: ME }),
      [THEIRS]: pub({ publicUploadedBy: 'member-b' }),
      [NO_UPLOADER]: pub(),
      [PRIVATE]: { createdAt: 1, lastAccessAt: 1, retentionClass: 'ephemeral', ownerId: ME },
      [GONE]: pub({ publicUploadedBy: ME, purgedAt: 5 }),
    });
    const out = await service.ownedPublicBy(
      [MINE, THEIRS, NO_UPLOADER, PRIVATE, GONE, 'constructor'],
      ME
    );
    expect(out.owned).toEqual([MINE]);
    expect(out.refused).toEqual([THEIRS, NO_UPLOADER, PRIVATE, GONE, 'constructor']);
  });

  it('the account erasure removes the uploader mark and keeps the image, with no owner id', async () => {
    const { service, items } = serviceWith({ [MINE]: pub({ publicUploadedBy: ME }) });
    await service.removeAllOwnedBy(ME);
    expect(items[MINE].publicUploadedBy).toBeUndefined();
    expect(items[MINE].ownerId).toBeUndefined();
    expect(items[MINE].publicAsset).toBe(true);
    expect(items[MINE].purgedAt).toBeUndefined();
  });
});
