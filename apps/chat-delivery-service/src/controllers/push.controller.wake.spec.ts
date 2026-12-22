/// <reference types="jest" />

import * as crypto from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { ClientIpThrottlerGuard } from '../guards/client-ip-throttler.guard';
import { PushSecretThrottlerGuard } from '../guards/push-secret-throttler.guard';
import { PushSecretGuard } from '../guards/push-secret.guard';
import { PushController } from './push.controller';
import { PushToken } from '../entities/push-token.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';
import type { PushMessageInput } from '../services/push-payload';
import { serveEnvelope, sweepDeviceEnvelopes } from '../utils/push-envelope';
import { PUSH_DELIVERY_RECORDER } from '../utils/push-delivery-records';

jest.mock('../utils/push-envelope', () => ({
  serveEnvelope: jest.fn(),
  sweepDeviceEnvelopes: jest.fn(),
}));
const serve = serveEnvelope as jest.MockedFunction<typeof serveEnvelope>;
const sweep = sweepDeviceEnvelopes as jest.MockedFunction<typeof sweepDeviceEnvelopes>;

/**
 * The two server halves a wake-up push needs from this controller
 * (docs/wiki/backlog.d/push-payloads-content-free-push.md):
 *
 * - `POST /mls/push/register` records whether the binary understands a wake, on EVERY registration;
 * - `GET /mls/push/wake` hands the woken device the map the full push would have carried, behind
 *   `PushSecretGuard` and its per-user throttler, or says the row is gone.
 */
