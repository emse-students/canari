import { describe, expect, it } from 'vitest';
import { viewSearch } from './mailView';

/** What a list view searches: its folder, and the reader's query kept inside the view's own term. */

describe('viewSearch', () => {
  it('a folder lists by its id with the reader query as typed', () => {
    expect(viewSearch({ kind: 'folder', folderId: '2' }, ' gala ')).toEqual({
      folderId: '2',
      query: 'gala',
    });
  });

  it('"Suivis" lists the whole mailbox, flagged only, an empty search included', () => {
    expect(viewSearch({ kind: 'flagged' }, '')).toEqual({ folderId: null, query: 'is:flagged' });
  });

  it('an `or` in the reader query cannot escape the flagged filter (review of #4211, P3-6)', () => {
    expect(viewSearch({ kind: 'flagged' }, 'gala or soiree')).toEqual({
      folderId: null,
      query: '(gala or soiree) is:flagged',
    });
    expect(viewSearch({ kind: 'flagged' }, '(gala or soiree) is:unread')).toEqual({
      folderId: null,
      query: '((gala or soiree) is:unread) is:flagged',
    });
  });

  it('a search whose parentheses do not balance is refused, never sent past the flagged term (review P3-a)', () => {
    expect(() => viewSearch({ kind: 'flagged' }, 'a ) or ( b')).toThrow(
      expect.objectContaining({ kind: 'invalid_query' })
    );
  });
});
