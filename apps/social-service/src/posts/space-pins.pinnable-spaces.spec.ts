/**
 * THE PICKER OF THE PINNED-POSTS LIST asks for the spaces the caller may pin in, from the SAME
 * predicate as the pin routes (`MAY_PIN_IN_SPACE_SQL`): a platform admin gets every space, a BDE
 * `MODERATE` holder only theirs, and the read is never a refusal.
 */
import { MAY_PIN_IN_SPACE_SQL, PINNABLE_SPACES_SQL, bdePinsInSpaceSql } from './space-pins';
import { SpacePinsService } from './space-pins.service';

function serviceWith(query: jest.Mock) {
  const repo = { manager: { query } };
  return new SpacePinsService(repo as never, {} as never);
}

describe('SpacePinsService.listPinnableSpaces', () => {
  it('asks with the caller id and the admin flag and returns the rows as read', async () => {
    const rows = [{ id: 's1', formation: 'ISMIN', campus: 'GARDANNE' }];
    const query = jest.fn().mockResolvedValue(rows);
    const out = await serviceWith(query).listPinnableSpaces({ userId: 'u1', isGlobalAdmin: false });
    expect(query).toHaveBeenCalledWith(PINNABLE_SPACES_SQL, ['u1', false]);
    expect(out).toEqual(rows);
  });

  it('answers an empty list, not a refusal, for a caller with no pin right', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await expect(
      serviceWith(query).listPinnableSpaces({ userId: 'u2', isGlobalAdmin: false })
    ).resolves.toEqual([]);
  });

  it('is gated by the admin flag OR the very BDE predicate the pin routes use', () => {
    expect(PINNABLE_SPACES_SQL).toContain('$2::boolean OR');
    expect(PINNABLE_SPACES_SQL).toContain(bdePinsInSpaceSql('$1', 'ps_space'));
    expect(MAY_PIN_IN_SPACE_SQL).toContain(bdePinsInSpaceSql('$1', 'mp_space'));
  });
});
