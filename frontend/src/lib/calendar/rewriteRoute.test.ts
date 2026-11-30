import { describe, expect, it } from 'vitest';
import { rewriteRouteOf } from './rewriteRoute';

const event = (coOwners: string[] = []) => ({
  associationId: 'organiser',
  coOwners: coOwners.map((associationId) => ({ associationId })) as never,
});

describe('rewriteRouteOf - the agenda pencil follows the server rewrite gate', () => {
  it('routes the organiser`s own PROPOSE_EVENT member through the organiser', () => {
    expect(rewriteRouteOf(event(['partner']), new Set(['organiser']))).toBe('organiser');
  });

  it('routes an accepted co-organiser`s member through its own association', () => {
    expect(rewriteRouteOf(event(['other', 'partner']), new Set(['partner']))).toBe('partner');
  });

  it('draws no pencil for a co-organiser that is not accepted (it is not on coOwners)', () => {
    // A pending or refused proposal never reaches `coOwners`: the viewer's association is absent.
    expect(rewriteRouteOf(event([]), new Set(['pending-partner']))).toBeNull();
  });

  it('draws none for a plain member without PROPOSE_EVENT, a validator or an admin', () => {
    expect(rewriteRouteOf(event(['partner']), new Set())).toBeNull();
    expect(rewriteRouteOf(event(['partner']), new Set(['unrelated']))).toBeNull();
  });
});
