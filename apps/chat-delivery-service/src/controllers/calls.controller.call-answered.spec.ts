/// <reference types="jest" />

import { BadRequestException, Logger } from '@nestjs/common';
import { CallsController } from './calls.controller';
import { PUSH_SECRET_DEVICE, PUSH_SECRET_USER } from '../guards/push-secret.guard';
import type { CallsService } from '../services/calls.service';

/**
 * `POST mls/push/call-answered` RECORDS THE ANSWER OF THE USER THE PUSHSECRET PROVED - never the
 * user the body names (security review of #4470, S4). `PushSecretGuard` verifies `userId:deviceId`
 * from the body and writes the proven, lowercased user on the request; the handler reads that.
 */
describe('CallsController - call-answered reads the proven user', () => {
  const noteAnswerOnRing = jest.fn(async () => ({ joinBy: 1 }));
  const controller = new CallsController({ noteAnswerOnRing } as unknown as CallsService);

  beforeEach(() => {
    noteAnswerOnRing.mockClear();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  it('answers for the guard-proven user, whatever the body says', async () => {
    await controller.callAnsweredOnRing(
      { [PUSH_SECRET_USER]: 'alice', [PUSH_SECRET_DEVICE]: 'a1' },
      {
        groupId: 'group-1',
        callId: 'room-1',
        userId: 'mallory',
        deviceId: 'm1',
      } as never
    );
    expect(noteAnswerOnRing).toHaveBeenCalledWith('alice', 'a1', 'group-1', 'room-1');
  });

  it('refuses a request with no proven user', async () => {
    await expect(
      controller.callAnsweredOnRing({}, { groupId: 'group-1', callId: 'room-1' })
    ).rejects.toThrow(BadRequestException);
    expect(noteAnswerOnRing).not.toHaveBeenCalled();
  });

  it('refuses a request with no proven device - its protocol is read from that device', async () => {
    await expect(
      controller.callAnsweredOnRing(
        { [PUSH_SECRET_USER]: 'alice' },
        { groupId: 'group-1', callId: 'room-1' }
      )
    ).rejects.toThrow(BadRequestException);
    expect(noteAnswerOnRing).not.toHaveBeenCalled();
  });
});
