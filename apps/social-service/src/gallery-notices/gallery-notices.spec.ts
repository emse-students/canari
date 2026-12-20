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
import { GALLERY_PUSH_MAX_ATTEMPTS, GalleryNoticesService } from './gallery-notices.service';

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

/** A faithful in-memory stand-in for the three tables, with a transaction that really rolls back. */
function fakeDb() {
  const state = {
    receipts: new Set<string>(),
    outbox: [] as { key: string; userId: string; attempts: number; exhausted: boolean }[],
    users: new Set<string>(),
    optedIn: new Set<string>(),
    failOn: null as null | string,
  };
  const query = jest.fn(async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
    if (state.failOn && sql.includes(state.failOn)) throw new Error(`${state.failOn} failed`);
    if (sql.includes('INSERT INTO external_notice_receipts')) {
      const key = params[1] as string;
      if (state.receipts.has(key)) return [];
      state.receipts.add(key);
      return [{ '?column?': 1 }];
    }
    if (sql.includes('FROM users')) {
      return (params[0] as string[]).filter((u) => state.users.has(u)).map((id) => ({ id }));
    }
    if (sql.includes('notification_preference')) {
      return (params[0] as string[])
        .filter((u) => state.optedIn.has(u))
        .map((userId) => ({ userId }));
    }
    if (sql.includes('INSERT INTO external_notice_outbox')) {
      for (const userId of params[2] as string[]) {
        state.outbox.push({ key: params[1] as string, userId, attempts: 0, exhausted: false });
      }
      return [];
    }
    if (sql.includes('FROM external_notice_outbox') && sql.includes('FOR UPDATE SKIP LOCKED')) {
      const tried = params[2] as string[];
      return state.outbox
        .filter((r) => !r.exhausted && !tried.includes(`${r.key}|${r.userId}`))
        .slice(0, params[1] as number)
        .map((r) => ({ idempotencyKey: r.key, userId: r.userId, attempts: r.attempts }));
    }
    if (sql.includes('DELETE FROM external_notice_outbox WHERE source')) {
      state.outbox = state.outbox.filter((r) => !(r.key === params[1] && r.userId === params[2]));
      return [];
    }
    if (sql.includes('UPDATE external_notice_outbox')) {
      const row = state.outbox.find((r) => r.key === params[1] && r.userId === params[2])!;
      row.attempts = params[3] as number;
      row.exhausted = params[4] as boolean;
      return [];
    }
    if (sql.includes('DELETE FROM external_notice_receipts')) return [{}, {}];
    if (sql.includes('DELETE FROM external_notice_outbox')) return [];
    throw new Error(`unexpected query: ${sql}`);
  });
  const transaction = async <T>(work: (em: { query: typeof query }) => Promise<T>): Promise<T> => {
    const snapshot = {
      receipts: new Set(state.receipts),
      outbox: state.outbox.map((r) => ({ ...r })),
    };
    try {
      return await work({ query });
    } catch (e) {
      state.receipts = snapshot.receipts;
      state.outbox = snapshot.outbox;
      throw e;
    }
  };
  return { state, query, transaction, manager: { query } };
}