describe('PushController - the wake-up push', () => {
  const SECRET = 'the-push-secret';
  const Q = '7c1d2e3f-aaaa-4bbb-8ccc-dddddddddddd';
  let controller: PushController;
  const pushTokenRepo = {
    upsert: jest.fn().mockResolvedValue(undefined),
    findOne: jest.fn(),
    update: jest.fn(),
    createQueryBuilder: jest.fn(() => {
      const qb = {
        delete: () => qb,
        from: () => qb,
        where: () => qb,
        andWhere: () => qb,
        returning: () => qb,
        execute: () => Promise.resolve({ raw: [] }),
      };
      return qb;
    }),
    manager: {
      tag: 'the chat-delivery manager',
      transaction: jest.fn((work: (m: unknown) => Promise<unknown>) =>
        work({
          getRepository: () => pushTokenRepo,
          query: (...a: unknown[]) => (pushTokenRepo.manager.query as jest.Mock)(...a),
        })
      ),
      /** The `lastPushFetchedAt` stamp (migration 054); answered empty unless a test says otherwise. */
      query: jest.fn().mockResolvedValue([]),
    },
  };
  const queuedRepo = { findOne: jest.fn(), find: jest.fn(), save: jest.fn() };
  const emptyRepo = () => ({ findOne: jest.fn(), find: jest.fn(), save: jest.fn() });
  const describeQueuedFrame = jest.fn();

  const input = (over: Partial<PushMessageInput> = {}): PushMessageInput => ({
    groupId: 'g1',
    queuedMessageId: Q,
    senderId: 'u2',
    senderName: 'Alice',
    groupName: '',
    isGroup: false,
    isKeyDistribution: false,
    proto: '',
    silent: false,
    isWelcome: false,
    createdAt: '2026-11-02T10:00:00.000Z',
    ...over,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    sweep.mockResolvedValue(0);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    pushTokenRepo.findOne.mockResolvedValue({
      pushSecret: crypto.createHash('sha256').update(SECRET).digest('hex'),
    });
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PushController],
      providers: [
        { provide: getRepositoryToken(PushToken), useValue: pushTokenRepo },
        { provide: getRepositoryToken(QueuedMessage), useValue: queuedRepo },
        { provide: getRepositoryToken(KeyPackage), useValue: emptyRepo() },
        { provide: getRepositoryToken(GroupMember), useValue: emptyRepo() },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: MessagingService, useValue: { describeQueuedFrame } },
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

  afterEach(async () => {
    // The fetch stamp is written after the answer, by the process's one recorder: let it finish so
    // no write of one test lands in the next one's mocks.
    await PUSH_DELIVERY_RECORDER.settled();
    jest.restoreAllMocks();
  });

  describe('POST mls/push/register', () => {
    const SID = '0f0f0f0f-0000-4000-8000-00000000a1b2';
    const body = { token: 'fcm-token', deviceId: 'phone-1', platform: 'android' };

    it('records a binary that declares it understands a wake', async () => {
      await controller.registerPushToken({ ...body, wakeVersion: 1 }, 'user-1', SID);
      expect(pushTokenRepo.upsert.mock.calls[0][0]).toHaveProperty('wakeCapable', true);
    });

    it('writes false - not nothing - for a binary that does not say so, so a downgrade is never woken', async () => {
      await controller.registerPushToken(body, 'user-1', SID);
      await controller.registerPushToken(
        { ...body, wake: 'yes' as unknown as boolean },
        'user-1',
        SID
      );
      for (const [row] of pushTokenRepo.upsert.mock.calls) {
        expect(row).toHaveProperty('wakeCapable', false);
        expect(row).toHaveProperty('wakeVersion', 0);
      }
    });

    it('reads a step-1 binary (`wake: true`, no version) as 0: the full push, below the floor (WP-W3c)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await controller.registerPushToken({ ...body, wake: true }, 'user-1', SID);
      expect(pushTokenRepo.upsert.mock.calls[0][0]).toMatchObject({
        wakeVersion: 0,
        wakeCapable: false,
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[PUSH_REGISTER] [LEGACY]'));
    });

    it('stores a declared version, capped at the highest this server serves', async () => {
      await controller.registerPushToken({ ...body, wakeVersion: 2 }, 'user-1', SID);
      await controller.registerPushToken({ ...body, wakeVersion: 7 }, 'user-1', SID);
      for (const [row] of pushTokenRepo.upsert.mock.calls) {
        expect(row).toMatchObject({ wakeVersion: 2, wakeCapable: true });
      }
    });

    it('stores 0 for an unreadable version, and accuses it', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await controller.registerPushToken(
        { ...body, wake: true, wakeVersion: '2' as unknown as number },
        'user-1',
        SID
      );
      expect(pushTokenRepo.upsert.mock.calls[0][0]).toMatchObject({
        wakeVersion: 0,
        wakeCapable: false,
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('unreadable wakeVersion'));
    });

    it('stores the group-call version a binary declares, capped at the SFU leg version, 0 when it says nothing (WP-GC2)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await controller.registerPushToken({ ...body, groupCallVersion: 2 }, 'user-1', SID);
      await controller.registerPushToken({ ...body, groupCallVersion: 9 }, 'user-1', SID);
      await controller.registerPushToken(body, 'user-1', SID);
      await controller.registerPushToken(
        { ...body, groupCallVersion: 'mesh' as unknown as number },
        'user-1',
        SID
      );
      expect(pushTokenRepo.upsert.mock.calls.map(([row]) => row.groupCallVersion)).toEqual([
        2, 3, 0, 0,
      ]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('unreadable groupCallVersion'));
    });

    it('sweeps the envelopes of the device that registered - the app is open', async () => {
      sweep.mockResolvedValue(3);
      await controller.registerPushToken(body, 'user-1', SID);
      expect(sweep).toHaveBeenCalledWith(pushTokenRepo.manager, 'user-1', 'phone-1');
      expect(sweep.mock.invocationCallOrder[0]).toBeGreaterThan(
        pushTokenRepo.upsert.mock.invocationCallOrder[0]
      );
    });

    it('still hands the device its secret when the sweep fails, and accuses it', async () => {
      sweep.mockRejectedValue(new Error('db down'));
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const answer = await controller.registerPushToken(body, 'user-1', SID);
      expect(answer).toMatchObject({ status: 'registered' });
      expect(answer.pushSecret).toEqual(expect.any(String));
      expect(error).toHaveBeenCalledWith(expect.stringContaining('register sweep FAILED'));
    });
  });

  describe('GET mls/push/wake?envelopeId=', () => {
    const E = '11111111-2222-4333-8444-555555555555';
    const fetchEnvelope = (envelopeId: string = E) =>
      controller.fetchWakeFrame(undefined, 'user-1', 'phone-1', undefined, envelopeId);
    const content = {
      title: 'BDE - #general',
      body: '',
      data: { type: 'channel', channelId: 'c-1' },
      inline: { ciphertext: 'C'.repeat(9_000) },
    };

    it('answers the full Android map, its inline group whatever its size', async () => {
      serve.mockResolvedValue({
        kind: 'served',
        content,
        times: 1,
        platform: 'android',
        locale: 'fr',
      });
      const answer = await fetchEnvelope();
      expect(serve).toHaveBeenCalledWith(pushTokenRepo.manager, E, 'user-1', 'phone-1');
      expect(answer).toMatchObject({
        status: 'push',
        fields: {
          type: 'channel',
          channelId: 'c-1',
          ciphertext: content.inline.ciphertext,
          title: 'BDE - #general',
        },
        presentation: { threadId: 'channel_c-1', title: 'BDE - #general' },
      });
      expect(queuedRepo.findOne).not.toHaveBeenCalled();
    });

    it('serves a repeat the same map, and logs it as served again', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      serve.mockResolvedValue({ kind: 'served', content, times: 2, platform: 'ios', locale: 'en' });
      const answer = await fetchEnvelope();
      expect(answer.status).toBe('push');
      expect(answer.status === 'push' && answer.fields).not.toHaveProperty('title');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('served again times=2'));
    });

    it("answers gone for another registration's envelope, and logs it foreign", async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      serve.mockResolvedValue({ kind: 'foreign' });
      await expect(fetchEnvelope()).resolves.toEqual({ status: 'gone' });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('[PUSH_WAKE] foreign'));
    });

    it('answers gone when the envelope is not there', async () => {
      serve.mockResolvedValue({ kind: 'gone' });
      await expect(fetchEnvelope()).resolves.toEqual({ status: 'gone' });
    });

    it('refuses an id that is not a uuid, and a request naming both keys', async () => {
      await expect(fetchEnvelope('nope')).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false', E)
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(serve).not.toHaveBeenCalled();
    });
  });

  describe('GET mls/push/wake', () => {
    const fetch = (silent = 'false', messageId = Q) =>
      controller.fetchWakeFrame(messageId, 'user-1', 'phone-1', silent);

    it('answers the full data map, ciphertext inline whatever its size', async () => {
      const longProto = 'A'.repeat(20_000);
      queuedRepo.findOne.mockResolvedValue({
        id: Q,
        recipientId: 'user-1',
        deviceId: 'phone-1',
        groupId: 'g1',
        senderId: 'u2',
        proto: longProto,
      });
      describeQueuedFrame.mockResolvedValue(input());
      const answer = await fetch();
      expect(answer.status).toBe('frame');
      if (answer.status !== 'frame') return;
      expect(answer.fields).toMatchObject({
        type: 'message',
        groupId: 'g1',
        queuedMessageId: Q,
        senderId: 'u2',
        senderName: 'Alice',
        silent: 'false',
        proto: longProto,
      });
      // What iOS's `aps` would have said, for the extension to apply (WP-W5).
      expect(answer.presentation).toMatchObject({ threadId: 'g1', title: 'Alice' });
      // The row is looked up in THIS device's own queue only.
      expect(queuedRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: Q, recipientId: 'user-1', deviceId: 'phone-1' },
        })
      );
      // The sender's "draw nothing" travels with the device, the rest is decided here.
      expect(describeQueuedFrame).toHaveBeenCalledWith(
        expect.objectContaining({ id: Q }),
        'g1',
        'u2',
        false,
        expect.any(String),
        'fetch'
      );
    });

    it('serves a legacy content row as the full push does, and accuses it', async () => {
      queuedRepo.findOne.mockResolvedValue({
        id: Q,
        groupId: 'g1',
        senderId: 'u2',
        proto: null,
        content: 'LEGACY',
      });
      describeQueuedFrame.mockResolvedValue(input());
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const answer = await fetch();
      expect(answer.status === 'frame' && answer.fields.proto).toBe('LEGACY');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('LEGACY_CONTENT_ROW'));
    });

    it('refuses an id that is not a uuid with a 400, before the database sees it', async () => {
      await expect(fetch('false', 'not-a-uuid')).rejects.toBeInstanceOf(BadRequestException);
      expect(queuedRepo.findOne).not.toHaveBeenCalled();
    });

    it('is guarded by the PushSecret, then counted per user, in that order', () => {
      const route = Object.getOwnPropertyDescriptor(PushController.prototype, 'fetchWakeFrame');
      const guards = Reflect.getMetadata('__guards__', route?.value as object) as unknown[];
      expect(guards).toEqual([PushSecretGuard, PushSecretThrottlerGuard]);
    });

    it('tells every cache not to keep the answer', () => {
      const route = Object.getOwnPropertyDescriptor(PushController.prototype, 'fetchWakeFrame');
      const headers = Reflect.getMetadata('__headers__', route?.value as object) as unknown[];
      expect(headers).toContainEqual({ name: 'Cache-Control', value: 'no-store' });
    });

    it('carries no ciphertext for a Welcome, whose bundle comes from fetch-proto', async () => {
      queuedRepo.findOne.mockResolvedValue({ id: Q, groupId: 'g1', senderId: 'u2', proto: 'W' });
      describeQueuedFrame.mockResolvedValue(input({ isWelcome: true }));
      const answer = await fetch();
      expect(answer.status === 'frame' && answer.fields.proto).toBe('');
    });

    it('says gone, as an answer, when the row was drained or acknowledged since', async () => {
      queuedRepo.findOne.mockResolvedValue(null);
      await expect(fetch()).resolves.toEqual({ status: 'gone' });
      expect(describeQueuedFrame).not.toHaveBeenCalled();
    });

    it('refuses a silent value it was not given rather than guessing one', async () => {
      await expect(
        controller.fetchWakeFrame(Q, 'user-1', 'phone-1', undefined)
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(fetch('1')).rejects.toBeInstanceOf(BadRequestException);
      expect(queuedRepo.findOne).not.toHaveBeenCalled();
    });
  });

  describe('the wake fetch counters - push_delivery_daily kind wake_fetch (reading 4)', () => {
    const E = '11111111-2222-4333-8444-555555555555';
    /** Every counter row written so far, as `platform/outcome/code=count`. */
    const counted = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await PUSH_DELIVERY_RECORDER.settled();
      return pushTokenRepo.manager.query.mock.calls
        .filter(([sql]) => String(sql).includes('push_delivery_daily'))
        .flatMap(([, params]) => {
          const [kind, platforms, outcomes, codes, counts] = params as unknown as [
            string,
            string[],
            string[],
            string[],
            number[],
          ];
          return platforms.map((p, i) => `${kind}:${p}/${outcomes[i]}/${codes[i]}=${counts[i]}`);
        });
    };
    const registered = (platform: string) =>
      pushTokenRepo.findOne.mockImplementation(async (opts: { select?: object }) =>
        opts?.select
          ? { platform, locale: 'fr' }
          : { pushSecret: crypto.createHash('sha256').update(SECRET).digest('hex') }
      );

    it('counts a served frame under the bit its wake carried, with the registration platform', async () => {
      registered('android');
      queuedRepo.findOne.mockResolvedValue({ id: Q, groupId: 'g1', senderId: 'u2', proto: 'P' });
      describeQueuedFrame.mockResolvedValue(input());
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false');
      expect(await counted()).toEqual(['wake_fetch:android/served/message/visible=1']);
    });

    it('counts a second fetch of ONE frame as served twice, never served again - the stated limit: a frame keeps no serve count', async () => {
      registered('android');
      queuedRepo.findOne.mockResolvedValue({ id: Q, groupId: 'g1', senderId: 'u2', proto: 'P' });
      describeQueuedFrame.mockResolvedValue(input());
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false');
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false');
      const rows = await counted();
      // `served` twice, never `served_again`: `unfetched` reads low by a provider's duplicate
      // delivery (docs/wiki/services/chat-delivery.md, push delivery records).
      expect(rows.filter((r) => r.includes('/served_again/'))).toEqual([]);
      expect(
        rows
          .filter((r) => r.startsWith('wake_fetch:android/served/message/visible='))
          .reduce((n, r) => n + Number(r.split('=')[1]), 0)
      ).toBe(2);
    });

    it('counts a gone frame as gone - an answer, kept apart from a served one', async () => {
      registered('android');
      queuedRepo.findOne.mockResolvedValue(null);
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'true');
      expect(await counted()).toEqual(['wake_fetch:android/gone/message/silent=1']);
    });

    it('counts what the device reported on this fetch under wake_device, by the registration platform', async () => {
      registered('android');
      queuedRepo.findOne.mockResolvedValue(null);
      await controller.fetchWakeFrame(
        Q,
        'user-1',
        'phone-1',
        'false',
        undefined,
        'held=2,received=5,bogus=1'
      );
      const rows = await counted();
      expect(rows).toEqual(
        expect.arrayContaining([
          'wake_device:android/held/message/visible=2',
          'wake_device:android/received/message/visible=5',
          'wake_fetch:android/gone/message/visible=1',
        ])
      );
      expect(rows.some((r) => r.includes('bogus'))).toBe(false);
    });

    it('counts nothing for a request refused with a 400, whatever it carries', async () => {
      registered('android');
      await expect(
        controller.fetchWakeFrame(
          'not-a-queued-id',
          'user-1',
          'phone-1',
          'false',
          undefined,
          'received=5'
        )
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'maybe', undefined, 'received=5')
      ).rejects.toBeInstanceOf(BadRequestException);
      expect((await counted()).some((r) => r.startsWith('wake_device:'))).toBe(false);
    });

    it('counts nothing for a fetch that carries no report', async () => {
      registered('android');
      queuedRepo.findOne.mockResolvedValue(null);
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false');
      expect((await counted()).some((r) => r.startsWith('wake_device:'))).toBe(false);
    });

    it('counts a device with no registration any more as unknown, never drops it', async () => {
      pushTokenRepo.findOne.mockImplementation(async (opts: { select?: object }) =>
        opts?.select ? null : { pushSecret: 'x' }
      );
      queuedRepo.findOne.mockResolvedValue(null);
      await controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false');
      expect(await counted()).toEqual(['wake_fetch:unknown/gone/message/visible=1']);
    });

    it('counts an envelope served, served again and gone apart', async () => {
      registered('android');
      serve.mockResolvedValueOnce({
        kind: 'served',
        content: { title: '', body: '', data: { type: 'channel' }, inline: {} },
        times: 1,
        platform: 'android',
        locale: 'fr',
      });
      serve.mockResolvedValueOnce({
        kind: 'served',
        content: { title: '', body: '', data: { type: 'channel' }, inline: {} },
        times: 2,
        platform: 'android',
        locale: 'fr',
      });
      serve.mockResolvedValueOnce({ kind: 'gone' });
      serve.mockResolvedValueOnce({ kind: 'foreign' });
      for (let i = 0; i < 4; i++) {
        await controller.fetchWakeFrame(undefined, 'user-1', 'phone-1', undefined, E);
      }
      const rows = await counted();
      const total = (key: string) =>
        rows
          .filter((r) => r.startsWith(key + '='))
          .reduce((n, r) => n + Number(r.split('=')[1]), 0);
      expect(total('wake_fetch:android/served/envelope')).toBe(1);
      expect(total('wake_fetch:android/served_again/envelope')).toBe(1);
      expect(total('wake_fetch:android/gone/envelope')).toBe(2);
    });

    it('counts nothing for a request it refuses', async () => {
      await expect(fetchRefused()).rejects.toBeInstanceOf(BadRequestException);
      expect(await counted()).toEqual([]);
    });
    const fetchRefused = () => controller.fetchWakeFrame('nope', 'user-1', 'phone-1', 'false');
  });

  describe('lastPushFetchedAt (migration 054)', () => {
    const E = '11111111-2222-4333-8444-555555555555';
    const stamps = () =>
      pushTokenRepo.manager.query.mock.calls.filter(([sql]) =>
        String(sql).includes('"lastPushFetchedAt"')
      );

    it.each([
      [
        'a frame wake answered gone',
        () => controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false'),
      ],
      [
        'an envelope wake answered gone',
        () => controller.fetchWakeFrame(undefined, 'user-1', 'phone-1', undefined, E),
      ],
      [
        'a fetch-proto of a row already acknowledged',
        () => controller.fetchProtoForPush(`PushSecret ${SECRET}`, Q, 'user-1', 'phone-1'),
      ],
    ])('stamps the device on %s - the push reached its handler', async (_case, fetch) => {
      queuedRepo.findOne.mockResolvedValue(null);
      serve.mockResolvedValue({ kind: 'gone' });
      await fetch();
      await PUSH_DELIVERY_RECORDER.settled();
      expect(stamps().map(([, params]) => params)).toEqual([[['user-1'], ['phone-1']]]);
    });

    it('answers WITHOUT waiting for the stamp, and a stamp that fails is accused, never the fetch', async () => {
      queuedRepo.findOne.mockResolvedValue(null);
      // The registration row is held elsewhere: the stamp waits, the answer must not.
      let refuse: (e: Error) => void = () => {};
      pushTokenRepo.manager.query.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = reject;
          })
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      await expect(controller.fetchWakeFrame(Q, 'user-1', 'phone-1', 'false')).resolves.toEqual({
        status: 'gone',
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(stamps()).toHaveLength(1);
      refuse(new Error('connection terminated'));
      await PUSH_DELIVERY_RECORDER.settled();
      expect(warn.mock.calls.map(([m]) => String(m)).join(' ')).toContain(
        'lastPushFetchedAt NOT stamped on 1 device(s) routes=wake'
      );
    });

    it('stamps nothing when fetch-proto refuses the PushSecret', async () => {
      await expect(
        controller.fetchProtoForPush('PushSecret wrong', Q, 'user-1', 'phone-1')
      ).rejects.toBeInstanceOf(ForbiddenException);
      await PUSH_DELIVERY_RECORDER.settled();
      expect(stamps()).toEqual([]);
    });
  });

  describe('PushSecretGuard on a GET', () => {
    const guardContext = (req: Record<string, unknown>) =>
      ({ switchToHttp: () => ({ getRequest: () => req }) }) as never;
    const guard = () => new PushSecretGuard(pushTokenRepo as never);

    it('proves the device the QUERY names, and opens nothing without its secret', async () => {
      const req = {
        method: 'GET',
        headers: { authorization: `PushSecret ${SECRET}` },
        query: { userId: 'user-1', deviceId: 'phone-1' },
      };
      await expect(guard().canActivate(guardContext(req))).resolves.toBe(true);
      expect(pushTokenRepo.findOne).toHaveBeenCalledWith({
        where: { userId: 'user-1', deviceId: 'phone-1' },
      });
      await expect(
        guard().canActivate(
          guardContext({ ...req, headers: { authorization: 'PushSecret wrong' } })
        )
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('never reads a GET body, so a body cannot name another device', async () => {
      const req = {
        method: 'GET',
        headers: { authorization: `PushSecret ${SECRET}` },
        query: {},
        body: { userId: 'user-1', deviceId: 'phone-1' },
      };
      await expect(guard().canActivate(guardContext(req))).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(pushTokenRepo.findOne).not.toHaveBeenCalled();
    });
  });
});
