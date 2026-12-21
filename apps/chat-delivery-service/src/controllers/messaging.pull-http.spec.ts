/// <reference types="jest" />
/**
 * THE PULL'S PAGING ANSWER OVER REAL HTTP, through Express with its default ETag.
 *
 * The answer lives in HEADERS (`X-Pull-Cursor`, `X-Pull-End`), outside the body Express derives its
 * ETag from, and the first URL of every pull is the same. Two pulls whose first page holds the same
 * rows therefore had the same ETag: the second, a conditional request, was answered 304, and a
 * browser merges a 304's headers into the entry it stored - so an `X-Pull-End: 0` read as the
 * previous `1`, the pull stopped early and everything behind a large row stayed stranded (reproduced
 * in Chrome by the review of #4998). This binds a real socket and asks the way a browser does.
 */
import * as http from 'node:http';
import { BadRequestException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MessagingController } from './messaging.controller';
import { MessagingService, type PullPage } from '../services/messaging.service';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { QueuedMessage } from '../entities/queued-message.entity';

describe('GET /mls/messages - the paging answer over real HTTP', () => {
  let app: INestApplication;
  let base: string;
  const answer: { page: PullPage } = { page: { rows: [], next: null, end: true } };
  /** What the controller handed the service on the last pull: the cursor, and that no `after` travels. */
  const seen: { args: unknown[] } = { args: [] };

  const rows = [
    { id: 'a', proto: 'x', createdAt: '2026-01-01T00:00:00.000Z' },
  ] as unknown as QueuedMessage[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MessagingController],
      providers: [
        {
          provide: MessagingService,
          useValue: {
            // The service's own rule, as the real one throws it: no cursor is a typed 400.
            pullMessages: async (...args: unknown[]) => {
              seen.args = args;
              if (!args[5]) {
                throw new BadRequestException({
                  error: 'pull_cursor_required',
                  message: 'the pending pull takes a keyset cursor (start for the first page)',
                });
              }
              return answer.page;
            },
          },
        },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(async () => {
    await app?.close();
  });

  /**
   * One GET over a real socket with exactly the headers given (node:http: `fetch` rewrites the
   * cache headers of a conditional request, and what is asked here is what a browser's revalidation
   * sends).
   */
  const get = (headers: Record<string, string> = {}, query = 'cursor=start') =>
    new Promise<{
      status: number;
      body: string;
      headers: { get: (n: string) => string | null };
    }>((resolve, reject) => {
      const req = http.get(`${base}/mls/messages/u1/d1?${query}`, { headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body,
            headers: { get: (n) => (res.headers[n.toLowerCase()] as string | undefined) ?? null },
          })
        );
      });
      req.on('error', reject);
    });

  it('never lets a stored answer stand in for a page: no-store, and an end marker that is always 0 or 1', async () => {
    answer.page = { rows, next: 'k1.one', end: false };
    const first = await get();
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.headers.get('x-pull-end')).toBe('0');

    answer.page = { rows: [], next: null, end: true };
    expect((await get()).headers.get('x-pull-end')).toBe('1');
  });

  it('answers a conditional request 200, not 304, when only the end marker changed (same body)', async () => {
    // Page 1 of a pull whose queue ENDED right after it...
    answer.page = { rows, next: 'k1.one', end: true };
    const first = await get();
    const etag = first.headers.get('etag');
    expect(first.headers.get('x-pull-end')).toBe('1');
    expect(etag).toBeTruthy();

    // ...and of a later pull whose queue went on: the SAME body, the other marker. A browser
    // revalidating with the stored validator must be handed the new headers, not told "unchanged".
    answer.page = { rows, next: 'k1.one', end: false };
    const second = await get({ 'If-None-Match': etag as string });

    expect(second.status).toBe(200);
    expect(second.headers.get('x-pull-end')).toBe('0');
    expect(second.headers.get('etag')).not.toBe(etag);
  });

  it('answers 304 only for an answer identical in body, cursor AND end marker', async () => {
    answer.page = { rows, next: 'k1.one', end: false };
    const etag = (await get()).headers.get('etag') as string;

    expect((await get({ 'If-None-Match': etag })).status).toBe(304);
  });

  it('answers a pull with no cursor 400 with the typed code, and never hands an `after` on', async () => {
    const refused = await get({}, 'limit=10&after=2026-01-01T00:00:00.000Z');

    expect(refused.status).toBe(400);
    expect(JSON.parse(refused.body)).toMatchObject({ error: 'pull_cursor_required' });
    // (userId, deviceId, headerUserId, limit, caps, cursor): six arguments, no date among them.
    expect(seen.args).toHaveLength(6);
    expect(seen.args[5]).toBeUndefined();
    expect(seen.args).not.toContain('2026-01-01T00:00:00.000Z');
  });
});
