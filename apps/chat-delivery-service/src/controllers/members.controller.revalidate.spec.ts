/// <reference types="jest" />

import { HEADERS_METADATA } from '@nestjs/common/constants';
import { MembersController } from './members.controller';
import { GroupsController } from './groups.controller';
import { REVALIDATE_CACHE_CONTROL } from '../utils/revalidate';

/** The `Cache-Control` a handler declares through `@Header`, or undefined. */
function cacheControlOf(proto: object, name: string): string | undefined {
  const headers = Reflect.getMetadata(HEADERS_METADATA, (proto as Record<string, object>)[name]) as
    | { name: string; value: string }[]
    | undefined;
  return headers?.find((h) => h.name.toLowerCase() === 'cache-control')?.value;
}

/**
 * The per-group reads a caller decides on answer `private, no-cache`, so the browser revalidates
 * with the body's own ETag (an unchanged answer is a 304). `groups/:id` stays out: its caller reads
 * it `no-store` for the `Date` header.
 */
describe('per-group reads revalidate', () => {
  it('declares private, no-cache on the four routes', () => {
    for (const name of [
      'getUserGroups',
      'getGroupUserMembers',
      'listRevokedLeaves',
      'getGroupExclusions',
    ]) {
      expect(cacheControlOf(MembersController.prototype, name)).toBe(REVALIDATE_CACHE_CONTROL);
    }
    expect(REVALIDATE_CACHE_CONTROL).toBe('private, no-cache');
  });

  it('leaves groups/:id alone (read no-store for its Date)', () => {
    expect(cacheControlOf(GroupsController.prototype, 'getGroup')).toBeUndefined();
  });
});
