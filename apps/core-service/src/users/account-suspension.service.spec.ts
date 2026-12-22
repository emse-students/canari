/// <reference types="jest" />

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { AccountSuspensionService } from './account-suspension.service';
import { AccountSuspension } from './entities/account-suspension.entity';
import { User } from './entities/user.entity';

/**
 * The suspension's two writes (the column and the journal row) share ONE transaction and one row
 * lock, and an unchanged state writes nothing. The database itself is a recording double: what is
 * asserted is what is sent and in which transaction.
 */
function build(rows: unknown[]) {
  const manager = {
    query: jest.fn().mockResolvedValue(rows),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    insert: jest.fn().mockResolvedValue(undefined),
  };
  const dataSource = {
    query: jest.fn().mockResolvedValue(rows),
    transaction: jest.fn(async (work: (m: typeof manager) => Promise<unknown>) => work(manager)),
  };
  return {
    manager,
    dataSource,
    service: new AccountSuspensionService(dataSource as unknown as DataSource),
  };
}

describe('AccountSuspensionService', () => {
  describe('suspensionOf', () => {
    it('reads one row and answers null for a live account', async () => {
      const { service, dataSource } = build([{ suspendedAt: null, suspensionReason: null }]);

      await expect(service.suspensionOf('u1')).resolves.toBeNull();
      expect(dataSource.query).toHaveBeenCalledWith(expect.stringContaining('"suspendedAt"'), [
        'u1',
      ]);
    });

    it('answers null for an id naming no row', async () => {
      const { service } = build([]);
      await expect(service.suspensionOf('ghost')).resolves.toBeNull();
    });

    it('answers the date and the reason of a suspended account', async () => {
      const { service } = build([
        { suspendedAt: '2026-12-20T10:00:00.000Z', suspensionReason: 'Raison' },
      ]);

      await expect(service.suspensionOf('u1')).resolves.toEqual({
        suspendedAt: new Date('2026-12-20T10:00:00.000Z'),
        reason: 'Raison',
      });
    });
  });

  describe('suspend', () => {
    it('writes the column and the journal row in one transaction, under a row lock', async () => {
      const { service, manager, dataSource } = build([{ admin: false, suspendedAt: null }]);

      const out = await service.suspend('target', 'actor', 'Raison');

      expect(out.changed).toBe(true);
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'), ['target']);
      expect(manager.update).toHaveBeenCalledWith(
        User,
        { id: 'target' },
        { suspendedAt: out.suspendedAt, suspensionReason: 'Raison' }
      );
      expect(manager.insert).toHaveBeenCalledWith(
        AccountSuspension,
        expect.objectContaining({
          actorId: 'actor',
          targetId: 'target',
          action: 'suspended',
          reason: 'Raison',
        })
      );
    });

    it('refuses a platform admin with the typed code and writes nothing', async () => {
      const { service, manager } = build([{ admin: true, suspendedAt: null }]);

      const error = await service.suspend('target', 'actor', 'r').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'SUSPENSION_OF_ADMIN',
      });
      expect(manager.update).not.toHaveBeenCalled();
      expect(manager.insert).not.toHaveBeenCalled();
    });

    it('answers 404 for an account that is gone', async () => {
      const { service, manager } = build([]);

      await expect(service.suspend('ghost', 'actor', 'r')).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(manager.insert).not.toHaveBeenCalled();
    });

    it('is idempotent: an account already suspended writes no second journal row', async () => {
      const { service, manager } = build([
        { admin: false, suspendedAt: '2026-12-20T10:00:00.000Z' },
      ]);

      const out = await service.suspend('target', 'actor', 'again');

      expect(out).toEqual({ changed: false, suspendedAt: new Date('2026-12-20T10:00:00.000Z') });
      expect(manager.update).not.toHaveBeenCalled();
      expect(manager.insert).not.toHaveBeenCalled();
    });
  });

  describe('lift', () => {
    it('clears both columns and journals the lift in one transaction', async () => {
      const { service, manager } = build([{ suspendedAt: '2026-12-20T10:00:00.000Z' }]);

      const out = await service.lift('target', 'actor');

      expect(out.changed).toBe(true);
      expect(manager.update).toHaveBeenCalledWith(
        User,
        { id: 'target' },
        { suspendedAt: null, suspensionReason: null }
      );
      expect(manager.insert).toHaveBeenCalledWith(
        AccountSuspension,
        expect.objectContaining({ action: 'lifted', reason: null, targetId: 'target' })
      );
    });

    it('writes nothing for an account that is not suspended', async () => {
      const { service, manager } = build([{ suspendedAt: null }]);

      await expect(service.lift('target', 'actor')).resolves.toEqual({ changed: false });
      expect(manager.insert).not.toHaveBeenCalled();
    });

    it('answers 404 for an account that is gone', async () => {
      const { service } = build([]);
      await expect(service.lift('ghost', 'actor')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('refuseSessionsEndOfAdmin', () => {
    it('refuses a platform administrator with the typed code', async () => {
      const { service } = build([{ admin: true }]);
      const error = await service.refuseSessionsEndOfAdmin('a').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'SESSIONS_END_OF_ADMIN',
      });
    });

    it('lets an ordinary account through, and answers 404 for a row that is gone', async () => {
      await expect(
        build([{ admin: false }]).service.refuseSessionsEndOfAdmin('a')
      ).resolves.toBeUndefined();
      await expect(build([]).service.refuseSessionsEndOfAdmin('a')).rejects.toBeInstanceOf(
        NotFoundException
      );
    });
  });
});
