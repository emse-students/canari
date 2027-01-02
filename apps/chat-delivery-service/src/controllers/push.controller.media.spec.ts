/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { PushController } from './push.controller';

/**
 * `GET /mls/push/media/:mediaId` logs every refusal and releases the upstream body; over its 2 MB cap it refuses WITHOUT
 * reading the body: media-service streams it, so a read here is the only memory it would cost.
 */
describe('PushController - GET mls/push/media/:mediaId refusals', () => {
  const prevSecret = process.env.INTERNAL_SECRET;
  beforeAll(() => {
    process.env.INTERNAL_SECRET = 'internal';
  });
  afterAll(() => {
    if (prevSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = prevSecret;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const ID = 'abcdef0123456789-media-id';
  async function call(upstream: () => Promise<Response>) {
    const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(globalThis, 'fetch').mockImplementation(upstream);
    const controller = Object.create(PushController.prototype) as PushController;
    Object.assign(controller, { logger: new Logger('test'), verifyPushSecretAuth: jest.fn() });
    const res: Record<string, jest.Mock> = {};
    res.status = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    res.send = jest.fn().mockReturnValue(res);
    await controller.getMediaForPush('auth', 'requester', 'device', ID, res as never);
    const lines = [debug, log, warn].flatMap((s) => s.mock.calls.map((c) => String(c[0])));
    // Only an 8-character prefix of the id is ever written.
    expect(lines.join()).not.toContain(ID.slice(0, 9));
    return { res, warn, log };
  }

  /** A body that records a read and a cancel; highWaterMark 0, so `pull` runs only on a read. */
  function body() {
    const pull = jest.fn();
    const cancel = jest.fn();
    return { pull, cancel, stream: new ReadableStream({ pull, cancel }, { highWaterMark: 0 }) };
  }

  it('answers 413 and cancels the body unread', async () => {
    const { pull, cancel, stream } = body();
    const { res } = await call(
      async () => new Response(stream, { headers: { 'content-length': String(200 * 1024 * 1024) } })
    );
    expect(res.status).toHaveBeenCalledWith(413);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  });

  it.each([
    [404, 'log'],
    [500, 'warn'],
  ] as const)('passes a %i on, logs it at %s and cancels the error body', async (status, level) => {
    const { cancel, stream } = body();
    const spies = await call(async () => new Response(stream, { status }));
    expect(spies.res.status).toHaveBeenCalledWith(status);
    expect(spies[level]).toHaveBeenCalledWith(expect.stringContaining(`answered ${status}`));
    expect(cancel).toHaveBeenCalled();
  });

  it.each([
    ['the timeout', () => Promise.reject(new DOMException('aborted', 'TimeoutError'))],
    [
      'a failure mid-body',
      async () =>
        new Response(new ReadableStream({ pull: (c) => c.error(new Error('store reset')) })),
    ],
  ])('answers 503 and warns with the reason on %s', async (_label, upstream) => {
    const { res, warn } = await call(upstream);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/abcdef01 failed - \S/));
  });
});
