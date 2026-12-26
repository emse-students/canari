/// <reference types="jest" />
import { BadRequestException } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  PruneDevicePrekeysBodyDto,
  RegisterDeviceBodyDto,
  RegisterPrekeysBodyDto,
  UpdateDeviceMetadataBodyDto,
} from './devices-bodies.dto';
import { CreateGroupBodyDto, SetGroupImageBodyDto } from './groups-bodies.dto';
import { AcquireAddLockBodyDto, ReleaseAddLockBodyDto } from './locks-bodies.dto';
import {
  GroupCallsBodyDto,
  GroupLevelBodyDto,
  PutNotificationPreferencesBodyDto,
} from './notification-preferences-bodies.dto';

const state = {
  permission: 'granted',
  enabled: true,
  channels: { messages: 'high', posts: 'low' },
};

const accepted: Array<[string, new () => object, Record<string, unknown>]> = [
  [
    'register-device',
    RegisterDeviceBodyDto,
    {
      userId: 'u',
      deviceId: 'd',
      keyPackage: 'AAAA',
      notAfter: '2027-01-01T00:00:00.000Z',
      deviceName: 'n',
      deviceOs: 'android',
      deviceAppVersion: '1.0.0',
      pushOutcome: 'registered',
      notificationState: state,
      selfConversationVersion: 1,
      composedTitlesVersion: 1,
    },
  ],
  [
    'prekeys',
    RegisterPrekeysBodyDto,
    { userId: 'u', deviceId: 'd', keyPackages: [{ keyPackage: 'AAAA', notAfter: '2027-01-01' }] },
  ],
  ['metadata', UpdateDeviceMetadataBodyDto, { deviceName: 'n', notificationState: state }],
  ['prune', PruneDevicePrekeysBodyDto, { ids: ['a', 'b'] }],
  [
    'create group',
    CreateGroupBodyDto,
    {
      name: 'a::b',
      createdBy: 'u',
      isGroup: false,
      creatorDeviceId: 'd',
      kind: 'self',
      replaceUnheld: true,
    },
  ],
  ['group image', SetGroupImageBodyDto, { mediaId: null }],
  ['add-lock acquire', AcquireAddLockBodyDto, { groupId: 'g', deviceId: 'd' }],
  [
    'add-lock release',
    ReleaseAddLockBodyDto,
    { groupId: 'g', deviceId: 'd', token: 't', owed: true },
  ],
  ['group calls', GroupCallsBodyDto, { allowed: true }],
  ['group level', GroupLevelBodyDto, { level: 'mentions' }],
  ['preferences', PutNotificationPreferencesBodyDto, { disabled: ['a'], enabled: [] }],
];

describe('device, group, lock and notification-preference request bodies', () => {
  it.each(accepted)('%s: the real client shape is accepted, values kept', async (_n, cls, body) => {
    expect(await parseBody(cls as never, body)).toMatchObject(body);
  });

  it.each(accepted)('%s: a stray key is a 400', async (_n, cls, body) => {
    await expect(parseBody(cls as never, { ...body, extra: 1 })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('refuses a stray key of a prekey entry', async () => {
    await expect(
      parseBody(RegisterPrekeysBodyDto, { keyPackages: [{ keyPackage: 'A', extra: 1 }] })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('caps the KeyPackage strings and the id and prekey arrays, and leaves wrong types to the handler', async () => {
    const huge = 'A'.repeat(40000);
    await expect(parseBody(RegisterDeviceBodyDto, { keyPackage: huge })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      parseBody(RegisterPrekeysBodyDto, { keyPackages: [{ keyPackage: huge }] })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(RegisterPrekeysBodyDto, {
        keyPackages: Array.from({ length: 201 }, () => ({ keyPackage: 'A' })),
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(PruneDevicePrekeysBodyDto, { ids: Array.from({ length: 201 }, () => 'a') })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(PutNotificationPreferencesBodyDto, {
        disabled: Array.from({ length: 501 }, () => 'a'),
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(parseBody(PruneDevicePrekeysBodyDto, { ids: 'x' })).resolves.toBeDefined();
    await expect(parseBody(RegisterDeviceBodyDto, { keyPackage: 5 })).resolves.toBeDefined();
  });
});
