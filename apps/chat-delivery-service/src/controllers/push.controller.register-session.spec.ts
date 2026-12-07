/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { ClientIpThrottlerGuard } from '../guards/client-ip-throttler.guard';
import { PushController } from './push.controller';
import { PushToken } from '../entities/push-token.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { PushSecretThrottlerGuard } from '../guards/push-secret-throttler.guard';
import { MessagingService } from '../services/messaging.service';

/**
 * `POST /mls/push/register` binds the row it writes to the session that wrote it (migration 037), so
 * ending that session removes this registration and never a newer one of the same device.
 */
describe('PushController - POST mls/push/register binds the registration to its session', () => {
  const SID = '0f0f0f0f-0000-4000-8000-00000000a1b2';
  let controller: PushController;
  // The registration also sweeps the device's push envelopes (`sweepDeviceEnvelopes`): none here.
  const pushTokenRepo = {
    upsert: jest.fn().mockResolvedValue(undefined),
    findOne: jest.fn().mockResolvedValue(null),
    update: jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn(() => evictionQb),
    manager: {
      query: jest.fn().mockResolvedValue([{ n: 0 }]),
      transaction: jest.fn((work: (m: unknown) => Promise<unknown>) =>
        work({
          getRepository: () => pushTokenRepo,
          query: (...a: unknown[]) => (pushTokenRepo.manager.query as jest.Mock)(...a),
        })
      ),
    },
  };
  /** The eviction's query builder: records its clauses, answers no evicted row unless a test says so. */
  const evictionRaw: Array<{ userId: string; deviceId: string }> = [];
  const evictionClauses: Array<[string, Record<string, unknown>]> = [];
  const evictionQb = {
    delete: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn((sql: string, p: Record<string, unknown>) => {
      evictionClauses.push([sql, p]);
      return evictionQb;
    }),
    andWhere: jest.fn((sql: string, p: Record<string, unknown>) => {
      evictionClauses.push([sql, p]);
      return evictionQb;
    }),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn(() => Promise.resolve({ raw: [...evictionRaw] })),
  };
  const emptyRepo = () => ({ findOne: jest.fn(), find: jest.fn(), save: jest.fn() });

  beforeEach(async () => {
    jest.clearAllMocks();
    evictionRaw.length = 0;
    evictionClauses.length = 0;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PushController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: emptyRepo() },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: {} as unknown as MessagingService },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ClientIpThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PushSecretThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(PushController);
  });

  afterEach(() => jest.restoreAllMocks());

  const ownRowExclusion = 'NOT ("userId" = :userId AND "deviceId" = :deviceId)';
  const body = { token: 'fcm-token', deviceId: 'phone-1', platform: 'android' };

  it('writes the session the access token names', async () => {
    await controller.registerPushToken(body, 'user-1', SID);
    expect(pushTokenRepo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', deviceId: 'phone-1', sessionId: SID }),
      { conflictPaths: ['userId', 'deviceId'] }
    );
  });

  /*
   * Every access token has named its session since 2026-10-25 and verify answers one that does not
   * as anonymous (#3764), so an authenticated registration with no session is no legitimate caller:
   * refused, typed, never a 401/403, and nothing written.
   */
  it('refuses a registration naming no session, typed SESSION_UNNAMED, writing nothing', async () => {
    for (const sid of ['', undefined]) {
      const failure = await controller
        .registerPushToken(body, 'user-1', sid)
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).getResponse()).toMatchObject({
        code: 'SESSION_UNNAMED',
      });
    }
    expect(pushTokenRepo.upsert).not.toHaveBeenCalled();
  });

  it('refuses a session header that is not a session id rather than storing it', async () => {
    await expect(controller.registerPushToken(body, 'user-1', 'abc')).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(pushTokenRepo.upsert).not.toHaveBeenCalled();
  });

  /*
   * ONE DESTINATION, ONE OWNER: a shared iPhone whose previous account signed out offline leaves a row
   * naming the PushKit token; the next account registering it must not inherit that account's calls.
   */
  describe('a destination has one owner', () => {
    it('deletes OTHER users rows naming the same token or VoIP token, in the registration transaction', async () => {
      evictionRaw.push({ userId: 'user-A', deviceId: 'phone-A-long-device-id' });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await controller.registerPushToken(
        { token: 'apns-token', deviceId: 'phone-1', platform: 'ios', voipToken: 'voip-V' },
        'user-B',
        SID
      );
      expect(pushTokenRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(evictionClauses).toEqual([
        [ownRowExclusion, { userId: 'user-B', deviceId: 'phone-1' }],
        [
          '(token = :token OR "voipToken" = :voipToken)',
          { token: 'apns-token', voipToken: 'voip-V' },
        ],
      ]);
      // The eviction is named, never silent.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('user=user-A'));
      // The evicted device's envelopes are swept, or nothing would ever collect them.
      expect(pushTokenRepo.manager.query).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['user-A', 'phone-A-long-device-id'])
      );
    });

    it('applies the same rule to a token rotated through refresh-token', async () => {
      // The refreshing device's own row is among the rows the lock statement returned.
      pushTokenRepo.manager.query.mockResolvedValue([{ userId: 'user-B', deviceId: 'phone-1' }]);
      jest
        .spyOn(
          controller as unknown as { verifyPushSecretAuth: () => Promise<void> },
          'verifyPushSecretAuth'
        )
        .mockResolvedValue(undefined);
      await controller.refreshPushTokenViaSecret('PushSecret x', {
        userId: 'user-B',
        deviceId: 'phone-1',
        voipToken: 'voip-V',
      });
      expect(evictionClauses).toEqual([
        [ownRowExclusion, { userId: 'user-B', deviceId: 'phone-1' }],
        ['"voipToken" = :voipToken', { voipToken: 'voip-V' }],
      ]);
    });

    it('locks every row it may touch, in id order, BEFORE it writes (no register/refresh deadlock)', async () => {
      const order: string[] = [];
      pushTokenRepo.manager.query.mockImplementation((sql: string) => {
        if (/FOR UPDATE/.test(sql)) {
          order.push(sql.includes('ORDER BY id FOR UPDATE') ? 'lock' : '?');
        }
        return Promise.resolve([{ n: 0 }]);
      });
      pushTokenRepo.upsert.mockImplementationOnce(() => {
        order.push('write');
        return Promise.resolve(undefined);
      });
      await controller.registerPushToken(body, 'user-B', SID);
      expect(order).toEqual(['lock', 'write']);
    });

    it('reaches the SAME users row under another deviceId, never the registering row, and names it', async () => {
      evictionRaw.push({ userId: 'user-B', deviceId: 'phone-OLD-long-device-id' });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await controller.registerPushToken(body, 'user-B', SID);
      const lock = pushTokenRepo.manager.query.mock.calls
        .map((c: unknown[]) => String(c[0]))
        .find((q: string) => /FOR UPDATE/.test(q));
      expect(lock).toContain('NOT ("userId" = $1 AND "deviceId" = $2)');
      expect(lock).not.toContain('"userId" <> $1');
      expect(evictionClauses[0]).toEqual([
        ownRowExclusion,
        { userId: 'user-B', deviceId: 'phone-1' },
      ]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('the same user under device='));
    });

    it('matches on the token alone when the registration carries no VoIP token', async () => {
      await controller.registerPushToken(body, 'user-B', SID);
      expect(evictionClauses[1]).toEqual(['token = :token', { token: 'fcm-token' }]);
    });

    it('refuses a refresh whose own row is gone, writing and evicting nothing', async () => {
      jest
        .spyOn(
          controller as unknown as { verifyPushSecretAuth: () => Promise<void> },
          'verifyPushSecretAuth'
        )
        .mockResolvedValue(undefined);
      pushTokenRepo.manager.query.mockResolvedValue([{ userId: 'user-X', deviceId: 'other' }]);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await expect(
        controller.refreshPushTokenViaSecret('PushSecret x', {
          userId: 'user-B',
          deviceId: 'phone-1',
          voipToken: 'voip-V',
        })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(pushTokenRepo.update).not.toHaveBeenCalled();
      expect(evictionClauses).toEqual([]);
    });
  });
});
