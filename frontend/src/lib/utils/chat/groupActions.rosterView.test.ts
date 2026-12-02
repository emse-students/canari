import { describe, it, expect } from 'vitest';
import { fetchGroupRoster, fetchGroupRosterView } from './groupActions';

const mlsWith = (rows: { userId: string; awaitingAdmission?: boolean; hasDevice?: boolean }[]) => ({
  getGroupUserMembers: async () => rows,
});

describe('fetchGroupRosterView', () => {
  it('lists a seat with no active device as a member and names it apart', async () => {
    const mls = mlsWith([
      { userId: 'a', hasDevice: true },
      { userId: 'gone', hasDevice: false },
      { userId: 'ask', awaitingAdmission: true, hasDevice: false },
    ]);

    expect(await fetchGroupRosterView(mls, 'g')).toEqual({
      members: ['a', 'gone'],
      withoutDevice: ['gone'],
    });
    expect(await fetchGroupRoster(mls, 'g')).toEqual(['a', 'gone']);
  });

  it('mutes nobody when the server predates the field', async () => {
    const view = await fetchGroupRosterView(mlsWith([{ userId: 'a' }, { userId: 'b' }]), 'g');

    expect(view).toEqual({ members: ['a', 'b'], withoutDevice: [] });
  });
});