describe('GalleryNoticesService', () => {
  let db: ReturnType<typeof fakeDb>;
  let notifyContentOutcome: jest.Mock;
  let service: GalleryNoticesService;
  const batch = parseGalleryNoticeBody(body());
  const pushed = { sent: 1, failed: 0 };

  beforeEach(() => {
    db = fakeDb();
    db.state.users = new Set(['sub-a', 'sub-b']);
    db.state.optedIn = new Set(['sub-a']);
    notifyContentOutcome = jest.fn().mockResolvedValue(pushed);
    service = new GalleryNoticesService(db as never, { notifyContentOutcome } as never);
  });

  it('records receipt and outbox together, then sends one wake-only push per opted-in person', async () => {
    const out = await service.accept(batch);
    await service.settle();
    expect(out).toEqual({ status: 'accepted', recipients: 2, unknown: 0, optedOut: 1, queued: 1 });
    expect(notifyContentOutcome).toHaveBeenCalledTimes(1);
    const [user, content, data] = notifyContentOutcome.mock.calls[0];
    expect(user).toBe('sub-a');
    expect(content.key).toBe('social_gallery_new_photos');
    expect(data).toEqual({ target: 'notifications', wakeOnly: 'true' });
    expect(JSON.stringify([content, data])).not.toMatch(/\b3\b|toConfirm|photo[A-Z]/);
    expect(db.state.outbox).toEqual([]);
    expect(db.state.receipts.size).toBe(1);
  });

  it('answers a seen key as a duplicate and queues nothing', async () => {
    await service.accept(batch);
    await service.settle();
    notifyContentOutcome.mockClear();
    const out = await service.accept(batch);
    await service.settle();
    expect(out.status).toBe('duplicate');
    expect(notifyContentOutcome).not.toHaveBeenCalled();
  });

  it('counts an unknown sub, and queues nobody for it', async () => {
    db.state.users = new Set(['sub-a']);
    const out = await service.accept(batch);
    await service.settle();
    expect(out).toMatchObject({ unknown: 1, queued: 1 });
    expect(notifyContentOutcome.mock.calls.map((c) => c[0])).toEqual(['sub-a']);
  });

  it('queues nobody who did not opt in', async () => {
    db.state.optedIn = new Set();
    const out = await service.accept(batch);
    await service.settle();
    expect(out).toMatchObject({ optedOut: 2, queued: 0 });
    expect(notifyContentOutcome).not.toHaveBeenCalled();
  });

  it.each(['FROM users', 'notification_preference', 'INSERT INTO external_notice_outbox'])(
    'a failing "%s" step throws (5xx) and leaves NO receipt, so the retry starts clean',
    async (step) => {
      db.state.failOn = step;
      await expect(service.accept(batch)).rejects.toThrow();
      expect(db.state.receipts.size).toBe(0);
      expect(db.state.outbox).toEqual([]);
      expect(notifyContentOutcome).not.toHaveBeenCalled();
      // The retry with the same key, once the fault is gone, is accepted, not "duplicate".
      db.state.failOn = null;
      await expect(service.accept(batch)).resolves.toMatchObject({ status: 'accepted', queued: 1 });
      await service.settle();
      expect(notifyContentOutcome).toHaveBeenCalledTimes(1);
    }
  );

  it('a crash after the commit loses nothing: the next boot drains the rows', async () => {
    // The process dies before any push: no drain ran, the rows are committed.
    notifyContentOutcome.mockImplementation(() => new Promise(() => undefined));
    void service.accept(batch);
    await new Promise((r) => setImmediate(r));
    expect(db.state.outbox).toHaveLength(1);
    const rebooted = new GalleryNoticesService(
      db as never,
      {
        notifyContentOutcome: jest.fn().mockResolvedValue(pushed),
      } as never
    );
    rebooted.onApplicationBootstrap();
    await rebooted.settle();
    expect(db.state.outbox).toEqual([]);
  });

  it('keeps a row whose push fails, counts the attempt, and retries it at the next drain', async () => {
    notifyContentOutcome.mockResolvedValueOnce(null);
    await service.accept(batch);
    await service.settle();
    expect(db.state.outbox).toEqual([expect.objectContaining({ userId: 'sub-a', attempts: 1 })]);
    await service.drain();
    expect(db.state.outbox).toEqual([]);
    expect(notifyContentOutcome).toHaveBeenCalledTimes(2);
  });

  it('treats a rejected push and "every device failed" as failures to retry, never as sent', async () => {
    notifyContentOutcome.mockRejectedValueOnce(new Error('boom'));
    await service.accept(batch);
    await service.settle();
    expect(db.state.outbox[0].attempts).toBe(1);
    notifyContentOutcome.mockResolvedValueOnce({ sent: 0, failed: 2 });
    await service.drain();
    expect(db.state.outbox[0].attempts).toBe(2);
  });

  it('gives a row up after the bound, accused at error, and stops retrying it', async () => {
    const error = jest.spyOn(Logger.prototype, 'error');
    notifyContentOutcome.mockResolvedValue(null);
    await service.accept(batch);
    await service.settle();
    for (let i = 1; i < GALLERY_PUSH_MAX_ATTEMPTS; i++) await service.drain();
    expect(db.state.outbox).toEqual([
      expect.objectContaining({ attempts: GALLERY_PUSH_MAX_ATTEMPTS, exhausted: true }),
    ]);
    expect(error.mock.calls.flat().join('\n')).toContain('GIVEN UP');
    notifyContentOutcome.mockClear();
    await service.drain();
    expect(notifyContentOutcome).not.toHaveBeenCalled();
  });

  it('deletes a row chat-delivery answered for with no device (final: a retry cannot create one) and says so', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    notifyContentOutcome.mockResolvedValue({ sent: 0, failed: 0 });
    await service.accept(batch);
    await service.settle();
    expect(db.state.outbox).toEqual([]);
    expect(log.mock.calls.flat().join('\n')).toContain('1 had no device to wake');
  });

  it('purges receipts and old outbox rows, logging a failure', async () => {
    expect(await service.purgeReceipts()).toBe(2);
    db.query.mockRejectedValueOnce(new Error('x'));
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
