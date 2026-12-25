/// <reference types="jest" />

/**
 * WHO MAY FETCH A SALON REEL (reels-in-chat 2.3 and 15.3, verified for RC-8, 2026-12-24).
 *
 * The question the build owed: is a reel a salon message names served only to a member of that
 * salon? It is NOT, and this is the decision, written as a test so it cannot drift unseen: media
 * -service holds ciphertext and no membership of any conversation, so `GET /media/:id` asks one
 * thing - a valid access token - and hands the service the id and the range, never the caller. A
 * non-member who learned a media id therefore gets opaque bytes they cannot open: the key travels
 * inside the salon's sealed message (Graine), which only the members' devices read. That is the same
 * guarantee as every other salon attachment, and a membership check would need media-service to ask
 * social-service on every range request of a video - cost and a new failure mode, for no
 * confidentiality the key does not already give. Reversible: this file is where it would change.
 */
import * as crypto from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { PassThrough } from 'stream';
import { MediaController } from './media.controller';
import type { MediaService } from './media.service';

const SECRET = 'test-secret';
const ID = '22222222-2222-4222-8222-222222222222';

function token(sub: string): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub, exp: 4_000_000_000 });
  const sig = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const prevSecret = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
});
afterAll(() => {
  if (prevSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = prevSecret;
});

async function serve(openDownload: jest.Mock) {
  const controller = new MediaController(
    { openDownload } as unknown as MediaService,
    {} as never,
    {} as never
  );
  (controller as unknown as { logger: object }).logger = {
    debug: jest.fn(),
    warn: jest.fn(),
    log: jest.fn(),
    error: jest.fn(),
  };
  const server = http.createServer((req, res) => {
    (res as unknown as { status: (c: number) => unknown }).status = (c) => {
      res.statusCode = c;
      return res;
    };
    controller.download(ID, req as never, res as never).catch((err) => {
      if (!res.destroyed) res.writeHead(err?.getStatus?.() ?? 500).end(String(err));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

function opened() {
  const stream = new PassThrough();
  stream.end(Buffer.alloc(4, 7));
  return { status: 'ok' as const, stream, size: 4, length: 4, range: null };
}

describe('GET /media/:id for a reel a salon names', () => {
  it('serves the uploader and any OTHER signed-in account alike, the service never told who asks', async () => {
    const openDownload = jest.fn(async () => opened());
    const { server, url } = await serve(openDownload);
    try {
      for (const account of ['uploader', 'a-member-of-the-salon', 'someone-who-is-not']) {
        const res = await fetch(url, { headers: { authorization: `Bearer ${token(account)}` } });
        expect(res.status).toBe(200);
        await res.arrayBuffer();
        openDownload.mockImplementationOnce(async () => opened());
      }
      // Exactly the id and the range: no caller, so no per-account decision is possible downstream.
      expect(openDownload.mock.calls).toEqual([
        [ID, undefined],
        [ID, undefined],
        [ID, undefined],
      ]);
    } finally {
      server.close();
    }
  });

  it('serves nobody without a valid token, and never reaches the store', async () => {
    const openDownload = jest.fn(async () => opened());
    const { server, url } = await serve(openDownload);
    try {
      expect((await fetch(url)).status).toBe(401);
      const forged = token('alice').replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
      expect((await fetch(url, { headers: { authorization: `Bearer ${forged}` } })).status).toBe(
        401
      );
      expect(openDownload).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it('answers 410 to a reel a salon moderator purged, whoever asks', async () => {
    const openDownload = jest.fn(async () => ({ status: 'purged' as const }));
    const { server, url } = await serve(openDownload);
    try {
      const res = await fetch(url, { headers: { authorization: `Bearer ${token('a-member')}` } });
      expect(res.status).toBe(410);
    } finally {
      server.close();
    }
  });
});
