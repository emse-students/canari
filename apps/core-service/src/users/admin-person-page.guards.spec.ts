import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GlobalAdminGuard } from '../common/guards/global-admin.guard';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UsersController } from './users.controller';

/**
 * THE ADMIN PERSON PAGE (`/admin/people/[id]`, S4) READS AND WRITES THROUGH FOUR EXISTING ENDPOINTS,
 * and every one is for a global admin only: the page's own client check is a convenience, these
 * guards are the authorization. Asserted from the metadata Nest itself reads, then by running the
 * guard on a non-admin request (refused) and an admin one (allowed).
 */
describe('the endpoints the admin person page uses are global-admin only', () => {
  const guardsOn = (handler: string): unknown[] => {
    const proto = UsersController.prototype as unknown as Record<string, object>;
    return (Reflect.getMetadata('__guards__', proto[handler]) as unknown[]) ?? [];
  };

  it.each([
    'adminPeople',
    'adminPeopleSummary',
    'adminAccountTotals',
    'adminPeopleNames',
    'adminProfileChanges',
    'adminFlagJournal',
    'setProfile',
    'setAdmin',
  ])('%s runs NginxAuthGuard then GlobalAdminGuard', (handler) => {
    expect(guardsOn(handler)).toEqual([NginxAuthGuard, GlobalAdminGuard]);
  });

  const contextWith = (headers: Record<string, string>) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext;

  it('refuses a non-admin request with a 403 and lets an admin one through', () => {
    const guard = new GlobalAdminGuard();
    expect(() => guard.canActivate(contextWith({}))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextWith({ 'x-global-admin': 'false' }))).toThrow(
      ForbiddenException
    );
    expect(guard.canActivate(contextWith({ 'x-global-admin': 'true' }))).toBe(true);
  });
});
