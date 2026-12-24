/// <reference types="jest" />

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AccountSuspensionController } from './account-suspension.controller';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';

function build(suspendedAt: Date | null = null) {
  const suspensions = {
    suspensionOf: jest
      .fn()
      .mockResolvedValue(suspendedAt ? { suspendedAt, reason: 'Raison' } : null),
    suspend: jest
      .fn()
      .mockResolvedValue({ changed: true, suspendedAt: new Date('2026-12-20T10:00:00Z') }),
    lift: jest.fn().mockResolvedValue({ changed: true }),
    refuseSessionsEndOfAdmin: jest.fn().mockResolvedValue(undefined),
  };
  const sessions = { revokeOthers: jest.fn().mockResolvedValue(3) };
  const sockets = { announce: jest.fn().mockResolvedValue(1) };
  const controller = new AccountSuspensionController(
    suspensions as never,
    sessions as never,
    sockets as never
  );
  return { controller, suspensions, sessions, sockets };
}

describe('AccountSuspensionController', () => {
  it('suspends, then ends every session of the person', async () => {
    const { controller, suspensions, sessions } = build();

    const out = await controller.suspend('target', 'actor', { reason: '  Raison  ' });

    expect(suspensions.suspend).toHaveBeenCalledWith('target', 'actor', 'Raison');
    expect(sessions.revokeOthers).toHaveBeenCalledWith('target', null);
    expect(out).toEqual({
      ok: true,
      userId: 'target',
      suspendedAt: '2026-12-20T10:00:00.000Z',
      sessionsEnded: 3,
      socketsClosed: true,
    });
  });

  it('ends the sessions of a retry too, so a failure between the two steps is finished by asking again', async () => {
    const { controller, suspensions, sessions } = build();
    suspensions.suspend.mockResolvedValue({
      changed: false,
      suspendedAt: new Date('2026-12-19T10:00:00Z'),
    });

    await controller.suspend('target', 'actor', { reason: 'r' });

    expect(sessions.revokeOthers).toHaveBeenCalledWith('target', null);
  });

  it('refuses one own account with the typed code, before anything is written', async () => {
    const { controller, suspensions, sessions } = build();

    const error = await controller
      .suspend('Actor', ' actor ', { reason: 'r' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'SUSPENSION_SELF' });
    expect(suspensions.suspend).not.toHaveBeenCalled();
    expect(sessions.revokeOthers).not.toHaveBeenCalled();
  });

  it('requires a reason: an empty or blank one is a 400 and nothing is written', async () => {
    const { controller, suspensions } = build();

    await expect(controller.suspend('target', 'actor', { reason: '   ' })).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(suspensions.suspend).not.toHaveBeenCalled();
  });

  it('lifts without restoring a session', async () => {
    const { controller, suspensions, sessions } = build();

    await expect(controller.lift('target', 'actor')).resolves.toEqual({
      ok: true,
      userId: 'target',
    });
    expect(suspensions.lift).toHaveBeenCalledWith('target', 'actor');
    expect(sessions.revokeOthers).not.toHaveBeenCalled();
  });

  it('reads the state for the Moderation tab', async () => {
    const { controller } = build(new Date('2026-12-20T10:00:00Z'));

    await expect(controller.state('target')).resolves.toEqual({
      suspended: true,
      suspendedAt: '2026-12-20T10:00:00.000Z',
      reason: 'Raison',
    });
    const live = build();
    await expect(live.controller.state('target')).resolves.toEqual({
      suspended: false,
      suspendedAt: null,
      reason: null,
    });
  });

  it('ends the sessions of another person entirely, and keeps the caller own session for oneself', async () => {
    const { controller, sessions } = build();

    await controller.endSessions('target', 'actor', 'caller-sid');
    expect(sessions.revokeOthers).toHaveBeenLastCalledWith('target', null);

    await controller.endSessions('actor', 'actor', 'caller-sid');
    expect(sessions.revokeOthers).toHaveBeenLastCalledWith('actor', 'caller-sid');
  });

  it('refuses to end the sessions of another platform administrator, ending nothing', async () => {
    const { controller, suspensions, sessions } = build();
    suspensions.refuseSessionsEndOfAdmin.mockRejectedValue(
      new ForbiddenException({ code: 'SESSIONS_END_OF_ADMIN' })
    );

    await expect(controller.endSessions('other-admin', 'actor', 'sid')).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(sessions.revokeOthers).not.toHaveBeenCalled();
  });

  it('does not ask the admin flag of the caller own account', async () => {
    const { controller, suspensions } = build();

    await controller.endSessions('actor', 'actor', 'sid');

    expect(suspensions.refuseSessionsEndOfAdmin).not.toHaveBeenCalled();
  });

  it.each(['state', 'suspend', 'lift', 'endSessions', 'closeSockets'] as const)(
    '%s is a global-admin route (the platform admin alone, never a BDE)',
    (handler) => {
      const guards: unknown[] =
        Reflect.getMetadata(GUARDS_METADATA, AccountSuspensionController.prototype[handler]) ?? [];
      expect(guards).toEqual([NginxAuthGuard, GlobalAdminGuard]);
    }
  );
});

