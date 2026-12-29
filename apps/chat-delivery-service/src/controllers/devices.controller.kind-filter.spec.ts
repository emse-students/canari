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
import {
  CURRENT,
  CURRENT_FALLBACK,
  LEGACY,
  LEGACY_FALLBACK,
} from '../testing/key-package-fixtures';

/**
 * DECISION 2 OF `docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md`: once the marker is
 * created, the server stops serving a package that lacks the conversation-kind capability, so an Add
 * to a marked group cannot meet one. Behind `KEY_PACKAGE_KIND_FILTER`, OFF until the client gate
 * opens: these tests pin both halves (the filter holds back, and OFF changes nothing).
 */
describe('DevicesController - the key-package kind filter', () => {
  let controller: DevicesController;
  let staticRow: { keyPackage: string; createdAt: Date; notAfter?: Date };
  /** The one-time rows the locked SELECT would return, oldest-expiry first. */
  let pool: { id: string; keyPackage: string }[];
  let manager: { delete: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let builder: ReturnType<typeof stubQueryBuilder>;
  let previous: string | undefined;
  let lockedByOthers: Set<string>;
  let txLimits: unknown[];

  /** Builds the controller as the service boots under `KEY_PACKAGE_KIND_FILTER=<value>`. */
  async function boot(value: string | undefined): Promise<void> {
    if (value === undefined) delete process.env.KEY_PACKAGE_KIND_FILTER;
    else process.env.KEY_PACKAGE_KIND_FILTER = value;
    manager = { delete: jest.fn() };
    builder = stubQueryBuilder({ getMany: pool, getOne: pool[0] ?? null });
    // The transaction's builder locks ONE row by id: it answers the row whose id was asked for, unless
    // that id is in `lockedByOthers` (a concurrent claimer holds it: SKIP LOCKED answers nothing).
    dataSource = {
      transaction: jest.fn(async (fn: (m: unknown) => unknown) =>
        fn({
          getRepository: () => ({
            createQueryBuilder: () => {
              let wanted: string | undefined;
              const chain: Record<string, unknown> = {};
              for (const m of [
                'where',
                'andWhere',
                'setLock',
                'setOnLocked',
                'orderBy',
                'addOrderBy',
                'limit',
              ]) {
                chain[m] = (...args: unknown[]) => {
                  const params = args[1] as { id?: string } | undefined;
                  if (params?.id) wanted = params.id;
                  if (m === 'limit') txLimits.push(args[0]);
                  return chain;
                };
              }
              chain.getOne = async () =>
                wanted === undefined
                  ? (pool[0] ?? null) // the OFF path: the first row, no id asked for
                  : !lockedByOthers.has(wanted)
                    ? (pool.find((r) => r.id === wanted) ?? null)
                    : null;
              return chain;
            },
          }),
          delete: manager.delete,
        })
      ),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        {
          provide: getRepositoryToken(KeyPackage),
          useValue: {
            findOne: jest.fn(async () => ({ userId: 'u1', deviceId: 'd1', ...staticRow })),
            find: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: getRepositoryToken(OneTimeKeyPackage),
          useValue: { createQueryBuilder: jest.fn(() => builder) },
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
        { provide: DataSource, useValue: dataSource },
        { provide: MessagingService, useValue: {} },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(DevicesController);
    jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(controller['logger'], 'debug').mockImplementation(() => undefined);
  }

  beforeEach(() => {
    previous = process.env.KEY_PACKAGE_KIND_FILTER;
    staticRow = { keyPackage: CURRENT_FALLBACK, createdAt: new Date() };
    pool = [];
    lockedByOthers = new Set();
    txLimits = [];
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.KEY_PACKAGE_KIND_FILTER;
    else process.env.KEY_PACKAGE_KIND_FILTER = previous;
  });

  describe('ON', () => {
    it('claims the first one-time package that lists the type, past the ones it holds back', async () => {
      pool = [
        { id: 'old-1', keyPackage: LEGACY },
        { id: 'old-2', keyPackage: LEGACY },
        { id: 'new-1', keyPackage: CURRENT },
      ];
      await boot('true');

      const answer = await controller.getDeviceKeyPackage('u1', 'd1');

      expect(answer.keyPackage).toBe(CURRENT);
      // Only the served row is consumed: the held-back legacy rows are left untouched.
      expect(manager.delete).toHaveBeenCalledTimes(1);
      expect(manager.delete).toHaveBeenCalledWith(OneTimeKeyPackage, 'new-1');
    });

    // BLOCKER (deep review): a locked batch starved concurrent claimers. Each claim now locks ONE
    // servable row at a time and moves on to the next when a concurrent claimer holds it.
    it('takes the next servable row when a concurrent claimer holds the first (SKIP LOCKED)', async () => {
      pool = [
        { id: 'new-1', keyPackage: CURRENT },
        { id: 'new-2', keyPackage: CURRENT },
      ];
      lockedByOthers = new Set(['new-1']);
      await boot('true');

      const answer = await controller.getDeviceKeyPackage('u1', 'd1');

      expect(answer.keyPackage).toBe(CURRENT);
      expect(manager.delete).toHaveBeenCalledWith(OneTimeKeyPackage, 'new-2');
    });

    it('names held-back rows instead of reporting an empty pool', async () => {
      staticRow = { keyPackage: CURRENT_FALLBACK, createdAt: new Date() };
      pool = [{ id: 'old-1', keyPackage: LEGACY }];
      await boot('true');
      const warn = jest.spyOn(controller['logger'], 'warn').mockImplementation(() => undefined);

      await controller.getDeviceKeyPackage('u1', 'd1');

      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('held back by the kind filter'))).toBe(true);
      expect(lines.some((l) => l.includes('pool EMPTY'))).toBe(false);
    });

    it('with only legacy one-time rows, falls to the static row if that lists the type', async () => {
      pool = [{ id: 'old-1', keyPackage: LEGACY }];
      await boot('true');

      const answer = await controller.getDeviceKeyPackage('u1', 'd1');

      expect(answer.keyPackage).toBe(CURRENT_FALLBACK);
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('refuses with its own reason when nothing it may serve is left (a legacy static row)', async () => {
      staticRow = { keyPackage: LEGACY_FALLBACK, createdAt: new Date() };
      pool = [{ id: 'old-1', keyPackage: LEGACY }];
      await boot('true');

      await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toMatchObject({
        status: 404,
        response: { reason: 'kind_unsupported' },
      });
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('holds back an unreadable package too, never reading it as one that lists the type', async () => {
      staticRow = { keyPackage: 'AAEA', createdAt: new Date() };
      await boot('true');

      await expect(controller.getDeviceKeyPackage('u1', 'd1')).rejects.toMatchObject({
        response: { reason: 'kind_unsupported' },
      });
    });

    it('a peek agrees with the claim: refused for a legacy static row and no servable one-time row', async () => {
      staticRow = { keyPackage: LEGACY_FALLBACK, createdAt: new Date() };
      await boot('true');

      await expect(controller.getDeviceKeyPackage('u1', 'd1', '1')).rejects.toMatchObject({
        response: { reason: 'kind_unsupported' },
      });
    });

    it('a peek is published when a servable one-time row is left, though the static row is legacy', async () => {
      staticRow = { keyPackage: LEGACY_FALLBACK, createdAt: new Date() };
      pool = [{ id: 'new-1', keyPackage: CURRENT }];
      await boot('true');

      const answer = await controller.getDeviceKeyPackage('u1', 'd1', '1');

      expect(answer.keyPackage).toBe(LEGACY_FALLBACK); // a presence answer, no claim
      expect(manager.delete).not.toHaveBeenCalled();
    });
  });

  describe('OFF (the shipped state)', () => {
    it.each([undefined, 'false'])(
      'serves a legacy package exactly as before (%s)',
      async (value) => {
        pool = [{ id: 'old-1', keyPackage: LEGACY }];
        await boot(value);

        const answer = await controller.getDeviceKeyPackage('u1', 'd1');

        expect(answer.keyPackage).toBe(LEGACY);
        expect(manager.delete).toHaveBeenCalledWith(OneTimeKeyPackage, 'old-1');
      }
    );

    it('serves a legacy static row and never asks for a batch', async () => {
      staticRow = { keyPackage: LEGACY_FALLBACK, createdAt: new Date() };
      await boot(undefined);

      const answer = await controller.getDeviceKeyPackage('u1', 'd1');

      expect(answer.keyPackage).toBe(LEGACY_FALLBACK);
      expect(txLimits).toEqual([1]);
    });
  });

  it('does not boot on a switch it cannot read', async () => {
    await expect(boot('maybe')).rejects.toThrow(/KEY_PACKAGE_KIND_FILTER/);
  });
});
