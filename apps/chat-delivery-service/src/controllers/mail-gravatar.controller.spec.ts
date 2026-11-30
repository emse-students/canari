/// <reference types="jest" />

/**
 * THE GRAVATAR RELAY (docs/wiki/mail-client.md, D14): only a SHA-256 is accepted; Gravatar is asked
 * once per hash per TTL, its "none" (404) cached as well as its faces; only an allowlisted image whose
 * BYTES are what it declares, under the size cap, is served; a failure to answer is not cached and is
 * said once; no log line carries a hash in full; and the per-account throttle runs after the guard
 * that proves the account.
 */
import 'reflect-metadata';
import { ExecutionContext, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';

jest.mock('../utils/url-guard', () => {
  const actual = jest.requireActual('../utils/url-guard');
  return { ...actual, ssrfSafeFetch: jest.fn() };
});

import { GRAVATAR_CACHE_CONTROL, MailGravatarController } from './mail-gravatar.controller';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import {
  GRAVATAR_LIMIT_PER_MINUTE,
  GRAVATAR_MAX_BYTES,
  GRAVATAR_SIZE_PX,
  sniffImageType,
} from '../utils/gravatar';
import { RepeatCounter } from '../utils/log-repeat';
import { ssrfSafeFetch } from '../utils/url-guard';

const fetchMock = ssrfSafeFetch as jest.MockedFunction<typeof ssrfSafeFetch>;

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40, 1),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);

/** A Gravatar answer, as undici would hand it. */
function upstream(status: number, body: Buffer | null, headers: Record<string, string> = {}) {
  return new Response(body ? new Uint8Array(body) : null, { status, headers }) as never;
}

/** A response recorder standing in for Express's. */
function makeRes() {
  const rec = {
    statusCode: 0,
    headers: {} as Record<string, string | number>,
    body: null as Buffer | null,
    ended: false,
  };
  const res = {
    setHeader: (k: string, v: string | number) => void (rec.headers[k] = v),
    status(code: number) {
      rec.statusCode = code;
      return res;
    },
    end(body?: Buffer) {
      rec.ended = true;
      rec.body = body ?? null;
    },
  };
  return { rec, res: res as never };
}

