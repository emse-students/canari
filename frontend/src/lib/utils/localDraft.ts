import { guardedStorage } from '$lib/utils/browserStorage';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { getSavedUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';

/**
 * WHAT THE ACCOUNT WAS TYPING, KEPT ON THE DEVICE UNTIL A SERVER HOLDS IT (owner, 2026-11-30: whatever
 * can be done offline must be doable offline - `docs/wiki/offline.md`).
 *
 * ONE helper for every screen whose input used to live on the page alone: a failed send, a lost
 * network, a back-navigation or an app kill no longer costs the text. A draft is one JSON value per
 * ACCOUNT, per screen KIND (`form-answers`, `post-edit`, `profile-bio`, `association-edit`...) and
 * per TARGET (`scope`: a form id, a post id, `''` for a screen with one). The key is built by
 * {@link ACCOUNT_KEY}`.localDraft`, so the account deletion sweeps it with the other per-account
 * keys and `clearLocalDrafts` (`localDraftErase.ts`, free of the user store) ends every account's at sign-out: the next account on this
 * device never reads, nor sends, another one's words.
 *
 * `localStorage`, not IndexedDB: a draft is text and choices, never a file - a media is held in
 * memory by its composer and is NOT kept here. A value the storage refuses (full, blocked) is
 * LOGGED, never thrown: losing the copy must not break the screen that holds the text.
 *
 * The older drafts (`postComposerDraft.ts`, `postCommentDraft.ts`) predate this helper and keep
 * their own keys; a NEW screen uses this one.
 */

/** The slot of one screen's draft inside an account's key. */
function slotOf(kind: string, scope: string): string {
  return `${kind}:${scope}`;
}

/** The signed-in account's key for the draft, or `null` (and a log) when nobody is signed in. */
function ownedKey(kind: string, scope: string, action: string): string | null {
  const userId = getSavedUserId();
  if (!userId) {
    Log.d('LOCAL-DRAFT', `${action} ${kind}: no signed-in account - draft untouched`);
    return null;
  }
  return ACCOUNT_KEY.localDraft(userId, slotOf(kind, scope));
}

/** Keeps `value` as the account's draft of `kind` on `scope`. Never throws. */
export function saveLocalDraft(kind: string, scope: string, value: unknown): void {
  if (typeof localStorage === 'undefined') return;
  const key = ownedKey(kind, scope, 'save');
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    Log.d('LOCAL-DRAFT', `saved ${kind}`);
  } catch (e) {
    Log.w('LOCAL-DRAFT', `ERROR: could not keep the ${kind} draft`, e);
  }
}

/**
 * The account's draft of `kind` on `scope`, read through `parse` (which returns `null` for a value
 * that is not a draft of this screen), or `null`. An unreadable or refused value is DROPPED and said.
 */
export function loadLocalDraft<T>(
  kind: string,
  scope: string,
  parse: (raw: unknown) => T | null
): T | null {
  if (typeof localStorage === 'undefined') return null;
  const key = ownedKey(kind, scope, 'load');
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = parse(JSON.parse(raw));
    if (parsed === null) {
      Log.i('LOCAL-DRAFT', `the stored ${kind} draft is not one of this build - dropped`);
      localStorage.removeItem(key);
      return null;
    }
    Log.i('LOCAL-DRAFT', `restored ${kind}`);
    return parsed;
  } catch (e) {
    Log.w('LOCAL-DRAFT', `the stored ${kind} draft is unreadable - dropped`, e);
    guardedStorage(
      'LOCAL-DRAFT',
      'dropping the unreadable draft',
      'it is read and dropped again next time',
      () => localStorage.removeItem(key)
    );
    return null;
  }
}

/** Forgets the draft: after the send landed, on a cancel, or when the field is emptied. */
export function clearLocalDraft(kind: string, scope: string): void {
  if (typeof localStorage === 'undefined') return;
  const key = ownedKey(kind, scope, 'clear');
  if (!key) return;
  try {
    if (localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
    Log.d('LOCAL-DRAFT', `cleared ${kind}`);
  } catch (e) {
    Log.w('LOCAL-DRAFT', `ERROR: could not clear the ${kind} draft`, e);
  }
}

/**
 * Keeps `value` while it holds something, forgets the draft otherwise - the one spelling of "an
 * emptied or unchanged field leaves no draft behind" for every screen.
 */
export function keepOrClearLocalDraft(
  kind: string,
  scope: string,
  value: unknown,
  worthKeeping: boolean
): void {
  if (worthKeeping) saveLocalDraft(kind, scope, value);
  else clearLocalDraft(kind, scope);
}

/**
 * Drops a draft whose BASE moved: it was typed against a server value that has changed since (another
 * writer, another device), and laying it over the newer value would overwrite that work. Said at info.
 */
export function dropStaleLocalDraft(kind: string, scope: string): void {
  Log.i(
    'LOCAL-DRAFT',
    `the stored ${kind} draft was typed against an older server value - dropped`
  );
  clearLocalDraft(kind, scope);
}

/** Whether `raw` is a plain object (the shape every draft of this helper's users is). */
export function isDraftRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}
