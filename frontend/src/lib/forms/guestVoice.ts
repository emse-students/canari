import { Log } from '$lib/utils/Log';
import { setGuestVoice } from '$lib/utils/guestVoiceContext';

export { GUEST_VOICE, inGuestVoice } from '$lib/utils/guestVoiceContext';

/**
 * THE VOICE A STRANGER IS SPOKEN TO IN (owner, 2026-12-18): the app says "tu", but the public form
 * an outside guest fills says "vous". The fill components (`FormQuestion`, the grid, the payer
 * e-mail prompt...) are shared with the member page, so each guest page calls this once and each
 * shared component picks its `form_guest_*` sentence through `inGuestVoice()`; the member page never
 * calls it and keeps "tu". The context itself lives in `utils/guestVoiceContext.ts` so `ui/` can read
 * it. `frenchVoice.test.ts` exempts the `form_guest_*` family from the tu rule.
 */
export function provideGuestVoice(): void {
  Log.d('GuestVoice', 'a guest page provides the guest voice');
  setGuestVoice();
}
