/**
 * THE ONE REFUSAL of a file, a voice note or a share offered before the session is up: only text is
 * held (`heldSends.ts`), so anything else is said to the member and logged, never dropped in silence.
 */
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/stores/toast.svelte';

/**
 * Says that `what` was refused: a console line, the caller's `log` and a toast.
 *
 * @param what What was offered, for the log - never its content or its name.
 * @param log The caller's session log.
 */
export function refuseLockedAttachment(what: string, log: (line: string) => void): void {
  console.warn(`[SEND] ${what} refused before the session is up`);
  log(`[SEND] ${what} refused before the session is up`);
  showToast(m.chat_attach_available_soon(), 'error');
}
