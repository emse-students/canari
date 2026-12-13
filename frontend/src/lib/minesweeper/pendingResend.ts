/**
 * THE APP-WIDE RESEND of the won ranked games still owed to the server (`pendingSubmits.ts`): a pass
 * when the account's session is up, one each time the browser says the link returned (`online`) and
 * one on each return to the foreground - wherever the app is, not only on the game page. Each is a
 * trigger to TRY, never proof of reachability. The player is told what came of a delivery that no
 * live game is showing.
 */
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { onAppForegroundChange } from '$lib/utils/appForeground';
import { formatDurationMs } from './api';
import { sessionAnsweredFor } from '$lib/stores/sessionAnswer.svelte';
import { flushPendingSubmits, onPendingSettled, pendingSubmits } from './pendingSubmits';

/** One pass for `userId`; never throws. */
function pass(userId: string): void {
  if (pendingSubmits(userId).length === 0) return;
  flushPendingSubmits(userId, { stillSignedIn: () => sessionAnsweredFor() === userId }).catch(
    (e: unknown) => console.error(`[minesweeper] pending resend pass failed: ${String(e)}`)
  );
}

/**
 * Starts the resend for `userId`: one pass now, one at each `online`, each reachability edge and each foreground. Returns the
 * stop, called at sign-out or an account switch.
 */
export function startMinesweeperResend(userId: string): () => void {
  const onOnline = () => pass(userId);
  window.addEventListener('online', onOnline);
  const stopReconnect = connectivity.onReconnect(() => {
    console.debug('[minesweeper] server reachable again: resend pass');
    pass(userId);
  });
  const stopForeground = onAppForegroundChange((foreground) => {
    if (foreground) pass(userId);
  });
  const stopListening = onPendingSettled((s) => {
    if (s.userId !== userId || !s.announce || s.entry !== 'submit') return;
    if (s.outcome.kind === 'accepted') {
      showToast(
        m.minesweeper_resent_ok({ time: formatDurationMs(s.outcome.result.durationMs) }),
        'info'
      );
    } else if (s.outcome.kind === 'refused') {
      showToast(m.minesweeper_resent_refused(), 'error');
    }
  });
  pass(userId);
  return () => {
    window.removeEventListener('online', onOnline);
    stopReconnect();
    stopForeground();
    stopListening();
  };
}
