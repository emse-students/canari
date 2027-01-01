/// <reference types="jest" />

import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ACCOUNT_SUSPENDED_CHANNEL, InternalController } from './internal.controller';
import { PushToken } from '../entities/push-token.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { MessagingService } from '../services/messaging.service';

/**
 * A suspension is an EVENT the gateways hear (docs/wiki/services/account-suspension.md): one publish
 * on the account-suspended channel, naming the account, so each gateway closes the sockets it holds.
 */
describe('InternalController - POST internal/users/:userId/suspended', () => {
  const SECRET = 'internal-secret-for-tests';

  let controller: InternalController;
  let redis: { publish: jest.Mock };

  beforeEach(async () => {
    redis = { publish: jest.fn().mockResolvedValue(2) };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: {} },
        { provide: getRepositoryToken(KeyPackage), useValue: {} },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(Group), useValue: {} },
        { provide: getRepositoryToken(GroupMember), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(QueuedMessage), useValue: {} },
        { provide: getRepositoryToken(PinVerifier), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: {} },
        { provide: getRepositoryToken(GroupInvite), useValue: {} },
        { provide: getRepositoryToken(GroupMembershipInterval), useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: redis },
        { provide: MessagingService, useValue: {} },
      ],
    }).compile();
    controller = module.get(InternalController);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    Object.defineProperty(controller, 'secret', { value: SECRET, writable: true });
  });

  afterEach(() => jest.restoreAllMocks());

  it('publishes the account on the channel the gateways close its sockets for, and says who heard', async () => {
    await expect(controller.announceSuspension(SECRET, 'user-1')).resolves.toEqual({
      receivers: 2,
    });
    expect(redis.publish).toHaveBeenCalledTimes(1);
    expect(redis.publish).toHaveBeenCalledWith(
      ACCOUNT_SUSPENDED_CHANNEL,
      JSON.stringify({ userId: 'user-1' })
    );
  });

  it('keeps the channel name the gateway subscribes to', () => {
    expect(ACCOUNT_SUSPENDED_CHANNEL).toBe('chat:account_suspended');
  });

  it('answers zero receivers as a fact, not a refusal', async () => {
    redis.publish.mockResolvedValue(0);
    await expect(controller.announceSuspension(SECRET, 'user-1')).resolves.toEqual({
      receivers: 0,
    });
  });

  it('lets a failed publish propagate, so the caller reports it and a retry sends it again', async () => {
    redis.publish.mockRejectedValue(new Error('redis down'));
    await expect(controller.announceSuspension(SECRET, 'user-1')).rejects.toThrow('redis down');
  });

  it('refuses a caller without the internal secret and publishes nothing', async () => {
    await expect(controller.announceSuspension('wrong', 'user-1')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    await expect(
      controller.announceSuspension(undefined as never, 'user-1')
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(redis.publish).not.toHaveBeenCalled();
  });
});
