// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { clearUserLocally, saveUserLocally } from './user';
import { readRecentSearches, recordRecentSearch } from '$lib/search/recentSearches';

/**
 * THE RECENT SEARCHES LEAVE WITH THE SIGN-OUT (review of #4657): the words an account searched are
 * its own and must not wait on a shared install for the next person. A switch to the SAME account
 * keeps them.
 */
describe('the recent searches and the account exits', () => {
  beforeEach(() => {
    localStorage.clear();
    saveUserLocally({ id: 'alpha' });
    recordRecentSearch('alpha', 'chess club');
  });

  it('keeps them when the same account is saved again', () => {
    saveUserLocally({ id: 'alpha' });
    expect(readRecentSearches('alpha')).toEqual(['chess club']);
  });

  it('erases them at an ordinary sign-out', () => {
    clearUserLocally();
    expect(readRecentSearches('alpha')).toEqual([]);
  });

  it('erases them at a sign-out that never saw the bound account (by prefix)', () => {
    localStorage.clear();
    // No saved user: the sign-out binds nobody (behind the PIN gate, mid sign-in), yet the copies go.
    recordRecentSearch('alpha', 'chess club');
    recordRecentSearch('beta', 'robotics');
    clearUserLocally();
    expect(readRecentSearches('alpha')).toEqual([]);
    expect(readRecentSearches('beta')).toEqual([]);
  });

  it('erases the previous account copy at a change of account and keeps the new one', () => {
    recordRecentSearch('beta', 'robotics');
    saveUserLocally({ id: 'beta' });
    expect(readRecentSearches('alpha')).toEqual([]);
    expect(readRecentSearches('beta')).toEqual(['robotics']);
  });
});
