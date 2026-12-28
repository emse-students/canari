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
import { storeEnvelopes } from '../utils/push-envelope';
import { COMPOSED_TITLES_VERSION, CONTENT_FREE_PUSH_TITLE } from '../utils/device-composed-titles';

const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));
jest.mock('../utils/push-envelope', () => ({ storeEnvelopes: jest.fn() }));
const store = storeEnvelopes as jest.MockedFunction<typeof storeEnvelopes>;

const CHANNEL_PUSH = {
  type: 'channel',
  channelId: 'c1',
  channelName: 'general',
  workspaceName: 'BDE',
};
const TITLE = 'BDE - #general';

/**
 * Sealed names E2c, the server half: a device whose stated capability composes the channel title
 * itself is stored a content-free title and no names; an older or unknown build, and every push while
 * the switch is closed, is stored exactly what it was. Every push is a wake since 2026-12-27, so what
 * is asserted is the envelope each device FETCHES, through the real service.
 */
describe('MessagingService - device-composed push titles (E2c)', () => {
  let service: MessagingService;
  /** deviceId -> the capability it stated; a device absent from it has no key package row. */
  let stated: Record<string, number>;

  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    query: jest.fn().mockResolvedValue([]),
  };
  const pushTokenRepo = { find: jest.fn(), delete: jest.fn(), manager };
  const keyPackageRepo = { find: jest.fn(), findOne: jest.fn() };
  const groupRepo = { findOne: jest.fn(), manager };
  const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };

  const token = (id: string, deviceId: string) => ({
    id,
    userId: 'u1',
    deviceId,
    token: `tok-${id}`,
    platform: 'android',
    locale: null,
    wakeVersion: 2,
  });

  /** The title and data each device's envelope holds (what its wake fetches), by token. */
  const sentData = (): Record<string, Record<string, string>> => {
    const out: Record<string, Record<string, string>> = {};
    for (const [, , deviceIds, content] of store.mock.calls) {
      for (const deviceId of deviceIds) {
        const tokenName = { new: 'tok-a', old: 'tok-b', ghost: 'tok-c' }[deviceId] as string;
        out[tokenName] = { ...content.data, title: content.title };
      }
    }
    return out;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    store.mockImplementation(async (_m, _u, deviceIds) => ({
      ids: new Map(deviceIds.map((d) => [d, `env-${d}`])),
      notWoken: new Map(),
    }));
    delete process.env.PUSH_DEVICE_COMPOSED_TITLES;
    stated = {};
    pushTokenRepo.find.mockResolvedValue([
      token('a', 'new'),
      token('b', 'old'),
      token('c', 'ghost'),
    ]);
    keyPackageRepo.find.mockImplementation(async () =>
      Object.entries(stated).map(([deviceId, composedTitlesVersion]) => ({
        userId: 'u1',
        deviceId,
        deviceAppVersion: '1.12.3',
        composedTitlesVersion,
      }))
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(Group), useValue: groupRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: unusedRepo },
        { provide: getRepositoryToken(GroupMember), useValue: unusedRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: keyPackageRepo },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: unusedRepo },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsCommitLog), useValue: unusedRepo },
        { provide: getRepositoryToken(MlsGroupInfo), useValue: unusedRepo },
        { provide: getRepositoryToken(RevokedDevice), useValue: unusedRepo },
        { provide: 'REDIS_CLIENT', useValue: {} },
      ],
    }).compile();
    service = module.get(MessagingService);
    stated = { new: COMPOSED_TITLES_VERSION, old: 0 };
  });

  afterAll(() => {
    delete process.env.PUSH_DEVICE_COMPOSED_TITLES;
  });

  it('switch on: a device stating 1 gets no names, one stating 0 and one with no key package keep them', async () => {
    process.env.PUSH_DEVICE_COMPOSED_TITLES = '1';
    await service.sendPushToUser('u1', TITLE, 'hello', { ...CHANNEL_PUSH });
    const sent = sentData();
    expect(sent['tok-a'].title).toBe(CONTENT_FREE_PUSH_TITLE);
    expect(sent['tok-a'].workspaceName).toBeUndefined();
    expect(sent['tok-a'].channelName).toBeUndefined();
    expect(sent['tok-a'].channelId).toBe('c1');
    for (const t of ['tok-b', 'tok-c']) {
      expect(sent[t].title).toBe(TITLE);
      expect(sent[t].workspaceName).toBe('BDE');
      expect(sent[t].channelName).toBe('general');
    }
  });

  it('switch off (the default): every device is sent exactly what it was', async () => {
    await service.sendPushToUser('u1', TITLE, 'hello', { ...CHANNEL_PUSH });
    for (const m of Object.values(sentData())) {
      expect(m.title).toBe(TITLE);
      expect(m.workspaceName).toBe('BDE');
      expect(m.channelName).toBe('general');
    }
    expect(keyPackageRepo.find).not.toHaveBeenCalled();
  });

  it('switch on: a push that names no community or salon is untouched and reads no build', async () => {
    process.env.PUSH_DEVICE_COMPOSED_TITLES = '1';
    await service.sendPushToUser('u1', 'Alice', 'hi', { type: 'social', contentKey: 'x' });
    for (const m of Object.values(sentData())) expect(m.title).toBe('Alice');
    expect(keyPackageRepo.find).not.toHaveBeenCalled();
  });

  it('a device stating 1 gets no names whatever its version string says (the statement decides)', async () => {
    process.env.PUSH_DEVICE_COMPOSED_TITLES = '1';
    stated = { new: 0, old: COMPOSED_TITLES_VERSION };
    await service.sendPushToUser('u1', TITLE, 'hello', { ...CHANNEL_PUSH });
    expect(sentData()['tok-b'].workspaceName).toBeUndefined();
    expect(sentData()['tok-a'].workspaceName).toBe('BDE');
  });

  it('shares ONE registry read with the version floor when both apply', async () => {
    process.env.PUSH_DEVICE_COMPOSED_TITLES = '1';
    await service.sendPushToUser('u1', TITLE, 'hello', { ...CHANNEL_PUSH, minAppVersion: '1.0.0' });
    expect(keyPackageRepo.find).toHaveBeenCalledTimes(1);
  });

  it('only the exact value 1 opens the switch', async () => {
    process.env.PUSH_DEVICE_COMPOSED_TITLES = 'true';
    await service.sendPushToUser('u1', TITLE, 'hello', { ...CHANNEL_PUSH });
    expect(sentData()['tok-a'].workspaceName).toBe('BDE');
  });
});
