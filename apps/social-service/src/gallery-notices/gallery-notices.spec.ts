import 'reflect-metadata';
import {
  BadRequestException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import { assertGalleryNoticeKey } from './gallery-notice-key';
import { GALLERY_NOTICE_MAX_RECIPIENTS, parseGalleryNoticeBody } from './gallery-notice-body';
import { GalleryNoticesController } from './gallery-notices.controller';

const KEY = '3b1c7f0e-8f3a-4c52-9d3e-5f0a6c1d2e47';
const body = (over: Record<string, unknown> = {}) => ({
  idempotencyKey: KEY,
  kind: 'gallery_new_photos',
  recipients: [
    { sub: 'sub-a', newPhotos: 3, toConfirm: 0 },
    { sub: 'sub-b', newPhotos: 1, toConfirm: 2 },
  ],
  ...over,
});

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.MIGALLERY_NOTICE_KEY;
});

describe('assertGalleryNoticeKey', () => {
  it('answers 404 when no key is configured, whatever is presented (the route is absent)', () => {
    expect(() => assertGalleryNoticeKey('anything')).toThrow(NotFoundException);
    process.env.MIGALLERY_NOTICE_KEY = '';
    expect(() => assertGalleryNoticeKey(undefined)).toThrow(NotFoundException);
  });

  it('answers 401 for a missing or wrong key once one is configured', () => {
    process.env.MIGALLERY_NOTICE_KEY = 'secret-key';
    expect(() => assertGalleryNoticeKey(undefined)).toThrow(UnauthorizedException);
    expect(() => assertGalleryNoticeKey('')).toThrow(UnauthorizedException);
    expect(() => assertGalleryNoticeKey('secret-kez')).toThrow(UnauthorizedException);
    expect(() => assertGalleryNoticeKey('secret-key-longer')).toThrow(UnauthorizedException);
    expect(() => assertGalleryNoticeKey(['secret-key'])).toThrow(UnauthorizedException);
  });

  it('accepts the configured key', () => {
    process.env.MIGALLERY_NOTICE_KEY = 'secret-key';
    expect(() => assertGalleryNoticeKey('secret-key')).not.toThrow();
  });
});

describe('parseGalleryNoticeBody', () => {
  it('accepts the contract body, lower-casing the key', () => {
    const parsed = parseGalleryNoticeBody(body({ idempotencyKey: KEY.toUpperCase() }));
    expect(parsed.idempotencyKey).toBe(KEY);
    expect(parsed.recipients).toHaveLength(2);
  });

  it('accepts 200 recipients, the contract size', () => {
    const recipients = Array.from({ length: 200 }, (_, i) => ({
      sub: `s${String(i).padStart(3, '0')}`,
      newPhotos: 1,
      toConfirm: 0,
    }));
    expect(parseGalleryNoticeBody(body({ recipients })).recipients).toHaveLength(200);
  });

  it('does not require the list to be sorted', () => {
    const recipients = [
      { sub: 'b', newPhotos: 1, toConfirm: 0 },
      { sub: 'a', newPhotos: 1, toConfirm: 0 },
    ];
    expect(() => parseGalleryNoticeBody(body({ recipients }))).not.toThrow();
  });

  it('answers 413 above the ceiling', () => {
    const recipients = Array.from({ length: GALLERY_NOTICE_MAX_RECIPIENTS + 1 }, (_, i) => ({
      sub: `s${i}`,
      newPhotos: 1,
      toConfirm: 0,
    }));
    expect(() => parseGalleryNoticeBody(body({ recipients }))).toThrow(PayloadTooLargeException);
  });

  const invalid: [string, unknown][] = [
    ['not an object', 'text'],
    ['an array', []],
    ['an extra field', body({ photoId: 'x' })],
    ['a missing field', { idempotencyKey: KEY, kind: 'gallery_new_photos' }],
    ['a key that is not a uuid', body({ idempotencyKey: 'not-a-uuid' })],
    ['a uuid v1', body({ idempotencyKey: '3b1c7f0e-8f3a-1c52-9d3e-5f0a6c1d2e47' })],
    ['an unknown kind', body({ kind: 'album_shared' })],
    ['recipients not an array', body({ recipients: {} })],
    ['no recipient', body({ recipients: [] })],
    [
      'an extra recipient field',
      body({ recipients: [{ sub: 'a', newPhotos: 1, toConfirm: 0, albumId: 'z' }] }),
    ],
    ['a missing recipient field', body({ recipients: [{ sub: 'a', newPhotos: 1 }] })],
    ['an empty sub', body({ recipients: [{ sub: '', newPhotos: 1, toConfirm: 0 }] })],
    ['a non-string sub', body({ recipients: [{ sub: 4, newPhotos: 1, toConfirm: 0 }] })],
    ['newPhotos 0', body({ recipients: [{ sub: 'a', newPhotos: 0, toConfirm: 0 }] })],
    ['a fractional newPhotos', body({ recipients: [{ sub: 'a', newPhotos: 1.5, toConfirm: 0 }] })],
    ['a string newPhotos', body({ recipients: [{ sub: 'a', newPhotos: '2', toConfirm: 0 }] })],
    ['a negative toConfirm', body({ recipients: [{ sub: 'a', newPhotos: 1, toConfirm: -1 }] })],
    ['a fractional toConfirm', body({ recipients: [{ sub: 'a', newPhotos: 1, toConfirm: 0.5 }] })],
    [
      'a duplicate sub',
      body({
        recipients: [
          { sub: 'a', newPhotos: 1, toConfirm: 0 },
          { sub: 'a', newPhotos: 2, toConfirm: 0 },
        ],
      }),
    ],
  ];
  it.each(invalid)('answers 400 for %s', (_name, value) => {
    expect(() => parseGalleryNoticeBody(value)).toThrow(BadRequestException);
  });

  it('never puts a sub in a log line', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    expect(() =>
      parseGalleryNoticeBody(
        body({ recipients: [{ sub: 'person-42', newPhotos: 0, toConfirm: 0 }] })
      )
    ).toThrow();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('person-42');
  });
});

describe('GalleryNoticesController', () => {
  const accept = jest.fn();
  const controller = new GalleryNoticesController({ accept } as never);

  it('checks the key BEFORE reading the body (a wrong key with a bad body is 401, not 400)', async () => {
    process.env.MIGALLERY_NOTICE_KEY = 'k';
    await expect(controller.receive('bad', { nonsense: true } as never)).rejects.toThrow(
      UnauthorizedException
    );
    expect(accept).not.toHaveBeenCalled();
  });

  it('answers 404 before anything else when no key is configured', async () => {
    await expect(controller.receive('k', body())).rejects.toThrow(NotFoundException);
  });

  it('hands a valid batch to the service and returns its counts', async () => {
    process.env.MIGALLERY_NOTICE_KEY = 'k';
    accept.mockResolvedValueOnce({ status: 'accepted', recipients: 2 });
    await expect(controller.receive('k', body())).resolves.toEqual({
      status: 'accepted',
      recipients: 2,
    });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: KEY }));
  });

  it('rejects an invalid body with the key right', async () => {
    process.env.MIGALLERY_NOTICE_KEY = 'k';
    await expect(controller.receive('k', body({ kind: 'x' }))).rejects.toThrow(BadRequestException);
  });
});
