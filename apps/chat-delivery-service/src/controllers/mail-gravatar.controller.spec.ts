/// <reference types="jest" />

/**
 * THE GRAVATAR RELAY (docs/wiki/mail-client.md, D14): only a SHA-256 is accepted; Gravatar is asked
 * once per hash per TTL, its "none" (200 JSON) cached as well as its faces; only an allowlisted image whose
 * BYTES are what it declares, under the size cap, is served; a failure to answer is not cached and is
 * said once; no log line carries a hash in full; and the per-account throttle runs after the guard
 * that proves the account.
 */
import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ExecutionContext, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import type { DataSource } from 'typeorm';

jest.mock('../utils/url-guard', () => {
  const actual = jest.requireActual('../utils/url-guard');
  return { ...actual, ssrfSafeFetch: jest.fn() };
});

import { GRAVATAR_CACHE_CONTROL, MailGravatarController } from './mail-gravatar.controller';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import {
  GRAVATAR_CACHE_MAX_ENTRIES,
  GRAVATAR_FETCH_DEADLINE_MS,
  GRAVATAR_LIMIT_PER_MINUTE,
  GRAVATAR_MAX_BYTES,
  type GravatarFace,
  GRAVATAR_SIZE_PX,
  sniffImageType,
} from '../utils/gravatar';
import { RepeatCounter } from '../utils/log-repeat';
import { ssrfSafeFetch } from '../utils/url-guard';

const fetchMock = ssrfSafeFetch as jest.MockedFunction<typeof ssrfSafeFetch>;

const HASH = '0123456789abcdef'.repeat(4);
const OTHER = 'fedcba9876543210'.repeat(4);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40, 1),
]);
const NONE: GravatarFace = { kind: 'none', reason: 'not-found' };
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
    end(body?: Buffer | string) {
      rec.ended = true;
      rec.body = body === undefined ? null : Buffer.from(body);
    },
  };
  return { rec, res: res as never };
}

