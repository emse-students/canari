import 'reflect-metadata';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { CalendarMonthsController } from './calendar-months.controller';
import { GlobalAdminOrBdeSuperAdminGuard } from './guards/global-admin-or-bde-super-admin.guard';

/**
 * EVERY ROUTE OF THE MONTHS CONTROLLER CARRIES ITS DOOR, READ FROM THE METADATA NEST ENFORCES
 * (review of #4342): the class demands a session on every route (`NginxAuthGuard`, D40 - no
 * anonymous way to a month of events), and every `editor/...` route the carte's door on top. A route
 * added without its decorator fails here, by its path.
 */
const proto = CalendarMonthsController.prototype as unknown as Record<string, unknown>;
const routes = Object.getOwnPropertyNames(proto)
  .filter((name) => name !== 'constructor' && typeof proto[name] === 'function')
  .map((name) => ({
    name,
    path: Reflect.getMetadata(PATH_METADATA, proto[name] as object) as string | undefined,
    guards: (Reflect.getMetadata(GUARDS_METADATA, proto[name] as object) ?? []) as unknown[],
  }))
  .filter((r) => r.path !== undefined);

describe('CalendarMonthsController guards', () => {
  it('reads the routes it means to read, so an empty scan cannot pass', () => {
    expect(routes.map((r) => r.path).sort()).toEqual(
      [
        'editor',
        'editor',
        'editor/events',
        'editor/months',
        'editor/publish',
        'editor/spaces',
        'editor/unpublish',
        'published',
      ].sort()
    );
  });

  it('demands a session on every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CalendarMonthsController)).toEqual([
      NginxAuthGuard,
    ]);
  });

  it.each(routes.filter((r) => r.path?.startsWith('editor')).map((r) => [r.path, r.name, r]))(
    'puts the carte door on editor route %s (%s)',
    (_path, _name, route) => {
      expect((route as (typeof routes)[number]).guards).toContain(GlobalAdminOrBdeSuperAdminGuard);
    }
  );

  it('opens the reader route to every session, its reach checked by the service', () => {
    expect(routes.find((r) => r.path === 'published')?.guards).toEqual([]);
  });
});
