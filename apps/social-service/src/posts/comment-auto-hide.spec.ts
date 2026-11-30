import { hideAfterReports } from './comment-auto-hide';
import type { StoredComment } from './comment-identity';
import { AUTO_HIDE_THRESHOLD } from '../moderation/moderation.service';

const AT = '2026-11-30T10:00:00.000Z';

describe('hideAfterReports', () => {
  const list: StoredComment[] = [
    { id: 'c1', userId: 'a', text: 'one' },
    { id: 'r1', userId: 'b', text: 'reply', parentId: 'c1' },
  ];

  it('marks the comment and keeps everything else, its words and its replies included', () => {
    const next = hideAfterReports(list, 'c1', AT)!;
    expect(next[0]).toEqual({
      id: 'c1',
      userId: 'a',
      text: 'one',
      hidden: { by: 'reports', at: AT },
    });
    expect(next[1]).toBe(list[1]);
    expect(list[0]).not.toHaveProperty('hidden');
  });

  it('changes nothing for a comment that is gone, already hidden, or a tombstone', () => {
    expect(hideAfterReports(list, 'nope', AT)).toBeUndefined();
    const byAuthor = [{ ...list[0], hidden: { by: 'author' as const, at: 'x' } }];
    expect(hideAfterReports(byAuthor, 'c1', AT)).toBeUndefined();
    expect(hideAfterReports([{ id: 'c1', removedByModeration: true }], 'c1', AT)).toBeUndefined();
  });

  it('shares the post threshold: one constant, five reports', () => {
    expect(AUTO_HIDE_THRESHOLD).toBe(5);
  });
});
