import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { createHmac } from 'crypto';
import { request } from 'http';
import type { AddressInfo } from 'net';
import { ROUTE_PARAMS_GUARD } from '../common/route-params';
import { REVALIDATE_CACHE_CONTROL } from '../common/revalidate';
import { ChannelService } from './channel.service';
import { SealedStateService } from './sealed-state.service';
import { SealedStateWriterService } from './sealed-state-writer.service';
import { ChannelsController } from './channels.controller';

/**
 * A web tab's boot reads each community's key-group reference and roster. Those two answers
 * revalidate: `private, no-cache` with the body's own ETag, so an unchanged answer is a 304 with no
 * body and a CHANGED roster is a 200 with the new one (revalidation, never a clock). Over HTTP, on
 * the real controller.
 */

const SECRET = 'channels-revalidate-spec-secret';
const USER = 'caller-user';
const ID = '5b1f0c2e-9a7d-4e36-8c41-2d7f6a9b0c13';

/** The per-minute token nginx mints, computed the way `verifyInternalToken` checks it. */
function internalToken(userId: string): string {
  const minute = Math.floor(Date.now() / 60000);
  return createHmac('sha256', SECRET).update(`${userId}:${minute}`).digest('hex');
}

describe('key-group reads revalidate', () => {
  let app: INestApplication;
  let base: string;
  const previousSecret = process.env.INTERNAL_SHARED_SECRET;
  let roster: { userId: string }[] = [];
  const service = {
    getDistributionGroupForMember: () =>
      Promise.resolve({ groupId: 'g1', baseEpoch: 3, groupInfo: 'AAAA' }),
    getChannelDistributionGroupForMember: () =>
      Promise.resolve({ groupId: 'g2', baseEpoch: 1, groupInfo: 'BBBB' }),
    listWorkspaceMembers: () => Promise.resolve(roster),
    listChannelMembers: () => Promise.resolve(roster),
  };

  beforeAll(async () => {
    process.env.INTERNAL_SHARED_SECRET = SECRET;

    @Module({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
      controllers: [ChannelsController],
      providers: [
        ROUTE_PARAMS_GUARD,
        { provide: ChannelService, useValue: service },
        { provide: SealedStateService, useValue: {} },
        { provide: SealedStateWriterService, useValue: {} },
      ],
    })
    class RouteOnlyModule {}

    app = await NestFactory.create(RouteOnlyModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    app?.getHttpServer().closeAllConnections();
    await app?.close();
    if (previousSecret === undefined) delete process.env.INTERNAL_SHARED_SECRET;
    else process.env.INTERNAL_SHARED_SECRET = previousSecret;
  });

  /**
   * A GET as a browser revalidates: `node:http`, because the fetch spec adds `Cache-Control: no-cache`
   * to any request carrying `If-None-Match`, and Express then never answers it 304.
   */
  const get = (path: string, etag?: string) =>
    new Promise<{ status: number; headers: Record<string, unknown>; text: string }>(
      (resolve, reject) => {
        const req = request(
          `${base}${path}`,
          {
            headers: {
              'x-user-id': USER,
              'x-internal-token': internalToken(USER),
              ...(etag ? { 'if-none-match': etag } : {}),
            },
          },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => (text += chunk));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, headers: res.headers, text })
            );
          }
        );
        req.on('error', reject);
        req.end();
      }
    );

  const paths = [
    `/api/channels/workspaces/${ID}/distribution-group`,
    `/api/channels/${ID}/distribution-group`,
    `/api/channels/workspaces/${ID}/members`,
    `/api/channels/${ID}/members`,
  ];

  it.each(paths)('%s answers private, no-cache and 304s an unchanged body', async (path) => {
    roster = [{ userId: 'a' }, { userId: 'b' }];
    const first = await get(path);
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe(REVALIDATE_CACHE_CONTROL);
    const etag = first.headers['etag'] as string | undefined;
    expect(etag).toBeTruthy();

    const again = await get(path, etag!);
    expect(again.status).toBe(304);
    expect(again.text).toBe('');
  });

  it('a changed roster is a 200 with the new body, never a 304', async () => {
    roster = [{ userId: 'a' }];
    const path = `/api/channels/workspaces/${ID}/members`;
    const first = await get(path);
    const etag = first.headers['etag'] as string;

    roster = [{ userId: 'a' }, { userId: 'c' }];
    const changed = await get(path, etag);
    expect(changed.status).toBe(200);
    expect(JSON.parse(changed.text)).toEqual(roster);
  });
});
