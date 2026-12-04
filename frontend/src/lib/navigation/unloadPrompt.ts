/**
 * THE ONE WAY THE APP ASKS "LEAVE THIS PAGE?" BEFORE THE DOCUMENT GOES (review of #4438).
 *
 * The browser's prompt is raised from `beforeunload`: by SvelteKit when a `beforeNavigate` cancels a
 * `leave` navigation ({@link import('./unsavedChanges').guardUnsavedChanges}), or by a listener that
 * calls `preventDefault` ({@link promptBeforeUnload}). Both go through {@link unloadPromptAllowed},
 * and `unloadPrompt.callSites.test.ts` fails on any other site, so a new editor cannot bypass it.
 *
 * WHY ONE GATE: a passing computer's sign-out sends the document to its identity providers
 * (`stores/passingLeave.ts`), and a prompt there would let "Stay" keep a page whose hop already
 * removed what it owed - the leave lost, or put back against the next person's session. While such a
 * hop is under way the session is dead and nothing unsaved can be saved any more, so no prompt is
 * raised: {@link suppressUnloadPrompts}. Only a navigation that THREW lifts it (the document never
 * left); a page shown again from the back/forward cache is reloaded by the leave itself.
 */
import { Log } from '$lib/utils/Log';

/** Why prompts are suppressed for the rest of this document, or `null` while they are allowed. */
let suppressedBecause: string | null = null;

/**
 * From now on, in this document, no unload prompt is raised; `why` is logged once. Returns the
 * undo, for a departure that did not happen (its navigation threw); it lifts only a suppression this
 * call set, never one already in place.
 */
export function suppressUnloadPrompts(why: string): () => void {
  if (suppressedBecause !== null) return () => {};
  suppressedBecause = why;
  Log.d('NAV', `unload prompts suppressed: ${why}`);
  return () => {
    if (suppressedBecause !== why) return;
    suppressedBecause = null;
    Log.d('NAV', `unload prompts allowed again: the departure did not happen (${why})`);
  };
}

/** Whether an unload prompt may be raised now; a refusal is logged with its reason. */
export function unloadPromptAllowed(): boolean {
  if (suppressedBecause === null) return true;
  Log.d('NAV', `unload prompt not raised: ${suppressedBecause}`);
  return false;
}

/**
 * Raises the browser's prompt at every `beforeunload` until the returned removal is called - unless
 * prompts are suppressed then. For a page whose pending work cannot wait on a request (closing the
 * tab, an external link); call it while the work is pending, as an `$effect` that returns the removal.
 */
export function promptBeforeUnload(): () => void {
  const ask = (e: BeforeUnloadEvent) => {
    if (!unloadPromptAllowed()) return;
    e.preventDefault();
    // The legacy half of the same request, which some engines still read.
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', ask);
  return () => window.removeEventListener('beforeunload', ask);
}

/** Test seam: prompts allowed again, as in a new document. */
export function resetUnloadPromptsForTests(): void {
  suppressedBecause = null;
}
