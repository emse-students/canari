import type { ConversationOutcome, ConversationRefusal } from './groupCreation';
import {
  PENDING_CONTACT_KEY,
  PENDING_DIRECT_PEER_KEY,
  notifyOpeningAskChanged,
  readCarriedConversation,
  type CarriedConversationKind,
} from './selectionAcrossReload';
import type { SelectionCause } from './selectionCause';

/**
 * WHAT ANOTHER PAGE ASKS THE CHAT PAGE TO OPEN, NAMED BY ITS KIND.
 *
 * Two pages hand the chat page something to open across a navigation: the posts mini panel and the
 * multi-tab reload name a CONVERSATION (its map key, the MLS group id - `PENDING_CONTACT_KEY`, of
 * kind `open` or `restore`, `selectionAcrossReload.ts`), and a profile's "Message" button names a
 * PERSON. Both used to go through the one key, so the profile's USER id was selected as if it were a
 * map key: no conversation is ever keyed by a user id
 * ([chat](../../../../../docs/wiki/frontend/modules/chat.md#one-key-per-conversation---the-a-dm-has-two-keys-premise-audited-and-refuted-2026-10-04)),
 * the selection watchdog dropped it in the same frame (`[SELECT] ... is not in the conversation map`)
 * and "Message" opened nothing - whether a DM with that person existed or not.
 *
 * A person is therefore its own key, and it is answered by `startNewConversation`, the one path that
 * finds the DM with a peer (local map, then the server's groups) and creates it when there is none.
 *
 * NO CLOCK. The page used to apply the pending selection 600 ms after login, a guess at how long the
 * restore takes; a slower restore found an empty map and the selection was dropped.
 *
 * A CONVERSATION LANDS AS SOON AS ITS ROW EXISTS, like a notification landing. It used to wait for
 * `conversationSourcesSettled`, which is the END of the full history replay - 17 s to 112 s on a
 * leading web tab (1.8.3, 2026-11-28) - although the restore seeds every row before that replay
 * starts. A reader who picked another conversation in the meantime had it replaced. Now:
 * - its row exists: it lands (a `restore` only while nothing is selected - `selectedKey`);
 * - its row is missing and the map is not settled: nothing is consumed, the page re-runs on the map;
 * - its row is missing and the map is settled: this device does not hold it, said and dropped.
 * A PERSON (`direct`) still waits for the settled map: finding the DM with a peer needs every row.
 *
 * EITHER WAITS ONLY UNTIL THE READER PICKS: a selection or a published landing of their own drops
 * both asks (`selectionAcrossReload.dropCarriedConversation`), so neither lands over a newer pick.
 */

/** The person ask's key - declared beside the carried conversation, which a pick drops with it. */
export { PENDING_DIRECT_PEER_KEY };

/** What the chat page was asked to open. */
export type PendingChatOpening =
  | { kind: 'conversation'; carried: CarriedConversationKind; key: string }
  | { kind: 'direct'; owner: string; peerUserId: string };

/** The storage the opening travels through - `sessionStorage` in the app, a fake in the tests. */
export type OpeningStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Asks the chat page to open the direct conversation with `peerUserId`, existing or new, on behalf
 * of `owner` (the signed-in account). Written by a page that is about to navigate to `/chat`.
 */
export function requestDirectConversationWith(
  owner: string,
  peerUserId: string,
  storage: OpeningStorage
): void {
  storage.setItem(PENDING_DIRECT_PEER_KEY, JSON.stringify({ owner, peer: peerUserId }));
  notifyOpeningAskChanged();
}

/** The stored person ask, or null when it is absent or not the shape this module writes. */
function parseDirectAsk(raw: string | null): { owner: string; peer: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { owner?: unknown; peer?: unknown };
    if (typeof v.owner === 'string' && v.owner && typeof v.peer === 'string' && v.peer) {
      return { owner: v.owner, peer: v.peer };
    }
  } catch {
    // Falls through to the warning below: an unreadable ask is said, never guessed at.
  }
  console.warn('[OPEN] a pending DM ask is not readable - dropped');
  return null;
}

/**
 * Reads, WITHOUT consuming, what the chat page was asked to open. A person wins over a
 * conversation: the person was asked by the reader's own tap on a profile, which is necessarily the
 * later of the two. A value no parser can read, or left by another page load, is removed at once
 * (and said): it can never become this load's to apply.
 */
export function peekPendingChatOpening(storage: OpeningStorage): PendingChatOpening | null {
  const rawDirect = storage.getItem(PENDING_DIRECT_PEER_KEY);
  const direct = rawDirect === null ? null : parseDirectAsk(rawDirect);
  if (rawDirect !== null && !direct) storage.removeItem(PENDING_DIRECT_PEER_KEY);
  const carried = readCarriedConversation(storage);
  if (direct) return { kind: 'direct', owner: direct.owner, peerUserId: direct.peer };
  if (carried) return { kind: 'conversation', carried: carried.kind, key: carried.key };
  return null;
}

/** Removes both asks: the opening {@link peekPendingChatOpening} returned is acted on now. */
function consumePendingChatOpening(storage: OpeningStorage, opening: PendingChatOpening): void {
  const besideDirect = opening.kind === 'direct' && storage.getItem(PENDING_CONTACT_KEY) !== null;
  storage.removeItem(PENDING_DIRECT_PEER_KEY);
  storage.removeItem(PENDING_CONTACT_KEY);
  if (besideDirect) {
    console.warn(
      '[OPEN] a conversation ask was pending beside a DM ask - the DM ask wins, the conversation is not opened'
    );
  }
}

