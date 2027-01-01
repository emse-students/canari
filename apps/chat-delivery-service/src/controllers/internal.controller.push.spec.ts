/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ForbiddenException } from '@nestjs/common';
import { InternalController } from './internal.controller';
import { MessagingService } from '../services/messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';

// Firebase Admin is mocked so the message handed to FCM is observable without credentials.
const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));

/**
 * `POST /internal/push/notify` is the ONE way another service pushes to a user: every community
 * channel message, every silent `channel_read` frame, every post and every form reminder.
 *
 * WHAT THIS PINS, AND WHY IT IS NOT A TEST OF THE BUILDER. `buildInternalApnsRequest` was already
 * covered field by field (push-payload.spec.ts) - and none of that mattered, because this endpoint
 * did not call it. It carried its own `getMessaging().send()` loop, identical to
 * `MessagingService.sendPushToUser` MINUS the `apns` block, and FCM turns a message with no `apns`
 * block into a data-only push: never surfaced by iOS, never handed to the Notification Service
 * Extension. Every community notification was dropped by every iPhone while the endpoint answered
 * `sent`. A green builder test proves nothing about a caller that does not call it.
 *
 * So the assertions below are on the message that actually reaches FCM, through the real
 * controller and the real service.
 */
/**
 * Every push is a wake since 2026-12-27 (docs/wiki/protocols/content-free-push.md section 15); the
 * ONE full push left is the UNTRACED one to a token that can fetch an envelope. The cases below drive
 * the full builders through it (`untraced: 'true'`), so the APNs block, the inline group and the
 * collapse id stay pinned for as long as a full payload exists.
 */
