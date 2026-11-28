/**
 * THE CONVERSATION CARRIED TO THE CHAT PAGE ACROSS A LOAD, AND ITS TWO KINDS.
 *
 * Two writers hand the chat page a conversation to open through `canari_pending_contact`:
 *
 * - `open`: the posts mini panel - the reader pressed a conversation there and the page navigates to
 *   `/chat`. An explicit ask, applied as it is.
 * - `restore`: a tab promoted to MLS leader (or yielding the lead) reloads so its in-memory state is
 *   the one on disk (WP-MULTITAB-1), and the reload wipes the selection. The open conversation is
 *   written here so the reloaded page shows what the reader already had. It only RESTORES a view:
 *   it never replaces a selection made after the reload.
 *
 * The kind is written by the writer, never inferred by the reader: both used to write the bare key,
 * so the reloaded page applied the restore like an explicit ask - once the full history replay had
 * ended, 17 s to 112 s later on the owner's leading tab - over the conversation the reader had
 * picked meanwhile and was typing in (1.8.3 web log, 2026-11-28).
 *
 * A SELECTION OF THE READER'S OWN ENDS EITHER KIND: `useConversations.selectConversation` calls
 * {@link dropCarriedConversation}, the way it already ends a notification landing. The chat page
 * applies the carried value through `pendingChatOpening.ts`, as soon as its row exists.
 */
import type { SelectionCause } from './selectionCause';

/** The sessionStorage key: `{ kind, key }` as JSON. */
export const PENDING_CONTACT_KEY = 'canari_pending_contact';

/** Which writer carried the conversation - see the module comment. */
export type CarriedConversationKind = 'open' | 'restore';

/** A conversation carried to the chat page. */
export interface CarriedConversation {
  kind: CarriedConversationKind;
  /** The conversation's MAP key. */
  key: string;
}

/** The storage the value travels through - `sessionStorage` in the app, a fake in the tests. */
export type CarriedStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Writes a carried conversation. */
function writeCarried(storage: CarriedStorage, value: CarriedConversation): void {
  storage.setItem(PENDING_CONTACT_KEY, JSON.stringify(value));
}

/**
 * Parses the stored value, or null when absent. A value this build did not write (a bare key from
 * 1.8.3, written just before a reload into a newer build) is said and dropped, never guessed at:
 * its kind is unknown, and guessing `open` is the defect this module removes.
 */
export function parseCarriedConversation(raw: string | null): CarriedConversation | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { kind?: unknown; key?: unknown };
    if ((v.kind === 'open' || v.kind === 'restore') && typeof v.key === 'string' && v.key) {
      return { kind: v.kind, key: v.key };
    }
  } catch {
    // Falls through to the warning below.
  }
  console.warn('[OPEN] a carried conversation is not in the shape this build writes - dropped');
  return null;
}

/**
 * Asks the chat page to open `key` - the posts mini panel's press, written right before it
 * navigates to `/chat`.
 */
export function requestConversationOpening(key: string, storage: CarriedStorage): void {
  writeCarried(storage, { kind: 'open', key });
}

/** Names the open conversation key, or '' when none is open. Registered by the singleton module. */
let selectionProvider: () => string = () => '';

/** Registers what "the open conversation" means (the salon first, else the contact). */
export function setSelectionProvider(provider: () => string): void {
  selectionProvider = provider;
}

/**
 * Writes the open conversation where the next load picks it up, as a `restore`. Never throws: a
 * missing storage only costs the selection, and says so.
 */
export function rememberSelectionForReload(log: (message: string) => void): void {
  try {
    const key = selectionProvider();
    if (!key) return;
    writeCarried(sessionStorage, { kind: 'restore', key });
    log(`[TAB] Open conversation ${key.slice(0, 8)}... kept across the reload.`);
  } catch (e) {
    log(`[TAB] Could not keep the open conversation across the reload: ${String(e)}`);
  }
}

/**
 * Drops the carried conversation, if any: the reader selected `selected` themselves, and their
 * choice is the newer one. Called by every selection; the landing that applies the carried value
 * has already consumed it, so it never drops its own. Never throws.
 */
export function dropCarriedConversation(
  selected: string,
  from: SelectionCause,
  storage: CarriedStorage | null = typeof sessionStorage === 'undefined' ? null : sessionStorage
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(PENDING_CONTACT_KEY);
    if (raw === null) return;
    storage.removeItem(PENDING_CONTACT_KEY);
    const carried = parseCarriedConversation(raw);
    if (!carried) return;
    console.log(
      `[SELECT] carried ${carried.kind} of ${carried.key.slice(0, 8)}... dropped - ` +
        `${selected.slice(0, 8)}... selected first (from=${from})`
    );
  } catch (e) {
    console.warn(`[SELECT] the carried conversation could not be dropped: ${String(e)}`);
  }
}
