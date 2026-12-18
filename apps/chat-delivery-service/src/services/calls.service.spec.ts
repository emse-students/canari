/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  ForbiddenException,
  GoneException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getApps } from 'firebase-admin/app';
import * as jwt from 'jsonwebtoken';
import {
  CALL_ANSWER_JOIN_SEC,
  CALL_RING_TIMEOUT_SEC,
  CallsService,
  readTurnBudget,
  USER_CALL_PRESENCE_BACKSTOP_SEC,
} from './calls.service';
import { ApnsVoipService } from './apns-voip.service';
import { TurnMeterUnavailableError, TurnUsageMeter } from './turn-usage-meter.service';
import { GroupMember } from '../entities/group-member.entity';
import { PushToken } from '../entities/push-token.entity';
import { PUSH_DELIVERY_RECORDER } from '../utils/push-delivery-records';

// Firebase Admin is mocked so the ring fan-out is observable without credentials.
const fcmSend = jest.fn();
jest.mock('firebase-admin/app', () => ({ getApps: jest.fn(() => [{}]) }));
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: jest.fn(() => ({ send: fcmSend })),
}));

/**
 * Runs a ring the way the endpoint does, then waits for the background fan-out the endpoint does
 * NOT wait for, so a test can read what it sent. `ringGroup` itself answers with nothing.
 */
async function ringAndSettle(
  service: CallsService,
  ...args: Parameters<CallsService['ringGroup']>
): Promise<{ rang: number }> {
  const internals = service as unknown as {
    prepareRing: (...a: typeof args) => Promise<unknown>;
    fanOutRing: (plan: unknown) => Promise<{ rang: number }>;
  };
  const plan = await internals.prepareRing(...args);
  return plan ? internals.fanOutRing(plan) : { rang: 0 };
}