describe('AccountSuspensionController - the open sockets', () => {
  it('tells the gateways after the sessions ended, on a retry as well', async () => {
    const { controller, suspensions, sessions, sockets } = build();
    const order: string[] = [];
    sessions.revokeOthers.mockImplementation(async () => {
      order.push('sessions');
      return 1;
    });
    sockets.announce.mockImplementation(async () => {
      order.push('sockets');
      return 1;
    });

    await controller.suspend('target', 'actor', { reason: 'r' });
    suspensions.suspend.mockResolvedValue({ changed: false, suspendedAt: new Date() });
    await controller.suspend('target', 'actor', { reason: 'r' });

    expect(sockets.announce).toHaveBeenCalledTimes(2);
    expect(sockets.announce).toHaveBeenCalledWith('target');
    expect(order).toEqual(['sessions', 'sockets', 'sessions', 'sockets']);
  });

  it('answers 200 with socketsClosed false when the gateways could not be told, the suspension standing', async () => {
    const { controller, suspensions, sessions, sockets } = build();
    sockets.announce.mockRejectedValue(new Error('503'));

    const out = await controller.suspend('target', 'actor', { reason: 'r' });

    expect(out).toMatchObject({ ok: true, socketsClosed: false, sessionsEnded: 3 });
    expect(suspensions.suspend).toHaveBeenCalledTimes(1);
    expect(sessions.revokeOthers).toHaveBeenCalledTimes(1);
  });

  it('re-announces a suspended account, writing no journal row and ending no session', async () => {
    const { controller, suspensions, sessions, sockets } = build(new Date('2026-12-20T10:00:00Z'));

    await expect(controller.closeSockets('target', 'actor')).resolves.toEqual({
      ok: true,
      userId: 'target',
      socketsClosed: true,
    });

    expect(sockets.announce).toHaveBeenCalledWith('target');
    expect(suspensions.suspend).not.toHaveBeenCalled();
    expect(sessions.revokeOthers).not.toHaveBeenCalled();
  });

  it('refuses (409) to close the sockets of an account that is not suspended', async () => {
    const { controller, sockets } = build();

    const error = await controller.closeSockets('target', 'actor').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ACCOUNT_NOT_SUSPENDED',
    });
    expect(sockets.announce).not.toHaveBeenCalled();
  });

  it('lets the announce failure of the explicit retry reach the admin', async () => {
    const { controller, sockets } = build(new Date('2026-12-20T10:00:00Z'));
    sockets.announce.mockRejectedValue(new Error('503'));

    await expect(controller.closeSockets('target', 'actor')).rejects.toThrow('503');
  });

  it('tells nobody when the suspension is refused', async () => {
    const { controller, sockets } = build();

    await controller.suspend('Actor', ' actor ', { reason: 'r' }).catch(() => undefined);

    expect(sockets.announce).not.toHaveBeenCalled();
  });
});
