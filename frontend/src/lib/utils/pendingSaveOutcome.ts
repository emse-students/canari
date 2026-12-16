/**
 * Telling the member what became of a save the restart hid.
 *
 * Android can end Canari while its save picker is open (a one-time microphone or camera grant is
 * revoked about a minute after it was given, and the process dies with it). The native save keeps a
 * private pending copy and finishes the copy when the recreated activity receives the picker's
 * result, or removes what it cannot finish; either way the page that asked is gone, so the outcome
 * is recorded natively (`take_save_outcome`) and told here, once: at startup and whenever the
 * activity says it recorded one (`canari-save-outcome`). Before this, a killed save left an empty
 * file and no word (Mi 9T, 2026-12-16).
 */

import { showToast } from '$lib/stores/toast.svelte';
import { m } from '$lib/paraglide/messages';
import { isAndroidTauriRuntime } from './appVersion';

/** The event the activity dispatches on the page once it has recorded an outcome. */
const SAVE_OUTCOME_EVENT = 'canari-save-outcome';

/**
 * Reads the recorded outcome (taken once, so two readers never tell it twice) and says it.
 * Nothing is said when nothing is recorded. A failed read is logged, never turned into a message.
 */
export async function announcePendingSaveOutcome(): Promise<void> {
  console.debug('[download] checking for a save the restart hid');
  let outcome: { status: string; name?: string };
  try {
    const { takeSaveOutcome } = await import('$lib/reels/gallery');
    outcome = await takeSaveOutcome();
  } catch (err) {
    console.error('[download] the outcome of a hidden save could not be read', err);
    return;
  }
  switch (outcome.status) {
    case 'none':
      return;
    case 'saved':
      console.info('[download] a save finished after the app restarted');
      showToast(
        outcome.name
          ? m.common_download_saved_after_restart({ name: outcome.name })
          : m.common_download_saved(),
        'info'
      );
      return;
    case 'overwrite_lost':
      console.error('[download] a save failed halfway into a document that held content');
      showToast(m.common_download_overwrite_lost(), 'error');
      return;
    case 'failed':
    case 'abandoned':
      console.warn(`[download] a save did not complete: ${outcome.status}`);
      showToast(m.common_download_interrupted(), 'error');
      return;
    default:
      console.error(`[download] a hidden save came to an unknown status: ${outcome.status}`);
  }
}

/**
 * Android only: listens for the activity's word FIRST, then reads what was recorded before the page
 * existed (an event fired before the listener would be lost; a read that finds nothing is free).
 * Returns the disposer.
 */
export function watchPendingSaveOutcome(): () => void {
  if (!isAndroidTauriRuntime()) return () => {};
  const onEvent = () => {
    void announcePendingSaveOutcome();
  };
  window.addEventListener(SAVE_OUTCOME_EVENT, onEvent);
  void announcePendingSaveOutcome();
  return () => window.removeEventListener(SAVE_OUTCOME_EVENT, onEvent);
}
