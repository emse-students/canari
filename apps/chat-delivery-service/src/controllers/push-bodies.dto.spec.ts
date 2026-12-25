import { BadRequestException, type Type } from '@nestjs/common';
import { parseBody } from '../testing/bodyPipe';
import {
  AcquireAddLockPushBodyDto,
  BLIND_BANNER_MISSING_MAX,
  BlindBannerBodyDto,
  ChannelReadPushBodyDto,
  CommitsPushBodyDto,
  KeyGroupBasePushBodyDto,
  KeyGroupJoinPushBodyDto,
  MailCheckBodyDto,
  MembershipActivePushBodyDto,
  PUSH_OPAQUE_MAX,
  PushUnavailableBodyDto,
  RefreshPushTokenBodyDto,
  RegisterPushTokenBodyDto,
  ReleaseAddLockPushBodyDto,
  SendMessagePushBodyDto,
  SendWelcomeAndCommitPushBodyDto,
} from './push-bodies.dto';

/**
 * The `mls/push/*` bodies, as the three callers send them (web client, Android service, iOS
 * extension and app): each real shape is accepted whole, a stray key is a 400, and each bounded
 * field has a cap.
 */
const ids = { userId: 'u1', deviceId: 'd1', groupId: 'g1' };

const accepted: Array<[string, Type<object>, Record<string, unknown>]> = [
  ['unavailable', PushUnavailableBodyDto, { deviceId: 'd1', platform: 'ios', reason: 'no-token' }],
  [
    'blind-banner',
    BlindBannerBodyDto,
    {
      userId: 'u1',
      deviceId: 'd1',
      channelId: 'c1',
      platform: 'android',
      missing: ['key'],
      held: false,
      refused: 'x',
    },
  ],
  ['channel-read', ChannelReadPushBodyDto, { userId: 'u1', deviceId: 'd1', channelId: 'c', at: 5 }],
  [
    'register',
    RegisterPushTokenBodyDto,
    {
      token: 't',
      deviceId: 'd1',
      platform: 'ios',
      voipToken: null,
      locale: 'fr',
      wake: true,
      wakeVersion: 2,
      groupCallVersion: 1,
    },
  ],
  ['mail-check', MailCheckBodyDto, { deviceId: 'd1', subscribed: true }],
  ['refresh-token', RefreshPushTokenBodyDto, { userId: 'u1', deviceId: 'd1', token: 't' }],
  [
    'refresh-token voip',
    RefreshPushTokenBodyDto,
    { userId: 'u1', deviceId: 'd1', voipToken: 'ab' },
  ],
  ['membership-active', MembershipActivePushBodyDto, ids],
  ['acquire-add-lock', AcquireAddLockPushBodyDto, ids],
  ['key-group-base', KeyGroupBasePushBodyDto, ids],
  ['release-add-lock', ReleaseAddLockPushBodyDto, { ...ids, token: 'tk', owed: false }],
  [
    'send-welcome-and-commit',
    SendWelcomeAndCommitPushBodyDto,
    {
      ...ids,
      targetUserId: 'u2',
      targetDeviceId: 'd2',
      welcomePayload: 'AAAA',
      ratchetTreePayload: null,
      commitPayload: 'BBBB',
      baseEpoch: 3,
      groupInfo: 'CCCC',
    },
  ],
  ['commits', CommitsPushBodyDto, { ...ids, sinceEpoch: 2 }],
  [
    'key-group-join',
    KeyGroupJoinPushBodyDto,
    { ...ids, baseEpoch: 1, proto: 'AAAA', groupInfo: 'BBBB' },
  ],
  [
    'send',
    SendMessagePushBodyDto,
    { ...ids, proto: 'AAAA', messageId: 'm1', silent: false, durable: true },
  ],
];

describe('mls/push request bodies', () => {
  it.each(accepted)('%s: the real body is accepted whole', async (_name, cls, body) => {
    const out = await parseBody(cls, body);
    expect(out).toMatchObject(body);
  });

  it.each(accepted)('%s: a stray key is a 400', async (_name, cls, body) => {
    await expect(parseBody(cls, { ...body, stray: 1 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a stray key on an otherwise empty body', async () => {
    await expect(parseBody(MailCheckBodyDto, { stray: 1 })).rejects.toBeInstanceOf(
      BadRequestException
    );
  });

  it('caps the opaque payloads and the blind-banner term list', async () => {
    const big = 'A'.repeat(PUSH_OPAQUE_MAX + 1);
    await expect(parseBody(SendMessagePushBodyDto, { ...ids, proto: big })).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      parseBody(SendWelcomeAndCommitPushBodyDto, { ...ids, welcomePayload: big })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(KeyGroupJoinPushBodyDto, { ...ids, groupInfo: big })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(BlindBannerBodyDto, {
        missing: Array.from({ length: BLIND_BANNER_MISSING_MAX + 1 }, () => 'k'),
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseBody(MembershipActivePushBodyDto, { ...ids, userId: 'u'.repeat(2000) })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('leaves a wrong type to the handler (its typed 400), not to the pipe', async () => {
    await expect(parseBody(MailCheckBodyDto, { subscribed: 'yes' })).resolves.toBeDefined();
    await expect(parseBody(CommitsPushBodyDto, { ...ids, sinceEpoch: 'x' })).resolves.toBeDefined();
  });
});
