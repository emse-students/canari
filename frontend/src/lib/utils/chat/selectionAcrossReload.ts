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
 * A PICK OF THE READER'S OWN ENDS EITHER KIND, AND THE DM ASK BESIDE THEM: every selection
 * (`useConversations.beginSelection`) and every published landing (`notifNav.navigate` - a
 * notification click, a deep link, a share, a salon tapped before it can open) calls
 * {@link dropCarriedConversation}. A landing is a pick that has not selected yet: left alive, the
 * carried value landed first and the selection ended the landing.
 *
 * ONE LOAD, NEVER LATER. A value names the load that may apply it (`load`, the page's
 * `TAB_ID`): an `open` the load that wrote it (the mini panel navigates without reloading), a
 * `restore` the load that follows the reload - left unclaimed by its writer and claimed by the next
 * page at boot ({@link claimCarriedConversationForThisLoad}). A value of any other load is stale -
 * a restore never applied because the reload landed on a page with no chat, an ask the reload cut -
 * and is dropped, said, rather than applied minutes later.
 */
import { TAB_ID } from '../tabIdentity';
import type { SelectionCause } from './selectionCause';

/** The sessionStorage key: `{ kind, key, load }` as JSON. */
export const PENDING_CONTACT_KEY = 'canari_pending_contact';

/**
 * The sessionStorage key a profile's "Message" button writes: `{ owner, peer }` as JSON - read and
 * written by `pendingChatOpening.ts`. Declared here because a pick of the reader's own ends it too
 * ({@link dropCarriedConversation}).
 *
 * THE OWNER IS PART OF THE ASK. sessionStorage outlives a sign-out in the same tab, so a person
 * picked by account A and still pending when B signs in would otherwise start a DM between B and A's
 * pick. No sign-out hook clears tab storage, so the opening names who asked and is dropped, with a
 * warning, for anybody else.
 */
export const PENDING_DIRECT_PEER_KEY = 'canari_pending_direct_peer';

/** Which writer carried the conversation - see the module comment. */
export type CarriedConversationKind = 'open' | 'restore';

/** A conversation carried to the chat page. */
export interface CarriedConversation {
  kind: CarriedConversationKind;
  /** The conversation's MAP key. */
  key: string;
  /** The page load that may apply it (its `TAB_ID`); null for a restore not yet claimed. */
  load: string | null;
}

/** The storage the value travels through - `sessionStorage` in the app, a fake in the tests. */
export type CarriedStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * THE ASK IS A SIGNAL, NOT ONLY A VALUE IN STORAGE. A page already mounted when an ask is written
 * (the press on a mini panel row of the chat page itself) never saw storage change: its landing
 * effect re-ran only on the conversation map, so the ask waited for the next remount - a tab switch
 * minutes later - and opened a conversation the reader had left (owner log 1.9.2, 2026-12-09:
 * `[SELECT] ... from=pending-open` after tab switches). Every write and every drop of an ask calls
 * the listeners, so the mounted page consumes a new ask at once and sees a superseded one go.
 */
const askListeners = new Set<() => void>();

/** Registers a listener run whenever an ask is written or dropped; returns its unsubscribe. */
export function onOpeningAskChanged(listener: () => void): () => void {
  askListeners.add(listener);
  return () => askListeners.delete(listener);
}

/** Tells the listeners an ask was written or dropped. One failing listener never blocks the rest. */
export function notifyOpeningAskChanged(): void {
  for (const listener of askListeners) {
    try {
      listener();
    } catch (e) {
      console.warn(`[OPEN] an ask listener failed: ${String(e)}`);
    }
  }
}

/** Writes a carried conversation. */
function writeCarried(storage: CarriedStorage, value: CarriedConversation): void {
  storage.setItem(PENDING_CONTACT_KEY, JSON.stringify(value));
}

/**
 * Parses the stored value, or null when absent. A value this build did not write (a bare key from
 * 1.8.3, written just before a reload into a newer build) is said and dropped, never guessed at:
 * its kind is unknown, and guessing `open` is the defect this module removes. Said at LOG level:
 * the one reload from 1.8.3 into this build is expected to meet it.
 */
export function parseCarriedConversation(raw: string | null): CarriedConversation | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { kind?: unknown; key?: unknown; load?: unknown };
    if (
      (v.kind === 'open' || v.kind === 'restore') &&
      typeof v.key === 'string' &&
      v.key &&
      (v.load === null || typeof v.load === 'string')
    ) {
      return { kind: v.kind, key: v.key, load: v.load };
    }
  } catch {
    // Falls through to the line below.
  }
  console.log('[OPEN] a carried conversation is not in the shape this build writes - dropped');
  return null;
}

/**
 * Reads the carried conversation THIS load may apply. A value of another load is removed and
 * said: {@link claimCarriedConversationForThisLoad} gives the one value a load inherits its id at
 * boot, so anything else here is stale - except an unclaimed restore, which this page wrote for the
 * next one.
 */
