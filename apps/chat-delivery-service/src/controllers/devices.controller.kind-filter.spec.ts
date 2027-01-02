/// <reference types="jest" />

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DevicesController } from './devices.controller';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';
import { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import { stubQueryBuilder } from '../testing/queryBuilder';
import { keyPackageListing } from '../testing/keyPackageKindFixture';
import { ALICE_KEY_PACKAGE } from '../testing/keyPackageFixture';

/**
 * THE CONVERSATION-KIND FILTER (design decision 2 of the DM marker,
 * docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md): once open, a claim never hands out a
 * KeyPackage whose leaf lacks the marker type - a one-time row is passed over (never deleted), and a
 * static row that lacks it is refused with the typed reason `lacks_conversation_kind` - and SHUT it
 * serves exactly as before. A peek stays a presence answer, so the device panel still lists a device
 * that cannot be added yet.
 */
describe('DevicesController - the conversation-kind filter on a claim', () => {
  const LEGACY = ALICE_KEY_PACKAGE;
  const CURRENT = keyPackageListing([0xf1ca]);
  let rows: Array<{ id: string; keyPackage: string }>;
  let deleted: string[];
  let staticRow: string;
  /** The rows `getUserDevices` reads as the user's registered devices. */
  let registered: Array<{ userId: string; deviceId: string; createdAt: Date }>;
  let controller: DevicesController;
  let warn: jest.SpyInstance;
  /** Every builder method the claim called, in order, per SELECT it issued. */
  let selects: Array<Array<{ method: string; args: unknown[] }>>;

  /** A pool that answers the locked SELECT with the first row not named by the `NOT IN` clause. */
  function pool() {
    return {
      transaction: jest.fn(async (fn: (m: unknown) => unknown) =>
        fn({
          getRepository: () => ({
            createQueryBuilder: () => {
              let excluded: string[] = [];
              const recorded: Array<{ method: string; args: unknown[] }> = [];
              selects.push(recorded);
              const builder: Record<string, unknown> = new Proxy(
                {},
                {
                  get(_t, prop: string) {
                    if (prop === 'andWhere') {
                      return (_sql: string, params?: { passedOver?: string[] }) => {
                        recorded.push({ method: prop, args: [_sql, params] });
                        if (params?.passedOver) excluded = params.passedOver;
                        return builder;
                      };
                    }
                    if (prop === 'getOne') {
                      return async () => rows.find((r) => !excluded.includes(r.id)) ?? null;
                    }
                    return (...args: unknown[]) => {
                      recorded.push({ method: prop, args });
                      return builder;
                    };
                  },
                }
              );
              return builder;
            },
          }),
          delete: async (_e: unknown, id: string) => {
            deleted.push(id);
          },
        })
      ),
    };
  }

  async function build(open: boolean | 'from-env') {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        {
          provide: getRepositoryToken(KeyPackage),
          useValue: {
            findOne: jest.fn(async () => ({
              userId: 'u1',
              deviceId: 'd1',
              keyPackage: staticRow,
              createdAt: new Date(),
            })),
            find: jest.fn(async () => registered),
          },
        },
        {
          provide: getRepositoryToken(OneTimeKeyPackage),
          useValue: { createQueryBuilder: jest.fn(() => stubQueryBuilder({ getCount: 0 })) },
        },
        { provide: getRepositoryToken(GroupMember), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(Group), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        {
          provide: getRepositoryToken(PushToken),
          useValue: { existsBy: jest.fn(async () => true) },
        },
        {
          provide: getRepositoryToken(RevokedDevice),
          useValue: { findOne: jest.fn().mockResolvedValue(null), find: jest.fn(() => []) },
        },
        { provide: 'REDIS_CLIENT', useValue: {} },
        { provide: DataSource, useValue: pool() },
        { provide: MessagingService, useValue: {} },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(DevicesController);
    if (open !== 'from-env') Object.assign(controller, { kindFilterOpen: open });
    warn = jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
  }

  beforeEach(() => {
    rows = [];
    deleted = [];
    selects = [];
    staticRow = CURRENT;
    registered = [];
  });
  afterEach(() => warn?.mockRestore());

  // THE SWITCH ITSELF, read as production reads it: nothing here sets the field.
  describe('KEY_PACKAGE_KIND_FILTER', () => {
    const saved = process.env.KEY_PACKAGE_KIND_FILTER;
    afterEach(() => {
      if (saved === undefined) delete process.env.KEY_PACKAGE_KIND_FILTER;
      else process.env.KEY_PACKAGE_KIND_FILTER = saved;
    });

    it.each([
      [undefined, 'off', LEGACY],
      ['0', 'off', LEGACY],
      ['1', 'on', 'lacks_conversation_kind'],
    ])('%s: boots %s, says so, and a legacy static row answers %s', async (value, mode, answer) => {
      if (value === undefined) delete process.env.KEY_PACKAGE_KIND_FILTER;
      else process.env.KEY_PACKAGE_KIND_FILTER = value;
      staticRow = LEGACY;
      await build('from-env');
      const log = jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
      controller.onModuleInit();
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`filter mode=${mode}`));
      const claimed = await controller.getDeviceKeyPackage('u1', 'd1').then(
        (out) => out.keyPackage,
        (refused: { response: { reason: string } }) => refused.response.reason
      );
      expect(claimed).toBe(answer);
      log.mockRestore();
    });
  });

  // THE SHUT PATH IS THE OLD ONE, query included: the claim's contract (lock, skip locked rows,
  // nearest expiry first, one row) must not drift while the filter is added around it.
  it('SHUT: the claim SELECT is one locked row, nearest expiry first, with no exclusion clause', async () => {
    rows = [{ id: 'r1', keyPackage: CURRENT }];
    await build(false);
    await controller.getDeviceKeyPackage('u1', 'd1');
    expect(selects).toHaveLength(1);
    const calls = selects[0];
    const args = (m: string) => calls.filter((c) => c.method === m).map((c) => c.args);
    expect(args('setLock')).toEqual([['pessimistic_write']]);
    expect(args('setOnLocked')).toEqual([['skip_locked']]);
    expect(args('orderBy')).toEqual([['otkp."notAfter"', 'ASC', 'NULLS LAST']]);
    expect(args('addOrderBy')).toEqual([['otkp.createdAt', 'ASC']]);
    expect(args('limit')).toEqual([[1]]);
    expect(calls.some((c) => c.method === 'andWhere' && String(c.args[0]).includes('NOT IN'))).toBe(
      false
    );
  });

  it('OPEN: a retry after a legacy row excludes it and keeps the same lock, order and limit', async () => {
    rows = [
      { id: 'r1', keyPackage: LEGACY },
      { id: 'r2', keyPackage: CURRENT },
    ];
    await build(true);
    await controller.getDeviceKeyPackage('u1', 'd1');
    expect(selects).toHaveLength(2);
    for (const calls of selects) {
      expect(calls.filter((c) => c.method === 'setLock').map((c) => c.args)).toEqual([
        ['pessimistic_write'],
      ]);
      expect(calls.filter((c) => c.method === 'limit').map((c) => c.args)).toEqual([[1]]);
    }
    expect(
      selects[1].find((c) => c.method === 'andWhere' && String(c.args[0]).includes('NOT IN'))
        ?.args[1]
    ).toEqual({ passedOver: ['r1'] });
  });

  it('OPEN: a pool of legacy rows is not reported as EMPTY, and the line says what the static row does', async () => {
    rows = [{ id: 'r1', keyPackage: LEGACY }];
    staticRow = LEGACY;
    await build(true);
    await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toBeDefined();
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes('one-time pool EMPTY'))).toBe(false);
    expect(lines.some((l) => l.includes('passed over 1') && l.includes('refused'))).toBe(true);
  });

  it('SHUT: serves a legacy one-time package exactly as before, and deletes it', async () => {
    rows = [{ id: 'r1', keyPackage: LEGACY }];
    await build(false);
    const out = await controller.getDeviceKeyPackage('u1', 'd1');
    expect(out.keyPackage).toBe(LEGACY);
    expect(deleted).toEqual(['r1']);
  });

  it('OPEN: passes over legacy rows, serves the first current one, and deletes only that one', async () => {
    rows = [
      { id: 'r1', keyPackage: LEGACY },
      { id: 'r2', keyPackage: LEGACY },
      { id: 'r3', keyPackage: CURRENT },
    ];
    await build(true);
    const out = await controller.getDeviceKeyPackage('u1', 'd1');
    expect(out.keyPackage).toBe(CURRENT);
    expect(deleted).toEqual(['r3']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('passed over 2 one-time package'));
  });

  it('OPEN: a pool of legacy rows only falls to the static row, which is served when it lists the type', async () => {
    rows = [{ id: 'r1', keyPackage: LEGACY }];
    await build(true);
    const out = await controller.getDeviceKeyPackage('u1', 'd1');
    expect(out.keyPackage).toBe(CURRENT);
    expect(deleted).toEqual([]);
  });

  it('OPEN: a legacy static row with nothing servable left is a typed 404 `lacks_conversation_kind`', async () => {
    rows = [{ id: 'r1', keyPackage: LEGACY }];
    staticRow = LEGACY;
    await build(true);
    await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toMatchObject({
      response: { statusCode: 404, reason: 'lacks_conversation_kind' },
    });
    expect(deleted).toEqual([]);
  });

  it('SHUT: the same legacy static row is served', async () => {
    staticRow = LEGACY;
    await build(false);
    const out = await controller.getDeviceKeyPackage('u1', 'd1');
    expect(out.keyPackage).toBe(LEGACY);
  });

  it('OPEN: an unreadable package is served (the adder types that refusal) and the line says so', async () => {
    rows = [{ id: 'r1', keyPackage: 'NOT-A-PACKAGE' }];
    await build(true);
    const out = await controller.getDeviceKeyPackage('u1', 'd1');
    expect(out.keyPackage).toBe('NOT-A-PACKAGE');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
  });

  it('OPEN: a peek stays a presence answer - a device that cannot be added yet is still listed', async () => {
    staticRow = LEGACY;
    await build(true);
    const out = await controller.getDeviceKeyPackage('u1', 'd1', '1');
    expect(out.keyPackage).toBe(LEGACY);
  });

  it('OPEN: says a legacy static refusal once, then at each power of ten', async () => {
    staticRow = LEGACY;
    await build(true);
    for (let i = 0; i < 12; i++) {
      await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toBeDefined();
    }
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('static row'));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('refusal #10');
  });

  // WHAT OPENING `KEY_PACKAGE_KIND_FILTER` COSTS (deep review of #5608, 2027-01-01). The bulk claim
  // behind every DM and group creation (GET mls/devices/:userId, claim mode) drops a device with
  // nothing servable, so with the filter open and the marker still shut a dormant user whose only row
  // is a legacy static package is unreachable ("peer-has-no-device") or left out with no pending row,
  // while no group is marked yet. It is `it.failing` because the behaviour it asks for does not
  // exist: when the bulk claim serves legacy while the marker is shut, this starts passing, jest
  // reports it, and the `.failing` is removed in the same change.
  it.failing(
    'OPEN, marker shut: the bulk claim still lists a device whose only row is a legacy static package',
    async () => {
      staticRow = LEGACY;
      registered = [{ userId: 'u1', deviceId: 'd1', createdAt: new Date() }];
      await build(true);
      const out = await controller.getUserDevices('u1');
      expect(out.map((d) => d.deviceId)).toEqual(['d1']);
    }
  );

  it('SHUT: the bulk claim lists that same device (the behaviour that must survive a flip)', async () => {
    staticRow = LEGACY;
    registered = [{ userId: 'u1', deviceId: 'd1', createdAt: new Date() }];
    await build(false);
    const out = await controller.getUserDevices('u1');
    expect(out.map((d) => d.deviceId)).toEqual(['d1']);
  });
});
