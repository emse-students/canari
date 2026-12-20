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
import { GalleryNoticesService } from './gallery-notices.service';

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

describe('GalleryNoticesService', () => {
  let query: jest.Mock;
  let notifyContent: jest.Mock;
  let service: GalleryNoticesService;
  const batch = parseGalleryNoticeBody(body());

  /** query() answers in the order the service asks: receipt, known users, opt-in rows. */
  const answers = (receipt: unknown[], users: unknown[], optedIn: unknown[]) => {
    query.mockImplementation((sql: string) => {
      if (sql.includes('external_notice_receipts')) return Promise.resolve(receipt);
      if (sql.includes('FROM users')) return Promise.resolve(users);
      if (sql.includes('notification_preference')) return Promise.resolve(optedIn);
      return Promise.reject(new Error(`unexpected query: ${sql}`));
    });
  };

  beforeEach(() => {
    query = jest.fn();
    notifyContent = jest.fn().mockResolvedValue(undefined);
    const db = { query, manager: { query } };
    service = new GalleryNoticesService(db as never, { notifyContent } as never);
  });

  it('writes the receipt first, then sends one wake-only push per opted-in person', async () => {
    answers([{ '?column?': 1 }], [{ id: 'sub-a' }, { id: 'sub-b' }], [{ userId: 'sub-a' }]);
    const out = await service.accept(batch);
    await service.settle();
    expect(out).toEqual({ status: 'accepted', recipients: 2, unknown: 0, optedOut: 1, queued: 1 });
    expect(query.mock.calls[0][0]).toContain('ON CONFLICT');
    expect(notifyContent).toHaveBeenCalledTimes(1);
    const [user, content, data] = notifyContent.mock.calls[0];
    expect(user).toBe('sub-a');
    expect(content.key).toBe('social_gallery_new_photos');
    expect(data).toEqual({ target: 'notifications', wakeOnly: 'true' });
    expect(JSON.stringify([content, data])).not.toMatch(/\b3\b|toConfirm|photo[A-Z]/);
  });

  it('answers a seen key as a duplicate and sends nothing, reading nobody', async () => {
    answers([], [], []);
    const out = await service.accept(batch);
    await service.settle();
    expect(out.status).toBe('duplicate');
    expect(notifyContent).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('counts an unknown sub, and notifies nobody for it', async () => {
    answers([{}], [{ id: 'sub-a' }], [{ userId: 'sub-a' }]);
    const out = await service.accept(batch);
    await service.settle();
    expect(out.unknown).toBe(1);
    expect(out.queued).toBe(1);
    expect(notifyContent.mock.calls.map((c) => c[0])).toEqual(['sub-a']);
  });

  it('sends nothing to a person who did not opt in', async () => {
    answers([{}], [{ id: 'sub-a' }, { id: 'sub-b' }], []);
    const out = await service.accept(batch);
    await service.settle();
    expect(out).toMatchObject({ optedOut: 2, queued: 0 });
    expect(notifyContent).not.toHaveBeenCalled();
  });

  it('throws when the receipt cannot be written, so the caller is answered 5xx and retries', async () => {
    query.mockRejectedValue(new Error('db down'));
    await expect(service.accept(batch)).rejects.toThrow('db down');
    expect(notifyContent).not.toHaveBeenCalled();
  });

  it('tells nobody, and says so at error, when the opt-in read fails after the receipt', async () => {
    const error = jest.spyOn(Logger.prototype, 'error');
    query.mockImplementation((sql: string) => {
      if (sql.includes('external_notice_receipts')) return Promise.resolve([{}]);
      if (sql.includes('FROM users')) return Promise.resolve([{ id: 'sub-a' }]);
      return Promise.reject(new Error('read failed'));
    });
    const out = await service.accept(batch);
    expect(out.queued).toBe(0);
    expect(error).toHaveBeenCalled();
    expect(notifyContent).not.toHaveBeenCalled();
  });

  it('isolates a failed push from the others and logs it', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    answers([{}], [{ id: 'sub-a' }, { id: 'sub-b' }], [{ userId: 'sub-a' }, { userId: 'sub-b' }]);
    notifyContent.mockRejectedValueOnce(new Error('boom'));
    await service.accept(batch);
    await service.settle();
    expect(notifyContent).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.flat().join('\n')).toContain('1 of 2 push(es) failed');
  });

  it('purges receipts older than the retention, logging a failure', async () => {
    query.mockResolvedValueOnce([{}, {}]);
    expect(await service.purgeReceipts()).toBe(2);
    expect(query.mock.calls[0][1]).toEqual([90]);
    query.mockRejectedValueOnce(new Error('x'));
    expect(await service.purgeReceipts()).toBe(0);
  });
});

describe('GalleryNoticesController', () => {
  const accept = jest.fn();
  const controller = new GalleryNoticesController({ accept } as never);

  it('checks the key BEFORE reading the body (a wrong key with a bad body is 401, not 400)', async () => {
    process.env.MIGALLERY_NOTICE_KEY = 'k';
    await expect(controller.receive('bad', { nonsense: true })).rejects.toThrow(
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
