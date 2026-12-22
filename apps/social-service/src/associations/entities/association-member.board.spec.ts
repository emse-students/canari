import { AssociationPermissionFlag, isBoardMember } from './association-member.entity';

describe('isBoardMember', () => {
  it('is true for a member holding MANAGE_MEMBERS, alone or with other rights', () => {
    expect(isBoardMember(AssociationPermissionFlag.MANAGE_MEMBERS)).toBe(true);
    expect(
      isBoardMember(
        AssociationPermissionFlag.MANAGE_MEMBERS | AssociationPermissionFlag.PROPOSE_EVENT
      )
    ).toBe(true);
  });

  it('is false for a member holding only other rights, or none', () => {
    expect(isBoardMember(AssociationPermissionFlag.PROPOSE_EVENT)).toBe(false);
    expect(isBoardMember(AssociationPermissionFlag.MANAGE_DOCUMENTS)).toBe(false);
    expect(isBoardMember(0)).toBe(false);
    expect(isBoardMember(null)).toBe(false);
    expect(isBoardMember(undefined)).toBe(false);
  });
});
