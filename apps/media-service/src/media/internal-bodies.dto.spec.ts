import { ValidationPipe } from '@nestjs/common';
import {
  DeleteLiveSegmentsBodyDto,
  InitUploadSessionBodyDto,
  MEDIA_IDS_MAX,
  MediaIdsBodyDto,
  OwnedMediaIdsBodyDto,
  PurgeItemsBodyDto,
  PurgeReelsBodyDto,
  REEL_PURGE_ITEMS_MAX,
} from './internal-bodies.dto';
import { LIVE_TRIM_MAX_NAMES } from './live-segments.service';

const pipe = new ValidationPipe({ whitelist: true, transform: true });
const run = (metatype: new () => object, value: unknown) =>
  pipe.transform(value, { type: 'body', metatype });

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ mediaId: `m${i}`, ownerId: 'o' }));

describe('internal media bodies are bounded where the WAF counts leaves', () => {
  it('accepts a full id batch and refuses one more entry', async () => {
    await expect(run(MediaIdsBodyDto, { mediaIds: ids(MEDIA_IDS_MAX) })).resolves.toBeDefined();
    await expect(run(MediaIdsBodyDto, { mediaIds: ids(MEDIA_IDS_MAX + 1) })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('keeps the fields the controller reads and drops the ones it does not', async () => {
    const out = (await run(OwnedMediaIdsBodyDto, {
      mediaIds: ['a'],
      ownerId: 'u',
      stray: 'x',
    })) as Record<string, unknown>;
    expect(out).toMatchObject({ mediaIds: ['a'], ownerId: 'u' });
    expect(out).not.toHaveProperty('stray');
  });

  it('lets an absent field through, so the handler keeps its own typed 400', async () => {
    await expect(run(MediaIdsBodyDto, {})).resolves.toBeDefined();
  });

  it('bounds a purge at 500 entries of two leaves, and a reel purge one lower for its reason', async () => {
    await expect(run(PurgeItemsBodyDto, { items: items(500) })).resolves.toBeDefined();
    await expect(run(PurgeItemsBodyDto, { items: items(501) })).rejects.toMatchObject({
      status: 400,
    });
    expect(REEL_PURGE_ITEMS_MAX).toBe(499);
    await expect(
      run(PurgeReelsBodyDto, { items: items(REEL_PURGE_ITEMS_MAX), reason: 'author' })
    ).resolves.toBeDefined();
    await expect(
      run(PurgeReelsBodyDto, { items: items(REEL_PURGE_ITEMS_MAX + 1), reason: 'author' })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('bounds the segment names of a trim at the controller limit', async () => {
    await expect(
      run(DeleteLiveSegmentsBodyDto, { liveId: 'l', names: ids(LIVE_TRIM_MAX_NAMES) })
    ).resolves.toBeDefined();
    await expect(
      run(DeleteLiveSegmentsBodyDto, { liveId: 'l', names: ids(LIVE_TRIM_MAX_NAMES + 1) })
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('the upload session opening is a class of scalars the WAF guard can measure', () => {
  it('keeps the five fields the controller reads (the header is a hex STRING) and drops a stray one', async () => {
    const body = {
      retentionClass: 'archive',
      totalBytes: 100,
      partBytes: 50,
      header: 'ab'.repeat(20),
      encoding: 'segmented-v1',
    };
    const out = (await run(InitUploadSessionBodyDto, { ...body, stray: 'x' })) as Record<
      string,
      unknown
    >;
    expect(JSON.parse(JSON.stringify(out))).toEqual(body);
  });

  it('lets a wrong type through to the service, which answers its own typed 400', async () => {
    await expect(
      run(InitUploadSessionBodyDto, { header: ['not', 'a', 'string'], totalBytes: {} })
    ).resolves.toBeDefined();
  });
});
