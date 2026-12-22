import { describe, expect, it } from 'vitest';
import { AssociationPermissionFlag, type AssociationMember } from '$lib/associations/api';
import { applyMemberRoleUpdate } from './memberRoleUpdate';

const member = (userId: string): AssociationMember =>
  ({ userId, role: 'Membre', isAdmin: false, permissions: 0 }) as AssociationMember;

describe('applyMemberRoleUpdate', () => {
  it('sets isAdmin from the MANAGE_MEMBERS bit only', () => {
    const roster = [member('a'), member('b')];
    const board = applyMemberRoleUpdate(
      roster,
      'a',
      'Tresorier',
      AssociationPermissionFlag.MANAGE_MEMBERS
    );
    expect(board[0]).toMatchObject({ role: 'Tresorier', isAdmin: true });
    const other = applyMemberRoleUpdate(
      roster,
      'a',
      'Tresorier',
      AssociationPermissionFlag.PROPOSE_EVENT
    );
    expect(other[0]).toMatchObject({
      permissions: AssociationPermissionFlag.PROPOSE_EVENT,
      isAdmin: false,
    });
    expect(other[1]).toBe(roster[1]);
  });

  it('keeps permissions and isAdmin when the write carried no bitmask', () => {
    const roster = [{ ...member('a'), isAdmin: true, permissions: 4 }];
    expect(applyMemberRoleUpdate(roster, 'a', 'Pres')[0]).toMatchObject({
      role: 'Pres',
      isAdmin: true,
      permissions: 4,
    });
  });
});
