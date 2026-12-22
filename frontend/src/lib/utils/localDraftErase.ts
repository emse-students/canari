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

/** The builders end `<id>:<slot>`: with both empty, the key is EVERY account's prefix plus one colon. */
const everyAccount = (key: string) => key.slice(0, -1);

/**
 * The plain drafts (`localDraft.ts`), the sealed ones (`sealedDraftStore.ts`), the mails being written,
 * and the school mailbox's device copy (`mailLocalCopy.ts`).
 */
const PREFIXES = [
  ACCOUNT_KEY.localDraft('', ''),
  ACCOUNT_KEY.sealedLocalDraft('', ''),
  ACCOUNT_KEY.mailLocalDraft('', ''),
  ACCOUNT_KEY.mailLocalCopy('', ''),
].map(everyAccount);

/** The school mailbox's owed sends and actions (`mailOutbox.svelte.ts`): kept by an end nobody chose. */
const OUTBOX_PREFIX = everyAccount(ACCOUNT_KEY.mailOutbox('', ''));

/** The Calendrier's personal layer (`timetable/personalLayerSync.ts`): kept like the outbox, by an end nobody chose. */
const PERSONAL_PREFIX = everyAccount(ACCOUNT_KEY.timetablePersonal('', ''));

/**
 * Ends EVERY account's drafts at sign-out, by the key prefix alone (nothing else in storage is
 * touched): after a sign-out no account is signed in here, and no text may wait for the next one.
 *
 * `keepOwedMail` keeps the school mail's outbox, at an end nobody chose (an expired session): its
 * sends were confirmed by nobody's sign-out, and are replayed once the same account signs in again.
 *
 * @returns how many drafts were erased, for the caller's log.
 */
export function clearLocalDrafts(options: { keepOwedMail?: boolean } = {}): number {
  signOutEpoch++;
  if (typeof localStorage === 'undefined') return 0;
  const prefixes = options.keepOwedMail ? PREFIXES : [...PREFIXES, OUTBOX_PREFIX, PERSONAL_PREFIX];
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch (e) {
    console.warn(`[LOCAL-DRAFT] ERROR: could not erase the drafts at sign-out: ${String(e)}`);
    return 0;
  }
  if (keys.length > 0) console.log(`[LOCAL-DRAFT] ${keys.length} draft(s) erased at sign-out`);
  return keys.length;
}
