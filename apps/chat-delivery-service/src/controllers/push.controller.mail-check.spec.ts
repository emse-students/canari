/// <reference types="jest" />

import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { PushController } from './push.controller';

/**
 * `POST /mls/push/mail-check`: an iPhone states whether it wants the periodic silent mail-check push
 * (owner, 2026-11-29). One boolean on its own iOS registration row, nothing else; no row is a typed
 * 404 the device answers by registering first.
 */
describe('PushController - POST mls/push/mail-check', () => {
  const pushTokenRepo = { update: jest.fn() };
  let controller: PushController;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    controller = new PushController(
      pushTokenRepo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('stores the boolean on the caller own iOS row, and nothing else', async () => {
    pushTokenRepo.update.mockResolvedValue({ affected: 1 });
    await expect(
      controller.setMailCheck({ deviceId: 'phone', subscribed: true }, 'user-1')
    ).resolves.toEqual({ subscribed: true });
    expect(pushTokenRepo.update).toHaveBeenCalledWith(
      { userId: 'user-1', deviceId: 'phone', platform: 'ios' },
      { mailCheck: true }
    );

    await controller.setMailCheck({ deviceId: 'phone', subscribed: false }, 'user-1');
    expect(pushTokenRepo.update).toHaveBeenLastCalledWith(
      { userId: 'user-1', deviceId: 'phone', platform: 'ios' },
      { mailCheck: false }
    );
  });

  it('no iOS registration for the device is a typed 404, never a 401/403', async () => {
    pushTokenRepo.update.mockResolvedValue({ affected: 0 });
    const refusal = await controller
      .setMailCheck({ deviceId: 'phone', subscribed: true }, 'user-1')
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(NotFoundException);
    expect((refusal as NotFoundException).getResponse()).toMatchObject({
      code: 'MAIL_CHECK_NOT_REGISTERED',
    });
  });

  it.each([undefined, 'true', 1, null])(
    'a subscribed of %p is a 400 and writes nothing',
    async (v) => {
      await expect(
        controller.setMailCheck({ deviceId: 'phone', subscribed: v }, 'user-1')
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(pushTokenRepo.update).not.toHaveBeenCalled();
    }
  );
});
