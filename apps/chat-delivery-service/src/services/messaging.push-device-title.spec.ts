/// <reference types="jest" />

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
import { CONTENT_FREE_CHANNEL_TITLE } from '../utils/app-version';

const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));

/**
 * E2c PR 2 (sealed community state): a salon push that asks for the device-composed title
 * (`composeTitleFrom`) names the channel by id only to a device KNOWN to run a build that composes
 * it, and is sent exactly as the caller built it to every other device. Asserted on what reaches FCM.
 */
describe('MessagingService - the device-composed salon title', () => {
  let service: MessagingService;
  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    query: jest.fn().mockResolvedValue([]),
  };
  const pushTokenRepo = { find: jest.fn(), delete: jest.fn(), manager };
  const groupRepo = { findOne: jest.fn(), manager };
  const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };
  const named = {
    type: 'channel',
    channelId: 'c1',
    channelName: 'general',
    workspaceName: 'BDE',
    senderId: 's',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    pushTokenRepo.find.mockResolvedValue([
      { id: 1, userId: 'u1', deviceId: 'new', token: 't-new', platform: 'android' },
      { id: 2, userId: 'u1', deviceId: 'old', token: 't-old', platform: 'android' },
      { id: 3, userId: 'u1', deviceId: 'blank', token: 't-blank', platform: 'android' },
    ]);
    unusedRepo.find.mockResolvedValue([
      { userId: 'u1', deviceId: 'new', deviceAppVersion: '1.13.0' },
      { userId: 'u1', deviceId: 'old', deviceAppVersion: '1.12.2' },
    ]);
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

  const messageTo = (token: string): { data: Record<string, string>; notification?: unknown } =>
    (
      fcmSend.mock.calls.map((c) => c[0]) as Array<{
        token: string;
        data: Record<string, string>;
        notification?: unknown;
      }>
    ).find((m) => m.token === token)!;

  const sentTo = (token: string): Record<string, string> =>
    (
      fcmSend.mock.calls.map(
        (c) => c[0] as { token: string; data: Record<string, string> }
      ) as Array<{
        token: string;
        data: Record<string, string>;
      }>
    ).find((m) => m.token === token)!.data;

  it('sends the channel id only to a device that composes, the names to the rest, and never forwards the instruction', async () => {
    const r = await service.sendPushToUser('u1', 'BDE - #general', '', {
      ...named,
      composeTitleFrom: '1.13.0',
    });
    expect(r).toEqual({ sent: 3, failed: 0 });
    // The build lookup is one read, scoped to this account and exactly its devices.
    expect(unusedRepo.find).toHaveBeenCalledTimes(1);
    const where = unusedRepo.find.mock.calls[0][0].where as {
      userId: string;
      deviceId: { _value: string[] };
    };
    expect(where.userId).toBe('u1');
    expect(where.deviceId._value).toEqual(['new', 'old', 'blank']);
    expect(sentTo('t-new')).toMatchObject({ type: 'channel', channelId: 'c1', senderId: 's' });
    expect(sentTo('t-new')).not.toHaveProperty('workspaceName');
    expect(sentTo('t-new')).not.toHaveProperty('channelName');
    expect(sentTo('t-old')).toMatchObject({ workspaceName: 'BDE', channelName: 'general' });
    // An unknown build is not known to compose: it keeps the names.
    expect(sentTo('t-blank')).toMatchObject({ workspaceName: 'BDE', channelName: 'general' });
    expect(JSON.stringify(fcmSend.mock.calls)).not.toContain('composeTitleFrom');
    expect(JSON.stringify(messageTo('t-new'))).toContain(CONTENT_FREE_CHANNEL_TITLE);
    expect(JSON.stringify(messageTo('t-new'))).not.toContain('BDE');
    expect(JSON.stringify(messageTo('t-old'))).toContain('BDE - #general');
    expect(JSON.stringify(messageTo('t-blank'))).toContain('BDE - #general');
  });

  it('keeps the names for a pre-release of the floor and for iOS, whose reader is not shipped', async () => {
    pushTokenRepo.find.mockResolvedValue([
      { id: 1, userId: 'u1', deviceId: 'alpha', token: 't-alpha', platform: 'android' },
      { id: 2, userId: 'u1', deviceId: 'ios', token: 't-ios', platform: 'ios' },
    ]);
    unusedRepo.find.mockResolvedValue([
      { userId: 'u1', deviceId: 'alpha', deviceAppVersion: '1.13.0-alpha.2' },
      { userId: 'u1', deviceId: 'ios', deviceAppVersion: '1.13.0' },
    ]);
    await service.sendPushToUser('u1', 'BDE - #general', '', {
      ...named,
      composeTitleFrom: '1.13.0',
    });
    // An iOS message carries its fields in the APNs payload: read the whole message.
    for (const t of ['t-alpha', 't-ios']) {
      const wire = JSON.stringify(messageTo(t));
      expect(wire).toContain('BDE');
      expect(wire).toContain('general');
    }
  });

  it('names no community or salon in the title a composing Android device is sent', async () => {
    pushTokenRepo.find.mockResolvedValue([
      { id: 1, userId: 'u1', deviceId: 'new', token: 't-new', platform: 'android' },
    ]);
    await service.sendPushToUser('u1', 'BDE - #general', '', {
      ...named,
      composeTitleFrom: '1.13.0',
    });
    const wire = JSON.stringify(fcmSend.mock.calls);
    expect(wire).not.toContain('BDE');
    expect(wire).not.toContain('general');
    expect(wire).toContain(CONTENT_FREE_CHANNEL_TITLE);
  });

  it('is OFF without the instruction: every device is sent what the caller built', async () => {
    const r = await service.sendPushToUser('u1', 'BDE - #general', '', { ...named });
    expect(r).toEqual({ sent: 3, failed: 0 });
    for (const t of ['t-new', 't-old', 't-blank']) {
      expect(sentTo(t)).toMatchObject({ workspaceName: 'BDE', channelName: 'general' });
    }
  });
});
