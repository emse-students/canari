import { describe, expect, it } from 'vitest';
import { mailListQuery, type MailListFilter } from './mailFormat';
import { searchQuery } from './zimbraRequests';
import { activeView, viewSearch } from './mailView';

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

describe('activeView - the filter chips on a list this screen did not open', () => {
  it('keeps the screen view, else derives it from the store folder, else nothing', () => {
    const own = { kind: 'flagged' } as const;
    expect(activeView(own, '2')).toBe(own);
    expect(activeView(null, '2')).toEqual({ kind: 'folder', folderId: '2' });
    expect(activeView(null, null)).toBeNull();
  });

  it('a search with no folder yet is the Suivis view warming up, not nothing', () => {
    expect(activeView(null, null, 'is:flagged')).toEqual({ kind: 'flagged' });
    expect(activeView(null, '2', 'is:flagged')).toEqual({ kind: 'folder', folderId: '2' });
  });

  it.each([
    ['all', 'inid:"2"'],
    ['unread', 'inid:"2" (is:unread)'],
    ['flagged', 'inid:"2" (is:flagged)'],
    ['attachment', 'inid:"2" (has:attachment)'],
  ] as [MailListFilter, string][])('the %s chip asks the server for %s', (filter, expected) => {
    // The store was opened by the badge warm-up: the screen's own view is null.
    const view = activeView(null, '2')!;
    const scope = viewSearch(view, mailListQuery('', filter));
    expect(searchQuery(scope)).toBe(expected);
  });
});
