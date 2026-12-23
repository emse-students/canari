import { describe, expect, it } from 'vitest';
import { DemoMlsService } from './DemoMlsService';

/**
 * Every read the session CONSUMES at boot must answer the typed "nothing here" of the interface:
 * `undefined` threw `.kind`, `.filter` and `.get` errors on every launch of the demo.
 */
describe('DemoMlsService boot reads', () => {
  const mls = new DemoMlsService() as unknown as Record<
    string,
    (...a: unknown[]) => Promise<unknown>
  >;

  it('answers an empty listed read for the dismissed and ended feeds', async () => {
    expect(await mls.getDismissedGroups()).toEqual({ kind: 'listed', groupIds: [] });
    expect(await mls.getEndedGroups()).toMatchObject({ kind: 'listed', entries: [], pending: 0 });
  });

  it('answers an empty list of invitations and an empty withheld map', async () => {
    expect(await mls.getPendingInvitations('u', 'd')).toEqual([]);
    const withheld = (await mls.getGroupWithheld('g')) as Map<string, unknown>;
    expect(withheld.get('anyone')).toBeUndefined();
  });
});
