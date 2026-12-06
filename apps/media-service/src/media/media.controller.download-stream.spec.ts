/// <reference types="jest" />

/**
 * THE MEMBER DOWNLOAD STREAMS (owner, 2026-12-06: scrolling back up a conversation, media load badly
 * and a video slows it all down).
 *
 * `GET /media/:id` read the WHOLE object into memory before it sent a byte, so a client saw no
 * response head until the server had read the entire file. What these cases hold, over a real HTTP
 * server and the real controller handler with a store that is slow and countable: the head leaves
 * while the store is still being read, a `Range` still answers 206 with its `Content-Range`, a
 * `HEAD` starts no read, and a client that hangs up stops the store's stream.
 */
import * as crypto from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { PassThrough } from 'stream';
import { MediaController } from './media.controller';
import type { MediaService, OpenedDownload } from './media.service';

const SECRET = 'test-secret';
const ID = '11111111-1111-4111-8111-111111111111';

function token(): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: 'alice', exp: 4_000_000_000 });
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

/** Serves the controller's `download` with `opened` as what the service hands it. */
async function serve(opened: OpenedDownload) {
  const openDownload = jest.fn(async () => opened);
  const controller = new MediaController(
    { openDownload } as unknown as MediaService,
    {} as never,
    {} as never
  );
  (controller as unknown as { logger: object }).logger = {
    debug: jest.fn(),
    warn: jest.fn(),
    log: jest.fn(),
  };
  const server = http.createServer((req, res) => {
    // Express adds `status`; the handler only needs it for the 206.
    (res as unknown as { status: (c: number) => unknown }).status = (c) => {
      res.statusCode = c;
      return res;
    };
    controller
      .download(ID, req as never, res as never)
      .catch((err) => void res.writeHead(500).end(String(err)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, server, openDownload };
}

const auth = { authorization: `Bearer ${token()}` };

describe('GET /media/:id streams', () => {
  it('sends the head while the store is still being read', async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(10, 1)); // the first bytes only: the store is slow, the rest is not here
    const { url, server } = await serve({
      status: 'ok',
      stream,
      size: 1000,
      length: 1000,
      range: null,
    });
    try {
      const res = await fetch(url, { headers: auth });
      // The head has ARRIVED although 990 of its 1000 bytes have not left the store.
      expect(res.status).toBe(200);
      expect(res.headers.get('content-length')).toBe('1000');
      expect(stream.writableEnded).toBe(false);
      stream.end(Buffer.alloc(990, 2));
      expect((await res.arrayBuffer()).byteLength).toBe(1000);
    } finally {
      stream.destroy();
      server.close();
    }
  });

  it('still answers a Range with 206 and its Content-Range', async () => {
    const stream = new PassThrough();
    stream.end(Buffer.alloc(10, 3));
    const { url, server } = await serve({
      status: 'ok',
      stream,
      size: 100,
      length: 10,
      range: { start: 20, end: 29 },
    });
    try {
      const res = await fetch(url, { headers: { ...auth, range: 'bytes=20-29' } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 20-29/100');
      expect(res.headers.get('content-length')).toBe('10');
      expect((await res.arrayBuffer()).byteLength).toBe(10);
    } finally {
      server.close();
    }
  });

  it('answers a HEAD with the length and no body, and releases the store stream unread', async () => {
    const stream = new PassThrough();
    const { url, server } = await serve({
      status: 'ok',
      stream,
      size: 500,
      length: 500,
      range: null,
    });
    try {
      const res = await fetch(url, { method: 'HEAD', headers: auth });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-length')).toBe('500');
      expect(stream.destroyed).toBe(true);
    } finally {
      server.close();
    }
  });

  it('stops the store stream when the client hangs up mid-body', async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(10, 1));
    const { url, server } = await serve({
      status: 'ok',
      stream,
      size: 1_000_000,
      length: 1_000_000,
      range: null,
    });
    try {
      const abort = new AbortController();
      const res = await fetch(url, { headers: auth, signal: abort.signal });
      expect(res.status).toBe(200);
      expect(stream.destroyed).toBe(false);
      abort.abort();
      await new Promise<void>((resolve, reject) => {
        const give = setTimeout(
          () => reject(new Error('the store stream was never released')),
          3000
        );
        stream.once('close', () => {
          clearTimeout(give);
          resolve();
        });
        if (stream.destroyed) resolve();
      });
      expect(stream.destroyed).toBe(true);
    } finally {
      stream.destroy();
      server.close();
    }
  });
});
