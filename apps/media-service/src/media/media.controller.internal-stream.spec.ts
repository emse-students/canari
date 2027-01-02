/// <reference types="jest" />

/**
 * `GET /media/internal/:id` STREAMS (2027-01-02, the memory limit of media-service). It read the whole
 * object into a buffer first - up to `media_max_mb` per request - while its callers refuse anything over
 * a few MB on `Content-Length`, after the memory was spent. The head must leave with the stored size
 * while the store has not yet given the body, and a caller that hangs up must stop the store read.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import { PassThrough } from 'stream';
import { MediaController } from './media.controller';
import type { MediaService, OpenedDownload } from './media.service';

const ID = '11111111-1111-4111-8111-111111111111';
const prevSecret = process.env.INTERNAL_SECRET;
beforeAll(() => {
  process.env.INTERNAL_SECRET = 'internal';
});
afterAll(() => {
  if (prevSecret === undefined) delete process.env.INTERNAL_SECRET;
  else process.env.INTERNAL_SECRET = prevSecret;
});

const servers: http.Server[] = [];
// Closed after each case, pass or fail: a server left open by a failed assertion keeps jest alive.
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function serve(opened: OpenedDownload) {
  const warn = jest.fn();
  const openDownload = jest.fn(async () => opened);
  const download = jest.fn();
  const controller = new MediaController(
    { openDownload, download } as unknown as MediaService,
    {} as never,
    {} as never
  );
  (controller as unknown as { logger: object }).logger = {
    debug: jest.fn(),
    warn,
    log: jest.fn(),
  };
  const server = http.createServer((req, res) => {
    controller.downloadInternal(ID, 'internal', res as never).catch((err) => {
      res.writeHead(err?.getStatus?.() ?? 500).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, openDownload, download, warn };
}

describe('GET /media/internal/:id streams', () => {
  it('sends the stored size before the store has given the body, and stops the read on a hang-up', async () => {
    const stream = new PassThrough();
    const size = 900 * 1024 * 1024;
    const { url, openDownload, download } = await serve({
      status: 'ok',
      stream,
      size,
      length: size,
      range: null,
    });
    const abort = new AbortController();
    const res = await fetch(url, { signal: abort.signal });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(size));
    expect(openDownload).toHaveBeenCalledWith(ID, undefined);
    // The whole-object read is the defect: it must not be what answers this route.
    expect(download).not.toHaveBeenCalled();

    const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
    abort.abort();
    await closed;
    expect(stream.destroyed).toBe(true);
  });

  it.each([
    ['purged', 410],
    ['not_found', 404],
  ] as const)('answers %s with %i', async (status, code) => {
    const { url } = await serve({ status } as OpenedDownload);
    expect((await fetch(url)).status).toBe(code);
  });

  it('answers 502 when the store failed before the head', async () => {
    const stream = new PassThrough();
    stream.on('error', () => {});
    stream.destroy(new Error('store reset'));
    const { url } = await serve({ status: 'ok', stream, size: 10, length: 10, range: null });
    expect((await fetch(url)).status).toBe(502);
  });

  it('cuts the response and warns when the store fails mid-body', async () => {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(4, 1));
    const { url, warn } = await serve({
      status: 'ok',
      stream,
      size: 1000,
      length: 1000,
      range: null,
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    // The warn is the pipeline's callback, which may run after the caller sees the reset.
    const warned = new Promise<void>((resolve) => warn.mockImplementation(() => resolve()));
    stream.destroy(new Error('store reset'));
    // The caller sees a truncated body, never a complete short one.
    await expect(res.arrayBuffer()).rejects.toThrow('terminated');
    await warned;
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed after its head'));
  });
});