describe('MailGravatarController', () => {
  const controller = new MailGravatarController();
  let logged: string[];

  beforeEach(() => {
    MailGravatarController.cache.clear();
    MailGravatarController.inFlight.clear();
    MailGravatarController.upstreamRequests = 0;
    MailGravatarController.failures = new RepeatCounter(16);
    fetchMock.mockReset();
    logged = [];
    for (const level of ['log', 'debug', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('is guarded by the session, then counted per account', () => {
    const handler = Object.getOwnPropertyDescriptor(MailGravatarController.prototype, 'face')
      ?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      HeaderAuthGuard,
      UserThrottlerGuard,
    ]);
  });

  it.each([undefined, '', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'jane@x.fr', ['x']])(
    'refuses %p with a 400 and asks Gravatar nothing',
    async (raw) => {
      const { rec, res } = makeRes();
      await controller.face(raw, res);
      expect(rec.statusCode).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('asks Gravatar with the hash, d=404 and the one size, and no header of the reader', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    const { rec, res } = makeRes();
    await controller.face(HASH, res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://gravatar.com/avatar/${HASH}?d=404&s=${GRAVATAR_SIZE_PX}`);
    expect(init?.redirect).toBe('manual');
    expect(Object.keys(init?.headers ?? {}).sort()).toEqual([
      'accept',
      'accept-encoding',
      'user-agent',
    ]);
    expect(rec.statusCode).toBe(200);
    expect(rec.body?.equals(PNG)).toBe(true);
    expect(rec.headers['Content-Type']).toBe('image/png');
    expect(rec.headers['Cache-Control']).toBe(GRAVATAR_CACHE_CONTROL);
    expect(rec.headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('a miss asks once, then a hit is served from the cache', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    await controller.face(HASH, makeRes().res);
    const { rec, res } = makeRes();
    await controller.face(HASH, res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rec.statusCode).toBe(200);
    expect(rec.body?.equals(PNG)).toBe(true);
    expect(logged.some((l) => l.includes('cache hit (image)'))).toBe(true);
  });

  it('caches a 404 too: the address is asked once, and answered 404 with the long header', async () => {
    fetchMock.mockResolvedValueOnce(upstream(404, Buffer.from('Not Found')));
    const first = makeRes();
    await controller.face(HASH, first.res);
    const second = makeRes();
    await controller.face(HASH, second.res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const { rec } of [first, second]) {
      expect(rec.statusCode).toBe(404);
      expect(rec.body).toBeNull();
      expect(rec.headers['Cache-Control']).toBe(GRAVATAR_CACHE_CONTROL);
    }
  });

  it('identical misses at once share ONE Gravatar request', async () => {
    let resolve!: (r: never) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const a = makeRes();
    const b = makeRes();
    const pa = controller.face(HASH, a.res);
    const pb = controller.face(HASH, b.res);
    resolve(upstream(200, JPEG, { 'content-type': 'image/jpeg' }));
    await Promise.all([pa, pb]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.rec.statusCode).toBe(200);
    expect(b.rec.statusCode).toBe(200);
    expect(b.rec.headers['Content-Type']).toBe('image/jpeg');
  });

  it.each([
    ['an SVG', upstream(200, Buffer.from('<svg/>'), { 'content-type': 'image/svg+xml' })],
    ['HTML', upstream(200, Buffer.from('<html>'), { 'content-type': 'text/html' })],
    ['a declared PNG that is not one', upstream(200, JPEG, { 'content-type': 'image/png' })],
    ['bytes of no image', upstream(200, Buffer.alloc(40), { 'content-type': 'image/png' })],
  ])('serves no face for %s, and caches that answer', async (_what, answer) => {
    fetchMock.mockResolvedValueOnce(answer);
    const { rec, res } = makeRes();
    await controller.face(HASH, res);
    expect(rec.statusCode).toBe(404);
    await controller.face(HASH, makeRes().res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a face over the cap, declared or streamed', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(GRAVATAR_MAX_BYTES)]);
    fetchMock.mockResolvedValueOnce(
      upstream(200, PNG, { 'content-type': 'image/png', 'content-length': `${big.length}` })
    );
    const declared = makeRes();
    await controller.face(HASH, declared.res);
    expect(declared.rec.statusCode).toBe(404);

    fetchMock.mockResolvedValueOnce(upstream(200, big, { 'content-type': 'image/png' }));
    const streamed = makeRes();
    await controller.face(OTHER, streamed.res);
    expect(streamed.rec.statusCode).toBe(404);
  });

  it('a failure to answer is NOT cached, answers 502, and is said once, not per request', async () => {
    fetchMock.mockResolvedValue(upstream(503, null));
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { rec, res } = makeRes();
      await controller.face(HASH, res);
      statuses.push(rec.statusCode);
    }
    expect(statuses).toEqual([502, 502, 502]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(logged.filter((l) => l.includes('FALLBACK to initials'))).toHaveLength(1);
  });

  it('a redirect is refused, not followed', async () => {
    fetchMock.mockResolvedValueOnce(
      upstream(302, null, { location: 'https://elsewhere.example/x.png' })
    );
    const { rec, res } = makeRes();
    await controller.face(HASH, res);
    expect(rec.statusCode).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('an unreachable Gravatar is a 502, not cached', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const { rec, res } = makeRes();
    await controller.face(HASH, res);
    expect(rec.statusCode).toBe(502);
    expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
  });

  it('never logs a hash in full', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    await controller.face(HASH, makeRes().res);
    await controller.face(HASH, makeRes().res);
    fetchMock.mockResolvedValueOnce(upstream(500, null));
    await controller.face(OTHER, makeRes().res);
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain(HASH);
      expect(line).not.toContain(OTHER);
    }
  });
});

describe('sniffImageType', () => {
  it.each([
    [PNG, 'image/png'],
    [JPEG, 'image/jpeg'],
    [Buffer.from('GIF89a......'), 'image/gif'],
    [Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), null],
    [Buffer.alloc(0), null],
  ])('reads the bytes, not the header (%#)', (bytes, type) => {
    expect(sniffImageType(bytes)).toBe(type);
  });
});

describe('the per-account rate limit', () => {
  const handler = Object.getOwnPropertyDescriptor(MailGravatarController.prototype, 'face')
    ?.value as () => unknown;

  function context(userId: string): ExecutionContext {
    const req = { ip: '172.18.0.2', headers: { 'x-user-id': userId } };
    const res = { header: jest.fn(), setHeader: jest.fn() };
    return {
      getType: () => 'http',
      getHandler: () => handler,
      getClass: () => MailGravatarController,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res, getNext: () => null }),
    } as unknown as ExecutionContext;
  }

  afterEach(() => jest.restoreAllMocks());

  it(`lets one account make ${GRAVATAR_LIMIT_PER_MINUTE} lookups a minute, refuses the next, and counts another account apart`, async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }])],
      providers: [UserThrottlerGuard],
    }).compile();
    const guard = module.get(UserThrottlerGuard);
    await guard.onModuleInit();
    for (let i = 0; i < GRAVATAR_LIMIT_PER_MINUTE; i++) {
      await expect(guard.canActivate(context('user-a'))).resolves.toBe(true);
    }
    const refused = await guard.canActivate(context('user-a')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    await expect(guard.canActivate(context('user-b'))).resolves.toBe(true);
  });
});
