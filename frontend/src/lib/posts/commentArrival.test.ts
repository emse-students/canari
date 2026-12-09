import { describe, expect, it } from 'vitest';
import type { PostNotification } from '$lib/posts/api';
import { commentArrivals, hasNewCommentRow } from './commentArrival';

describe('commentArrivals', () => {
  it('does not animate the first draw of a thread, even a one-comment thread', () => {
    const known = new Set<string>();
    expect(commentArrivals(known, ['a'], false)).toEqual([]);
    expect(known.size).toBe(1);
  });

  it('animates a single new comment, once', () => {
    const known = new Set(['a', 'b']);
    expect(commentArrivals(known, ['a', 'b', 'c'], true)).toEqual(['c']);
    expect(commentArrivals(known, ['a', 'b', 'c'], true)).toEqual([]);
  });

  it('treats a page of older comments as no arrival', () => {
    const known = new Set(['c']);
    expect(commentArrivals(known, ['a', 'b', 'c'], true)).toEqual([]);
    expect(known.has('a')).toBe(true);
  });
});

const row = (id: string, type: string, read = false): PostNotification => ({
  id,
  type,
  postId: 'p',
  actorId: 'a',
  actorName: 'A',
  text: '',
  read,
  createdAt: '2026-12-09T10:00:00Z',
});

describe('hasNewCommentRow', () => {
  it('is false for the first answer of a session', () => {
    expect(hasNewCommentRow(null, [row('1', 'comment')])).toBe(false);
  });
  it('is true for a new unread comment or reply', () => {
    expect(
      hasNewCommentRow([row('1', 'reaction')], [row('2', 'comment'), row('1', 'reaction')])
    ).toBe(true);
    expect(hasNewCommentRow([], [row('3', 'reply')])).toBe(true);
  });
  it('is false for a row already held, a read row, or another kind', () => {
    expect(hasNewCommentRow([row('1', 'comment')], [row('1', 'comment')])).toBe(false);
    expect(hasNewCommentRow([], [row('2', 'comment', true)])).toBe(false);
    for (const type of ['reaction', 'mention', 'follow', 'post', 'trend']) {
      expect(hasNewCommentRow([], [row('9', type)])).toBe(false);
    }
  });
});