export function readCarriedConversation(storage: CarriedStorage): CarriedConversation | null {
  const raw = storage.getItem(PENDING_CONTACT_KEY);
  if (raw === null) return null;
  const carried = parseCarriedConversation(raw);
  if (carried && carried.load === TAB_ID) return carried;
  // Unclaimed: the restore THIS page just wrote for the load its reload starts (a demotion's reload
  // can wait for a drain). The next load's boot claims it; nothing here may read or remove it.
  if (carried && carried.load === null) return null;
  storage.removeItem(PENDING_CONTACT_KEY);
  if (carried) {
    console.log(
      `[OPEN] carried ${carried.kind} of ${carried.key.slice(0, 8)}... belongs to another page load - dropped`
    );
  }
  return null;
}

/**
 * Run ONCE PER LOAD, at boot (`globalChatSingleton`): the restore the previous page wrote just
 * before reloading becomes this load's; any other value left over is a previous load's, never
 * applied there, and is dropped now rather than later.
 */
export function claimCarriedConversationForThisLoad(
  storage: CarriedStorage | null = typeof sessionStorage === 'undefined' ? null : sessionStorage
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(PENDING_CONTACT_KEY);
    if (raw === null) return;
    const carried = parseCarriedConversation(raw);
    if (carried && carried.kind === 'restore' && carried.load === null) {
      writeCarried(storage, { ...carried, load: TAB_ID });
      return;
    }
    storage.removeItem(PENDING_CONTACT_KEY);
    if (carried) {
      console.log(
        `[OPEN] carried ${carried.kind} of ${carried.key.slice(0, 8)}... left by an earlier page load - dropped`
      );
    }
  } catch (e) {
    console.warn(`[OPEN] the carried conversation could not be claimed: ${String(e)}`);
  }
}

/**
 * Asks the chat page to open `key` - the posts mini panel's press, written right before it
 * navigates to `/chat`, in this load.
 */
export function requestConversationOpening(key: string, storage: CarriedStorage): void {
  writeCarried(storage, { kind: 'open', key, load: TAB_ID });
  notifyOpeningAskChanged();
}

/** Names the open conversation key, or '' when none is open. Registered by the singleton module. */
let selectionProvider: () => string = () => '';

/** Registers the function that names the open conversation (the conversation store's). */
export function setSelectionProvider(provider: () => string): void {
  selectionProvider = provider;
}

/**
 * Writes the open conversation where the next load picks it up, as an unclaimed `restore`.
 *
 * WITH NOTHING OPEN, what this load still carries is handed on, not lost: a restore claimed but not
 * yet landed (a promotion during the login reloads before the rows are seeded), or a mini panel
 * press not yet applied, becomes the next load's restore - it is still the view the reader asked
 * for, and a restore yields to any selection. A value of another load, or unclaimed already, is
 * left to the next boot's claim, which drops what is stale. Never throws: a missing storage only
 * costs the selection, and says so.
 */
export function rememberSelectionForReload(
  log: (message: string) => void,
  storage: CarriedStorage = sessionStorage
): void {
  try {
    const key = selectionProvider();
    if (!key) {
      const carried = parseCarriedConversation(storage.getItem(PENDING_CONTACT_KEY));
      if (carried && carried.load === TAB_ID) {
        writeCarried(storage, { kind: 'restore', key: carried.key, load: null });
        log(
          `[TAB] Carried ${carried.kind} of ${carried.key.slice(0, 8)}..., not yet open, kept across the reload.`
        );
      }
      return;
    }
    writeCarried(storage, { kind: 'restore', key, load: null });
    log(`[TAB] Open conversation ${key.slice(0, 8)}... kept across the reload.`);
  } catch (e) {
    log(`[TAB] Could not keep the open conversation across the reload: ${String(e)}`);
  }
}

/** The pick of the reader's own that supersedes what was carried. */
export interface SupersedingPick {
  /** What was picked, for the log: a key's prefix, or what a creation will make. */
  label: string;
  from: SelectionCause;
  /** A gesture (`readerGesture.ts`), or a `landing` published that has yet to select. */
  how: 'picked' | 'landing';
}

/**
 * Drops the carried conversation and the DM ask, if any: the reader picked `pick` themselves, and
 * their choice is the newer one. Called by every gesture of the reader (`readerGesture.ts`) and
 * every published landing - never by a selection that only completes something. Never throws.
 */
export function dropCarriedConversation(
  pick: SupersedingPick,
  storage: CarriedStorage | null = typeof sessionStorage === 'undefined' ? null : sessionStorage
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(PENDING_CONTACT_KEY);
    const rawDirect = storage.getItem(PENDING_DIRECT_PEER_KEY);
    if (raw === null && rawDirect === null) return;
    storage.removeItem(PENDING_CONTACT_KEY);
    storage.removeItem(PENDING_DIRECT_PEER_KEY);
    const dropped: string[] = [];
    const carried = parseCarriedConversation(raw);
    if (carried) dropped.push(`carried ${carried.kind} of ${carried.key.slice(0, 8)}...`);
    if (rawDirect !== null) dropped.push('DM ask');
    notifyOpeningAskChanged();
    if (dropped.length === 0) return;
    console.log(
      `[SELECT] ${dropped.join(' and ')} dropped - ${pick.label} ${pick.how === 'picked' ? 'picked' : 'landing published'} first (from=${pick.from})`
    );
  } catch (e) {
    console.warn(`[SELECT] the carried conversation could not be dropped: ${String(e)}`);
  }
}
