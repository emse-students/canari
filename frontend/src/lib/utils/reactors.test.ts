import { describe, it, expect } from 'vitest';
import { ALL_TAB_KEY, buildReactorTabs, visibleGroups, type ReactorGroup } from './reactors';

const groups: ReactorGroup[] = [
  { key: 'love', emoji: '❤️', userIds: ['a', 'me'] },
  { key: 'like', emoji: '👍', userIds: ['b', 'c', 'd', 'blocked'] },
  { key: 'wow', emoji: '😮', userIds: ['blocked'] },
];
const filter = { currentUserId: 'me', isBlocked: (id: string) => id === 'blocked' };

describe('buildReactorTabs', () => {
  it('has All first, then one tab per reaction, most chosen first, with counts', () => {
    const tabs = buildReactorTabs(groups, filter);
    expect(tabs.map((t) => [t.key, t.count])).toEqual([
      [ALL_TAB_KEY, 5],
      ['like', 3],
      ['love', 2],
    ]);
  });

  it('lists the reader first in their tab and in All', () => {
    const tabs = buildReactorTabs(groups, filter);
    expect(tabs[0].rows[0]).toMatchObject({ userId: 'me', own: true, key: 'love' });
    expect(tabs.find((t) => t.key === 'love')!.rows.map((r) => r.userId)).toEqual(['me', 'a']);
  });

  it('never lists a blocked account, and a tab it empties disappears', () => {
    const tabs = buildReactorTabs(groups, filter);
    const everyone = tabs.flatMap((t) => t.rows.map((r) => r.userId));
    expect(everyone).not.toContain('blocked');
    expect(tabs.some((t) => t.key === 'wow')).toBe(false);
  });

  it('keeps the reader even if their own id is in the blocked set', () => {
    const rows = visibleGroups(groups, { ...filter, isBlocked: () => true });
    expect(rows.flatMap((g) => g.userIds)).toEqual(['me']);
  });

  it('lists a person once per reaction', () => {
    const [g] = visibleGroups([{ key: 'k', emoji: '👍', userIds: ['a', 'a', 'b'] }], filter);
    expect(g.userIds).toEqual(['a', 'b']);
  });
});
