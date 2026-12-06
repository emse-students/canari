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
import { MessagingService } from '../services/messaging.service';
import { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import { HeaderAuthGuard } from '../guards/header-auth.guard';

/**
 * `register-device` ANSWERS WHETHER THE DEVICE CAN BE WOKEN, and says so when a phone cannot.
 *
 * Production, 2026-11-15: 25 of the 65 `1.6.12` phones that ran that day held no `push_token` row,
 * none had sent a registration or a report, and nothing on the server said a word - a hand-written
 * query found it. The answer below is the fact the client now re-registers on, and the line is the
 * report, carrying what the device states its last attempt came to.
 */
describe('DevicesController.registerDevice - the push registration it answers about', () => {
  let controller: DevicesController;
  let held: boolean;
  let existsBy: jest.Mock;
  let query: jest.Mock;
  const log = jest.fn();
  const warn = jest.fn();

  const BODY = { userId: 'u1', deviceId: 'tauri-u1-d1', keyPackage: 'a2V5', deviceOs: 'android' };

  beforeEach(async () => {
    held = true;
    log.mockReset();
    warn.mockReset();
    existsBy = jest.fn(async () => held);
    query = jest.fn(async () => [{ inserted: false }]);
    const qb = {
      select: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      getRawOne: jest.fn(() => Promise.resolve({ n: '0' })),
    };
    const keyPackageRepo = {
      findOne: jest.fn(async () => null),
      createQueryBuilder: jest.fn(() => qb),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [DevicesController],
      providers: [
        {
          provide: getRepositoryToken(KeyPackage),
          useValue: keyPackageRepo,
        },
        { provide: getRepositoryToken(OneTimeKeyPackage), useValue: {} },
        { provide: getRepositoryToken(GroupMember), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(Group), useValue: { find: jest.fn(() => []) } },
        { provide: getRepositoryToken(DeviceGroupMembership), useValue: {} },
        { provide: getRepositoryToken(PushToken), useValue: { existsBy } },
        {
          provide: getRepositoryToken(RevokedDevice),
          useValue: { findOne: jest.fn(async () => null), find: jest.fn(async () => []) },
        },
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
                // The reads under the enrolment lock go through the transaction's manager.
                getRepository: () => keyPackageRepo,
              }),
          },
        },
        { provide: MessagingService, useValue: {} },
        { provide: DeviceSignatureKeysService, useValue: { record: jest.fn() } },
      ],
    })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(DevicesController);
    const logger = (controller as unknown as { logger: { log: jest.Mock; warn: jest.Mock } })
      .logger;
    logger.log = log;
    logger.warn = warn;
  });

  const missingLines = (mock: jest.Mock) =>
    mock.mock.calls.map(([line]) => String(line)).filter((l) => l.startsWith('[PUSH_MISSING]'));

  it('answers that the row is held, looked up by the account AND the device, and says nothing', async () => {
    const answer = await controller.registerDevice(BODY, 'u1');
    expect(answer).toEqual({ status: 'registered', push: { registered: true } });
    expect(existsBy).toHaveBeenCalledWith({ userId: 'u1', deviceId: 'tauri-u1-d1' });
    expect(missingLines(warn)).toHaveLength(0);
    expect(missingLines(log)).toHaveLength(0);
  });

  it('answers registered=false when the row is gone - the fact the client re-registers on', async () => {
    held = false;
    const answer = await controller.registerDevice({ ...BODY, pushOutcome: 'registered' }, 'u1');
    expect(answer).toEqual({ status: 'registered', push: { registered: false } });
  });

  it.each([
    ['unauthorized', 'did not reach the server'],
    // The branch is named (2026-11-17: the tokenless phones had sent nothing, and the bare term
    // could not say which branch ended the ladder or where a dead one was waiting).
    ['unauthorized:session-expired', 'did not reach the server'],
    ['started', 'did not reach the server'],
    ['started:permission', 'did not reach the server'],
    ['registered', 'a server-side deletion'],
  ])('a phone with no row and last=%s is ACCUSED, naming the side', async (outcome, side) => {
    held = false;
    await controller.registerDevice(
      { ...BODY, pushOutcome: outcome, deviceAppVersion: '1.6.12' },
      'u1'
    );
    const [line] = missingLines(warn);
    expect(line).toContain(`last=${outcome}`);
    expect(line).toContain('os=android build=1.6.12');
    expect(line).toContain(side);
  });

  it.each([
    ['none', 'first registration of this sign-in'],
    // The login starts the ladder BEFORE the first register-device: an Android 13+ first install
    // with its permission rationale still open said `started`, and was accused of a dead process.
    ['in-progress', 'still running'],
    ['in-progress:os-token', 'still running'],
    // No Play services, an APNs failure: a known state, already accused by [PUSH_UNAVAILABLE].
    ['no-token', 'no push token'],
  ])('last=%s is EXPECTED: said at log, never accused', async (outcome, says) => {
    held = false;
    await controller.registerDevice({ ...BODY, pushOutcome: outcome }, 'u1');
    expect(missingLines(warn)).toHaveLength(0);
    expect(missingLines(log)).toEqual([
      expect.stringMatching(new RegExp(`last=${outcome} .*${says}`)),
    ]);
  });

  it('writes the stated outcome on the key package row, and NULL when the build states none', async () => {
    await controller.registerDevice({ ...BODY, pushOutcome: 'no-token' }, 'u1');
    await controller.registerDevice(BODY, 'u1');
    const written = query.mock.calls
      .filter(([sql]) => String(sql).includes('INSERT INTO key_package'))
      .map(([, params]) => (params as unknown[])[9]);
    expect(written).toEqual(['no-token', null]);
  });

  it('a lookup that fails answers the registration with push unknown, accused at error - never a 500', async () => {
    const error = jest.fn();
    (controller as unknown as { logger: { error: jest.Mock } }).logger.error = error;
    existsBy.mockRejectedValueOnce(new Error('db blip'));
    const answer = await controller.registerDevice(BODY, 'u1');
    expect(answer).toEqual({ status: 'registered', push: { registered: null } });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('lookup FAILED'));
    expect(missingLines(warn)).toHaveLength(0);
  });

  it('an outcome off the allowlist prints invalid, an absent one unstated', async () => {
    held = false;
    await controller.registerDevice({ ...BODY, pushOutcome: 'pwned forged line' }, 'u1');
    await controller.registerDevice(BODY, 'u1');
    // A qualifier is allowlisted per term too: an unknown one, a term that takes none, a third part,
    // a key every object inherits.
    for (const forged of [
      'unauthorized:pwned',
      'registered:x',
      'started:permission:x',
      'constructor:x',
    ]) {
      await controller.registerDevice({ ...BODY, pushOutcome: forged }, 'u1');
    }
    expect(missingLines(warn).map((l) => l.match(/last=(\S+)/)?.[1])).toEqual([
      'invalid',
      'unstated',
      'invalid',
      'invalid',
      'invalid',
      'invalid',
    ]);
  });

  it('a browser or a desktop holds no push registration by design, and is never accused', async () => {
    held = false;
    await controller.registerDevice({ ...BODY, deviceOs: 'web' }, 'u1');
    await controller.registerDevice({ ...BODY, deviceOs: 'windows' }, 'u1');
    expect(missingLines(warn)).toHaveLength(0);
    expect(missingLines(log)).toHaveLength(0);
  });
});