describe('CallsService', () => {
  let service: CallsService;
  /** What `platform_config.calls_mode` holds for the test; open by default so the call paths run. */
  let callsMode: string | undefined = 'audio_video';
  /** What `platform_config.group_calls_mode` holds (WP-GC2); off, the production default. */
  let groupCallsMode = 'off';
  /** What `platform_config.call_relay` holds (WP-GC4); none, the production default. */
  let callRelay = 'none';
  /**
   * The database as the service reads it with plain SQL: the kill switch's row, and nothing else
   * (no block, no group name) unless a test says otherwise. `undefined` = no platform_config row.
   */
  const baseQuery = (sql: string): Promise<unknown[]> =>
    Promise.resolve(
      sql.includes('platform_config') && callsMode !== undefined
        ? [{ calls_mode: callsMode, group_calls_mode: groupCallsMode, call_relay: callRelay }]
        : []
    );
  const groupMemberRepo = {
    findOne: jest.fn(),
    find: jest.fn(),
    manager: {
      query: jest.fn((sql: string, _params?: unknown[]): Promise<unknown[]> => baseQuery(sql)),
    },
  };
  const pushTokenRepo = {
    find: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    /** The push delivery record's writes (migration 054); answered empty. */
    manager: { query: jest.fn((_sql: string, _params?: unknown[]) => Promise.resolve([])) },
  };
  const apnsVoip = {
    isConfigured: jest.fn(() => true),
    sendVoipPush: jest.fn(),
  };
  const redisStore = new Map<string, string>();
  /**
   * When each key written WITH a TTL dies (epoch ms on `Date.now()`, which a test controls). A key
   * set without one lives for ever; an expired key is read as absent, as Redis does.
   */
  const redisExpiry = new Map<string, number>();
  const alive = (key: string): boolean => {
    const at = redisExpiry.get(key);
    if (at !== undefined && Date.now() >= at) {
      redisStore.delete(key);
      redisExpiry.delete(key);
    }
    return redisStore.has(key);
  };
  /** The sets (`SADD`) the ring ledgers use; cleared with the store. */
  const redisSets = new Map<string, Set<string>>();
  const redis = {
    /** `SADD` of one member: 1 when it was new, 0 when the set already held it. */
    sadd: jest.fn((key: string, member: string) => {
      const set = redisSets.get(key) ?? new Set<string>();
      redisSets.set(key, set);
      if (set.has(member)) return Promise.resolve(0);
      set.add(member);
      return Promise.resolve(1);
    }),
    srem: jest.fn((key: string, member: string) =>
      Promise.resolve(redisSets.get(key)?.delete(member) ? 1 : 0)
    ),
    /** The gateway's subscriber count; one per publish unless a test says nobody listens. */
    publish: jest.fn((_channel: string, _message: string) => Promise.resolve(1)),
    get: jest.fn((key: string) =>
      Promise.resolve(alive(key) ? (redisStore.get(key) ?? null) : null)
    ),
    exists: jest.fn((key: string) => Promise.resolve(alive(key) ? 1 : 0)),
    // Honours `NX` as Redis does: no write, and `null`, when the key already exists.
    set: jest.fn((key: string, value: string, ...args: (string | number)[]) => {
      if (args.includes('NX') && alive(key)) return Promise.resolve(null);
      redisStore.set(key, value);
      redisExpiry.delete(key);
      const unit = args.indexOf('EX') >= 0 ? 'EX' : args.indexOf('PX') >= 0 ? 'PX' : null;
      if (unit) {
        const n = Number(args[args.indexOf(unit) + 1]);
        redisExpiry.set(key, Date.now() + (unit === 'EX' ? n * 1000 : n));
      }
      return Promise.resolve('OK');
    }),
    /** Every key in this fake lives the binding's full TTL; a missing key is -2, as in Redis. */
    pttl: jest.fn((key: string) => {
      if (!alive(key)) return Promise.resolve(-2);
      const at = redisExpiry.get(key);
      return Promise.resolve(at === undefined ? (60 + 4 * 60 * 60) * 1000 : at - Date.now());
    }),
    /** The window's hold and release scripts, emulated step by step (each is atomic in Redis). */
    eval: jest.fn((script: string, _n: number, ...args: Array<string | number>) => {
      if (script.includes("'incr'")) {
        const [answerBy, holds, live, deadline, , roomId] = args as string[];
        if (!redisStore.has(answerBy)) redisStore.set(answerBy, deadline);
        redisStore.set(live, roomId);
        redisStore.set(holds, String(Number(redisStore.get(holds) ?? 0) + 1));
        return Promise.resolve(1);
      }
      const [answerBy, holds, live, roomId] = args as string[];
      const left = Number(redisStore.get(holds) ?? 0) - 1;
      redisStore.set(holds, String(left));
      if (left > 0) return Promise.resolve(left);
      redisStore.delete(answerBy);
      redisStore.delete(holds);
      if (redisStore.get(live) === roomId) redisStore.delete(live);
      return Promise.resolve(0);
    }),
    del: jest.fn((key: string) => {
      redisStore.delete(key);
      return Promise.resolve(1);
    }),
    /** A hash field is stored as `<key>#<field>` - enough for the answers given on the ring. */
    hsetnx: jest.fn((key: string, field: string, value: string) => {
      if (redisStore.has(`${key}#${field}`)) return Promise.resolve(0);
      redisStore.set(`${key}#${field}`, value);
      return Promise.resolve(1);
    }),
    hget: jest.fn((key: string, field: string) =>
      Promise.resolve(redisStore.get(`${key}#${field}`) ?? null)
    ),
    hgetall: jest.fn((key: string) =>
      Promise.resolve(
        Object.fromEntries(
          [...redisStore.entries()]
            .filter(([k]) => k.startsWith(`${key}#`))
            .map(([k, v]) => [k.slice(key.length + 1), v])
        )
      )
    ),
    pexpire: jest.fn((_key: string, _ms: number) => Promise.resolve(1)),
    /** The usage dashboard's daily count (`utils/usage-activity.ts`): the metrics it was told of. */
    /** And the ring answer's ONE transaction (`hsetnx` + `pexpire`), queued then run in order. */
    multi: jest.fn(() => {
      const queued: (() => Promise<unknown>)[] = [];
      const chain = {
        hincrby: (_key: string, metric: string) => (usageCounted(metric), chain),
        expire: () => chain,
        hsetnx: (key: string, field: string, value: string) => (
          queued.push(() => redis.hsetnx(key, field, value)),
          chain
        ),
        sadd: (key: string, member: string) => (queued.push(() => redis.sadd(key, member)), chain),
        pexpire: (key: string, ms: number) => (queued.push(() => redis.pexpire(key, ms)), chain),
        exec: async () => {
          if (queued.length === 0) {
            return [
              [null, 1],
              [null, 1],
            ];
          }
          const out: [null, unknown][] = [];
          for (const run of queued) out.push([null, await run()]);
          return out;
        },
      };
      return chain;
    }),
  };
  const usageCounted = jest.fn();
  /** Cloudflare's metered egress for the month, in bytes - the TURN budget's only evidence (B7). */
  const turnMeter = { monthEgressBytes: jest.fn(() => Promise.resolve(0)) };

  beforeEach(async () => {
    jest.clearAllMocks();
    redisStore.clear();
    redisExpiry.clear();
    redisSets.clear();
    callsMode = 'audio_video';
    groupCallsMode = 'off';
    callRelay = 'none';
    groupMemberRepo.manager.query.mockImplementation((sql: string) => baseQuery(sql));
    turnMeter.monthEgressBytes.mockImplementation(() => Promise.resolve(0));
    // The room every ring test rings: opened by `caller` in `group-1`, its window not yet open.
    // The claimant device is online: the gateway's presence key (`devicePresenceKey`).
    redisStore.set('user:online:user-1:device-a', 'sessions');
    redisStore.set('call:room:call-1', JSON.stringify({ groupId: 'group-1', callerId: 'caller' }));
    delete process.env.CLOUDFLARE_CALLS_API_TOKEN;
    delete process.env.CLOUDFLARE_TURN_KEY_ID;
    delete process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CallsService,
        {
          provide: getRepositoryToken(GroupMember),
          useValue: groupMemberRepo,
        },
        {
          provide: getRepositoryToken(PushToken),
          useValue: pushTokenRepo,
        },
        {
          provide: 'REDIS_CLIENT',
          useValue: redis,
        },
        {
          provide: ApnsVoipService,
          useValue: apnsVoip,
        },
        {
          provide: TurnUsageMeter,
          useValue: turnMeter,
        },
      ],
    }).compile();

    service = module.get(CallsService);
  });

  /** Everything a given level emitted during one call, joined for substring assertions. */
  const captured = (spy: jest.SpyInstance): string =>
    spy.mock.calls.map((c) => String(c[0])).join('\n');

  it('rejects non-members', async () => {
    groupMemberRepo.findOne.mockResolvedValue(null);
    await expect(service.getIceServers('user-1', 'group-1', 'call-1')).rejects.toThrow(
      ForbiddenException
    );
  });

  it('returns 503 when Cloudflare TURN is not configured', async () => {
    groupMemberRepo.findOne.mockResolvedValue({
      groupId: 'group-1',
      userId: 'user-1',
    });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    await expect(service.getIceServers('user-1', 'group-1', 'call-1')).rejects.toThrow(
      ServiceUnavailableException
    );
    expect(captured(error)).toContain('[ICE] Cloudflare TURN is not configured');
    error.mockRestore();
  });

  /**
   * B7: the budget is what Cloudflare METERED, never an estimate from call durations - so a month of
   * direct calls (zero relayed bytes) never closes it, and relayed bytes past it always do.
   */
  describe('the TURN budget reads the metered egress', () => {
    beforeEach(() => {
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'user-1' });
      process.env.CLOUDFLARE_CALLS_API_TOKEN = 'token';
      process.env.CLOUDFLARE_TURN_KEY_ID = 'key';
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = '10';
    });
    afterEach(() => jest.restoreAllMocks());

    it('withholds TURN once the metered egress reaches the budget, and still answers for a direct call', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      turnMeter.monthEgressBytes.mockResolvedValue(10e9);
      const fetchSpy = jest.spyOn(global, 'fetch');

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).resolves.toEqual({
        iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
        turn: { status: 'unavailable', code: 'TURN_BUDGET_REACHED' },
      });
      // No credential asked of Cloudflare.
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(captured(error)).toContain('call=call-1 TURN withheld (TURN_BUDGET_REACHED)');
    });

    // THE OWNER'S DECISION OF 2026-10-21: an explicit 0 keeps calls open and never relays them.
    it('withholds TURN with a budget of 0, asks no meter, and says it at log, not error', async () => {
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = '0';
      // No TURN secrets at all: an estate set to 0 needs none, and still answers STUN only.
      delete process.env.CLOUDFLARE_CALLS_API_TOKEN;
      delete process.env.CLOUDFLARE_TURN_KEY_ID;
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const fetchSpy = jest.spyOn(global, 'fetch');

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).resolves.toEqual({
        iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
        turn: { status: 'unavailable', code: 'TURN_DISABLED' },
      });
      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(captured(log)).toContain('the budget is 0 GB - STUN only by configuration');
      expect(error).not.toHaveBeenCalled();
    });

    it('withholds TURN, at error, when the budget is not a whole number', async () => {
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = '1.5e3';
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const fetchSpy = jest.spyOn(global, 'fetch');

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).resolves.toMatchObject({
        turn: { status: 'unavailable', code: 'TURN_DISABLED' },
      });
      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(captured(error)).toContain('"1.5e3" is not a whole number of GB');
    });

    it('mints credentials below the budget, however long the calls of the month lasted', async () => {
      turnMeter.monthEgressBytes.mockResolvedValue(10e9 - 1);
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(
            JSON.stringify({ iceServers: [{ urls: ['turn:turn.example:3478?transport=udp'] }] }),
            { status: 200 }
          )
        );

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).resolves.toEqual({
        iceServers: [{ urls: 'turn:turn.example:3478?transport=udp' }],
        turn: { status: 'available' },
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('mints no TURN when the meter cannot be read, typed, and a direct call still gets STUN', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      turnMeter.monthEgressBytes.mockRejectedValue(new TurnMeterUnavailableError('HTTP 403'));
      const fetchSpy = jest.spyOn(global, 'fetch');

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).resolves.toEqual({
        iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
        turn: { status: 'unavailable', code: 'TURN_METER_UNAVAILABLE' },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(captured(error)).toContain('TURN withheld (TURN_METER_UNAVAILABLE): HTTP 403');
    });

    it('does not swallow an error that is not the meter s', async () => {
      turnMeter.monthEgressBytes.mockRejectedValue(new Error('redis down'));

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).rejects.toThrow(
        'redis down'
      );
    });

    it('asks Cloudflare for credentials per request, never sharing one, bounded by a timeout', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((_u, init) => {
        expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
        return Promise.resolve(
          new Response(JSON.stringify({ iceServers: [{ urls: ['turn:turn.example:3478'] }] }), {
            status: 200,
          })
        );
      });

      await Promise.all([
        service.getIceServers('user-1', 'group-1', 'call-1'),
        service.getIceServers('user-1', 'group-1', 'call-1'),
      ]);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('answers 503, logged, when Cloudflare gives no credentials in time', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const timeout = new Error('The operation was aborted due to timeout');
      timeout.name = 'TimeoutError';
      jest.spyOn(global, 'fetch').mockRejectedValue(timeout);

      await expect(service.getIceServers('user-1', 'group-1', 'call-1')).rejects.toThrow(
        ServiceUnavailableException
      );
      expect(captured(error)).toContain('gave no answer within 5000 ms');
    });

    it('no longer estimates usage when a call ends - a presence clear writes no counter', async () => {
      redisStore.set(
        'call:user_active:user-1',
        JSON.stringify({ deviceId: 'device-a', updatedAt: Date.now() - 10 * 60 * 1000 })
      );

      await service.reportCallPresence('user-1', 'device-a', { active: false });

      expect([...redisStore.keys()].filter((k) => k.startsWith('turn:'))).toEqual([]);
    });
  });

  describe('readTurnBudget', () => {
    it.each([
      [undefined, { gb: 950, source: 'default' }],
      ['', { gb: 950, source: 'default' }],
      ['  ', { gb: 950, source: 'default' }],
      ['0', { gb: 0, source: 'configured' }],
      [' 120 ', { gb: 120, source: 'configured' }],
      ['-1', { gb: 0, source: 'invalid', raw: '-1' }],
      ['abc', { gb: 0, source: 'invalid', raw: 'abc' }],
      // Digits, but past Number.MAX_SAFE_INTEGER: would read as an unreachable budget.
      ['9'.repeat(400), { gb: 0, source: 'invalid', raw: '9'.repeat(400) }],
    ])('reads %p as %p - unset is the default, 0 is a budget of 0', (raw, expected) => {
      expect(readTurnBudget(raw)).toEqual(expected);
    });
  });

  /**
   * B7's report: a token that is missing or refused withholds TURN from every call, so the meter's
   * state is said hourly - at ERROR when calls are open and TURN is withheld, and not at all while
   * calls are off.
   */
  describe('the hourly TURN meter report', () => {
    let error: jest.SpyInstance;
    let log: jest.SpyInstance;
    const now = new Date('2026-10-21T12:00:00Z');
    beforeEach(() => {
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = '10';
      error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    it('reads nothing and says nothing while calls are off', async () => {
      callsMode = 'off';

      await service.reportTurnMeter(now);

      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    });

    it('says the month s reading against the budget when TURN is available', async () => {
      turnMeter.monthEgressBytes.mockResolvedValue(2.5e9);

      await service.reportTurnMeter(now);

      expect(captured(log)).toContain(
        '[TURN-METER] 2026-10 (UTC calendar month): 2.50/10 GB metered egress (25.0%) - TURN available'
      );
      expect(error).not.toHaveBeenCalled();
    });

    it('accuses a meter that cannot be read while calls are open', async () => {
      turnMeter.monthEgressBytes.mockRejectedValue(new TurnMeterUnavailableError('HTTP 403'));

      await service.reportTurnMeter(now);

      expect(captured(error)).toContain(
        '[TURN-METER] calls are open (calls_mode=audio_video) and the meter is UNAVAILABLE: HTTP 403'
      );
    });

    it('says a budget of 0 at log and reads no meter', async () => {
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = '0';

      await service.reportTurnMeter(now);

      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(captured(log)).toContain('the budget is 0 GB (calls_mode=audio_video)');
      expect(error).not.toHaveBeenCalled();
    });

    it('accuses a budget nobody can read, and reads no meter', async () => {
      process.env.CLOUDFLARE_TURN_MONTHLY_BUDGET_GB = 'lots';

      await service.reportTurnMeter(now);

      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(captured(error)).toContain(
        'CLOUDFLARE_TURN_MONTHLY_BUDGET_GB="lots" is not a whole number'
      );
    });

    it('accuses a spent budget', async () => {
      turnMeter.monthEgressBytes.mockResolvedValue(10e9);

      await service.reportTurnMeter(now);

      expect(captured(error)).toContain('BUDGET REACHED, TURN is withheld from every call');
    });
  });

  /**
   * B12: the server's kill switch, `platform_config.calls_mode`. Every request that starts or joins
   * a call asks it; the ones that stop or record a call do not.
   */
  /** "Mes notes" (migration 056): its only member is the caller's own account, nobody to call. */
  describe('a self conversation', () => {
    beforeEach(() => {
      process.env.CALL_ROOM_SECRET = 'test-secret';
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }]);
      groupMemberRepo.manager.query.mockImplementation((sql: string) =>
        sql.includes('dm_groups') ? Promise.resolve([{ kind: 'self' }]) : baseQuery(sql)
      );
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      delete process.env.CALL_ROOM_SECRET;
      jest.restoreAllMocks();
    });

    it.each([
      ['initiate', (s: CallsService) => s.initiateCall('caller', 'group-1')],
      ['ring', (s: CallsService) => s.ringGroup('caller', 'group-1', 'call-1', false)],
      ['ice', (s: CallsService) => s.getIceServers('caller', 'group-1', 'call-1')],
    ])('refuses %s with 403 SELF_CONVERSATION', async (_name, act) => {
      await expect(act(service)).rejects.toMatchObject({
        response: { code: 'SELF_CONVERSATION' },
      });
    });

    it('a stranger is answered not-a-member before the kind is read', async () => {
      groupMemberRepo.findOne.mockResolvedValue(null);
      await expect(service.initiateCall('stranger', 'group-1')).rejects.toThrow(
        'Not a member of this group'
      );
      expect(groupMemberRepo.manager.query).not.toHaveBeenCalledWith(
        expect.stringContaining('dm_groups'),
        expect.anything()
      );
    });
  });

  describe('the calls kill switch', () => {
    beforeEach(() => {
      process.env.CALL_ROOM_SECRET = 'test-secret';
      process.env.CLOUDFLARE_CALLS_API_TOKEN = 'token';
      process.env.CLOUDFLARE_TURN_KEY_ID = 'key';
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }, { userId: 'callee' }]);
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
      delete process.env.CALL_ROOM_SECRET;
      jest.restoreAllMocks();
    });

    const disabled = { code: 'CALLS_DISABLED', message: 'Calls are not available on this server.' };

    it.each([
      ['initiate', (s: CallsService) => s.initiateCall('caller', 'group-1')],
      ['ring', (s: CallsService) => s.ringGroup('caller', 'group-1', 'call-1', false)],
      ['room-token', (s: CallsService) => s.requestRoomToken('caller', 'group-1', 'call-1')],
      ['ice-servers', (s: CallsService) => s.getIceServers('caller', 'group-1', 'call-1')],
    ])('off refuses %s with CALLS_DISABLED, writing and minting nothing', async (_name, run) => {
      callsMode = 'off';
      const fetchSpy = jest.spyOn(global, 'fetch');

      const refusal = await run(service).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toEqual(disabled);
      expect(redis.set).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(turnMeter.monthEgressBytes).not.toHaveBeenCalled();
      expect(fcmSend).not.toHaveBeenCalled();
    });

    it('reads a missing row as off, and accuses it at error - unlike a real off', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      callsMode = undefined;

      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(ForbiddenException);
      expect(captured(error)).toContain('platform_config row 1 is MISSING');
    });

    it('logs a real off as a refusal, never as a defect', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      callsMode = 'off';

      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(ForbiddenException);
      expect(error).not.toHaveBeenCalled();
    });

    it('refuses rather than guesses when the column holds a value nobody understands', async () => {
      callsMode = 'on';

      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(/unknown value: on/);
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('counts one call started per room minted, and none for a refusal (docs/wiki/usage-dashboard.md)', async () => {
      callsMode = 'audio';
      usageCounted.mockClear();
      await service.initiateCall('caller', 'group-1');
      expect(usageCounted.mock.calls).toEqual([['calls']]);
      usageCounted.mockClear();
      callsMode = 'off';
      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(ForbiddenException);
      expect(usageCounted).not.toHaveBeenCalled();
    });

    it('audio places and rings an audio call', async () => {
      callsMode = 'audio';
      pushTokenRepo.find.mockResolvedValue([]);
      const { roomId } = await service.initiateCall('caller', 'group-1');

      await expect(ringAndSettle(service, 'caller', 'group-1', roomId, false)).resolves.toEqual({
        rang: 0,
      });
      expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(true);
    });

    it('audio refuses a ring asking for video with CALLS_VIDEO_DISABLED, and opens no window', async () => {
      callsMode = 'audio';
      const { roomId } = await service.initiateCall('caller', 'group-1');

      const refusal = await service
        .ringGroup('caller', 'group-1', roomId, true)
        .catch((e: unknown) => e);

      expect((refusal as ForbiddenException).getResponse()).toEqual({
        code: 'CALLS_VIDEO_DISABLED',
        message: 'Video calls are not available on this server.',
      });
      expect([...redisStore.keys()].some((k) => k.endsWith(':answer_by'))).toBe(false);
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
    });

    it('audio_video rings a video call', async () => {
      callsMode = 'audio_video';
      pushTokenRepo.find.mockResolvedValue([]);
      const { roomId } = await service.initiateCall('caller', 'group-1');

      await expect(ringAndSettle(service, 'caller', 'group-1', roomId, true)).resolves.toEqual({
        rang: 0,
      });
      expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(true);
    });

    it('never gates what stops or records a call: ring-end and presence work when off', async () => {
      callsMode = 'off';
      (getApps as jest.Mock).mockReturnValueOnce([]);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await expect(service.endRing('caller', 'group-1', 'call-1', 'ended')).resolves.toEqual({
        notified: 0,
      });
      await expect(
        service.reportCallPresence('caller', 'device-a', { active: false })
      ).resolves.toEqual({ ok: true });
    });

    it('reads the switch on every request - a kill holds from the next one', async () => {
      callsMode = 'audio_video';
      await service.initiateCall('caller', 'group-1');
      callsMode = 'off';

      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(ForbiddenException);
    });
  });

  it('stores and clears call presence per device', async () => {
    await service.reportCallPresence('user-1', 'device-a', {
      active: true,
      callId: 'call-1',
      groupId: 'group-1',
    });

    const sibling = await service.getSiblingCallStatus('user-1', 'device-b');
    expect(sibling).toEqual({
      active: true,
      deviceId: 'device-a',
      callId: 'call-1',
      groupId: 'group-1',
      since: expect.any(Number),
    });

    const sameDevice = await service.getSiblingCallStatus('user-1', 'device-a');
    expect(sameDevice).toEqual({ active: false });

    await service.reportCallPresence('user-1', 'device-a', { active: false });
    const afterClear = await service.getSiblingCallStatus('user-1', 'device-b');
    expect(afterClear).toEqual({ active: false });
  });

  describe('the account is TOLD when a device reports its call presence (owner web log 1.8.3)', () => {
    const siblingFrames = () =>
      redis.publish.mock.calls
        .filter(([channel]) => channel === 'chat:channel_events')
        .map(([, message]) => JSON.parse(message) as Record<string, unknown>);

    beforeEach(() => redis.publish.mockClear());

    it('a set presence sends one content-free frame to the account, naming the reporting device', async () => {
      await service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' });

      const frames = siblingFrames();
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({
        type: 'calls.sibling.changed',
        data: { deviceId: 'device-a' },
        userIds: ['user-1'],
      });
    });

    it("a clear of the device's own claim is told too (a sibling resets its notice); another device's clear and an empty clear are not", async () => {
      await service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' });
      redis.publish.mockClear();

      await service.reportCallPresence('user-1', 'device-b', { active: false });
      expect(siblingFrames()).toHaveLength(0);

      await service.reportCallPresence('user-1', 'device-a', { active: false });
      expect(siblingFrames()).toHaveLength(1);

      redis.publish.mockClear();
      await service.reportCallPresence('user-1', 'device-a', { active: false });
      expect(siblingFrames()).toHaveLength(0);
    });

    it('a frame that cannot be published never fails the presence write, and is said', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      redis.publish.mockRejectedValueOnce(new Error('redis down'));

      await expect(
        service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' })
      ).resolves.toEqual({ ok: true });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('sibling-call frame NOT sent'));
      expect(redisStore.has('call:user_active:user-1')).toBe(true);
    });
  });

  it('does not believe a presence whose call has no live room binding, and clears it', async () => {
    await service.reportCallPresence('user-1', 'device-a', {
      active: true,
      callId: 'call-gone',
      groupId: 'group-1',
    });
    expect(redisStore.has('call:user_active:user-1')).toBe(true);

    expect(await service.getSiblingCallStatus('user-1', 'device-b')).toEqual({ active: false });
    expect(redisStore.has('call:user_active:user-1')).toBe(false);
  });

  it('writes the claim with its device id and only a backstop lease', async () => {
    redis.set.mockClear();
    await service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' });
    const write = redis.set.mock.calls.find(([key]) => key === 'call:user_active:user-1');
    expect(JSON.parse(String(write?.[1])).deviceId).toBe('device-a');
    expect(write?.slice(2)).toEqual(['EX', USER_CALL_PRESENCE_BACKSTOP_SEC]);
  });

  it('does not believe a claim whose device is offline, keeps it, and believes it again once back', async () => {
    await service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' });
    redisStore.delete('user:online:user-1:device-a');
    expect(await service.getSiblingCallStatus('user-1', 'device-b')).toEqual({ active: false });
    expect(redisStore.has('call:user_active:user-1')).toBe(true);
    redisStore.set('user:online:user-1:device-a', 'sessions');
    expect((await service.getSiblingCallStatus('user-1', 'device-b')).active).toBe(true);
  });

  it('believes a claim while its device is online', async () => {
    await service.reportCallPresence('user-1', 'device-a', { active: true, callId: 'call-1' });
    expect((await service.getSiblingCallStatus('user-1', 'device-b')).active).toBe(true);
  });

  it('does not believe a presence that names no call at all', async () => {
    await service.reportCallPresence('user-1', 'device-a', { active: true });
    expect(await service.getSiblingCallStatus('user-1', 'device-b')).toEqual({ active: false });
    expect(redisStore.has('call:user_active:user-1')).toBe(false);
  });

  it('keeps a presence while its call binding lives', async () => {
    await service.reportCallPresence('user-1', 'device-a', {
      active: true,
      callId: 'call-1',
      groupId: 'group-1',
    });
    expect((await service.getSiblingCallStatus('user-1', 'device-b')).active).toBe(true);
    expect(redisStore.has('call:user_active:user-1')).toBe(true);
  });

  describe('ring fan-out (WP-XP-5)', () => {
    beforeEach(() => {
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      groupMemberRepo.find.mockResolvedValue([
        { userId: 'caller' },
        { userId: 'callee-android' },
        { userId: 'callee-ios-voip' },
        { userId: 'callee-ios-legacy' },
      ]);
      fcmSend.mockResolvedValue('msg-id');
      apnsVoip.sendVoipPush.mockResolvedValue(true);
    });

    it('rejects ring from non-members', async () => {
      groupMemberRepo.findOne.mockResolvedValue(null);
      await expect(service.ringGroup('intruder', 'group-1', 'call-1', false)).rejects.toThrow(
        ForbiddenException
      );
    });

    it('records the fan-out once, kind ring: an accepted FCM ring and a VoIP token APNs said is gone', async () => {
      pushTokenRepo.find.mockResolvedValue([
        { id: 'a', userId: 'callee-android', deviceId: 'd1', token: 'fcm-a', platform: 'android' },
        {
          id: 'b',
          userId: 'callee-ios-voip',
          deviceId: 'd2',
          token: 'fcm-b',
          platform: 'ios',
          voipToken: 'voip-b',
        },
      ]);
      apnsVoip.sendVoipPush.mockResolvedValue('gone');

      await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);
      await PUSH_DELIVERY_RECORDER.settled();

      const writes = pushTokenRepo.manager.query.mock.calls;
      const increments = writes.filter(([sql]) => sql.includes('push_delivery_daily'));
      expect(increments).toHaveLength(1);
      expect(increments[0][1]).toEqual([
        'ring',
        ['android', 'android', 'ios', 'ios', 'ios'],
        ['accepted', 'attempted', 'attempted', 'failed', 'pruned'],
        ['', '', '', 'apns-voip/gone', ''],
        [1, 1, 1, 1, 1],
      ]);
      const stamps = writes.filter(([sql]) => sql.includes('"lastPushSentAt"'));
      expect(stamps.map(([, params]) => params)).toEqual([[['a']]]);
    });

    it('records the fan-out even when clearing a gone VoIP token throws - in a finally', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: 'b',
          userId: 'callee-ios-voip',
          deviceId: 'd2',
          token: 'fcm-b',
          platform: 'ios',
          voipToken: 'voip-b',
        },
      ]);
      apnsVoip.sendVoipPush.mockResolvedValue('gone');
      pushTokenRepo.update.mockRejectedValueOnce(new Error('connection terminated'));

      await expect(ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).rejects.toThrow(
        'connection terminated'
      );
      await PUSH_DELIVERY_RECORDER.settled();

      const increments = pushTokenRepo.manager.query.mock.calls.filter(([sql]) =>
        sql.includes('push_delivery_daily')
      );
      expect(increments.map(([, params]) => params)).toEqual([
        ['ring', ['ios', 'ios'], ['attempted', 'failed'], ['', 'apns-voip/gone'], [1, 1]],
      ]);
    });

    it.each([
      ['a review account ringing members', 'caller'],
      ['a member ringing a review account', 'callee-android'],
    ])('refuses %s with REVIEW_COHORT_BOUNDARY and rings nobody', async (_case, reviewer) => {
      const saved = process.env.SERVICE_ACCOUNT_USER_ID;
      process.env.SERVICE_ACCOUNT_USER_ID = reviewer;
      try {
        const err = await service
          .ringGroup('caller', 'group-1', 'call-1', false)
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ForbiddenException);
        expect((err as ForbiddenException).getResponse()).toMatchObject({
          code: 'REVIEW_COHORT_BOUNDARY',
        });
        expect(fcmSend).not.toHaveBeenCalled();
        expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
      } finally {
        if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
        else process.env.SERVICE_ACCOUNT_USER_ID = saved;
      }
    });

    it('routes each platform to its ring transport and never rings the caller', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '1',
          userId: 'callee-android',
          deviceId: 'd1',
          token: 'fcm-a',
          platform: 'android',
          voipToken: null,
        },
        {
          id: '2',
          userId: 'callee-ios-voip',
          deviceId: 'd2',
          token: 'fcm-b',
          platform: 'ios',
          voipToken: 'voip-b',
        },
        {
          id: '3',
          userId: 'callee-ios-legacy',
          deviceId: 'd3',
          token: 'fcm-c',
          platform: 'ios',
          voipToken: null,
        },
      ]);

      const result = await ringAndSettle(service, 'caller', 'group-1', 'call-1', true);

      expect(result.rang).toBe(3);
      // Caller's own userId is excluded from the token lookup.
      const lookup = pushTokenRepo.find.mock.calls[0][0].where.userId._value as string[];
      expect(lookup).not.toContain('caller');
      // Android + legacy iOS ride FCM; the VoIP-capable iOS device rides APNs directly.
      expect(fcmSend).toHaveBeenCalledTimes(2);
      expect(fcmSend.mock.calls[0][0].data.type).toBe('call_ring');
      expect(fcmSend.mock.calls[0][0].data.hasVideo).toBe('true');
      expect(apnsVoip.sendVoipPush).toHaveBeenCalledWith(
        'voip-b',
        expect.objectContaining({ type: 'call_ring', callId: 'call-1', groupId: 'group-1' }),
        expect.any(Number)
      );
    });

    /** WP-C6: Apple requires every VoIP push to raise a CallKit call, so what it carries and when. */
    describe('the VoIP push of the native ring', () => {
      const voipDevice = {
        id: '2',
        userId: 'callee-ios-voip',
        deviceId: 'd2',
        token: 'fcm-b',
        platform: 'ios',
        voipToken: 'voip-b',
      };

      beforeEach(() => {
        pushTokenRepo.find.mockResolvedValue([voipDevice]);
      });

      it('names nobody, and carries the server answer deadline as its expiry', async () => {
        groupMemberRepo.manager.query.mockImplementation((sql: string) =>
          sql.includes('dm_groups')
            ? Promise.resolve([{ name: 'Secret group', isGroup: true }])
            : baseQuery(sql)
        );

        expect(await ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).toEqual({
          rang: 1,
        });

        const [, payload, expiresAtSec] = apnsVoip.sendVoipPush.mock.calls[0];
        expect(Object.keys(payload).sort()).toEqual(
          ['callId', 'callerId', 'groupId', 'hasVideo', 'ringUntil', 'type'].sort()
        );
        expect(JSON.stringify(payload)).not.toContain('Secret group');
        const answerBy = Number(redisStore.get('call:room:call-1:answer_by'));
        expect(payload.ringUntil).toBe(String(answerBy));
        expect(expiresAtSec).toBe(Math.floor(answerBy / 1000));
      });

      it('carries the media kind the caller asked for (audio and video)', async () => {
        await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);
        expect(apnsVoip.sendVoipPush.mock.calls[0][1].hasVideo).toBe('false');
        apnsVoip.sendVoipPush.mockClear();
        await ringAndSettle(service, 'caller', 'group-1', 'call-1', true);
        expect(apnsVoip.sendVoipPush.mock.calls[0][1].hasVideo).toBe('true');
      });

      it('never announces video when calls_mode is audio only (B2): refused, no VoIP push', async () => {
        callsMode = 'audio';
        apnsVoip.sendVoipPush.mockClear();
        const refusal = await service
          .ringGroup('caller', 'group-1', 'call-3', true)
          .catch((e: unknown) => e);
        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: 'CALLS_VIDEO_DISABLED',
        });
        expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
      });

      it('is withheld once the ring has ended', async () => {
        await service.endRing('caller', 'group-1', 'call-1', 'cancelled');
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

        expect(await ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).toEqual({
          rang: 0,
        });
        expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
        expect(captured(log)).toContain('VoIP push withheld - the ring ended (cancelled)');
        log.mockRestore();
      });

      it('is withheld once the answer window has closed', async () => {
        redisStore.set('call:room:call-1:answer_by', String(Date.now() - 1));

        expect(await ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).toEqual({
          rang: 0,
        });
        expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
      });

      it('lets no member of ANOTHER conversation end this ring', async () => {
        await service.endRing('caller', 'group-other', 'call-1', 'cancelled');

        expect(redisStore.has('call:room:call-1:ring_ended')).toBe(false);
      });

      it('rings no VoIP device, and says why once, without the APNs key - no FCM alert instead', async () => {
        apnsVoip.isConfigured.mockReturnValue(false);
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

        expect(await ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).toEqual({
          rang: 0,
        });
        expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
        expect(fcmSend).not.toHaveBeenCalled();
        expect(captured(error)).toContain('APNS_VOIP_* is not configured');
        apnsVoip.isConfigured.mockReturnValue(true);
        error.mockRestore();
      });
    });

    it('rings an iPhone without a VoIP token with a GENERIC alert: no caller, no conversation name', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '1',
          userId: 'callee-android',
          deviceId: 'd1',
          token: 'fcm-a',
          platform: 'android',
          voipToken: null,
          locale: 'en',
        },
        {
          id: '3',
          userId: 'callee-ios-legacy',
          deviceId: 'd3',
          token: 'fcm-c',
          platform: 'ios',
          voipToken: null,
          locale: 'en',
        },
        {
          id: '4',
          userId: 'callee-ios-legacy',
          deviceId: 'd4',
          token: 'fcm-d',
          platform: 'ios',
          voipToken: null,
          locale: null,
        },
      ]);

      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000_000_000);
      try {
        await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);
      } finally {
        now.mockRestore();
      }

      const sent = (token: string) =>
        fcmSend.mock.calls.map((c) => c[0]).find((m) => m.token === token);
      // Android is handed ids only: its ring names the caller from the phone's own copy (decision 6).
      expect(sent('fcm-a').data).toEqual({
        type: 'call_ring',
        groupId: 'group-1',
        callId: 'call-1',
        callerId: 'caller',
        hasVideo: 'false',
      });
      // The iPhone is told only that a call is coming, in its own language (base locale when unknown).
      expect(sent('fcm-c').apns.payload.aps.alert).toEqual({
        title: 'Canari',
        body: 'Incoming call',
      });
      expect(sent('fcm-d').apns.payload.aps.alert).toEqual({
        title: 'Canari',
        body: 'Appel entrant',
      });
      // What the iPhone's notification extension needs to file the banner (NotificationService.swift
      // `call_ring` case): the type and ids in the payload, an ALERT push the extension runs on,
      // and a ring that dies with its 60 s window.
      const ios = sent('fcm-c');
      expect(ios.apns.payload.type).toBe('call_ring');
      expect(ios.apns.payload.groupId).toBe('group-1');
      expect(ios.apns.payload.callId).toBe('call-1');
      expect(ios.apns.payload.aps['mutable-content']).toBe(1);
      // Canari's own ring, never the system tone (sounds.md, the C1 ring on every surface).
      expect(ios.apns.payload.aps.sound).toBe('canari_ring_callkit.wav');
      expect(ios.apns.headers['apns-push-type']).toBe('alert');
      expect(ios.apns.headers['apns-collapse-id']).toBe('call-1');
      expect(ios.apns.headers['apns-expiration']).toBe('1000000060');
      // Android's ttl is the same window and carries no APNs header.
      expect(sent('fcm-a').android.ttl).toBe(60_000);
      // Neither the data nor the APNs payload keys carry a name: FCM merges the first into the second.
      for (const token of ['fcm-a', 'fcm-c', 'fcm-d']) {
        const message = sent(token);
        for (const key of ['callerName', 'senderName', 'groupName']) {
          expect(message.data).not.toHaveProperty(key);
          expect(message.apns.payload).not.toHaveProperty(key);
        }
        expect(message.data.type).toBe('call_ring');
      }
    });

    it('never pushes a ring to a member whose call permission refuses this conversation', async () => {
      // First read: who is in the group. Second: each callee's permission and level.
      groupMemberRepo.find
        .mockResolvedValueOnce([
          { userId: 'caller' },
          { userId: 'refused' },
          { userId: 'muted' },
          { userId: 'muted-but-allows' },
          { userId: 'default' },
        ])
        .mockResolvedValueOnce([
          { userId: 'refused', notifLevel: 'all', callsAllowed: false },
          { userId: 'muted', notifLevel: 'none', callsAllowed: null },
          { userId: 'muted-but-allows', notifLevel: 'none', callsAllowed: true },
          { userId: 'default', notifLevel: 'mentions', callsAllowed: null },
        ]);
      pushTokenRepo.find.mockResolvedValue([]);

      await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);

      const lookup = pushTokenRepo.find.mock.calls[0][0].where.userId._value as string[];
      expect(lookup.sort()).toEqual(['default', 'muted-but-allows']);
    });

    it('rings nobody, and asks for no token, when every callee refused calls', async () => {
      groupMemberRepo.find
        .mockResolvedValueOnce([{ userId: 'caller' }, { userId: 'refused' }])
        .mockResolvedValueOnce([{ userId: 'refused', notifLevel: 'all', callsAllowed: false }]);

      expect(await ringAndSettle(service, 'caller', 'group-1', 'call-1', false)).toEqual({
        rang: 0,
      });
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
      expect(fcmSend).not.toHaveBeenCalled();
      expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
    });

    it('answers the caller before any push, whatever the callee chose', async () => {
      groupMemberRepo.find.mockResolvedValueOnce([{ userId: 'caller' }, { userId: 'callee' }]);
      // The fan-out starts by reading the callees' permission; it never answers.
      groupMemberRepo.find.mockReturnValueOnce(new Promise(() => {}));

      await expect(
        service.ringGroup('caller', 'group-1', 'call-1', false)
      ).resolves.toBeUndefined();
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
    });

    it('clears the voipToken when APNs reports it gone', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '2',
          userId: 'callee-ios-voip',
          deviceId: 'd2',
          token: 'fcm-b',
          platform: 'ios',
          voipToken: 'voip-b',
        },
      ]);
      apnsVoip.sendVoipPush.mockResolvedValue('gone');

      const result = await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);

      expect(result.rang).toBe(0);
      expect(pushTokenRepo.update).toHaveBeenCalledWith({ id: '2' }, { voipToken: null });
    });

    it('ring-end notifies every member device including the sender user', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '1',
          userId: 'caller',
          deviceId: 'd0',
          token: 'fcm-0',
          platform: 'android',
          voipToken: null,
        },
        {
          id: '2',
          userId: 'callee-android',
          deviceId: 'd1',
          token: 'fcm-a',
          platform: 'android',
          voipToken: null,
        },
      ]);

      const result = await service.endRing('caller', 'group-1', 'call-1', 'answered');

      expect(result.notified).toBe(2);
      const lookup = pushTokenRepo.find.mock.calls[0][0].where.userId._value as string[];
      expect(lookup).toContain('caller');
      // Content-free push WP-W6 (owner, 2026-11-04, N2): Google and Apple read EXACTLY these three
      // keys - no `groupId`, so a ring's end no longer names the conversation. Both receivers find
      // the ring by `callId` alone (callsCompiled.test.ts, androidCallRing.test.ts).
      const sent = fcmSend.mock.calls[0][0];
      expect(sent.data).toEqual({ type: 'call_ring_end', callId: 'call-1', reason: 'answered' });
      const { aps, ...apnsCustom } = sent.apns.payload;
      expect(aps).toEqual({ 'content-available': 1 });
      expect(apnsCustom).toEqual({ type: 'call_ring_end', callId: 'call-1', reason: 'answered' });
    });

    /**
     * A dead token is told by the CODE Firebase Admin sets at the throw: its message ("Requested
     * entity was not found.") never names it, so a decision read from `String(e)` never deleted one.
     * And a generic `invalid-argument` (a payload fault too) never deletes a working device's row.
     */
    it.each([
      ['messaging/registration-token-not-registered', true],
      ['messaging/invalid-registration-token', true],
      ['messaging/invalid-argument', false],
      ['messaging/server-unavailable', false],
    ])('ring-end on FCM code %s deletes the token row: %s', async (code, deleted) => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '7',
          userId: 'callee-android',
          deviceId: 'd7',
          token: 'fcm-7',
          platform: 'android',
          voipToken: null,
        },
      ]);
      fcmSend.mockRejectedValueOnce(
        Object.assign(new Error('Requested entity was not found.'), { code })
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      const result = await service.endRing('caller', 'group-1', 'call-1', 'answered');

      expect(result.notified).toBe(0);
      expect(pushTokenRepo.delete.mock.calls).toEqual(deleted ? [[{ id: '7' }]] : []);
      // A gone token is an expected outcome, one INFO line; any other failure is the WARN.
      const accused = captured(warn).includes(`code=${code}`);
      expect(accused).toBe(!deleted);
      expect(captured(log).includes(`code=${code}`)).toBe(deleted);
      warn.mockRestore();
      log.mockRestore();
    });

    it('ring-end reports a refused credential at ERROR as ours, and keeps the token', async () => {
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '8',
          userId: 'callee',
          deviceId: 'd8',
          token: 'fcm-8',
          platform: 'ios',
          voipToken: null,
        },
      ]);
      fcmSend.mockRejectedValueOnce(
        Object.assign(new Error('SenderId mismatch'), { code: 'messaging/mismatched-credential' })
      );
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await service.endRing('caller', 'group-1', 'call-1', 'answered');

      expect(pushTokenRepo.delete).not.toHaveBeenCalled();
      expect(captured(error)).toContain(
        '[ring-end] FCM failed user=callee device=d8 code=messaging/mismatched-credential - OUR credentials'
      );
      error.mockRestore();
    });
  });

  describe('the server-side call record (WP-CALL-LOG)', () => {
    beforeEach(() => {
      process.env.CALL_ROOM_SECRET = 'test-secret';
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }, { userId: 'callee' }]);
    });
    afterEach(() => {
      delete process.env.CALL_ROOM_SECRET;
      jest.restoreAllMocks();
    });

    /**
     * The roomId this endpoint mints IS the callId every other line is keyed on - the ring
     * fan-out's and call-service's alike. If the invite line ever carried a different value the
     * two halves of a call could no longer be joined at all, which is the whole point of it.
     */
    it('names the invite with the very room id it hands back', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      const { roomId } = await service.initiateCall('caller', 'group-1');

      expect(captured(log)).toContain(`[call] invite room=${roomId} user=caller group=group-1`);
    });

    /** The caller's `POST /calls/ring`, which opens the window (a group with nobody else to ring). */
    const ring = async (roomId: string, callerId = 'caller') => {
      groupMemberRepo.find.mockResolvedValue([{ userId: callerId }]);
      return service.ringGroup(callerId, 'group-1', roomId, false);
    };

    /** The callee's half: asking for a token is the last thing seen before it joins the SFU. */
    it('names the join token, so a callee that never arrives is distinguishable', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1');
      await ring(roomId);

      await service.requestRoomToken('callee', 'group-1', roomId);

      expect(captured(log)).toContain(`[call] join-token room=${roomId} user=callee group=group-1`);
    });

    /**
     * F1: a room id is bound to the conversation it was opened in, for the ring window plus the
     * longest counted call - and the window `initiate` hands back is the one this binding holds.
     */
    it('binds the room to its group at initiate, for the ring window plus the call horizon', async () => {
      const { roomId, ringTimeoutMs } = await service.initiateCall('caller', 'group-1');

      expect(ringTimeoutMs).toBe(CALL_RING_TIMEOUT_SEC * 1000);
      expect(redis.set).toHaveBeenCalledWith(
        `call:room:${roomId}`,
        expect.any(String),
        'EX',
        CALL_RING_TIMEOUT_SEC + 4 * 60 * 60
      );
      expect(JSON.parse(redisStore.get(`call:room:${roomId}`)!).groupId).toBe('group-1');
    });

    /**
     * F1: a member of ANOTHER group who learnt the room id must not get a token for it - the
     * token would be signed for their own group and seat them in a call they are not part of.
     */
    it('refuses a token for a room bound to another group', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1');
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-2', userId: 'mallory' });

      await expect(service.requestRoomToken('mallory', 'group-2', roomId)).rejects.toThrow(
        ForbiddenException
      );
    });

    it('answers 410 for a room no initiate ever bound, or whose binding expired', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

      await expect(service.requestRoomToken('callee', 'group-1', 'room-9')).rejects.toThrow(
        GoneException
      );
    });

    /**
     * G1: the window opens when the caller RINGS, not at initiate. Everything between the two -
     * ICE servers, a first-time microphone prompt, the signalling join - used to eat into the
     * callee's 60 s, so the server could refuse an answer while the callee was still ringing.
     */
    it('opens the window at ring, however long the caller took to get there', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000_000);
      const { roomId } = await service.initiateCall('caller', 'group-1');

      // Before the ring there is no window at all: nobody has been rung yet.
      await expect(service.requestRoomToken('callee', 'group-1', roomId)).rejects.toThrow(
        GoneException
      );

      // A slow setup: the caller rings 45 s after initiate. The callee still gets its full 60 s.
      const rungAt = 1_000_000 + 45_000;
      now.mockReturnValue(rungAt);
      await ring(roomId);
      now.mockReturnValue(rungAt + CALL_RING_TIMEOUT_SEC * 1000);
      await expect(service.requestRoomToken('callee', 'group-1', roomId)).resolves.toHaveProperty(
        'roomToken'
      );
    });

    it('opens the window once, from the caller only', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000_000);
      const { roomId } = await service.initiateCall('caller', 'group-1');

      await expect(ring(roomId, 'callee')).rejects.toThrow(ForbiddenException);
      await ring(roomId);
      // A retried ring later must not extend the window it already opened.
      now.mockReturnValue(1_000_000 + 30_000);
      await ring(roomId);
      expect(Number(redisStore.get(`call:room:${roomId}:answer_by`))).toBe(
        1_000_000 + CALL_RING_TIMEOUT_SEC * 1000
      );
    });

    /** "Once" is ONE atomic write, so two rings in flight together cannot both open a window. */
    it('opens the window once under concurrent rings, and never rewrites the binding', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1');
      redis.set.mockClear();

      await Promise.all([ring(roomId), ring(roomId)]);

      const writes = redis.set.mock.calls.filter(([key]) => String(key).startsWith('call:room:'));
      expect(writes.map(([key]) => key)).toEqual([
        `call:room:${roomId}:answer_by`,
        `call:room:${roomId}:answer_by`,
      ]);
      expect(writes.every((w) => w.includes('NX'))).toBe(true);
      expect(captured(warn)).toContain('rung again - the first window stands');
    });

    /** The lot 1 binding (no caller) is refused explicitly: nobody may ring it. Dev only, one deploy. */
    it('refuses a binding written before the ring window existed, and says why', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      redisStore.set('call:room:old', JSON.stringify({ groupId: 'group-1', answerBy: 9e15 }));

      await expect(service.requestRoomToken('callee', 'group-1', 'old')).rejects.toThrow(
        GoneException
      );
      expect(captured(warn)).toContain('predates the ring window');
    });

    /** F2: the ring window is enforced HERE, on one clock, whatever the callee's timer did. */
    it('answers 410 once the ring window has closed', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const now = jest.spyOn(Date, 'now');
      now.mockReturnValue(1_000_000);
      const { roomId } = await service.initiateCall('caller', 'group-1');
      await ring(roomId);

      now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000);
      await expect(service.requestRoomToken('callee', 'group-1', roomId)).resolves.toHaveProperty(
        'roomToken'
      );

      now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000 + 1);
      await expect(service.requestRoomToken('callee', 'group-1', roomId)).rejects.toThrow(
        GoneException
      );
    });

    /**
     * THE LATE-ANSWER FIX (2026-12-05): an answer given ON THE RING in time reaches the server at the
     * tap (`noteAnswerOnRing`, PushSecret), and holds the call for that user past the window - the
     * phone's unlock and the app's opening are not lateness - for CALL_ANSWER_JOIN_SEC, never longer.
     */
    describe('an answer given on the native ring', () => {
      beforeEach(() => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      });

      it('holds the call past the ring window, for the bound and no longer', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);

        const tappedAt = 1_000_000 + 13_000;
        now.mockReturnValue(tappedAt);
        await expect(
          service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId)
        ).resolves.toEqual({
          joinBy: tappedAt + CALL_ANSWER_JOIN_SEC * 1000,
        });

        now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000 + 30_000);
        await expect(service.requestRoomToken('callee', 'group-1', roomId)).resolves.toHaveProperty(
          'roomToken'
        );

        now.mockReturnValue(tappedAt + CALL_ANSWER_JOIN_SEC * 1000 + 1);
        await expect(service.requestRoomToken('callee', 'group-1', roomId)).rejects.toThrow(
          GoneException
        );
      });

      it('holds it for the user who answered only', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId);

        now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000 + 1);
        await expect(service.requestRoomToken('other', 'group-1', roomId)).rejects.toThrow(
          GoneException
        );
      });

      it('a repeated tap never extends the first', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId);
        now.mockReturnValue(1_000_000 + 40_000);
        await expect(
          service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId)
        ).resolves.toEqual({
          joinBy: 1_000_000 + CALL_ANSWER_JOIN_SEC * 1000,
        });
      });

      it('a tap after the window is no answer: 410, and nothing is held', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000 + 1);
        await expect(
          service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId)
        ).rejects.toThrow(GoneException);
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
      });

      it('a ring already ended (cancelled by the caller) refuses the tap', async () => {
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await service.endRing('caller', 'group-1', roomId, 'cancelled');
        await expect(
          service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId)
        ).rejects.toThrow(GoneException);
      });

      it('the caller cannot answer its own call, and a room of another group is refused', async () => {
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await expect(
          service.noteAnswerOnRing('caller', 'caller-dev', 'group-1', roomId)
        ).rejects.toThrow(ForbiddenException);
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-2', userId: 'mallory' });
        await expect(
          service.noteAnswerOnRing('mallory', 'mallory-dev', 'group-2', roomId)
        ).rejects.toThrow(ForbiddenException);
      });

      it('the caller reads how long a callee who answered on the ring may still join', async () => {
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValue(1_000_000);
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
        await service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId);

        now.mockReturnValue(1_000_000 + CALL_RING_TIMEOUT_SEC * 1000);
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: (CALL_ANSWER_JOIN_SEC - CALL_RING_TIMEOUT_SEC) * 1000,
        });

        now.mockReturnValue(1_000_000 + CALL_ANSWER_JOIN_SEC * 1000);
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
      });

      it('an answer from a user in a block with the caller is refused, as its token would be', async () => {
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        const refuse = jest
          .spyOn(service as unknown as { refuseIfBlocked: () => Promise<void> }, 'refuseIfBlocked')
          .mockRejectedValue(new ForbiddenException('blocked'));
        await expect(
          service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId)
        ).rejects.toThrow(ForbiddenException);
        refuse.mockRestore();
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
      });

      it('the field and its expiry are written in ONE transaction', async () => {
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        redis.multi.mockClear();
        await service.noteAnswerOnRing('callee', 'callee-dev', 'group-1', roomId);
        expect(redis.multi).toHaveBeenCalledTimes(1);
        expect(redis.hsetnx).toHaveBeenCalledTimes(1);
        expect(redis.pexpire).toHaveBeenCalledTimes(1);
      });

      it("only the room's caller may read it", async () => {
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await expect(service.answeredOnRing('callee', 'group-1', roomId)).rejects.toThrow(
          ForbiddenException
        );
      });
    });

    /**
     * A ring `ring-end` recorded as over refuses an answer INSIDE the window: a native answer whose
     * intent outlived its call (cancelled by the caller, declined, taken by a sibling) must not join.
     */
    it.each(['cancelled', 'answered', 'ended'] as const)(
      'answers 410 once ring-end recorded the ring %s, inside the window',
      async (reason) => {
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
        const { roomId } = await service.initiateCall('caller', 'group-1');
        await ring(roomId);
        await expect(service.requestRoomToken('callee', 'group-1', roomId)).resolves.toHaveProperty(
          'roomToken'
        );

        await service.endRing('caller', 'group-1', roomId, reason);

        await expect(service.requestRoomToken('callee', 'group-1', roomId)).rejects.toThrow(
          GoneException
        );
        expect(captured(log)).toContain(`the ring ended (${reason})`);
      }
    );

    /** The answering device asks for its token before its own `ring-end answered`: never refused. */
    it('gives the answering device its token before its own ring-end, and its sibling none after', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1');
      await ring(roomId);

      await expect(service.requestRoomToken('callee', 'group-1', roomId)).resolves.toHaveProperty(
        'roomToken'
      );
      await service.endRing('callee', 'group-1', roomId, 'answered');
      await expect(service.requestRoomToken('callee', 'group-1', roomId)).rejects.toThrow(
        GoneException
      );
    });

    /** Both halves fail for one reason, and only the caller's half used to say so. */
    it('accuses the missing room secret on the answer path too', async () => {
      delete process.env.CALL_ROOM_SECRET;
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await expect(service.requestRoomToken('callee', 'group-1', 'room-9')).rejects.toThrow(
        ServiceUnavailableException
      );
      expect(captured(error)).toContain('CALL_ROOM_SECRET is not set');
    });

    /**
     * `rang=0/3` on its own reads as "three devices, none reachable". Without Firebase the truth
     * is that this server never asked any of them, and that is a server fault, not a fleet one.
     */
    it('names Firebase once when it is the reason no FCM device was asked', async () => {
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }, { userId: 'callee-android' }]);
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '1',
          userId: 'callee-android',
          deviceId: 'd1',
          token: 'fcm-a',
          platform: 'android',
          voipToken: null,
        },
        {
          id: '2',
          userId: 'callee-ios-voip',
          deviceId: 'd2',
          token: 'fcm-b',
          platform: 'ios',
          voipToken: 'voip-b',
        },
      ]);
      apnsVoip.sendVoipPush.mockResolvedValue(true);
      (getApps as jest.Mock).mockReturnValueOnce([]);
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      const result = await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);

      // Once for the fan-out, not once per device: two Android handsets are not two faults.
      expect(error).toHaveBeenCalledTimes(1);
      expect(captured(error)).toContain('[ring] Firebase Admin is not initialised');
      expect(fcmSend).not.toHaveBeenCalled();
      // APNs VoIP does not go through Firebase, so that device is still rung.
      expect(result.rang).toBe(1);
    });

    /**
     * The guard used to sit INSIDE the loop and `break`. That stopped the remaining devices and
     * returned a count that read like a partial delivery rather than a server that never tried.
     */
    it('reports ring-end as nothing sent rather than as a partial delivery', async () => {
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }, { userId: 'callee-android' }]);
      pushTokenRepo.find.mockResolvedValue([
        {
          id: '1',
          userId: 'caller',
          deviceId: 'd0',
          token: 'fcm-0',
          platform: 'android',
          voipToken: null,
        },
        {
          id: '2',
          userId: 'callee-android',
          deviceId: 'd1',
          token: 'fcm-a',
          platform: 'android',
          voipToken: null,
        },
      ]);
      (getApps as jest.Mock).mockReturnValueOnce([]);
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      const result = await service.endRing('caller', 'group-1', 'call-1', 'ended');

      expect(result.notified).toBe(0);
      expect(fcmSend).not.toHaveBeenCalled();
      expect(captured(error)).toContain('[ring-end] Firebase Admin is not initialised');
    });

    /** A ring nobody could receive is not the same event as a ring nobody answered. */
    it('names a group with no one else in it', async () => {
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }]);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

      const result = await ringAndSettle(service, 'caller', 'group-1', 'call-1', false);

      expect(result.rang).toBe(0);
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
      expect(captured(warn)).toContain('[ring] call=call-1 group=group-1 has no other member');
    });
  });

  /**
   * WP-C7: calling somebody who blocked you - or whom you blocked - must not ring. Refused at
   * `initiate`, so the caller never sends the MLS invite and nothing rings anywhere; and at the
   * join token, for a block set while the call rang.
   */
  describe('a call is never placed across a block', () => {
    /** `user_blocks` holds a row between `caller` and `callee`, whoever set it. */
    const blockBetweenCallerAndCallee = () =>
      groupMemberRepo.manager.query.mockImplementation((sql: string, params?: unknown[]) =>
        sql.includes('user_blocks') && params?.includes('caller') && params?.includes('callee')
          ? Promise.resolve([{ '?column?': 1 }])
          : baseQuery(sql)
      );

    beforeEach(() => {
      process.env.CALL_ROOM_SECRET = 'test-secret';
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      // Rows are per device: the callee's two devices are one person to check.
      groupMemberRepo.find.mockResolvedValue([
        { userId: 'caller' },
        { userId: 'callee' },
        { userId: 'callee' },
      ]);
    });
    afterEach(() => {
      delete process.env.CALL_ROOM_SECRET;
      groupMemberRepo.manager.query.mockImplementation((sql: string) => baseQuery(sql));
      jest.restoreAllMocks();
    });

    it('refuses initiate with the neutral USER_BLOCKED answer, and binds no room', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      blockBetweenCallerAndCallee();

      const refusal = await service.initiateCall('caller', 'group-1').catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toEqual({
        code: 'USER_BLOCKED',
        message: 'This call cannot be placed.',
      });
      // No binding: without one, no ring window can open and no callee can ever get a token.
      expect(redis.set).not.toHaveBeenCalled();
      expect(captured(log)).toContain(
        '[call] initiate group=group-1 REFUSED user=caller: a block stands between the two'
      );
      // Checked once per person, not once per device row.
      const blockQueries = groupMemberRepo.manager.query.mock.calls.filter(([sql]) =>
        String(sql).includes('user_blocks')
      );
      expect(blockQueries).toHaveLength(1);
    });

    it('asks in both directions - the callee may be the one who blocked', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      blockBetweenCallerAndCallee();

      await expect(service.initiateCall('caller', 'group-1')).rejects.toThrow(ForbiddenException);

      const [sql, params] = groupMemberRepo.manager.query.mock.calls.find(([q]) =>
        String(q).includes('user_blocks')
      )!;
      expect(params).toEqual(['caller', 'callee']);
      expect(sql).toMatch(/"blockerId" = \$1 AND "blockedId" = \$2/);
      expect(sql).toMatch(/"blockerId" = \$2 AND "blockedId" = \$1/);
    });

    it('places the call when no block stands', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      await expect(service.initiateCall('caller', 'group-1')).resolves.toHaveProperty('roomId');
    });

    it('refuses the ring for a block set between initiate and ring, and opens no window', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      // The caller sat on the first microphone prompt; the callee blocked meanwhile.
      const { roomId } = await service.initiateCall('caller', 'group-1');
      blockBetweenCallerAndCallee();

      const refusal = await service
        .ringGroup('caller', 'group-1', roomId, false)
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'USER_BLOCKED' });
      // Nothing fanned out, and no answer window was left behind.
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
      expect(fcmSend).not.toHaveBeenCalled();
      expect(apnsVoip.sendVoipPush).not.toHaveBeenCalled();
      expect([...redisStore.keys()].some((k) => k.endsWith(':answer_by'))).toBe(false);
      expect(captured(log)).toContain(
        `[call] ring call=${roomId} REFUSED user=caller: a block stands between the two`
      );
    });

    it('refuses the join token for a block set while the call rang', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1');
      groupMemberRepo.find.mockResolvedValue([{ userId: 'caller' }]);
      await service.ringGroup('caller', 'group-1', roomId, false);

      blockBetweenCallerAndCallee();
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'callee' });
      const refusal = await service
        .requestRoomToken('callee', 'group-1', roomId)
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'USER_BLOCKED' });
    });
  });

  /**
   * WP-GC2 (2026-11-13): a conversation of more than two members places a GROUP call - behind its
   * own switch, with a seat cap signed into every room token, and a block that drops a member
   * instead of refusing the call (WP-C11).
   */
  describe('group calls (WP-GC2)', () => {
    const members = (...ids: string[]) => ids.map((userId) => ({ userId }));
    const claimsOf = (token: string) => jwt.verify(token, 'test-secret') as Record<string, unknown>;
    /** `user_blocks` rows standing inside the member set, as `blocksAmong` reads them. */
    const blocks = (...pairs: [string, string][]) =>
      groupMemberRepo.manager.query.mockImplementation((sql: string) =>
        sql.includes('user_blocks')
          ? Promise.resolve(pairs.map(([blockerId, blockedId]) => ({ blockerId, blockedId })))
          : baseQuery(sql)
      );
    /** The ring plan, read before the fan-out: who would be rung. */
    const prepareRing = (callerId: string, callId: string) =>
      (
        service as unknown as {
          prepareRing: (
            ...a: Parameters<CallsService['ringGroup']>
          ) => Promise<{ calleeIds: string[] } | null>;
        }
      ).prepareRing(callerId, 'group-1', callId, false);
    /** The user ids a push-token lookup asked for (`In([...])`). */
    const lastTokenLookup = (): unknown =>
      (pushTokenRepo.find.mock.lastCall![0] as { where: { userId: { _value: unknown } } }).where
        .userId._value;

    beforeEach(() => {
      process.env.CALL_ROOM_SECRET = 'test-secret';
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
    });
    afterEach(() => {
      delete process.env.CALL_ROOM_SECRET;
      groupMemberRepo.manager.query.mockImplementation((sql: string) => baseQuery(sql));
      jest.restoreAllMocks();
    });

    it('refuses a ring of another kind than the call was opened as - the cap follows the kind', async () => {
      groupCallsMode = 'mesh';
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      // Opened as AUDIO (4 seats), rung as VIDEO: it would be a 4-person video mesh.
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);

      const refusal = await service
        .ringGroup('caller', 'group-1', roomId, true)
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect(captured(warn)).toContain('rung as video, opened as audio');
      // No answer window was opened, nobody was rung.
      expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(false);
      expect(pushTokenRepo.find).not.toHaveBeenCalled();
    });

    it('refuses a VIDEO initiate on an audio-only server, before any room is bound', async () => {
      callsMode = 'audio';
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      const refusal = await service
        .initiateCall('caller', 'group-1', true, 2)
        .catch((e: unknown) => e);

      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'CALLS_VIDEO_DISABLED',
      });
      expect(redis.set).not.toHaveBeenCalled();
    });

    it('refuses a group token across the review cohort boundary, the caller included', async () => {
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
      groupMemberRepo.find.mockResolvedValue(members('caller'));
      await service.ringGroup('caller', 'group-1', roomId, false);
      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'b' });
      const cohort = jest.spyOn(service as never, 'refuseAcrossReviewCohort');

      await service.requestRoomToken('b', 'group-1', roomId, '2');

      expect(cohort).toHaveBeenCalledWith(
        'b',
        expect.arrayContaining(['caller', 'c', 'd']),
        `join-token room=${roomId}`
      );
    });

    it('a ring-end naming no room of this conversation stops only the sender devices, and says so', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      pushTokenRepo.find.mockResolvedValue([]);

      await service.endRing('b', 'group-1', 'no-such-room', 'answered');

      expect(lastTokenLookup()).toEqual(['b']);
      expect(captured(warn)).toContain('names no room of group=group-1 - their own devices only');
    });

    it('refuses a client that does not speak the mesh, at initiate and at the token', async () => {
      groupCallsMode = 'mesh';
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      // An old build says nothing: no room is bound for it.
      const refusal = await service.initiateCall('caller', 'group-1').catch((e: unknown) => e);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'GROUP_CALL_CLIENT_TOO_OLD',
      });
      expect(redis.set).not.toHaveBeenCalled();

      // Version 1 (random-IV media, no epoch key id) cannot share a call with this build: refused too.
      const v1Refusal = await service
        .initiateCall('caller', 'group-1', false, 1)
        .catch((e: unknown) => e);
      expect((v1Refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'GROUP_CALL_CLIENT_TOO_OLD',
      });
      expect(redis.set).not.toHaveBeenCalled();

      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
      groupMemberRepo.find.mockResolvedValue(members('caller'));
      await service.ringGroup('caller', 'group-1', roomId, false);
      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'b' });
      for (const declared of [undefined, '0', '1', 'mesh']) {
        const tokenRefusal = await service
          .requestRoomToken('b', 'group-1', roomId, declared)
          .catch((e: unknown) => e);
        expect((tokenRefusal as ForbiddenException).getResponse()).toMatchObject({
          code: 'GROUP_CALL_CLIENT_TOO_OLD',
        });
      }
      expect(captured(log)).toContain('groupCallVersion=unreadable');
    });

    it('rings a group call only on devices whose build speaks the mesh', async () => {
      groupCallsMode = 'mesh';
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
      fcmSend.mockResolvedValue('msg-id');
      groupMemberRepo.find.mockResolvedValue(
        ['b', 'c', 'd'].map((userId) => ({ userId, notifLevel: 'all', callsAllowed: null }))
      );
      pushTokenRepo.find.mockResolvedValue([
        { userId: 'b', deviceId: 'b1', token: 'tb', platform: 'android', groupCallVersion: 2 },
        { userId: 'c', deviceId: 'c1', token: 'tc', platform: 'android', groupCallVersion: 0 },
        { userId: 'd', deviceId: 'd1', token: 'td', platform: 'android', groupCallVersion: 2 },
        // A build of the first mesh (v1.10.0 line): random-IV media, would drop every frame.
        { userId: 'e', deviceId: 'e1', token: 'te', platform: 'android', groupCallVersion: 1 },
      ]);

      const { rang } = await ringAndSettle(service, 'caller', 'group-1', roomId, false);

      expect(rang).toBe(2);
      expect(fcmSend).toHaveBeenCalledTimes(2);
      expect(captured(log)).toContain('skipped=2 device(s) whose build predates group calls');
    });

    it('refuses a group call with GROUP_CALLS_DISABLED while the switch is off, and binds no room', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      const refusal = await service.initiateCall('caller', 'group-1').catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'GROUP_CALLS_DISABLED',
      });
      expect(redis.set).not.toHaveBeenCalled();
      expect(captured(log)).toContain('group calls are closed (group_calls_mode=off)');
    });

    it('leaves a 1:1 call untouched by the switch: no seat claim, no seat in the binding', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      groupMemberRepo.find.mockResolvedValue(members('caller', 'callee'));

      const { roomId, roomToken } = await service.initiateCall('caller', 'group-1');

      expect(claimsOf(roomToken)).not.toHaveProperty('max_seats');
      expect(JSON.parse(redisStore.get(`call:room:${roomId}`)!)).not.toHaveProperty('maxSeats');
    });

    it.each([
      [false, 4],
      [true, 3],
    ])(
      'signs the mesh cap into the token and the binding (video=%s -> %i seats)',
      async (video, seats) => {
        groupCallsMode = 'mesh';
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

        const { roomId, roomToken } = await service.initiateCall('caller', 'group-1', video, 2);

        expect(claimsOf(roomToken)).toMatchObject({
          room_id: roomId,
          sub: 'caller',
          max_seats: seats,
        });
        expect(JSON.parse(redisStore.get(`call:room:${roomId}`)!).maxSeats).toBe(seats);
      }
    );

    it('without a relay, a group call is the mesh: no mode claim, none in the binding or the answer', async () => {
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      const answer = await service.initiateCall('caller', 'group-1', false, 2);

      expect(answer).not.toHaveProperty('mode');
      expect(claimsOf(answer.roomToken)).not.toHaveProperty('mode');
      expect(JSON.parse(redisStore.get(`call:room:${answer.roomId}`)!)).not.toHaveProperty('mode');
    });

    it.each([false, true])(
      'with call_relay=call-service a caller whose build speaks the SFU leg goes through the relay (video=%s): mode sfu and the relay cap, signed for every member',
      async (video) => {
        groupCallsMode = 'mesh';
        callRelay = 'call-service';
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

        const answer = await service.initiateCall('caller', 'group-1', video, 3);

        expect(answer.mode).toBe('sfu');
        expect(claimsOf(answer.roomToken)).toMatchObject({ max_seats: 8, mode: 'sfu' });
        expect(JSON.parse(redisStore.get(`call:room:${answer.roomId}`)!)).toMatchObject({
          maxSeats: 8,
          mode: 'sfu',
        });
        expect(captured(log)).toContain('path=sfu');

        groupMemberRepo.find.mockResolvedValue(members('caller'));
        await service.ringGroup('caller', 'group-1', answer.roomId, video);
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
        const joined = await service.requestRoomToken('c', 'group-1', answer.roomId, '3');

        expect(joined.mode).toBe('sfu');
        expect(claimsOf(joined.roomToken)).toMatchObject({ sub: 'c', max_seats: 8, mode: 'sfu' });
      }
    );

    it('with call_relay=call-service a MESH-ONLY caller stays on the mesh, and it is logged', async () => {
      groupCallsMode = 'mesh';
      callRelay = 'call-service';
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      // groupCallVersion 2: the build joins `p2p` only - a relayed room would refuse it.
      const answer = await service.initiateCall('caller', 'group-1', false, 2);

      expect(answer).not.toHaveProperty('mode');
      expect(claimsOf(answer.roomToken)).toMatchObject({ max_seats: 4 });
      expect(claimsOf(answer.roomToken)).not.toHaveProperty('mode');
      expect(captured(log)).toContain(
        "stays on the mesh although call_relay=call-service - the caller's build has no SFU leg (groupCallVersion=2)"
      );
    });

    it('a relayed call refuses a mesh-only joiner a token, and rings only SFU-speaking devices', async () => {
      groupCallsMode = 'mesh';
      callRelay = 'call-service';
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 3);
      fcmSend.mockResolvedValue('msg-id');
      groupMemberRepo.find.mockResolvedValue(
        ['b', 'c', 'd'].map((userId) => ({ userId, notifLevel: 'all', callsAllowed: null }))
      );
      pushTokenRepo.find.mockResolvedValue([
        { userId: 'b', deviceId: 'b1', token: 'tb', platform: 'android', groupCallVersion: 3 },
        { userId: 'c', deviceId: 'c1', token: 'tc', platform: 'android', groupCallVersion: 2 },
        { userId: 'd', deviceId: 'd1', token: 'td', platform: 'android', groupCallVersion: 0 },
      ]);

      const { rang } = await ringAndSettle(service, 'caller', 'group-1', roomId, false);
      expect(rang).toBe(1);
      expect(captured(log)).toContain('skipped=2 device(s)');

      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
      const refusal = await service
        .requestRoomToken('c', 'group-1', roomId, '2')
        .catch((e: unknown) => e);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'GROUP_CALL_CLIENT_TOO_OLD',
      });
    });

    /**
     * An answer on the native ring meets the SAME refusals as the join it announces
     * (`refuseJoinOf`): the caller must not wait out the join window for a join `room-token` would
     * refuse. The native ring carries no version, so the protocol read is the answering DEVICE's
     * registered `groupCallVersion`.
     */
    describe('an answer on the native ring of a group call', () => {
      const openAndRing = async () => {
        groupCallsMode = 'mesh';
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        groupMemberRepo.find.mockResolvedValue(members('caller'));
        await service.ringGroup('caller', 'group-1', roomId, false);
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
        return roomId;
      };

      it('a device whose registered build cannot join the mesh holds nothing', async () => {
        const roomId = await openAndRing();
        pushTokenRepo.findOne.mockResolvedValue({
          userId: 'c',
          deviceId: 'c1',
          groupCallVersion: 0,
        });

        const refusal = await service
          .noteAnswerOnRing('c', 'c1', 'group-1', roomId)
          .catch((e: unknown) => e);

        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: 'GROUP_CALL_CLIENT_TOO_OLD',
        });
        expect(pushTokenRepo.findOne).toHaveBeenCalledWith({
          where: { userId: 'c', deviceId: 'c1' },
        });
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
      });

      it('a device with no registration at all is refused the same way', async () => {
        const roomId = await openAndRing();
        pushTokenRepo.findOne.mockResolvedValue(null);

        const refusal = await service
          .noteAnswerOnRing('c', 'c1', 'group-1', roomId)
          .catch((e: unknown) => e);

        expect((refusal as ForbiddenException).getResponse()).toMatchObject({
          code: 'GROUP_CALL_CLIENT_TOO_OLD',
        });
      });

      it('an answer across the review cohort holds nothing', async () => {
        const roomId = await openAndRing();
        pushTokenRepo.findOne.mockResolvedValue({
          userId: 'c',
          deviceId: 'c1',
          groupCallVersion: 2,
        });
        const saved = process.env.SERVICE_ACCOUNT_USER_ID;
        process.env.SERVICE_ACCOUNT_USER_ID = 'c';
        try {
          const refusal = await service
            .noteAnswerOnRing('c', 'c1', 'group-1', roomId)
            .catch((e: unknown) => e);
          expect((refusal as ForbiddenException).getResponse()).toMatchObject({
            code: 'REVIEW_COHORT_BOUNDARY',
          });
        } finally {
          if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
          else process.env.SERVICE_ACCOUNT_USER_ID = saved;
        }
        await expect(service.answeredOnRing('caller', 'group-1', roomId)).resolves.toEqual({
          waitMs: null,
        });
      });

      it('a device whose build speaks the mesh holds the call', async () => {
        const roomId = await openAndRing();
        pushTokenRepo.findOne.mockResolvedValue({
          userId: 'c',
          deviceId: 'c1',
          groupCallVersion: 2,
        });

        await expect(service.noteAnswerOnRing('c', 'c1', 'group-1', roomId)).resolves.toEqual({
          joinBy: expect.any(Number),
        });
      });
    });

    it('the relay setting never touches a 1:1 call', async () => {
      groupCallsMode = 'mesh';
      callRelay = 'call-service';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      groupMemberRepo.find.mockResolvedValue(members('caller', 'callee'));

      const answer = await service.initiateCall('caller', 'group-1');

      expect(answer).not.toHaveProperty('mode');
      expect(claimsOf(answer.roomToken)).not.toHaveProperty('mode');
      expect(claimsOf(answer.roomToken)).not.toHaveProperty('max_seats');
    });

    it('an unknown call_relay value is never guessed: initiate throws and binds no room', async () => {
      groupCallsMode = 'mesh';
      callRelay = 'livekit';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

      await expect(service.initiateCall('caller', 'group-1', false, 2)).rejects.toThrow(
        'platform_config.call_relay holds an unknown value: livekit'
      );
      expect(redis.set).not.toHaveBeenCalled();
    });

    describe('call_relay=cloudflare (WP-GC3)', () => {
      beforeEach(() => {
        groupCallsMode = 'mesh';
        callRelay = 'cloudflare';
        process.env.CLOUDFLARE_SFU_APP_ID = 'app-id';
        process.env.CLOUDFLARE_SFU_APP_SECRET = 'app-secret';
      });
      afterEach(() => {
        delete process.env.CLOUDFLARE_SFU_APP_ID;
        delete process.env.CLOUDFLARE_SFU_APP_SECRET;
      });

      it.each([false, true])(
        'a caller whose build speaks the SFU leg goes through Cloudflare (video=%s): mode cloudflare and the relay cap, signed for every member',
        async (video) => {
          const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

          const answer = await service.initiateCall('caller', 'group-1', video, 3);

          expect(answer.mode).toBe('cloudflare');
          expect(claimsOf(answer.roomToken)).toMatchObject({ max_seats: 8, mode: 'cloudflare' });
          expect(JSON.parse(redisStore.get(`call:room:${answer.roomId}`)!)).toMatchObject({
            maxSeats: 8,
            mode: 'cloudflare',
          });
          expect(captured(log)).toContain('path=cloudflare');

          groupMemberRepo.find.mockResolvedValue(members('caller'));
          await service.ringGroup('caller', 'group-1', answer.roomId, video);
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
          groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
          const joined = await service.requestRoomToken('c', 'group-1', answer.roomId, '3');

          expect(joined.mode).toBe('cloudflare');
          expect(claimsOf(joined.roomToken)).toMatchObject({
            sub: 'c',
            max_seats: 8,
            mode: 'cloudflare',
          });

          // A mesh-only joiner of a Cloudflare room is refused like one of call-service's.
          const refusal = await service
            .requestRoomToken('c', 'group-1', answer.roomId, '2')
            .catch((e: unknown) => e);
          expect((refusal as ForbiddenException).getResponse()).toMatchObject({
            code: 'GROUP_CALL_CLIENT_TOO_OLD',
          });
        }
      );

      it.each([
        ['CLOUDFLARE_SFU_APP_ID', 'CLOUDFLARE_SFU_APP_ID'],
        ['CLOUDFLARE_SFU_APP_SECRET', 'CLOUDFLARE_SFU_APP_SECRET'],
      ])(
        'without %s the relay is MISCONFIGURED: a typed 503, no room bound, never a silent mesh',
        async (unset, named) => {
          delete process.env[unset];
          const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

          const refusal = await service
            .initiateCall('caller', 'group-1', false, 3)
            .catch((e: unknown) => e);

          expect(refusal).toBeInstanceOf(ServiceUnavailableException);
          expect((refusal as ServiceUnavailableException).getResponse()).toMatchObject({
            code: 'GROUP_CALL_RELAY_UNAVAILABLE',
            reason: 'unconfigured',
          });
          expect(redis.set).not.toHaveBeenCalled();
          expect(captured(error)).toContain(`call_relay=cloudflare but ${named} is not set`);
          // The secret's VALUE never reaches a log line, only the names of what is missing.
          expect(captured(error)).not.toContain('app-secret');
        }
      );

      it('a MESH-ONLY caller stays on the mesh, and it is logged', async () => {
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

        const answer = await service.initiateCall('caller', 'group-1', false, 2);

        expect(answer).not.toHaveProperty('mode');
        expect(claimsOf(answer.roomToken)).toMatchObject({ max_seats: 4 });
        expect(captured(log)).toContain(
          "stays on the mesh although call_relay=cloudflare - the caller's build has no SFU leg (groupCallVersion=2)"
        );
      });

      describe('the proxy gates', () => {
        /** A Cloudflare room opened by `caller`, rung, and `c`'s token for it. */
        async function cloudflareRoom(): Promise<{ roomId: string; token: string }> {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const { roomId } = await service.initiateCall('caller', 'group-1', false, 3);
          groupMemberRepo.find.mockResolvedValue(members('caller'));
          await service.ringGroup('caller', 'group-1', roomId, false);
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
          groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c'));
          const { roomToken } = await service.requestRoomToken('c', 'group-1', roomId, '3');
          return { roomId, token: roomToken };
        }

        it('admits the holder of a cloudflare token for THIS room, and answers its binding', async () => {
          const { roomId, token } = await cloudflareRoom();

          await expect(service.admitToCloudflareRoom('c', roomId, token)).resolves.toMatchObject({
            groupId: 'group-1',
            maxSeats: 8,
            mode: 'cloudflare',
          });
        });

        it.each([
          ['another user', (t: string) => ({ user: 'b', room: undefined, token: t })],
          ['another room', (t: string) => ({ user: 'c', room: 'room-x', token: t })],
          ['a forged token', () => ({ user: 'c', room: undefined, token: jwt.sign({}, 'nope') })],
        ])('refuses a token presented by %s', async (_what, make) => {
          const { roomId, token } = await cloudflareRoom();
          const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const { user, room, token: presented } = make(token);

          await expect(
            service.admitToCloudflareRoom(user, room ?? roomId, presented)
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(captured(warn)).toContain('REFUSED');
        });

        it("refuses a token of call-service's relay: its mode is not cloudflare", async () => {
          callRelay = 'call-service';
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const { roomId, roomToken } = await service.initiateCall('caller', 'group-1', false, 3);

          await expect(
            service.admitToCloudflareRoom('caller', roomId, roomToken)
          ).rejects.toBeInstanceOf(ForbiddenException);
          expect(captured(warn)).toContain('mode=sfu');
        });

        it('a later step is refused once the room is gone, or carried by another relay', async () => {
          const { roomId } = await cloudflareRoom();
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

          await expect(
            service.assertCloudflareParticipant('c', 'no-room', 'test')
          ).rejects.toBeInstanceOf(GoneException);
          redisStore.set(
            `call:room:${roomId}`,
            JSON.stringify({ groupId: 'group-1', callerId: 'caller', maxSeats: 4, video: false })
          );
          await expect(
            service.assertCloudflareParticipant('c', roomId, 'test')
          ).rejects.toBeInstanceOf(ForbiddenException);
        });

        it('a later step is refused to a member removed since, and while calls are off', async () => {
          const { roomId } = await cloudflareRoom();
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          groupMemberRepo.findOne.mockResolvedValue(null);

          await expect(
            service.assertCloudflareParticipant('c', roomId, 'test')
          ).rejects.toBeInstanceOf(ForbiddenException);

          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
          callsMode = 'off';
          await expect(
            service.assertCloudflareParticipant('c', roomId, 'test')
          ).rejects.toMatchObject({ response: { code: 'CALLS_DISABLED' } });
        });

        it("answers the room's admitted members for the seat pruning, and null once the room is not Cloudflare's", async () => {
          const { roomId } = await cloudflareRoom();
          groupMemberRepo.find.mockResolvedValue(members('caller', 'c', 'c'));

          await expect(service.cloudflareRoomMembers(roomId)).resolves.toEqual(
            new Set(['caller', 'c'])
          );
          expect(groupMemberRepo.find).toHaveBeenLastCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ groupId: 'group-1' }) })
          );
          await expect(service.cloudflareRoomMembers('no-room')).resolves.toBeNull();
          redisStore.set(
            `call:room:${roomId}`,
            JSON.stringify({ groupId: 'group-1', callerId: 'caller', maxSeats: 4, video: false })
          );
          await expect(service.cloudflareRoomMembers(roomId)).resolves.toBeNull();
        });
      });

      it('rings only devices whose build speaks the SFU leg', async () => {
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 3);
        fcmSend.mockResolvedValue('msg-id');
        groupMemberRepo.find.mockResolvedValue(
          ['b', 'c'].map((userId) => ({ userId, notifLevel: 'all', callsAllowed: null }))
        );
        pushTokenRepo.find.mockResolvedValue([
          { userId: 'b', deviceId: 'b1', token: 'tb', platform: 'android', groupCallVersion: 3 },
          { userId: 'c', deviceId: 'c1', token: 'tc', platform: 'android', groupCallVersion: 2 },
        ]);

        const { rang } = await ringAndSettle(service, 'caller', 'group-1', roomId, false);

        expect(rang).toBe(1);
        expect(captured(log)).toContain('skipped=1 device(s)');
      });
    });

    it('signs the same cap into a joining member token', async () => {
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', true, 2);
      groupMemberRepo.find.mockResolvedValue(members('caller'));
      await service.ringGroup('caller', 'group-1', roomId, true);

      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
      const { roomToken } = await service.requestRoomToken('c', 'group-1', roomId, '2');

      expect(claimsOf(roomToken)).toMatchObject({ sub: 'c', max_seats: 3 });
    });

    it('a block drops that member from the ring, never the call, and keeps the caller', async () => {
      groupCallsMode = 'mesh';
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);

      // b blocked c: both are left out, d is rung.
      blocks(['b', 'c']);
      expect((await prepareRing('caller', roomId))?.calleeIds).toEqual(['d']);
      expect(captured(log)).toContain('not rung: 2 member(s) in a block with another member');

      // d blocked the caller: d is left out, the caller - who chose to call - is kept.
      blocks(['d', 'caller']);
      expect((await prepareRing('caller', roomId))?.calleeIds).toEqual(['b', 'c']);

      // One query over the whole set per ring, never one per pair.
      const blockQueries = groupMemberRepo.manager.query.mock.calls.filter(([sql]) =>
        String(sql).includes('user_blocks')
      );
      expect(blockQueries).toHaveLength(2);
    });

    it('refuses the join token to a member dropped by a block set while the call rang', async () => {
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
      groupMemberRepo.find.mockResolvedValue(members('caller'));
      await service.ringGroup('caller', 'group-1', roomId, false);

      groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c', 'd'));
      blocks(['c', 'b']);
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'b' });
      const refusal = await service
        .requestRoomToken('b', 'group-1', roomId, '2')
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code: 'USER_BLOCKED' });

      // A member outside the block still joins.
      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'd' });
      await expect(service.requestRoomToken('d', 'group-1', roomId, '2')).resolves.toHaveProperty(
        'roomToken'
      );
    });

    it('a member ring-end stops their own devices only; the caller ends the ring for all', async () => {
      groupCallsMode = 'mesh';
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
      pushTokenRepo.find.mockResolvedValue([]);

      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'b' });
      await service.endRing('b', 'group-1', roomId, 'answered');

      expect(lastTokenLookup()).toEqual(['b']);
      expect(redisStore.has(`call:room:${roomId}:ring_ended`)).toBe(false);

      groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
      await service.endRing('caller', 'group-1', roomId, 'cancelled');

      expect(lastTokenLookup()).toEqual(['caller', 'b', 'c', 'd']);
      expect(redisStore.get(`call:room:${roomId}:ring_ended`)).toBe('cancelled');
    });

    /**
     * WP-GC7: `room-empty` is a reason the server accepts. From the caller it ends every ring, as
     * any caller's ring-end does; from a participant it is that member's view of a mesh, never a
     * fact about the room, so it stops only their own devices and marks nothing.
     */
    describe('a member admitted while the call rings learns of it', () => {
      /** The control frames published, decoded: who each went to and what it said. */
      const frames = () =>
        redis.publish.mock.calls.map(([, message]) => {
          const env = JSON.parse(message) as {
            recipientId: string;
            deviceId: string;
            proto: string;
          };
          return {
            userId: env.recipientId,
            deviceId: env.deviceId,
            body: JSON.parse(Buffer.from(env.proto, 'base64').toString('utf8')) as Record<
              string,
              unknown
            >,
          };
        });
      /** A mesh call placed and rung by `caller` while `b` and `d` are the other members. */
      const ringing = async (): Promise<string> => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        await service.ringGroup('caller', 'group-1', roomId, false);
        await new Promise((r) => setImmediate(r));
        redis.publish.mockClear();
        pushTokenRepo.find.mockClear();
        // The add has landed: `c` now holds an admitted seat.
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd', 'c'));
        return roomId;
      };

      beforeEach(() => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      });

      it('rings the admitted member once, over the realtime path and by push, with ids only', async () => {
        const roomId = await ringing();
        pushTokenRepo.find.mockResolvedValue([
          { userId: 'c', platform: 'android', token: 't', groupCallVersion: 99 },
        ]);

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(frames()).toEqual([
          {
            userId: 'c',
            deviceId: 'dev-c',
            body: {
              type: 'call_ring',
              groupId: 'group-1',
              callId: roomId,
              callerId: 'caller',
              hasVideo: false,
              ringTimeoutMs: expect.any(Number),
            },
          },
        ]);
        expect(JSON.stringify(frames())).not.toMatch(/key|secret|epoch|mls/i);
        expect(lastTokenLookup()).toEqual(['c']);
      });

      it('is idempotent: a replayed admission neither signals nor pushes again', async () => {
        await ringing();
        pushTokenRepo.find.mockResolvedValue([]);

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');
        redis.publish.mockClear();
        pushTokenRepo.find.mockClear();
        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(redis.publish).not.toHaveBeenCalled();
        expect(pushTokenRepo.find).not.toHaveBeenCalled();
      });

      it('rings nobody when no group call is live', async () => {
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd', 'c'));

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(redis.publish).not.toHaveBeenCalled();
        expect(pushTokenRepo.find).not.toHaveBeenCalled();
      });

      it('rings nobody once the ring has ended', async () => {
        const roomId = await ringing();
        redisStore.set(`call:room:${roomId}:ring_ended`, 'cancelled');

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(redis.publish).not.toHaveBeenCalled();
      });

      it('does not push a member the original ring already reached', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'c'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        await service.ringGroup('caller', 'group-1', roomId, false);
        await new Promise((r) => setImmediate(r));
        pushTokenRepo.find.mockClear();
        redis.publish.mockClear();

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        // Signalled on the device (the in-app invite was sealed too early), never pushed twice.
        expect(frames().map((f) => f.userId)).toEqual(['c']);
        expect(pushTokenRepo.find).not.toHaveBeenCalled();
      });

      it('never rings the caller, and drops a member in a block with another member', async () => {
        await ringing();
        groupMemberRepo.manager.query.mockImplementation((sql: string) =>
          sql.includes('user_blocks')
            ? Promise.resolve([{ blockerId: 'b', blockedId: 'c' }])
            : baseQuery(sql)
        );

        await service.onMembersAdmitted(
          'group-1',
          [
            { userId: 'caller', deviceId: 'dev-2' },
            { userId: 'c', deviceId: 'dev-c' },
          ],
          'b'
        );

        expect(redis.publish).not.toHaveBeenCalled();
      });

      it('says so when no gateway holds the device, and does not push a second time for it', async () => {
        await ringing();
        const warn = jest.spyOn(Logger.prototype, 'warn');
        redis.publish.mockImplementation(() => Promise.resolve(0));

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(captured(warn)).toContain('the signal reached nobody');
        redis.publish.mockImplementation(() => Promise.resolve(1));
        // A device nobody reached is NOT marked told: a replay of the admission tries it again.
        redis.publish.mockClear();
        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');
        expect(redis.publish).toHaveBeenCalledTimes(1);
      });

      it('makes the room findable BEFORE the ring reads the roster, so an add in between is rung', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        const seen: boolean[] = [];
        groupMemberRepo.find.mockImplementation(() => {
          seen.push(redisStore.has('call:group:group-1:live'));
          return Promise.resolve(members('caller', 'b', 'd'));
        });

        await service.ringGroup('caller', 'group-1', roomId, false);

        expect(seen.length).toBeGreaterThan(0);
        expect(seen[0]).toBe(true);
      });

      it('rings a member admitted WHILE the ring reads its roster (the window and the key are already open)', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        redis.publish.mockClear();
        let admitted = false;
        groupMemberRepo.find.mockImplementation(async () => {
          if (!admitted) {
            admitted = true;
            // The add commits between the ring's start and its roster read.
            groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd', 'c'));
            await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');
          }
          return members('caller', 'b', 'd');
        });

        await service.ringGroup('caller', 'group-1', roomId, false);

        expect(frames().map((f) => f.userId)).toEqual(['c']);
      });

      it('leaves no window and no live key behind for a group ring refused after it opened', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        jest.spyOn(service as never, 'refuseAcrossReviewCohort').mockImplementation(() => {
          throw new ForbiddenException('cohort');
        });

        await expect(service.ringGroup('caller', 'group-1', roomId, false)).rejects.toBeInstanceOf(
          ForbiddenException
        );

        expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(false);
        expect(redisStore.has('call:group:group-1:live')).toBe(false);
      });

      it('a retried ring that is refused leaves the first ring window and live key intact', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        await service.ringGroup('caller', 'group-1', roomId, false);
        const window = redisStore.get(`call:room:${roomId}:answer_by`);
        expect(window).toBeDefined();
        jest.spyOn(service as never, 'refuseAcrossReviewCohort').mockImplementation(() => {
          throw new ForbiddenException('cohort');
        });

        await expect(service.ringGroup('caller', 'group-1', roomId, false)).rejects.toBeInstanceOf(
          ForbiddenException
        );

        expect(redisStore.get(`call:room:${roomId}:answer_by`)).toBe(window);
        expect(redisStore.get('call:group:group-1:live')).toBe(roomId);
      });

      it('a ring refused while a concurrent retry attaches never leaves that retry without a window', async () => {
        groupCallsMode = 'mesh';
        pushTokenRepo.find.mockResolvedValue([]);
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        let retry: Promise<unknown> | undefined;
        const holdsKey = `call:room:${roomId}:holds`;
        // Ring A reads the roster (its window is already held); B starts THERE, and A is not
        // refused until B's hold is in (holds == 2), so A's release is forced to come SECOND.
        jest.spyOn(service as never, 'otherMemberIds').mockImplementationOnce((async () => {
          retry = service.ringGroup('caller', 'group-1', roomId, false);
          for (let i = 0; redisStore.get(holdsKey) !== '2'; i++) {
            if (i > 1000) throw new Error('B never took its hold');
            await new Promise((r) => setImmediate(r));
          }
          throw new ForbiddenException('refused after B attached');
        }) as never);

        await expect(service.ringGroup('caller', 'group-1', roomId, false)).rejects.toBeInstanceOf(
          ForbiddenException
        );
        await retry;

        expect(redisStore.get(holdsKey)).toBe('1');
        expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(true);
        expect(redisStore.get('call:group:group-1:live')).toBe(roomId);
      });

      it('a window released by the last holder is opened afresh by a ring that comes after', async () => {
        groupCallsMode = 'mesh';
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b', 'd'));
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        const early = service as unknown as {
          openGroupRingEarly: (c: string, g: string, r: string) => Promise<boolean>;
          closeGroupRing: (g: string, r: string) => Promise<void>;
        };
        await early.openGroupRingEarly('caller', 'group-1', roomId);
        await early.closeGroupRing('group-1', roomId);
        expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(false);

        await early.openGroupRingEarly('caller', 'group-1', roomId);

        expect(redisStore.has(`call:room:${roomId}:answer_by`)).toBe(true);
        expect(redisStore.get('call:group:group-1:live')).toBe(roomId);
      });

      it('gives each ledger its expiry in the same transaction as the write', async () => {
        await ringing();
        redis.multi.mockClear();
        redis.pexpire.mockClear();

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        // Told ledger, rung claim, and the fan-out's own rung record: each set and its TTL land
        // in one transaction, so a failure between two commands cannot leave a set that never
        // expires. No expiry is ever issued outside a transaction.
        expect(redis.multi).toHaveBeenCalledTimes(3);
        expect(redis.pexpire).toHaveBeenCalledTimes(3);
      });

      it('does not keep a rung ledger for a 1:1 call, which an admission never rings', async () => {
        groupMemberRepo.find.mockResolvedValue(members('caller', 'b'));
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        await service.ringGroup('caller', 'group-1', roomId, false);
        await new Promise((r) => setImmediate(r));

        expect(redisSets.has(`call:room:${roomId}:rung`)).toBe(false);
      });

      it('rings nobody while calls are closed', async () => {
        await ringing();
        callsMode = 'off';

        await service.onMembersAdmitted('group-1', [{ userId: 'c', deviceId: 'dev-c' }], 'b');

        expect(redis.publish).not.toHaveBeenCalled();
      });
    });

    describe('an emptied room ends every ring (WP-GC7)', () => {
      /** A mesh group call opened by `caller`, with `b` holding a room token for it. */
      const openWithJoiner = async (): Promise<string> => {
        groupCallsMode = 'mesh';
        // Before `ringGroup`: its background fan-out reads the push tokens too.
        pushTokenRepo.find.mockResolvedValue([]);
        const { roomId } = await service.initiateCall('caller', 'group-1', false, 2);
        await service.ringGroup('caller', 'group-1', roomId, false);
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'b' });
        await service.requestRoomToken('b', 'group-1', roomId, '2');
        return roomId;
      };

      it("a participant's room-empty stops only their own devices, marks nothing, in one line", async () => {
        const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        const roomId = await openWithJoiner();
        log.mockClear();

        await service.endRing('b', 'group-1', roomId, 'room-empty');

        expect(lastTokenLookup()).toEqual(['b']);
        expect(redisStore.has(`call:room:${roomId}:ring_ended`)).toBe(false);
        const lines = log.mock.calls
          .map((c) => String(c[0]))
          .filter((l) => l.includes('room-empty'));
        expect(lines).toEqual([
          `[ring] ring-end call=${roomId} reason=room-empty by a member of a group call - their own devices only`,
        ]);
      });

      it("a participant's false room-empty never keeps a member still ringing from joining", async () => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        const roomId = await openWithJoiner();

        // `b`'s mesh links failed, so `b` saw nobody - the call is live for the caller and others.
        await service.endRing('b', 'group-1', roomId, 'room-empty');

        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
        const { roomToken } = await service.requestRoomToken('c', 'group-1', roomId, '2');
        expect(typeof roomToken).toBe('string');
      });

      it("the caller's room-empty ends every member's ring and marks it ended", async () => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        const roomId = await openWithJoiner();

        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
        await service.endRing('caller', 'group-1', roomId, 'room-empty');

        expect(lastTokenLookup()).toEqual(['caller', 'b', 'c', 'd']);
        expect(redisStore.get(`call:room:${roomId}:ring_ended`)).toBe('room-empty');
      });

      it('a 1:1 room-empty reaches both sides, as every 1:1 ring-end does', async () => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
        groupMemberRepo.find.mockResolvedValue(members('caller', 'callee'));
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
        const { roomId } = await service.initiateCall('caller', 'group-1');
        groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'callee' });

        await service.endRing('callee', 'group-1', roomId, 'room-empty');

        expect(lastTokenLookup()).toEqual(['caller', 'callee']);
      });

      describe('an ongoing group call is joined while it lasts, not only while it rings', () => {
        const pastTheWindow = () =>
          jest.spyOn(Date, 'now').mockReturnValue(Date.now() + (CALL_RING_TIMEOUT_SEC + 30) * 1000);

        afterEach(() => jest.restoreAllMocks());

        it('gives a room token to a member who asks after the ring window closed', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pastTheWindow();
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });

          const { roomToken } = await service.requestRoomToken('c', 'group-1', roomId, '2');

          expect(typeof roomToken).toBe('string');
        });

        it('an ended call stays refused and unlisted far past the 60 s the mark once lived', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pushTokenRepo.find.mockResolvedValue([]);
          await service.onRoomEmptyStated(roomId);
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });

          // An hour later: the ring window and the old 60 s mark are long gone, the binding is not.
          jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
          expect(await service.ongoingGroupCall('c', 'group-1', '2')).toEqual({ ongoing: null });
          await expect(service.requestRoomToken('c', 'group-1', roomId, '2')).rejects.toThrow(
            GoneException
          );
          // A late replay of the statement revives nothing and ends nothing else.
          expect(await service.onRoomEmptyStated(roomId)).toEqual({ notified: null });
        });

        it('a statement racing the binding expiry says the binding is gone, not that the ring had ended', async () => {
          const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          // The binding read succeeded, then its key expired before the mark could outlive it.
          redis.pttl.mockResolvedValueOnce(-2);

          expect(await service.onRoomEmptyStated(roomId)).toEqual({ notified: null });
          const said = log.mock.calls.map((c) => String(c[0])).join('\n');
          expect(said).toContain('the binding is gone');
          expect(said).not.toContain('the ring had already ended');
        });

        it('a relayed room (sfu, cloudflare) is never listed nor joined past its ring window', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          groupCallsMode = 'mesh';
          callRelay = 'call-service';
          pushTokenRepo.find.mockResolvedValue([]);
          const { roomId } = await service.initiateCall('caller', 'group-1', false, 3);
          await service.ringGroup('caller', 'group-1', roomId, false);
          pastTheWindow();
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });

          expect(await service.ongoingGroupCall('c', 'group-1', '3')).toEqual({ ongoing: null });
          await expect(service.requestRoomToken('c', 'group-1', roomId, '3')).rejects.toThrow(
            GoneException
          );
        });

        it('refuses it once the call is over, however the end was stated', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pushTokenRepo.find.mockResolvedValue([]);
          await service.onRoomEmptyStated(roomId);
          pastTheWindow();
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });

          await expect(service.requestRoomToken('c', 'group-1', roomId, '2')).rejects.toThrow(
            GoneException
          );
        });

        it('offers the live call to a member, and nothing once it is over', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pastTheWindow();
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });

          expect(await service.ongoingGroupCall('c', 'group-1', '2')).toEqual({
            ongoing: { callId: roomId, callerId: 'caller', hasVideo: false },
          });

          pushTokenRepo.find.mockResolvedValue([]);
          await service.onRoomEmptyStated(roomId);
          expect(await service.ongoingGroupCall('c', 'group-1', '2')).toEqual({ ongoing: null });
        });

        it('offers nothing in a conversation with no group call, nor for a 1:1 room', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
          expect(await service.ongoingGroupCall('c', 'group-1', '2')).toEqual({ ongoing: null });

          groupMemberRepo.find.mockResolvedValue(members('caller', 'callee'));
          await service.initiateCall('caller', 'group-1');
          expect(await service.ongoingGroupCall('c', 'group-1', '2')).toEqual({ ongoing: null });
        });
      });

      describe("the relay's statement that the room is empty", () => {
        const token = (userId: string, deviceId: string) => ({
          id: `${userId}-${deviceId}`,
          userId,
          deviceId,
          token: `fcm-${userId}`,
          platform: 'android',
          voipToken: null,
        });
        const pushed = () => fcmSend.mock.calls.map((c) => c[0].token as string);
        const frameBodies = () =>
          redis.publish.mock.calls.map(([, message]) => {
            const env = JSON.parse(message) as {
              recipientId: string;
              deviceId: string;
              proto: string;
            };
            return {
              to: `${env.recipientId}:${env.deviceId}`,
              body: JSON.parse(Buffer.from(env.proto, 'base64').toString('utf8')) as Record<
                string,
                unknown
              >,
            };
          });

        it('ends the ring of EVERY member, marks it, and tells the open apps', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pushTokenRepo.find.mockResolvedValue([token('b', 'dev-b'), token('c', 'dev-c')]);
          fcmSend.mockClear();
          redis.publish.mockClear();

          const result = await service.onRoomEmptyStated(roomId);

          expect(result).toEqual({ notified: 2 });
          // The caller said nothing: the relay alone ended every member's ring.
          expect(lastTokenLookup()).toEqual(['caller', 'b', 'c', 'd']);
          expect(pushed()).toEqual(['fcm-b', 'fcm-c']);
          expect(fcmSend.mock.calls[0][0].data).toEqual({
            type: 'call_ring_end',
            callId: roomId,
            reason: 'room-empty',
          });
          expect(frameBodies()).toEqual([
            {
              to: 'b:dev-b',
              body: { type: 'call_ring_end', callId: roomId, reason: 'room-empty' },
            },
            {
              to: 'c:dev-c',
              body: { type: 'call_ring_end', callId: roomId, reason: 'room-empty' },
            },
          ]);
          expect(redisStore.get(`call:room:${roomId}:ring_ended`)).toBe('room-empty');
        });

        it('is said once: a replay, or a caller that ended the ring first, fans out nothing', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pushTokenRepo.find.mockResolvedValue([token('b', 'dev-b')]);
          await service.onRoomEmptyStated(roomId);
          fcmSend.mockClear();
          redis.publish.mockClear();

          expect(await service.onRoomEmptyStated(roomId)).toEqual({ notified: null });

          expect(fcmSend).not.toHaveBeenCalled();
          expect(redis.publish).not.toHaveBeenCalled();
        });

        it('a room the caller already ended is not ended again', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'caller' });
          await service.endRing('caller', 'group-1', roomId, 'cancelled');
          fcmSend.mockClear();

          expect(await service.onRoomEmptyStated(roomId)).toEqual({ notified: null });

          expect(fcmSend).not.toHaveBeenCalled();
        });

        it('a 1:1 room, or a room with no binding, ends nothing', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          groupMemberRepo.find.mockResolvedValue(members('caller', 'callee'));
          const { roomId } = await service.initiateCall('caller', 'group-1');
          fcmSend.mockClear();

          expect(await service.onRoomEmptyStated(roomId)).toEqual({ notified: null });
          expect(await service.onRoomEmptyStated('never-bound')).toEqual({ notified: null });

          expect(fcmSend).not.toHaveBeenCalled();
          expect(redisStore.has(`call:room:${roomId}:ring_ended`)).toBe(false);
        });

        it('a call that is over refuses every later room token', async () => {
          jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
          jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
          const roomId = await openWithJoiner();
          pushTokenRepo.find.mockResolvedValue([]);
          await service.onRoomEmptyStated(roomId);

          groupMemberRepo.findOne.mockResolvedValue({ groupId: 'group-1', userId: 'c' });
          await expect(service.requestRoomToken('c', 'group-1', roomId, '2')).rejects.toThrow(
            GoneException
          );
        });
      });

      it('a room-empty naming no room of this conversation stops only the sender devices', async () => {
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        await openWithJoiner();

        await service.endRing('b', 'group-1', 'no-such-room', 'room-empty');

        expect(lastTokenLookup()).toEqual(['b']);
      });
    });
  });
});
