// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { accountLocalStorageKeysIn } from '$lib/utils/accountLocalKeys';
import {
  RECENT_SEARCHES_MAX,
  clearRecentSearches,
  deleteRecentSearch,
  readRecentSearches,
  recordRecentSearch,
} from './recentSearches';

beforeEach(() => localStorage.clear());

describe('recent searches', () => {
  it('records newest first and trims', () => {
    recordRecentSearch('a', 'alpha');
    recordRecentSearch('a', '  beta  ');
    expect(readRecentSearches('a')).toEqual(['beta', 'alpha']);
  });

  it('deduplicates case-insensitively, the newest spelling moving to the head', () => {
    recordRecentSearch('a', 'Alpha');
    recordRecentSearch('a', 'beta');
    recordRecentSearch('a', 'ALPHA');
    expect(readRecentSearches('a')).toEqual(['ALPHA', 'beta']);
  });

  it('keeps at most the cap, dropping the oldest', () => {
    for (let i = 0; i < RECENT_SEARCHES_MAX + 3; i++) recordRecentSearch('a', `word${i}`);
    const list = readRecentSearches('a');
    expect(list).toHaveLength(RECENT_SEARCHES_MAX);
    expect(list[0]).toBe(`word${RECENT_SEARCHES_MAX + 2}`);
    expect(list).not.toContain('word0');
  });

  it('does not record words too short to search, nor without an account', () => {
    recordRecentSearch('a', ' x ');
    recordRecentSearch(null, 'alpha');
    expect(readRecentSearches('a')).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it('deletes one, case-insensitively, and clears all', () => {
    recordRecentSearch('a', 'alpha');
    recordRecentSearch('a', 'beta');
    expect(deleteRecentSearch('a', 'ALPHA')).toEqual(['beta']);
    clearRecentSearches('a');
    expect(readRecentSearches('a')).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it('is isolated per account', () => {
    recordRecentSearch('a', 'alpha');
    recordRecentSearch('b', 'beta');
    expect(readRecentSearches('a')).toEqual(['alpha']);
    expect(readRecentSearches('b')).toEqual(['beta']);
  });

  it('reads malformed storage as none', () => {
    const [key] = (recordRecentSearch('a', 'alpha'), Object.keys(localStorage));
    localStorage.setItem(key, '{not a list');
    expect(readRecentSearches('a')).toEqual([]);
    localStorage.setItem(key, '{"a":1}');
    expect(readRecentSearches('a')).toEqual([]);
  });

  it('is swept by the account wipe (logout / deletion), for that account only', () => {
    recordRecentSearch('a', 'alpha');
    recordRecentSearch('b', 'beta');
    const swept = accountLocalStorageKeysIn(localStorage, 'a');
    expect(swept).toHaveLength(1);
    expect(swept[0]).toContain('canari_recent_searches');
    expect(swept[0]).toContain(':a');
  });
});
