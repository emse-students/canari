/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { PushController } from './push.controller';

/**
 * `GET /mls/push/media/:mediaId` refuses an object over its 2 MB cap on the declared length, WITHOUT
 * reading the body: media-service streams it, so a read here is the only memory it would cost.
 */
describe('PushController - GET mls/push/media/:mediaId size cap', () => {
  const prevSecret = process.env.INTERNAL_SECRET;
  beforeAll(() => {
    process.env.INTERNAL_SECRET = 'internal';
  });
  afterAll(() => {
    if (prevSecret === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = prevSecret;
    jest.restoreAllMocks();
  });

  it('answers 413 and cancels the body unread', async () => {
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    const pull = jest.fn();
    const cancel = jest.fn();
    // highWaterMark 0: `pull` runs only when somebody reads.
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(body, { headers: { 'content-length': String(200 * 1024 * 1024) } })
      );
    const controller = Object.create(PushController.prototype) as PushController;
    Object.assign(controller, {
      logger: new Logger('test'),
      verifyPushSecretAuth: jest.fn(),
    });
    const res: Record<string, jest.Mock> = {};
    res.status = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    res.send = jest.fn().mockReturnValue(res);

    await controller.getMediaForPush('auth', 'requester', 'device', 'media-id', res as never);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  });
});
