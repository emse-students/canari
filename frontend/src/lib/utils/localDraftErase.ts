import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * Moves at every sign-out sweep. A sealed write in flight (`sealedDraftStore.ts`) captured it before it
 * sealed and checks it before it writes: a write that waited behind the cipher never lands after the sweep.
 */
let signOutEpoch = 0;

/** The sign-out epoch (see {@link clearLocalDrafts}). */
export function currentSignOutEpoch(): number {
  return signOutEpoch;
}

/**
 * The plain drafts (`localDraft.ts`), the sealed ones (`sealedDraftStore.ts`), the mails being written,
 * and the school mailbox's device copy and owed sends (`mailLocalCopy.ts`, `mailOutbox.svelte.ts`).
 */
const PREFIXES = [
  ACCOUNT_KEY.localDraft('', ''),
  ACCOUNT_KEY.sealedLocalDraft('', ''),
  ACCOUNT_KEY.mailLocalDraft('', ''),
  ACCOUNT_KEY.mailLocalCopy('', ''),
  ACCOUNT_KEY.mailOutbox('', ''),
].map(
  // The builders end `<id>:<slot>`: with both empty, the key is the prefix of EVERY account's plus
  // one colon - dropped, so the prefix names every account's.
  (key) => key.slice(0, -1)
);

/**
 * Ends EVERY account's drafts at sign-out, by the key prefix alone (nothing else in storage is
 * touched): after a sign-out no account is signed in here, and no text may wait for the next one.
 *
 * @returns how many drafts were erased, for the caller's log.
 */
export function clearLocalDrafts(): number {
  signOutEpoch++;
  if (typeof localStorage === 'undefined') return 0;
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && PREFIXES.some((prefix) => key.startsWith(prefix))) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch (e) {
    console.warn(`[LOCAL-DRAFT] ERROR: could not erase the drafts at sign-out: ${String(e)}`);
    return 0;
  }
  if (keys.length > 0) console.log(`[LOCAL-DRAFT] ${keys.length} draft(s) erased at sign-out`);
  return keys.length;
}
