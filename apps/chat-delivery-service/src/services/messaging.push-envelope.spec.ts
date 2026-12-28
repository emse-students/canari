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
import { storeEnvelopes } from '../utils/push-envelope';
import { PUSH_DELIVERY_RECORDER } from '../utils/push-delivery-records';

const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));
jest.mock('../utils/push-envelope', () => ({ storeEnvelopes: jest.fn() }));
const store = storeEnvelopes as jest.MockedFunction<typeof storeEnvelopes>;

const E1 = '11111111-2222-4333-8444-555555555555';
const E2 = '66666666-7777-4888-8999-aaaaaaaaaaaa';

/**
 * THE ENVELOPE WAKE (content-free push WP-W3, docs/wiki/protocols/content-free-push.md section
 * 3.2), asserted on what reaches FCM through the real `sendPushToUser`: one lock (the token's
 * `wakeVersion >= 2`; the estate switch is gone, owner 2026-12-24), the push stored before the wake leaves,
 * a wake naming nothing, and no full push in place of a wake that could not be prepared.
 */
describe('MessagingService - the envelope wake', () => {
  let service: MessagingService;
  /** What `SELECT push_mode FROM platform_config` would answer: a stale `full`, which nothing reads. */
  let modeRows: unknown[] | Error;
  let errorLog: jest.SpyInstance;
  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    query: jest.fn(async (sql: string, _params?: unknown[]) => {
      if (!/push_mode/.test(sql)) return [];
      if (modeRows instanceof Error) throw modeRows;
      return modeRows;
    }),
  };
  const pushTokenRepo = { find: jest.fn(), delete: jest.fn(), manager };
  const unusedRepo = { find: jest.fn(), findOne: jest.fn(), delete: jest.fn(), save: jest.fn() };

  const token = (
    id: string,
    deviceId: string,
    platform: 'android' | 'ios',
    wakeVersion: number
  ) => ({
    id,
    userId: 'u1',
    deviceId,
    token: `tok-${deviceId}`,
    platform,
    locale: 'fr',
    wakeVersion,
  });

  const salon = {
    type: 'channel',
    channelId: 'c-1',
    channelName: 'secret-salon',
    workspaceName: 'Secret community',
    senderId: 'u-2',
  };
  const inline = { ciphertext: 'CIPHER', seedFrame: 'SEED' };
  const pushSalon = () =>
    service.sendPushToUser('u1', 'Secret community - #secret-salon', '', salon, inline);
  /** The `push_delivery_daily` rows the send handed to the record, once written. */
  const countedRows = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await PUSH_DELIVERY_RECORDER.settled();
    return manager.query.mock.calls
      .filter(([sql]) => /push_delivery_daily/.test(sql as string))
      .flatMap(([, params]) => {
        const [kind, platforms, outcomes, codes, counts] = params as unknown as [
          string,
          string[],
          string[],
          string[],
          number[],
        ];
        return platforms.map((p, i) => `${kind}/${p}/${outcomes[i]}/${codes[i]}=${counts[i]}`);
      });
  };
  const sent = (i = 0) =>
    fcmSend.mock.calls[i][0] as {
      token: string;
      data?: Record<string, string>;
      android?: Record<string, unknown>;
      apns?: { payload: Record<string, unknown>; headers: Record<string, string> };
    };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    modeRows = [{ push_mode: 'full' }];
    store.mockImplementation(async (_m, _u, deviceIds) => {
      const ids = [E1, E2];
      return { ids: new Map(deviceIds.map((d, i) => [d, ids[i]])), notWoken: new Map() };
    });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MessagingService,
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(Group), useValue: unusedRepo },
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

  it('stores the push, then sends Android a wake of exactly three fields', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    await expect(pushSalon()).resolves.toEqual({ sent: 1, failed: 0 });
    expect(store).toHaveBeenCalledWith(
      manager,
      'u1',
      ['pixel'],
      { title: 'Secret community - #secret-salon', body: '', data: salon, inline },
      expect.anything(),
      expect.any(String)
    );
    expect(store.mock.invocationCallOrder[0]).toBeLessThan(fcmSend.mock.invocationCallOrder[0]);
    expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'false' });
    expect(sent().android).toEqual({ priority: 'high' });
    expect(sent().apns).toBeUndefined();
  });

  it('sends iOS an alert that names neither the salon, the community nor the author', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'iphone', 'ios', 2)]);
    await pushSalon();
    const serialised = JSON.stringify(sent().apns);
    for (const secret of ['secret-salon', 'Secret community', 'u-2', 'c-1', 'CIPHER', 'SEED']) {
      expect(serialised).not.toContain(secret);
    }
    const aps = sent().apns!.payload.aps as Record<string, unknown>;
    expect(aps.alert).toEqual({ title: 'Canari', body: 'Nouveau message' });
    expect(aps['thread-id']).toBeUndefined();
    expect(sent().apns!.payload).toMatchObject({ type: 'wake', envelopeId: E1, silent: 'false' });
  });

  it("keeps a REACTION's collapse id on the iOS wake - and never a post's, which names the post", async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'iphone', 'ios', 2)]);
    await service.sendPushToUser('u1', 'Peer', 'b', {
      type: 'social',
      reaction: 'true',
      groupId: 'grp-1',
      collapseId: '1354250138',
    });
    expect(sent(0).apns!.headers['apns-collapse-id']).toBe('1354250138');
    await service.sendPushToUser('u1', 'BDE', 'b', {
      type: 'social',
      postId: 'p-1',
      collapseId: 'post_activity_p-1',
    });
    expect(sent(1).apns!.headers['apns-collapse-id']).toBeUndefined();
    expect(JSON.stringify(sent(1).apns)).not.toContain('p-1');
  });

  it('keeps a salon read a silent background wake', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'iphone', 'ios', 2)]);
    await service.sendPushToUser('u1', 'secret-salon', '', {
      type: 'channel_read',
      channelId: 'c-1',
    });
    expect(sent().apns!.payload).toEqual({
      aps: { 'content-available': 1 },
      type: 'wake',
      envelopeId: E1,
      silent: 'true',
    });
    expect(sent().apns!.headers['apns-push-type']).toBe('background');
  });

  it('sends a binary below version 2 NOTHING - no full push exists any more - and counts it', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 1)]);
    await expect(pushSalon()).resolves.toEqual({ sent: 0, failed: 0 });
    expect(fcmSend).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(manager.query).not.toHaveBeenCalledWith(expect.stringMatching(/push_mode/));
    // It declared the MLS wake (version 1): its own reason, never `wake-undeclared`.
    expect(await countedRows()).toEqual([
      'social/android/attempted/=1',
      'social/android/failed/wake-v1-only=1',
    ]);
  });

  it('counts a binary that declared NO wake under wake-undeclared, apart from a version-1 one', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 0)]);
    await expect(pushSalon()).resolves.toEqual({ sent: 0, failed: 0 });
    expect(fcmSend).not.toHaveBeenCalled();
    expect(await countedRows()).toEqual([
      'social/android/attempted/=1',
      'social/android/failed/wake-undeclared=1',
    ]);
  });

  it.each([
    ['android', 'pixel'],
    ['ios', 'iphone'],
  ] as const)(
    'sends an UNTRACED push to %s only the fixed neutral words, whatever title and body the caller sent',
    async (platform, deviceId) => {
      pushTokenRepo.find.mockResolvedValue([token('t1', deviceId, platform, 2)]);
      await expect(
        service.sendPushToUser('u1', 'Secret community - #secret-salon', 'secret-salon says hi', {
          type: 'social',
          contentKey: 'social_comment',
          untraced: 'true',
        })
      ).resolves.toEqual({ sent: 1, failed: 0 });
      const serialised = JSON.stringify(fcmSend.mock.calls[0][0]);
      for (const secret of ['secret-salon', 'Secret community', 'says hi']) {
        expect(serialised).not.toContain(secret);
      }
      expect(serialised).toContain('Nouvelle activité');
    }
  );

  it('wakes a version-2 binary whatever a stale platform_config row says', async () => {
    modeRows = [{ push_mode: 'full' }];
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    await pushSalon();
    expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'false' });
    expect(store).toHaveBeenCalledTimes(1);
    expect(manager.query).not.toHaveBeenCalledWith(expect.stringMatching(/push_mode/));
  });

  it('wakes the capable device and sends nothing to the other, in one send', async () => {
    pushTokenRepo.find.mockResolvedValue([
      token('t1', 'pixel', 'android', 2),
      token('t2', 'old-iphone', 'ios', 1),
    ]);
    await expect(pushSalon()).resolves.toEqual({ sent: 1, failed: 0 });
    expect(store.mock.calls[0][2]).toEqual(['pixel']);
    expect(fcmSend).toHaveBeenCalledTimes(1);
    expect(sent(0).data).toEqual({ type: 'wake', envelopeId: E1, silent: 'false' });
  });

  it('sends a capable device NOTHING when its envelope cannot be stored - never the full push', async () => {
    store.mockRejectedValue(new Error('FK violation'));
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    await expect(pushSalon()).resolves.toEqual({ sent: 0, failed: 1 });
    expect(fcmSend).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('[PUSH_ENVELOPE]'));
    // A withheld wake is a fallback: it is COUNTED, not only logged.
    expect(await countedRows()).toEqual([
      'social/android/attempted/=1',
      'social/android/failed/envelope-not-stored=1',
    ]);
  });

  it('does not wake a device whose new envelope the cap evicted at once, and calls it no failure', async () => {
    store.mockResolvedValue({ ids: new Map(), notWoken: new Map([['pixel', 'evicted']]) });
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    await expect(
      service.sendPushToUser('u1', 'x', '', { type: 'channel_read', channelId: 'c-1' })
    ).resolves.toEqual({ sent: 0, failed: 0 });
    expect(fcmSend).not.toHaveBeenCalled();
  });

  it("wakes the account's other devices when one registration went since it was read", async () => {
    store.mockResolvedValue({
      ids: new Map([['tablet', E2]]),
      notWoken: new Map([['pixel', 'registration-gone']]),
    });
    pushTokenRepo.find.mockResolvedValue([
      token('t1', 'pixel', 'android', 2),
      token('t2', 'tablet', 'android', 2),
    ]);
    await expect(pushSalon()).resolves.toEqual({ sent: 1, failed: 0 });
    expect(fcmSend).toHaveBeenCalledTimes(1);
    expect(sent().token).toBe('tok-tablet');
    expect(sent().data).toEqual({ type: 'wake', envelopeId: E2, silent: 'false' });
  });

  it('stores nothing for a push its category refuses', async () => {
    manager.findOne.mockResolvedValueOnce({ disabledCategories: ['posts'] });
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    await service.sendPushToUser('u1', 't', 'b', {
      type: 'social',
      contentKey: 'social_association_post',
    });
    expect(store).not.toHaveBeenCalled();
    expect(fcmSend).not.toHaveBeenCalled();
  });

  describe('the welcome-request-pending wake (WP-W3b)', () => {
    const GROUP = '00000000-0000-4000-8000-00000000c0a5';
    const welcome = {
      type: 'welcome_request_pending',
      groupId: GROUP,
      requesterUserId: 'req-user',
      requesterDeviceId: 'req-device',
    };
    const wakeMembers = () =>
      (
        service as unknown as {
          sendFcmWelcomeRequestPending: (
            g: string,
            m: string[],
            r: string,
            t: string
          ) => Promise<void>;
        }
      ).sendFcmWelcomeRequestPending(
        GROUP,
        ['u1:pixel', 'u2:tablet', 'req-user:req-device', 'req-user:req-phone'],
        'req-user:req-device',
        'trace'
      );
    const named = (i = 0) => {
      const serialised = JSON.stringify(sent(i));
      return [GROUP, 'req-user', 'req-device', 'welcome_request_pending'].filter((id) =>
        serialised.includes(id)
      );
    };
    const of = (t: ReturnType<typeof token>, userId: string) => ({ ...t, userId });
    const lines = (level: 'log' | 'warn' | 'debug') =>
      (Logger.prototype[level] as unknown as jest.SpyInstance).mock.calls.map(([m]) => String(m));
    /** Every line this send's caller wrote about one device, at any level. */
    const callerLinesAbout = (deviceId: string) =>
      (['log', 'warn', 'debug'] as const)
        .flatMap(lines)
        .filter((m) => m.startsWith('[WELCOME_REQ]') && m.includes(`device=${deviceId} `));

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    });
    const modeReads = () =>
      manager.query.mock.calls.filter(([sql]) => /push_mode/.test(String(sql))).length;

    it('stores the four fields, then sends Android a silent wake naming nobody', async () => {
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await wakeMembers();
      expect(store).toHaveBeenCalledWith(
        manager,
        'u1',
        ['pixel'],
        { title: '', body: '', data: welcome, inline: {} },
        expect.anything(),
        'trace'
      );
      expect(store.mock.invocationCallOrder[0]).toBeLessThan(fcmSend.mock.invocationCallOrder[0]);
      expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'true' });
      expect(sent().android).toEqual({ priority: 'high', ttl: 3_600_000 });
      expect(sent().apns).toBeUndefined();
      expect(named()).toEqual([]);
    });

    it.each(['wake', 'full'])(
      'never sends an iOS token anything, whatever its version, with the switch at %s',
      async (pushMode) => {
        modeRows = [{ push_mode: pushMode }];
        pushTokenRepo.find.mockResolvedValue([
          token('t1', 'iphone', 'ios', 2),
          token('t2', 'old-iphone', 'ios', 1),
          token('t3', 'older-iphone', 'ios', 0),
        ]);
        await wakeMembers();
        expect(fcmSend).not.toHaveBeenCalled();
        expect(store).not.toHaveBeenCalled();
        expect(modeReads()).toBe(0);
        // A fixed decision, so debug: an INFO line on nearly every welcome request is noise.
        expect(lines('debug')).toContainEqual(
          expect.stringContaining('3 iOS token(s) not sent welcome_request_pending')
        );
        expect(lines('log').filter((m) => m.includes('iOS token'))).toEqual([]);
      }
    );

    it("never sends the requester's own device, and still sends the requester's other one", async () => {
      pushTokenRepo.find.mockResolvedValue([
        of(token('t1', 'req-device', 'android', 1), 'req-user'),
        of(token('t2', 'req-phone', 'android', 1), 'req-user'),
      ]);
      await wakeMembers();
      expect(fcmSend).toHaveBeenCalledTimes(1);
      expect(sent().token).toBe('tok-req-phone');
      expect(lines('debug')).toContainEqual(
        expect.stringContaining("requester's own device not sent")
      );
    });

    it('sends an Android binary below version 2 the full push, and reads neither switch nor envelope', async () => {
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 1)]);
      await wakeMembers();
      expect(sent()).toEqual({
        token: 'tok-pixel',
        data: welcome,
        android: { priority: 'high', ttl: 3_600_000 },
      });
      expect(modeReads()).toBe(0);
      expect(store).not.toHaveBeenCalled();
    });

    it('wakes a version-2 binary whatever a stale platform_config row says', async () => {
      modeRows = [{ push_mode: 'full' }];
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await wakeMembers();
      expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'true' });
      expect(store).toHaveBeenCalledTimes(1);
    });

    it('wakes the version-2 device and sends the version-1 one the full push, on one account', async () => {
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'pixel', 'android', 2),
        token('t2', 'old-pixel', 'android', 1),
      ]);
      await wakeMembers();
      expect(store.mock.calls.map((c) => c[2])).toEqual([['pixel']]);
      const byToken = new Map(
        fcmSend.mock.calls.map(([m]: [{ token: string; data: unknown }]) => [m.token, m.data])
      );
      expect(byToken.get('tok-pixel')).toEqual({ type: 'wake', envelopeId: E1, silent: 'true' });
      expect(byToken.get('tok-old-pixel')).toEqual(welcome);
    });

    it('never reads the switch, for a send reaching several accounts', async () => {
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'pixel', 'android', 2),
        of(token('t2', 'tablet', 'android', 2), 'u2'),
        of(token('t3', 'phone', 'android', 2), 'u3'),
      ]);
      await wakeMembers();
      expect(modeReads()).toBe(0);
      expect(store).toHaveBeenCalledTimes(3);
    });

    it('stores one account at a time, never two transactions at once', async () => {
      let inFlight = 0;
      let most = 0;
      store.mockImplementation(async (_m, _u, deviceIds) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        return { ids: new Map(deviceIds.map((d) => [d, E1])), notWoken: new Map() };
      });
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'pixel', 'android', 2),
        of(token('t2', 'tablet', 'android', 2), 'u2'),
      ]);
      await wakeMembers();
      expect(store.mock.calls.map((c) => [c[1], c[2]])).toEqual([
        ['u1', ['pixel']],
        ['u2', ['tablet']],
      ]);
      expect(most).toBe(1);
    });

    it('sends a capable device NOTHING when its envelope cannot be stored - never the full push', async () => {
      store.mockRejectedValue(new Error('FK violation'));
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await wakeMembers();
      expect(fcmSend).not.toHaveBeenCalled();
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('[PUSH_ENVELOPE]'));
      expect(await countedRows()).toEqual([
        'welcome_request/android/attempted/=1',
        'welcome_request/android/failed/envelope-not-stored=1',
      ]);
    });

    // `storeEnvelopes` writes the ONE line of each (registration gone, the cap): the caller adds none,
    // so one event is one line.
    it('does not wake a device whose envelope the cap took at once, and adds no line of its own', async () => {
      store.mockResolvedValue({ ids: new Map(), notWoken: new Map([['pixel', 'evicted']]) });
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await wakeMembers();
      expect(fcmSend).not.toHaveBeenCalled();
      expect(callerLinesAbout('pixel')).toEqual([]);
      expect(lines('warn')).toEqual([]);
    });

    it("wakes the account's other device when one registration went since it was read", async () => {
      store.mockResolvedValue({
        ids: new Map([['tablet', E2]]),
        notWoken: new Map([['pixel', 'registration-gone']]),
      });
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'pixel', 'android', 2),
        token('t2', 'tablet', 'android', 2),
      ]);
      await wakeMembers();
      expect(fcmSend).toHaveBeenCalledTimes(1);
      expect(sent().data).toEqual({ type: 'wake', envelopeId: E2, silent: 'true' });
      expect(callerLinesAbout('pixel')).toEqual([]);
    });
  });

  it('never forwards the server-only floor into the envelope', async () => {
    pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
    unusedRepo.find.mockResolvedValueOnce([]);
    await service.sendPushToUser('u1', 't', 'b', { type: 'social', minAppVersion: '1.0.0' });
    expect(store.mock.calls[0][3].data).toEqual({ type: 'social' });
  });

  describe('a wake-only push (the MiGallery notice, docs/wiki/migallery-notices.md)', () => {
    const notice = { contentKey: 'social_gallery_new_photos', wakeOnly: 'true' };
    const pushNotice = () => service.sendPushToUser('u1', 'Nouvelles photos de toi', '', notice);
    // The category is opt-in: the account turned the push on.
    beforeEach(() =>
      manager.findOne.mockResolvedValue({
        disabledCategories: [],
        enabledCategories: ['gallery'],
      })
    );
    afterEach(() => manager.findOne.mockResolvedValue(null));

    it('is not sent at all to an account that did not turn the category on', async () => {
      manager.findOne.mockResolvedValue(null);
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await expect(pushNotice()).resolves.toEqual({ sent: 0, failed: 0 });
      expect(fcmSend).not.toHaveBeenCalled();
    });

    it('is woken like any push, and the flag never reaches the stored envelope', async () => {
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await expect(pushNotice()).resolves.toEqual({ sent: 1, failed: 0 });
      expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'false' });
      expect(JSON.stringify(store.mock.calls[0][3])).not.toContain('wakeOnly');
    });

    it('is woken whatever a stale platform_config row says, never as the full push', async () => {
      modeRows = [{ push_mode: 'full' }];
      pushTokenRepo.find.mockResolvedValue([token('t1', 'pixel', 'android', 2)]);
      await expect(pushNotice()).resolves.toEqual({ sent: 1, failed: 0 });
      expect(sent().data).toEqual({ type: 'wake', envelopeId: E1, silent: 'false' });
    });

    it('skips a device that cannot fetch an envelope and still wakes the one that can', async () => {
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'old', 'android', 0),
        token('t2', 'new', 'android', 2),
      ]);
      await expect(pushNotice()).resolves.toEqual({ sent: 1, failed: 0 });
      expect(fcmSend).toHaveBeenCalledTimes(1);
      expect(sent().token).toBe('tok-new');
    });

    it('sends an ordinary push to the same old device NOTHING either: no full push exists', async () => {
      pushTokenRepo.find.mockResolvedValue([token('t1', 'old', 'android', 0)]);
      await expect(
        service.sendPushToUser('u1', 'T', 'B', { contentKey: 'social_follow_request' })
      ).resolves.toEqual({ sent: 0, failed: 0 });
      expect(fcmSend).not.toHaveBeenCalled();
    });
  });

  /**
   * THE PAYLOAD-SHAPE GUARD (owner, 2026-12-24: every notification is a wake, so Google and Apple see
   * no community, no salon, no person and no text). Every kind of push `sendPushToUser` carries,
   * each stuffed with sentinel names and text in its title, body and data, is sent to a wake-capable
   * Android and iPhone; what reaches FCM is asserted by ALLOWLIST (a new field fails here until
   * someone argues it names nothing) and by a scan for every sentinel.
   */
  describe('payload-shape guard - nothing for Google and Apple on a wake-capable device', () => {
    const SECRETS = [
      'SENTINEL-community',
      'SENTINEL-salon',
      'SENTINEL-author',
      'SENTINEL-text',
      'SENTINEL-post-title',
      'SENTINEL-assoc',
    ];
    const noisy = (extra: Record<string, string>) => ({
      channelName: 'SENTINEL-salon',
      workspaceName: 'SENTINEL-community',
      authorName: 'SENTINEL-author',
      senderName: 'SENTINEL-author',
      text: 'SENTINEL-text',
      postTitle: 'SENTINEL-post-title',
      associationName: 'SENTINEL-assoc',
      ...extra,
    });
    const KINDS: Array<[string, Record<string, string>]> = [
      ['a salon message', noisy({ type: 'channel', channelId: 'c-1', workspaceId: 'w-1' })],
      ['a salon mention', noisy({ type: 'channel', channelId: 'c-1', mentioned: 'true' })],
      ['a post', noisy({ type: 'post', postId: 'p-1' })],
      ['a comment', noisy({ type: 'post_comment', postId: 'p-1', commentId: 'cm-1' })],
      ['a reaction', noisy({ type: 'reaction', reaction: 'true', postId: 'p-1' })],
      ['a salon read', noisy({ type: 'channel_read', channelId: 'c-1', workspaceId: 'w-1' })],
      ['a form reminder', noisy({ type: 'form', formId: 'f-1' })],
      ['a call ring', noisy({ type: 'call_incoming', callId: 'call-1' })],
    ];
    const ANDROID_KEYS = ['envelopeId', 'notifLevel', 'silent', 'type'];
    const APNS_KEYS = ['aps', 'envelopeId', 'notifLevel', 'silent', 'type'];
    const APNS_HEADERS = ['apns-collapse-id', 'apns-priority', 'apns-push-type'];

    it.each(KINDS)('%s leaves as an opaque wake on both platforms', async (_name, data) => {
      pushTokenRepo.find.mockResolvedValue([
        token('t1', 'pixel', 'android', 2),
        token('t2', 'iphone', 'ios', 2),
      ]);
      await expect(
        service.sendPushToUser(
          'u1',
          'SENTINEL-community - #SENTINEL-salon',
          'SENTINEL-text',
          data,
          {
            ciphertext: 'SENTINEL-text',
          }
        )
      ).resolves.toEqual({ sent: 2, failed: 0 });
      expect(fcmSend).toHaveBeenCalledTimes(2);
      for (const [message] of fcmSend.mock.calls as Array<[Record<string, unknown>]>) {
        const wire = JSON.stringify(message);
        for (const secret of SECRETS) expect(wire).not.toContain(secret);
        expect(wire).not.toContain('ciphertext');
        const m = message as {
          token: string;
          data?: Record<string, string>;
          apns?: { payload: Record<string, unknown>; headers: Record<string, string> };
        };
        // The platform is told by the token, so every assertion below runs unconditionally.
        const android = m.token === 'tok-pixel';
        const fields = Object.keys((android ? m.data : m.apns?.payload) ?? {});
        expect(fields.length).toBeGreaterThan(0);
        expect(fields.every((k) => (android ? ANDROID_KEYS : APNS_KEYS).includes(k))).toBe(true);
        expect((android ? m.data : m.apns?.payload)?.type).toBe('wake');
        expect(android ? m.apns : m.data).toBeUndefined();
        const headers = Object.keys(m.apns?.headers ?? {});
        expect(headers.every((k) => APNS_HEADERS.includes(k))).toBe(true);
        const alerts = [
          (m.apns?.payload.aps as { alert?: Record<string, string> } | undefined)?.alert,
        ].filter((x) => x !== undefined);
        expect(alerts.every((x) => x.title === 'Canari')).toBe(true);
        expect(alerts.every((x) => Object.keys(x).sort().join() === 'body,title')).toBe(true);
      }
    });
  });
});
