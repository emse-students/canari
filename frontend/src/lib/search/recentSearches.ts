import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * THE MEMBER'S RECENT SEARCHES (owner, 2026-12-09): the last words searched, drawn on the search page
 * before anything is typed. THEY STAY ON THIS DEVICE, PER ACCOUNT (charter principle 1: a search is
 * the member's own business; principle 3: only what comes from the member is ever shown there). The
 * key is an `ACCOUNT_KEY`, so the sign-out ({@link clearRecentSearches} via `clearUserLocally`) and an account wipe erase it. Nothing here reaches the server.
 *
 * A search is RECORDED when it is submitted or a result is opened, never on a keystroke.
 */

/** How many searches are kept. */
export const RECENT_SEARCHES_MAX = 8;

/** The shortest words worth remembering: the same floor as the search itself. */
const MIN_WORDS = 2;

const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

function storage(userId: string | null): Storage | null {
  if (!userId || typeof localStorage === 'undefined') return null;
  return localStorage;
}

/** The account's recent searches, newest first; unreadable or malformed storage reads as none. */
export function readRecentSearches(userId: string | null): string[] {
  const store = storage(userId);
  if (!store || !userId) return [];
  try {
    const raw = store.getItem(ACCOUNT_KEY.recentSearches(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      Log.d('SEARCH', 'recent searches: stored value is not a list, read as none');
      return [];
    }
    return parsed.filter((v): v is string => typeof v === 'string').slice(0, RECENT_SEARCHES_MAX);
  } catch (err) {
    Log.d('SEARCH', 'recent searches: unreadable, read as none', err);
    return [];
  }
}

function write(userId: string, list: string[]): void {
  const store = storage(userId);
  if (!store) return;
  try {
    const key = ACCOUNT_KEY.recentSearches(userId);
    if (list.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(list));
  } catch (err) {
    Log.d('SEARCH', 'recent searches: could not be saved', err);
  }
}

/**
 * Records `words` at the head of the account's list: trimmed, case-insensitively deduplicated (the
 * newest spelling wins), capped at {@link RECENT_SEARCHES_MAX}. Words too short to search are not
 * recorded. Returns the new list.
 */
export function recordRecentSearch(userId: string | null, words: string): string[] {
  const current = readRecentSearches(userId);
  const trimmed = words.trim();
  if (!userId || trimmed.length < MIN_WORDS) {
    Log.d('SEARCH', 'recent searches: nothing to record');
    return current;
  }
  Log.d('SEARCH', 'recent searches: recording a search');
  const next = [trimmed, ...current.filter((w) => !same(w, trimmed))].slice(0, RECENT_SEARCHES_MAX);
  write(userId, next);
  return next;
}

/** Forgets one recent search; returns the new list. */
export function deleteRecentSearch(userId: string | null, words: string): string[] {
  Log.d('SEARCH', 'recent searches: deleting one');
  const next = readRecentSearches(userId).filter((w) => !same(w, words));
  if (userId) write(userId, next);
  return next;
}

/** "Tout effacer": forgets every recent search of the account. */
export function clearRecentSearches(userId: string | null): void {
  Log.d('SEARCH', 'recent searches: cleared');
  if (userId) write(userId, []);
}
