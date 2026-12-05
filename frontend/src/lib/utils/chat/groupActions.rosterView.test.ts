import { describe, it, expect } from 'vitest';
import { fetchGroupRoster, fetchGroupRosterView } from './groupActions';

type Row = {
  userId: string;
  awaitingAdmission?: boolean;
  deviceState?: 'active' | 'joining' | 'none';
};
const mlsWith = (rows: Row[]) => ({ getGroupUserMembers: async () => rows });

describe('fetchGroupRosterView', () => {
  it('names apart the seat with no device and the one whose Welcome is not opened', async () => {
    const mls = mlsWith([
      { userId: 'a', deviceState: 'active' },
      { userId: 'gone', deviceState: 'none' },
      { userId: 'new', deviceState: 'joining' },
      { userId: 'ask', awaitingAdmission: true, deviceState: 'none' },
    ]);

    expect(await fetchGroupRosterView(mls, 'g')).toEqual({
      members: ['a', 'gone', 'new'],
      withoutDevice: ['gone'],
      joining: ['new'],
    });
    expect(await fetchGroupRoster(mls, 'g')).toEqual(['a', 'gone', 'new']);
  });

  it('mutes nobody when the server predates the field', async () => {
    const view = await fetchGroupRosterView(mlsWith([{ userId: 'a' }, { userId: 'b' }]), 'g');

    expect(view).toEqual({ members: ['a', 'b'], withoutDevice: [], joining: [] });
  });
});
