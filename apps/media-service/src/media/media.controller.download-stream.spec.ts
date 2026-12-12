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
async function serve(opened: OpenedDownload, onOpen?: () => void) {
  const openDownload = jest.fn(async () => {
    onOpen?.();
    return opened;
  });
  const controller = new MediaController(
    { openDownload } as unknown as MediaService,
    {} as never,
    {} as never
  );
  const logger = { debug: jest.fn(), warn: jest.fn(), log: jest.fn() };
  (controller as unknown as { logger: object }).logger = logger;
  const responses: http.ServerResponse[] = [];
  const server = http.createServer((req, res) => {
    responses.push(res);
    // Express adds `status`; the handler only needs it for the 206.
    (res as unknown as { status: (c: number) => unknown }).status = (c) => {
      res.statusCode = c;
      return res;
    };
    controller.download(ID, req as never, res as never).catch((err) => {
      // An HttpException is an answer; anything else would reach the catch-all as an ERROR.
      if (!err?.getStatus) unhandled.push(String(err));
      if (!res.destroyed) res.writeHead(err?.getStatus?.() ?? 500).end(String(err));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, server, openDownload, logger, responses };
}

/** What `download` threw that is not an answer. */
const unhandled: string[] = [];
beforeEach(() => {
  unhandled.length = 0;
});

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

  it('fails the client body when the store stream errors mid-body: never a clean end', async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(10, 1));
    const { url, server, logger, responses } = await serve({
      status: 'ok',
      stream,
      size: 1000,
      length: 1000,
      range: null,
    });
    try {
      const res = await fetch(url, { headers: auth });
      expect(res.status).toBe(200);
      stream.destroy(new Error('store connection reset'));
      // A short body or a connection error: what it must never be is a body that ends cleanly.
      await expect(res.arrayBuffer()).rejects.toBeDefined();
      // The pipeline's callback runs once both ends are torn down.
      await new Promise<void>((resolve, reject) => {
        const give = setTimeout(() => reject(new Error('the failure was never logged')), 3000);
        const tick = () =>
          logger.warn.mock.calls.length > 0
            ? (clearTimeout(give), resolve())
            : setTimeout(tick, 10);
        tick();
      });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(String(logger.warn.mock.calls[0][0])).toContain('store connection reset');
      expect(responses[0].destroyed).toBe(true);
    } finally {
      server.close();
    }
  });

  it('answers 502 when the store stream failed before the controller ran', async () => {
    const stream = new PassThrough();
    stream.on('error', () => {}); // the service's own listener, in the real path
    stream.destroy(new Error('reset in the gap'));
    const { url, server, responses } = await serve({
      status: 'ok',
      stream,
      size: 1000,
      length: 1000,
      range: null,
    });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const res = await fetch(url, { headers: auth });
      expect(res.status).toBe(502);
      expect(responses[0].headersSent).toBe(true);
    } finally {
      server.close();
    }
  });

  it('logs one DEBUG line and releases the store when the client closed before the body started', async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(10, 1));
    const { url, server, logger, responses } = await serve(
      { status: 'ok', stream, size: 1000, length: 1000, range: null },
      // The client goes away while the store is being opened.
      () => responses[0].destroy()
    );
    try {
      await fetch(url, { headers: auth }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledTimes(1);
      expect(String(logger.debug.mock.calls[0][0])).toContain(ID.slice(0, 8));
      expect(String(logger.debug.mock.calls[0][0])).not.toContain(ID);
      expect(stream.destroyed).toBe(true);
    } finally {
      server.close();
    }
  });
});
