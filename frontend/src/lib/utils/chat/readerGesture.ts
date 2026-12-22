/**
 * ONE FUNCTION FOR A GESTURE OF THE READER, CALLED AT THE PRESS.
 *
 * A tap on a conversation, a press that starts a creation (a DM, a group, "Mes notes", a community, a
 * salon), a press in the posts mini panel, a salon row pressed: each is the reader's newest choice,
 * and everything older that could still select on its own must give way to it, now:
 * - the conversation carried to the chat page and the DM asked from a profile
 *   (`selectionAcrossReload.dropCarriedConversation`);
 * - a flow started by an earlier gesture, which selects only through its turn (`selectionTurn.ts`);
 * - a landing published by an earlier gesture that has not reached its row yet (`notifNav`), when
 *   the gesture opens something other than its target. A tap on a conversation leaves that to the
 *   selection, which compares the target by key (`useConversations.endLandingUnlessTarget`).
 *
 * A published landing is a gesture too; `notifNav.navigate` does the first two itself (it cannot
 * import this module: this module imports it).
 */
import { notifNav } from '$lib/stores/notifNav.svelte';
import { dropCarriedConversation } from './selectionAcrossReload';
import type { SelectionCause } from './selectionCause';
import { advanceSelectionTurn, captureSelectionTurn, type SelectionTurn } from './selectionTurn';

/** What the reader pressed, for the log: a key's prefix, or what a creation will make. */
export interface ReaderGesture {
  label: string;
  from: SelectionCause;
  /** Also release an older pending landing (every gesture but a tap on a conversation). */
  releaseLanding?: boolean;
}

/**
 * Notes the reader's gesture and returns the turn of the flow it starts: the flow selects through it,
 * and only a NEWER gesture can make it give up.
 */
export function noteReaderGesture(gesture: ReaderGesture): SelectionTurn {
  advanceSelectionTurn('gesture');
  dropCarriedConversation({ label: gesture.label, from: gesture.from, how: 'picked' });
  if (gesture.releaseLanding && notifNav.pending !== null) {
    console.log(
      `[SELECT] landing for ${notifNav.pending.slice(0, 8)}... released - ${gesture.label} pressed since (from=${gesture.from})`
    );
    notifNav.clear();
  }
  return captureSelectionTurn();
}