describe('InternalController - POST internal/push/notify', () => {
  let controller: InternalController;
  const pushTokenRepo = {
    find: jest.fn(),
    delete: jest.fn(),
    /** The notification-preference read: no row, so every category is on. */
    manager: { findOne: jest.fn().mockResolvedValue(null) },
  };
  /** Repositories this path never touches; present only to satisfy the constructors. */
  const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };
  const redis = { get: jest.fn(), set: jest.fn(), del: jest.fn() };

  const SECRET = 'test-internal-secret';

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.INTERNAL_SECRET = SECRET;
    pushTokenRepo.find.mockResolvedValue([
      {
        id: 1,
        userId: 'u1',
        deviceId: 'iphone',
        token: 'tok-ios',
        platform: 'ios',
        wakeVersion: 2,
      },
    ]);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InternalController],
      providers: [
        MessagingService,
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: unusedRepo },
        { provide: getRepositoryToken(GroupMember), useValue: unusedRepo },
        { provide: getRepositoryToken(Group), useValue: unusedRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: unusedRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: unusedRepo },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsCommitLog), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: unusedRepo },
        { provide: getRepositoryToken(RevokedDevice), useValue: unusedRepo },
        { provide: getRepositoryToken(RevokedDeviceGroup), useValue: unusedRepo },
        { provide: getRepositoryToken(PinVerifier), useValue: unusedRepo },
        { provide: getRepositoryToken(GroupInvite), useValue: unusedRepo },
        { provide: getRepositoryToken(GroupMembershipInterval), useValue: unusedRepo },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();

    controller = module.get<InternalController>(InternalController);
  });

  afterEach(() => {
    delete process.env.INTERNAL_SECRET;
  });

  /**
   * The single message handed to FCM by the call under test. The `apns` block is asserted present
   * here rather than in each case: its ABSENCE is the whole defect, so nothing below should have to
   * cope with it being missing.
   */
  function sentMessage(): {
    data: Record<string, string>;
    apns: { payload: { aps: Record<string, unknown> }; headers: Record<string, string> };
  } {
    expect(fcmSend).toHaveBeenCalledTimes(1);
    const msg = fcmSend.mock.calls[0][0] as {
      data: Record<string, string>;
      apns?: { payload: { aps: Record<string, unknown> }; headers: Record<string, string> };
    };
    expect(msg.apns).toBeDefined();
    if (!msg.apns) throw new Error('no apns block: iOS would never have seen this push');
    return { data: msg.data, apns: msg.apns };
  }

  it('carries an apns alert block for a community channel message', async () => {
    const result = await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'general',
      body: '',
      data: {
        untraced: 'true',
        type: 'channel',
        channelId: 'chan-42',
        channelName: 'general',
        mentioned: 'true',
      },
    });

    expect(result).toEqual({ sent: 1, failed: 0 });
    const msg = sentMessage();
    // Without this block the push never reaches the NSE, so a killed iPhone shows nothing at all.
    expect(msg.apns.headers['apns-push-type']).toBe('alert');
    expect(msg.apns.payload.aps['mutable-content']).toBe(1);
    expect(msg.apns.payload.aps['thread-id']).toBe('channel_chan-42');
    // The APNs payload is self-contained: the extension reads the fields from it, and the data
    // map an iPhone never reads is not sent to it - that duplication is what FCM sized as one.
    expect(msg.apns.payload).toMatchObject({ type: 'channel', mentioned: 'true' });
    expect(msg.data).toBeUndefined();
  });

  it('sends an Android token the data map alone, title and body included', async () => {
    pushTokenRepo.find.mockResolvedValue([
      {
        id: 2,
        userId: 'u1',
        deviceId: 'pixel',
        token: 'tok-android',
        platform: 'android',
        wakeVersion: 2,
      },
    ]);

    await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'general',
      body: '',
      data: { untraced: 'true', type: 'channel', channelId: 'chan-42' },
    });

    const msg = fcmSend.mock.calls[0][0] as { data: Record<string, string>; apns?: unknown };
    // An untraced push carries the fixed neutral title, never the caller's `general`.
    expect(msg.data).toMatchObject({
      type: 'channel',
      channelId: 'chan-42',
      title: 'Nouvelle activité',
    });
    expect(msg.apns).toBeUndefined();
  });

  describe('the inline group - a salon message and the seed frame that opens it', () => {
    const inline = { ciphertext: 'Y2lwaGVy', seedFrame: 'ZnJhbWU=', seedGroupId: 'dist-group' };
    const tokens = [
      {
        id: 1,
        userId: 'u1',
        deviceId: 'iphone',
        token: 'tok-ios',
        platform: 'ios',
        wakeVersion: 2,
      },
      {
        id: 2,
        userId: 'u1',
        deviceId: 'pixel',
        token: 'tok-android',
        platform: 'android',
        wakeVersion: 2,
      },
    ];
    const payloadOf = (i: number): Record<string, unknown> => {
      const msg = fcmSend.mock.calls[i][0] as {
        data?: Record<string, string>;
        apns?: { payload: Record<string, unknown> };
      };
      return msg.apns ? msg.apns.payload : (msg.data ?? {});
    };

    it('rides whole on both platforms when it fits', async () => {
      pushTokenRepo.find.mockResolvedValue(tokens);

      await controller.notifyUser(SECRET, {
        userId: 'u1',
        title: 'general',
        body: '',
        data: { untraced: 'true', type: 'channel', channelId: 'chan-42' },
        inline,
      });

      expect(fcmSend).toHaveBeenCalledTimes(2);
      for (const i of [0, 1]) expect(payloadOf(i)).toMatchObject(inline);
    });

    it('rides not at all when the whole of it does not fit - never one field without the other', async () => {
      pushTokenRepo.find.mockResolvedValue(tokens);

      await controller.notifyUser(SECRET, {
        userId: 'u1',
        title: 'general',
        body: '',
        data: { untraced: 'true', type: 'channel', channelId: 'chan-42' },
        // The ciphertext alone would fit; with the frame it does not. A frame without its message
        // opens nothing, and a message without its frame is the race section 19 removes.
        inline: { ...inline, ciphertext: 'A'.repeat(3700), seedFrame: 'B'.repeat(420) },
      });

      for (const i of [0, 1]) {
        const payload = payloadOf(i);
        expect(payload.channelId).toBe('chan-42');
        expect(payload.ciphertext).toBeUndefined();
        expect(payload.seedFrame).toBeUndefined();
        expect(payload.seedGroupId).toBeUndefined();
      }
    });
  });

  it('carries an apns background block for a silent channel_read frame', async () => {
    await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'general',
      body: '',
      data: { untraced: 'true', type: 'channel_read', channelId: 'chan-42' },
    });

    const msg = sentMessage();
    // Background, so it wakes the app to clear the banner WITHOUT posting one of its own - which is
    // also why the NSE never sees this type (the extension runs on alert pushes only).
    expect(msg.apns.headers['apns-push-type']).toBe('background');
    expect(msg.apns.payload.aps['content-available']).toBe(1);
    expect(msg.apns.payload.aps['mutable-content']).toBeUndefined();
    expect(msg.apns.payload.aps.alert).toBeUndefined();
  });

  it('carries an apns alert block for a post / form reminder', async () => {
    await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'BDE',
      body: 'Nouveau post',
      data: { untraced: 'true', type: 'social', postId: 'p1' },
    });

    const msg = sentMessage();
    expect(msg.apns.headers['apns-push-type']).toBe('alert');
    expect((msg.apns.payload.aps.alert as { body: string }).body).toBe("Ouvre l'app pour la voir.");
    // No identity, no collapse: each such push is its own notification.
    expect(msg.apns.headers['apns-collapse-id']).toBeUndefined();
  });

  it("sends a post's activity under ONE apns-collapse-id, quiet when the server says so (owner, 2026-11-14)", async () => {
    await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'Alice a commenté',
      body: 'hello',
      data: {
        untraced: 'true',
        type: 'social',
        postId: 'p1',
        contentKey: 'social_comment',
        collapseId: 'post_activity_p1',
        quiet: 'true',
      },
    });

    const msg = sentMessage();
    expect(msg.apns.headers['apns-collapse-id']).toBe('post_activity_p1');
    expect(msg.apns.headers['apns-push-type']).toBe('alert');
    expect(msg.apns.payload.aps.sound).toBeUndefined();
    expect(msg.apns.payload.aps['interruption-level']).toBe('passive');
    expect(msg.apns.payload).toMatchObject({ collapseId: 'post_activity_p1', quiet: 'true' });
  });

  it('sends a token below the wake version NOTHING, even an untraced push (no full push for it)', async () => {
    pushTokenRepo.find.mockResolvedValue([
      {
        id: 1,
        userId: 'u1',
        deviceId: 'iphone',
        token: 'tok-ios',
        platform: 'ios',
        wakeVersion: 0,
      },
    ]);
    const result = await controller.notifyUser(SECRET, {
      userId: 'u1',
      title: 'general',
      body: '',
      data: { untraced: 'true', type: 'social' },
    });
    expect(result).toEqual({ sent: 0, failed: 0 });
    expect(fcmSend).not.toHaveBeenCalled();
  });

  it('refuses a caller without the internal secret, before any send', async () => {
    await expect(
      controller.notifyUser('wrong', { userId: 'u1', title: 't', body: '', data: {} })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(fcmSend).not.toHaveBeenCalled();
  });

  it('sends nothing when the payload names no user, and says so', async () => {
    const result = await controller.notifyUser(SECRET, {
      userId: '',
      title: 'general',
      body: '',
      data: {},
    });
    expect(result).toEqual({ sent: 0, failed: 0 });
    expect(fcmSend).not.toHaveBeenCalled();
  });
});