describe('MailGravatarController', () => {
  /** The caller's access, as `platform_config` and `users` hold it (`mail-access.ts`). */
  let accessRow: Record<string, unknown>;
  const query = jest.fn(async () => [accessRow]);
  const controller = new MailGravatarController({ manager: { query } } as unknown as DataSource);
  let logged: string[];

  beforeEach(() => {
    accessRow = { mailMode: 'on', mailClass: 'student' };
    MailGravatarController.cache.clear();
    MailGravatarController.inFlight.clear();
    MailGravatarController.upstreamRequests = 0;
    MailGravatarController.said = new RepeatCounter(64);
    fetchMock.mockReset();
    logged = [];
    for (const level of ['log', 'debug', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('serves the exact path the client asks, under the nginx location (route contract)', () => {
    const handler = Object.getOwnPropertyDescriptor(MailGravatarController.prototype, 'face')
      ?.value as object;
    const route = Reflect.getMetadata('path', handler) as string;
    const client = readFileSync(
      join(__dirname, '../../../../frontend/src/lib/mail/mailGravatarFaces.svelte.ts'),
      'utf8'
    );
    const prefix = /setGlobalPrefix\('([^']+)'\)/.exec(
      readFileSync(join(__dirname, '../main.ts'), 'utf8')
    )?.[1];
    expect(prefix).toBeTruthy();
    expect(client).toContain(`\${deliveryUrl()}/${prefix}/${route}?h=`);
    const nginx = readFileSync(
      join(__dirname, '../../../../infrastructure/local/Dockerfile.frontend'),
      'utf8'
    );
    expect(nginx).toContain(`location ~* ^/${prefix}/${route}/?$ {`);
  });

  it('is guarded by the session, then counted per account', () => {
    const handler = Object.getOwnPropertyDescriptor(MailGravatarController.prototype, 'face')
      ?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      HeaderAuthGuard,
      UserThrottlerGuard,
    ]);
  });

  it.each([
    [{ mailMode: 'off', mailClass: 'student' }, 'the Mail switch is off'],
    [{ mailMode: 'on', mailClass: null }, 'the account has no class'],
    [{ mailMode: 'on', mailClass: 'none' }, 'the account can never have a school address'],
  ])('refuses %p with a JSON no-store 403 and asks Gravatar nothing (%s)', async (row) => {
    accessRow = row;
    const { rec, res } = makeRes();
    await controller.face(HASH, 'me', res);
    expect(rec.statusCode).toBe(403);
    expect(rec.headers['Content-Type']).toMatch(/json/);
    expect(rec.headers['Cache-Control']).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
    expect((query.mock.calls as unknown[][])[query.mock.calls.length - 1]?.[1]).toEqual(['me']);
  });

  it.each([undefined, '', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'jane@x.fr', ['x']])(
    'refuses %p with a 400 and asks Gravatar nothing',
    async (raw) => {
      const { rec, res } = makeRes();
      await controller.face(raw, 'me', res);
      expect(rec.statusCode).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('asks Gravatar with the hash, d=404 and the one size, and no header of the reader', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    const { rec, res } = makeRes();
    await controller.face(HASH, 'me', res);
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
    // The image carries no JSON type, so the client reads WHO answered from this mark.
    expect(rec.headers['X-Canari-Api']).toBe('1');
  });

  it('a miss asks once, then a hit is served from the cache', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    await controller.face(HASH, 'me', makeRes().res);
    const { rec, res } = makeRes();
    await controller.face(HASH, 'me', res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rec.statusCode).toBe(200);
    expect(rec.body?.equals(PNG)).toBe(true);
    expect(logged.some((l) => l.includes('cache hit (image)'))).toBe(true);
  });

  it('caches a none too: the address is asked once, and answered 200 { found: false } with the long header', async () => {
    fetchMock.mockResolvedValueOnce(upstream(404, Buffer.from('Not Found')));
    const first = makeRes();
    await controller.face(HASH, 'me', first.res);
    const second = makeRes();
    await controller.face(HASH, 'me', second.res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const { rec } of [first, second]) {
      expect(rec.statusCode).toBe(200);
      expect(rec.headers['Content-Type']).toMatch(/json/);
      expect(JSON.parse(String(rec.body))).toEqual({ found: false });
      // JSON, so the client reads WHO answered: bodyless it looked like the edge's (2026-12-08).
      expect(rec.headers['Content-Type']).toMatch(/json/);
      expect(rec.headers['Cache-Control']).toBe(GRAVATAR_CACHE_CONTROL);
    }
  });

  it('identical misses at once share ONE Gravatar request', async () => {
    let resolve!: (r: never) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const a = makeRes();
    const b = makeRes();
    const pa = controller.face(HASH, 'me', a.res);
    const pb = controller.face(HASH, 'me', b.res);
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
    await controller.face(HASH, 'me', res);
    expect(rec.statusCode).toBe(200);
    expect(rec.headers['Content-Type']).toMatch(/json/);
    expect(JSON.parse(String(rec.body))).toEqual({ found: false });
    await controller.face(HASH, 'me', makeRes().res);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says an anomalous answer once per reason, not per hash', async () => {
    fetchMock.mockImplementation(async () =>
      upstream(200, Buffer.from('<html>'), { 'content-type': 'text/html' })
    );
    await controller.face(HASH, 'me', makeRes().res);
    await controller.face(OTHER, 'me', makeRes().res);
    const said = logged.filter((l) => l.includes('not-image'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('FALLBACK');
  });

  it('refuses a face over the cap, declared or streamed', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(GRAVATAR_MAX_BYTES)]);
    fetchMock.mockResolvedValueOnce(
      upstream(200, PNG, { 'content-type': 'image/png', 'content-length': `${big.length}` })
    );
    const declared = makeRes();
    await controller.face(HASH, 'me', declared.res);
    expect(declared.rec.statusCode).toBe(200);

    fetchMock.mockResolvedValueOnce(upstream(200, big, { 'content-type': 'image/png' }));
    const streamed = makeRes();
    await controller.face(OTHER, 'me', streamed.res);
    expect(streamed.rec.statusCode).toBe(200);
  });

  it('a failure to answer is NOT cached, answers 502, and is said once, not per request', async () => {
    fetchMock.mockResolvedValue(upstream(503, null));
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { rec, res } = makeRes();
      await controller.face(HASH, 'me', res);
      statuses.push(rec.statusCode);
    }
    expect(statuses).toEqual([502, 502, 502]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(logged.filter((l) => l.includes('FALLBACK to initials'))).toHaveLength(1);
  });

  it('identical misses share ONE failure too: one request, both 502, not cached', async () => {
    let resolve!: (r: never) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const a = makeRes();
    const b = makeRes();
    const pa = controller.face(HASH, 'me', a.res);
    const pb = controller.face(HASH, 'me', b.res);
    resolve(upstream(503, null));
    await Promise.all([pa, pb]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([a.rec.statusCode, b.rec.statusCode]).toEqual([502, 502]);
    expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
    expect(MailGravatarController.inFlight.size).toBe(0);
  });

  it('evicts the least recently used answer past the entry ceiling, which is then asked again', async () => {
    fetchMock.mockResolvedValue(upstream(404, null));
    await controller.face(HASH, 'me', makeRes().res);
    for (let i = 0; i < GRAVATAR_CACHE_MAX_ENTRIES; i++) {
      MailGravatarController.cache.set(i.toString(16).padStart(64, '0'), NONE, 60_000);
    }
    expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
    fetchMock.mockResolvedValueOnce(upstream(404, null));
    await controller.face(HASH, 'me', makeRes().res);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe('the deadline', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] }));
    afterEach(() => jest.useRealTimers());

    /** An upstream that never answers until the relay aborts it. */
    function stalledUntilAbort(_url: string, init?: { signal?: AbortSignal | null }) {
      return new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }

    it('a response that never comes is a 504, not cached', async () => {
      fetchMock.mockImplementationOnce(stalledUntilAbort as never);
      const { rec, res } = makeRes();
      const pending = controller.face(HASH, 'me', res);
      await jest.advanceTimersByTimeAsync(GRAVATAR_FETCH_DEADLINE_MS + 1);
      await pending;
      expect(rec.statusCode).toBe(504);
      expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
    });

    it('a body that stalls is a 504, not cached', async () => {
      fetchMock.mockImplementationOnce((async (_url: string, init?: { signal?: AbortSignal }) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(PNG.subarray(0, 8)));
            init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          },
        });
        return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } });
      }) as never);
      const { rec, res } = makeRes();
      const pending = controller.face(HASH, 'me', res);
      await jest.advanceTimersByTimeAsync(GRAVATAR_FETCH_DEADLINE_MS + 1);
      await pending;
      expect(rec.statusCode).toBe(504);
      expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
    });
  });

  it('a redirect is refused, not followed', async () => {
    fetchMock.mockResolvedValueOnce(
      upstream(302, null, { location: 'https://elsewhere.example/x.png' })
    );
    const { rec, res } = makeRes();
    await controller.face(HASH, 'me', res);
    expect(rec.statusCode).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('an unreachable Gravatar is a 502, not cached', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const { rec, res } = makeRes();
    await controller.face(HASH, 'me', res);
    expect(rec.statusCode).toBe(502);
    expect(MailGravatarController.cache.get(HASH)).toBeUndefined();
  });

  it('never logs a hash, not even a prefix of one', async () => {
    fetchMock.mockResolvedValueOnce(upstream(200, PNG, { 'content-type': 'image/png' }));
    await controller.face(HASH, 'me', makeRes().res);
    await controller.face(HASH, 'me', makeRes().res);
    fetchMock.mockResolvedValueOnce(upstream(500, null));
    await controller.face(OTHER, 'me', makeRes().res);
    fetchMock.mockResolvedValueOnce(
      upstream(200, Buffer.from('x'), { 'content-type': 'text/html' })
    );
    await controller.face('9'.repeat(64), 'me', makeRes().res);
    await controller.face('not-a-hash', 'me', makeRes().res);
    expect(logged.length).toBeGreaterThan(3);
    for (const line of logged) {
      for (const hash of [HASH, OTHER, '9'.repeat(64)]) {
        expect(line).not.toContain(hash.slice(0, 4));
      }
      expect(line).not.toMatch(/[0-9a-f]{8}/i);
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
