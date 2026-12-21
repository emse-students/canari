/// <reference types="jest" />
/**
 * `GET /api/version` OVER REAL HTTP: an unchanged answer is a 304, a changed one a full 200.
 *
 * The client asks on every return to the app and on boot (~6 reads per client per day), and almost
 * every answer is the one it already holds. Express derives a weak ETag from the body; the
 * controller marks the answer `no-cache` so a browser revalidates with it instead of never
 * storing (`no-store`). This binds a real socket and asks the way a browser's revalidation does.
 */
import * as http from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { VersionController } from './version.controller';
import { VersionService } from './version.service';

describe('GET /version - revalidation over real HTTP', () => {
  let app: INestApplication;
  let base: string;
  const state = { maintenanceEnabled: false };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [VersionController],
      providers: [
        {
          provide: VersionService,
          // The real service builds the body from platform config; only that config is faked, so
          // the body this test hashes is the one production sends.
          useFactory: () =>
            new VersionService({
              getConfig: async () => ({
                minClientVersion: '0.14.0',
                maintenanceEnabled: state.maintenanceEnabled,
                maintenanceMessage: null,
                callsMode: 'off',
                groupCallsMode: 'none',
                callRelay: 'none',
                livesMode: 'off',
                checkpointSkipMode: 'off',
                callAnswerUnlockMode: 'off',
                liveReplaysMode: 'off',
                mailMode: 'off',
                pushMode: 'full',
              }),
            } as never),
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', 'localhost');
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        http
          .get(`${base}/version`, { headers }, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
            );
          })
          .on('error', reject);
      }
    );

  it('answers 304 to the ETag it gave, and no-cache so a client keeps the body but asks', async () => {
    const first = await get();
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-cache');
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    const again = await get({ 'If-None-Match': etag });

    expect(again.status).toBe(304);
    expect(again.body).toBe('');
  });

  it('carries no clock field: two reads are the same bytes', async () => {
    const a = await get();
    const b = await get();
    expect(b.body).toBe(a.body);
    expect(b.headers.etag).toBe(a.headers.etag);
  });

  it('a flipped maintenance switch is a new ETag and a full 200, never a stale 304', async () => {
    const before = await get();
    state.maintenanceEnabled = true;
    try {
      const after = await get({ 'If-None-Match': before.headers.etag as string });

      expect(after.status).toBe(200);
      expect(JSON.parse(after.body).maintenance.enabled).toBe(true);
    } finally {
      state.maintenanceEnabled = false;
    }
  });
});
