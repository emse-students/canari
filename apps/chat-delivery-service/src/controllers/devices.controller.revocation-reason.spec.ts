/// <reference types="jest" />

jest.mock('../internal/device-sessions', () => {
  const actual = jest.requireActual('../internal/device-sessions');
  return { ...actual, endDeviceSessions: jest.fn(), sessionBoundDevice: jest.fn() };
});

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadRequestException,
  ConflictException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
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
import { MessagingService, SeatLockBusy } from '../services/messaging.service';
import { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import { revocationReasonOf } from '../utils/revocation';
import {
  DeviceSessionsNotEndedError,
  SessionBindingUnknownError,
  endDeviceSessions,
  sessionBoundDevice,
} from '../internal/device-sessions';

const endSessions = endDeviceSessions as jest.MockedFunction<typeof endDeviceSessions>;
const boundDevice = sessionBoundDevice as jest.MockedFunction<typeof sessionBoundDevice>;
const CALLER_SID = '0a0a0a0a-0000-4000-8000-0000000000a1';

/**
 * A BAN SAYS WHO WROTE IT, AND A DEVICE-CREATING CALL IS REFUSED ACCORDINGLY.
 *
 * One route writes `revoked_device` for two facts - the owner revoking a device, and an install
 * retiring the id its own rotation abandoned - and the client's cure differs (a wipe, or a fresh id).
 * The refusal therefore carries the cause as a CODE, and a row with no recorded cause is read as the
 * owner's. The merge of a cause into an existing row is ONE statement, asserted against PostgreSQL
 * in `040_revoked_device_reason.integration.spec.ts`; here the statement's answer is scripted.
 *
 * An owner's revocation also ends the device's sessions server-side, except the caller's own, and
 * the delete answers 503 when that could not be done.
 */
describe('DevicesController - the cause of a ban', () => {
  let controller: DevicesController;
  let revoked: { reason: string | null; revokedAt: Date; id: string } | null;
  /** What the upsert statement answers as the recorded cause. */
  let recorded: string;
  const query = jest.fn();
  const recordKeys = jest.fn().mockResolvedValue(undefined);
  const notify = jest.fn().mockResolvedValue(false);
  const purge = jest.fn().mockResolvedValue({
    purge: {
      groupsCleaned: 0,
      keyPackagesDeleted: 0,
      oneTimeKeyPackagesDeleted: 0,
      queuedMessagesDeleted: 0,
    },
    owed: { id: 'owed-1', userId: 'u1', deviceId: 'd1', groupIds: [] },
  });
  const settleRoutes = jest.fn().mockResolvedValue({ settled: 1, stillOwed: 0 });

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => jest.restoreAllMocks());

  beforeEach(async () => {
    revoked = null;
    recorded = 'owner';
    for (const m of [purge, recordKeys, notify, query, endSessions]) m.mockClear();
    query.mockImplementation(async () => [{ reason: recorded }]);
    endSessions.mockReset();
    endSessions.mockResolvedValue(1);
    boundDevice.mockReset();
    boundDevice.mockResolvedValue('d-mine');
    const revokedDeviceRepo = { findOne: jest.fn(async () => revoked) };
    const oneTimeKeyPackageRepo = {
      create: jest.fn((v: unknown) => v),
      save: jest.fn(async (v: unknown) => v),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        { provide: getRepositoryToken(KeyPackage), useValue: { save: jest.fn() } },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: oneTimeKeyPackageRepo },
        { provide: getRepositoryToken(GroupMember), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(Group), useValue: {} },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        {
          provide: getRepositoryToken(PushToken),
          useValue: { existsBy: jest.fn(async () => true) },
        },
        { provide: getRepositoryToken(RevokedDevice), useValue: revokedDeviceRepo },
        { provide: 'REDIS_CLIENT', useValue: {} },
        {
          provide: DataSource,
          // The registration's key package is written under the account's enrolment lock, in a
          // transaction (`takeEnrolmentLock`); the lock is not a statement these cases read.
          useValue: {
            query,
            transaction: async (work: (m: unknown) => Promise<unknown>) =>
              work({
                query: (sql: string, params?: unknown[]) =>
                  sql.includes('pg_advisory_xact_lock') ? Promise.resolve([]) : query(sql, params),
              }),
          },
        },
        {
          provide: MessagingService,
          useValue: {
            purgeDeviceFootprintRows: purge,
            settleOwedRoutes: settleRoutes,
            notifyDeviceRevoked: notify,
          },
        },
        { provide: DeviceSignatureKeysService, useValue: { record: recordKeys } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(DevicesController);
  });

  const BODY = { userId: 'u1', deviceId: 'd1', keyPackage: 'a2V5' };
  const active = (reason: string | null) => ({ id: 'r1', reason, revokedAt: new Date() });

  describe('register-device', () => {
    it('answers DEVICE_REVOKED_BY_OWNER for an id its owner revoked', async () => {
      revoked = active('owner');
      await expect(controller.registerDevice(BODY, 'u1')).rejects.toMatchObject({
        status: 403,
        response: { code: 'DEVICE_REVOKED_BY_OWNER', reason: 'owner' },
      });
    });

    it('answers DEVICE_REVOKED with reason retired for an id its own install retired', async () => {
      revoked = active('retired');
      await expect(controller.registerDevice(BODY, 'u1')).rejects.toMatchObject({
        status: 403,
        response: { code: 'DEVICE_REVOKED', reason: 'retired' },
      });
    });

    it('reads a ban written before the cause was recorded as the owner', async () => {
      revoked = active(null);
      await expect(controller.registerDevice(BODY, 'u1')).rejects.toMatchObject({
        response: { code: 'DEVICE_REVOKED_BY_OWNER' },
      });
    });
  });

  describe('the prekey upload', () => {
    it('is refused for a banned id, with the same typed refusal, and stores nothing', async () => {
      revoked = active('owner');
      const body = {
        userId: 'u1',
        deviceId: 'd1',
        keyPackages: [{ keyPackage: 'a2V5', notAfter: null }],
      };
      await expect(controller.registerDevicePrekeys(body, 'u1')).rejects.toMatchObject({
        status: 403,
        response: { code: 'DEVICE_REVOKED_BY_OWNER' },
      });
      expect(recordKeys).not.toHaveBeenCalled();
    });
  });

  describe('DELETE device', () => {
    const del = (reason: string | undefined, sid: string | undefined = CALLER_SID) =>
      controller.deleteDevice('u1', 'd2', reason, 'u1', sid);
    const askedCause = () => (query.mock.calls[0][1] as unknown[])[4];

    it('asks for the owner when no reason is given - every older caller is the panel', async () => {
      await del(undefined);
      expect(askedCause()).toBe('owner');
    });

    it('asks for retired when the install retires its abandoned id', async () => {
      recorded = 'retired';
      await del('retired');
      expect(askedCause()).toBe('retired');
    });

    it('a purge that met a concurrent seat change answers 409 DEVICE_PURGE_CONTENDED, bans and ends nothing', async () => {
      purge.mockRejectedValueOnce(new SeatLockBusy('g-1'));
      const failure = await del(undefined).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'DEVICE_PURGE_CONTENDED',
      });
      expect(query).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it("ends the device's sessions except the caller's own, then signals the device", async () => {
      await del(undefined);
      expect(endSessions).toHaveBeenCalledWith('u1', 'd2', CALLER_SID);
      expect(notify).toHaveBeenCalledWith('u1', 'd2');
    });

    /*
     * Every access token has named its session since 2026-10-25 and lives one hour, so an owner's
     * delete arriving with none is no legitimate caller: refused, typed, never a 401/403, before
     * anything is destroyed - the own-device check it would skip is not a step to proceed without.
     */
    it("refuses an owner's delete that names no calling session, typed SESSION_UNNAMED, destroying nothing", async () => {
      const failure = await controller
        .deleteDevice('u1', 'd2', undefined, 'u1', undefined)
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).getResponse()).toMatchObject({
        code: 'SESSION_UNNAMED',
      });
      expect(boundDevice).not.toHaveBeenCalled();
      expect(purge).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it('ends no session for a retirement - the id was the caller install’s own', async () => {
      recorded = 'retired';
      await del('retired');
      expect(endSessions).not.toHaveBeenCalled();
    });

    it("ends the sessions when a retirement met an owner's ban (the cause recorded is the owner's)", async () => {
      recorded = 'owner';
      await del('retired');
      expect(endSessions).toHaveBeenCalledWith('u1', 'd2', CALLER_SID);
    });

    it('answers 503 - never success - when the sessions could not be ended', async () => {
      endSessions.mockRejectedValue(new DeviceSessionsNotEndedError('status=500'));
      await expect(del(undefined)).rejects.toBeInstanceOf(ServiceUnavailableException);
      // The ban is recorded and the device is signalled BEFORE the sessions step, so its failure
      // skips neither.
      expect(query).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith('u1', 'd2');
      expect(notify.mock.invocationCallOrder[0]).toBeLessThan(
        endSessions.mock.invocationCallOrder[0]
      );
    });

    /*
     * The panel never asks to ban its own device, but its check reads the client's own idea of its
     * id - stale after an identity rotation, or when the binding moved. The server holds the binding
     * of the calling session and refuses from it, before anything is purged or banned.
     */
    it("refuses, typed OWN_DEVICE, to ban the device the caller's own session is bound to", async () => {
      boundDevice.mockResolvedValue('d2');
      const failure = await del(undefined).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({ code: 'OWN_DEVICE' });
      expect(boundDevice).toHaveBeenCalledWith('u1', CALLER_SID);
      expect(purge).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it('answers 503 and destroys nothing when the binding cannot be read', async () => {
      boundDevice.mockRejectedValue(new SessionBindingUnknownError('status=500'));
      await expect(del(undefined)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(purge).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it('lets a retirement through even when the session is still bound to the abandoned id', async () => {
      recorded = 'retired';
      boundDevice.mockResolvedValue('d2');
      await expect(del('retired')).resolves.toMatchObject({ status: 'device_deleted' });
      expect(boundDevice).not.toHaveBeenCalled();
    });

    it('refuses an unknown reason rather than guessing it, and writes nothing', async () => {
      await expect(del('stolen')).rejects.toBeInstanceOf(BadRequestException);
      expect(query).not.toHaveBeenCalled();
      expect(purge).not.toHaveBeenCalled();
    });
  });
});

describe('revocationReasonOf', () => {
  it('reads NULL and owner as owner, retired as retired', () => {
    expect(revocationReasonOf({ reason: null })).toBe('owner');
    expect(revocationReasonOf({ reason: 'owner' })).toBe('owner');
    expect(revocationReasonOf({ reason: 'retired' })).toBe('retired');
  });
});