/** What {@link landPendingChatOpening} needs from the chat page. */
export interface PendingChatOpeningDeps {
  storage: OpeningStorage;
  /** The signed-in account: a DM ask made by any other is dropped. */
  userId: string;
  /** True once every pass that can add a conversation has run: the map is authoritative. */
  sourcesSettled: () => boolean;
  /** Whether the map holds this key. */
  hasConversation: (key: string) => boolean;
  /** The selected conversation's key, null when none: a `restore` lands only on none. */
  selectedKey: () => string | null;
  /** Selects AND opens the conversation (its history is asked, as for a tap). */
  selectConversation: (key: string, from: SelectionCause) => void;
  /** Finds or creates the DM with a peer, and selects it (`useConversations.startNewConversation`). */
  startDirectConversation: (peerUserId: string) => Promise<ConversationOutcome>;
  /** Tells the reader why the DM could not be opened (`conversationRefusalMessage`, a toast). */
  onRefused: (reason: ConversationRefusal) => void;
  log: (message: string) => void;
}

/**
 * Opens what another page asked for: a conversation once its row exists, a person once the map is
 * authoritative (see the module comment).
 *
 * Until then it does nothing and CONSUMES nothing, so the caller re-runs it when the map changes.
 * It never rejects: a failure after the ask is consumed is logged, and a DM path that THREW reaches
 * the reader as `creation-failed`, like one that refused.
 *
 * @returns what was opened or dropped, `null` when nothing was pending or it must wait.
 */
export async function landPendingChatOpening(
  deps: PendingChatOpeningDeps
): Promise<PendingChatOpening | null> {
  let opening: PendingChatOpening | null;
  try {
    opening = peekPendingChatOpening(deps.storage);
    if (!opening) return null;
    const ready =
      opening.kind === 'conversation'
        ? deps.hasConversation(opening.key) || deps.sourcesSettled()
        : deps.sourcesSettled();
    if (!ready) return null;
    consumePendingChatOpening(deps.storage, opening);
  } catch (e) {
    // The storage itself refused (a disabled or blocked sessionStorage): nothing can be read, so
    // nothing is known to have been asked - said, never left as an unhandled rejection.
    console.warn(`[OPEN] the pending opening could not be read: ${String(e)}`);
    return null;
  }
  if (opening.kind === 'conversation') {
    if (!deps.hasConversation(opening.key)) {
      // Said rather than selected: the watchdog would drop the key in the same frame anyway.
      console.warn(
        `[OPEN] asked to open ${opening.key.slice(0, 8)}... (${opening.carried}) which this device does not hold - nothing opens`
      );
      return opening;
    }
    if (opening.carried === 'restore' && deps.selectedKey() !== null) {
      // Something this load selected without going through a selection (a selection would have
      // dropped the carried value) - a landing preview: it is newer than the view being restored.
      deps.log(
        `[OPEN] ${opening.key.slice(0, 8)}..., open before the reload, is not restored - another conversation is already open`
      );
      return opening;
    }
    deps.log(
      `[OPEN] opening ${opening.key.slice(0, 8)}... (${opening.carried === 'restore' ? 'open before the reload' : 'asked'})`
    );
    deps.selectConversation(
      opening.key,
      opening.carried === 'restore' ? 'reload-restore' : 'pending-open'
    );
    return opening;
  }
  if (opening.owner !== deps.userId) {
    console.warn(
      `[OPEN] a DM ask made by another account (${opening.owner.slice(0, 8)}...) was pending in this tab - dropped`
    );
    return opening;
  }
  deps.log(`[OPEN] opening the DM with the asked person ${opening.peerUserId.slice(0, 8)}...`);
  let outcome: ConversationOutcome;
  try {
    outcome = await deps.startDirectConversation(opening.peerUserId);
  } catch (e) {
    // The ask was consumed before the await, so a throw would lose the press with nothing on screen.
    console.warn(
      `[OPEN] DM with ${opening.peerUserId.slice(0, 8)}... threw instead of answering: ${String(e)}`
    );
    outcome = { ok: false, reason: 'creation-failed' };
  }
  if (outcome.ok) {
    // The DM path selects through its turn (`selectionTurn.ts`): a gesture the reader made while it
    // ran keeps the screen, and the DM is then created without being opened - said as such.
    deps.log(
      outcome.key === null
        ? `[OPEN] DM with ${opening.peerUserId.slice(0, 8)}...: nothing to open (own account)`
        : deps.selectedKey() === outcome.key
          ? `[OPEN] DM with ${opening.peerUserId.slice(0, 8)}... opened as ${outcome.key.slice(0, 8)}...`
          : `[OPEN] DM with ${opening.peerUserId.slice(0, 8)}... ready as ${outcome.key.slice(0, 8)}... - created, not selected: another conversation was picked meanwhile`
    );
  } else {
    console.warn(
      `[OPEN] DM with ${opening.peerUserId.slice(0, 8)}... could not be opened: ${outcome.reason}`
    );
    deps.onRefused(outcome.reason);
  }
  return opening;
}
