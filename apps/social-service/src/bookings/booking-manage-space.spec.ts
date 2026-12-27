import { mayManageSpace } from './bookings.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';

/**
 * THE ORGANISER'S READS ARE ITS OWN MEMBERS' (owner, 2026-12-24): the export and a booking's files
 * ask `mayManageSpace` with `membersOnly`, which reads the flag WITHOUT the governing BDE's tier -
 * the parent BDE keeps managing the rooms (no option), and does not read what the organiser holds.
 */
describe('mayManageSpace', () => {
  const space = { associationId: 'asso-1', ownerId: 'creator' };
  const actor = { userId: 'bde-admin', isGlobalAdmin: false };

  it('asks the plain management question by default: the BDE tier counts', async () => {
    const mayAct = jest.fn(() => Promise.resolve(true));
    expect(await mayManageSpace({ mayAct } as never, space, actor)).toBe(true);
    expect(mayAct).toHaveBeenCalledWith(
      'bde-admin',
      'asso-1',
      AssociationPermissionFlag.MANAGE_BOOKINGS,
      undefined
    );
  });

  it('a membersOnly read drops the governing BDE tier, so it refuses a BDE that is no member', async () => {
    // A fake that grants the BDE tier unless `withoutGoverningBde` is sent, like the real mayAct.
    const mayAct = jest.fn(
      (_u: string, _a: string, _f: number, opts?: { withoutGoverningBde?: boolean }) =>
        Promise.resolve(!opts?.withoutGoverningBde)
    );
    expect(await mayManageSpace({ mayAct } as never, space, actor)).toBe(true);
    expect(await mayManageSpace({ mayAct } as never, space, actor, { membersOnly: true })).toBe(
      false
    );
  });
});
