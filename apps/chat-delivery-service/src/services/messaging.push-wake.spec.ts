/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { MessagingService } from './messaging.service';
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
import { NotificationPreference } from '../entities/notification-preference.entity';
import { buildPushDataFields } from './push-payload';
import { PUSH_DELIVERY_RECORDER } from '../utils/push-delivery-records';

const fcmSend = jest.fn();
const G1 = '0b9f3d7e-1111-4222-8333-444455556666';
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));

/**
 * THE CONTENT-FREE WAKE-UP PUSH, asserted on what reaches FCM through the real service: two locks
 * decided by the token's `wakeVersion` alone (the estate switch is gone, owner 2026-12-24), and a wake frame that names
 * nobody (docs/wiki/backlog.d/push-payloads-content-free-push.md).
 */
describe('MessagingService - the wake-up push', () => {
  let service: MessagingService;
  /** What `SELECT push_mode FROM platform_config` would answer: a stale `full`, which nothing reads. */
  let modeRows: unknown[];
  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    query: jest.fn(async (sql: string, _params?: unknown[]) =>
      /push_mode/.test(sql) ? modeRows : []
    ),
  };
  const pushTokenRepo = { find: jest.fn(), delete: jest.fn(), manager };
  const groupRepo = {
    findOne: jest.fn().mockResolvedValue({ name: 'Secret group', isGroup: true }),
    manager,
  };
  /** The recipient keeps this conversation at `mentions` (`dm_group_members.notifLevel`). */
  const mentionsLevel = () =>
    manager.findOne.mockImplementation(async (entity: unknown) =>
      entity === GroupMember ? { id: 1, notifLevel: 'mentions' } : null
    );
  const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };

  const queued = {
    id: '7c1d2e3f-aaaa-4bbb-8ccc-dddddddddddd',
    recipientId: 'u1',
    deviceId: 'pixel',
    proto: 'AAAA',
    isWelcome: false,
    createdAt: new Date('2026-11-02T10:00:00Z'),
  };
  const send = (silent = false) =>
    (
      service as unknown as { sendFcmForQueued: (...a: unknown[]) => Promise<void> }
    ).sendFcmForQueued(queued, 'trace', G1, 'sender-u2', silent);
  const sent = (i = 0) =>
    fcmSend.mock.calls[i][0] as {
      data?: Record<string, string>;
      apns?: { payload: Record<string, unknown>; headers: Record<string, string> };
    };

  const token = (platform: 'android' | 'ios', capable: boolean) => ({
    id: 1,
    userId: 'u1',
    deviceId: 'pixel',
    token: 'tok',
    platform,
    locale: 'fr',
    wakeVersion: capable ? 1 : 0,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    manager.findOne.mockResolvedValue(null);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    modeRows = [{ push_mode: 'full' }];
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: unusedRepo },
        { provide: getRepositoryToken(GroupMember), useValue: unusedRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: unusedRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: unusedRepo },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsCommitLog), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: unusedRepo },
        { provide: getRepositoryToken(RevokedDevice), useValue: unusedRepo },
        { provide: 'REDIS_CLIENT', useValue: {} },
      ],
    }).compile();
    service = module.get(MessagingService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends an Android wake frame of exactly three fields when both locks are open', async () => {
    pushTokenRepo.find.mockResolvedValue([token('android', true)]);
    await send();
    expect(sent().data).toEqual({ type: 'wake', queuedMessageId: queued.id, silent: 'false' });
    expect(sent().apns).toBeUndefined();
  });

  it('sends an iOS wake alert that names neither the conversation nor the sender', async () => {
    pushTokenRepo.find.mockResolvedValue([token('ios', true)]);
    await send();
    const payload = sent().apns!.payload;
    const serialised = JSON.stringify(payload);
    expect(serialised).not.toContain(G1);
    expect(serialised).not.toContain('Secret group');
    expect(serialised).not.toContain('sender-u2');
    expect(payload).toMatchObject({ type: 'wake', queuedMessageId: queued.id, silent: 'false' });
    const aps = payload.aps as Record<string, unknown>;
    expect(aps['thread-id']).toBeUndefined();
    expect(aps.alert).toEqual({ title: 'Canari', body: 'Nouveau message' });
    expect(sent().apns!.headers['apns-push-type']).toBe('alert');
  });

  it('keeps a silent frame a background push on iOS, as the platform requires', async () => {
    pushTokenRepo.find.mockResolvedValue([token('ios', true)]);
    await send(true);
    expect(sent().apns!.payload).toEqual({
      aps: { 'content-available': 1 },
      type: 'wake',
      queuedMessageId: queued.id,
      silent: 'true',
    });
    expect(sent().apns!.headers['apns-push-type']).toBe('background');
  });

  /** The counter rows the send handed to the record (`push_delivery_daily`), once it has written. */
  const countedRows = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await PUSH_DELIVERY_RECORDER.settled();
    return manager.query.mock.calls
      .filter(([sql]) => /push_delivery_daily/.test(sql as string))
      .map(([, params]) => {
        const [kind, platforms, outcomes, codes, counts] = params as unknown as [
          string,
          string[],
          string[],
          string[],
          number[],
        ];
        return platforms.map((p, i) => `${kind}/${p}/${outcomes[i]}/${codes[i]}=${counts[i]}`);
      })
      .flat();
  };

  it('counts a wake the provider accepted as woken ON TOP of accepted, split visible and silent (reading 4)', async () => {
    pushTokenRepo.find.mockResolvedValue([token('android', true)]);
    await send();
    expect(await countedRows()).toEqual([
      'message/android/accepted/=1',
      'message/android/attempted/=1',
      'message/android/woken/message/visible=1',
    ]);
    manager.query.mockClear();
    await send(true);
    expect(await countedRows()).toContain('message/android/woken/message/silent=1');
  });

  it('never counts a full push as woken', async () => {
    pushTokenRepo.find.mockResolvedValue([token('android', false)]);
    await send();
    expect((await countedRows()).some((row) => row.includes('/woken/'))).toBe(false);
  });

  it('sends a token that never declared a wake NOTHING (no full push exists) and counts it', async () => {
    pushTokenRepo.find.mockResolvedValue([token('android', false)]);
    await send();
    expect(fcmSend).not.toHaveBeenCalled();
    expect(manager.query).not.toHaveBeenCalledWith(expect.stringMatching(/push_mode/));
    expect(await countedRows()).toEqual([
      'message/android/attempted/=1',
      'message/android/failed/wake-undeclared=1',
    ]);
  });

  it('wakes a capable token whatever a stale platform_config row says, and never reads the switch', async () => {
    modeRows = [{ push_mode: 'full' }];
    pushTokenRepo.find.mockResolvedValue([
      token('android', true),
      { ...token('ios', true), id: 2 },
    ]);
    await send();
    expect(fcmSend).toHaveBeenCalledTimes(2);
    expect(sent(0).data?.type).toBe('wake');
    expect(JSON.stringify(sent(1))).not.toContain('Secret group');
    expect(manager.query).not.toHaveBeenCalledWith(expect.stringMatching(/push_mode/));
  });

  it('tells an Android device a frame of a mentions-only conversation must not ring', async () => {
    mentionsLevel();
    pushTokenRepo.find.mockResolvedValue([token('android', true)]);
    await send();
    expect(sent().data).toEqual({
      type: 'wake',
      queuedMessageId: queued.id,
      silent: 'false',
      notifLevel: 'mentions',
    });
  });

  it('describes a frame at fetch time without repeating the decisions the send logged', async () => {
    const logLine = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    mentionsLevel();
    const input = await service.describeQueuedFrame(
      queued as never,
      G1,
      'sender-u2',
      false,
      'wake-trace',
      'fetch'
    );
    expect(input.mentionsOnly).toBe(true);
    expect(logLine).not.toHaveBeenCalledWith(expect.stringContaining('level=mentions'));

    mentionsLevel();
    await service.describeQueuedFrame(queued as never, G1, 'sender-u2', false, 'send-trace');
    expect(logLine).toHaveBeenCalledWith(expect.stringContaining('level=mentions'));
  });

  describe('a reaction notice (the sender named this account, the device composes the sentence)', () => {
    const notice = { ...queued, reactionNotice: true };
    const sendNotice = () =>
      (
        service as unknown as { sendFcmForQueued: (...a: unknown[]) => Promise<void> }
      ).sendFcmForQueued(notice, 'trace', G1, 'sender-u2', false);
    const at = (wakeVersion: number, deviceId: string) => ({
      ...token('android', true),
      id: wakeVersion + 10,
      deviceId,
      wakeVersion,
    });

    it('wakes a device that composes it visibly, and a device below that version silent', async () => {
      pushTokenRepo.find.mockResolvedValue([at(3, 'new-phone'), at(2, 'old-phone')]);
      await sendNotice();
      expect(sent(0).data?.silent).toBe('false');
      expect(sent(1).data?.silent).toBe('true');
    });

    it('never puts a reaction marker in the wake Google and Apple see', async () => {
      pushTokenRepo.find.mockResolvedValue([at(3, 'new-phone')]);
      await sendNotice();
      expect(JSON.stringify(sent(0))).not.toMatch(/reaction/i);
    });

    it('says it is a reaction in the private fetch answer, and ignores the Messages switch', async () => {
      manager.findOne.mockImplementation(async (entity: unknown) =>
        entity === NotificationPreference ? { disabledCategories: ['messages'] } : null
      );
      const input = await service.describeQueuedFrame(
        notice as never,
        G1,
        'sender-u2',
        false,
        'wake-trace',
        'fetch'
      );
      expect(input.silent).toBe(false);
      expect(input.reactionNotice).toBe(true);
      expect(buildPushDataFields(input).reactionNotice).toBe('true');
    });

    it('leaves an ordinary frame without the marker, and a Messages-off recipient silent', async () => {
      manager.findOne.mockImplementation(async (entity: unknown) =>
        entity === NotificationPreference ? { disabledCategories: ['messages'] } : null
      );
      const input = await service.describeQueuedFrame(
        queued as never,
        G1,
        'sender-u2',
        false,
        'wake-trace',
        'fetch'
      );
      expect(input.silent).toBe(true);
      expect(buildPushDataFields({ ...input, silent: false }).reactionNotice).toBeUndefined();
    });
  });
});
