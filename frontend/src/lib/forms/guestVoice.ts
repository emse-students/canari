import { getContext, setContext } from 'svelte';
import { Log } from '$lib/utils/Log';

/**
 * THE VOICE A STRANGER IS SPOKEN TO IN (owner, 2026-12-18): the app says "tu", but the public form
 * an outside guest fills says "vous". The fill components (`FormQuestion`, the grid, the payer
 * e-mail prompt...) are shared with the member page, so the guest page opts them in through this
 * context and each picks its `form_guest_*` sentence; the member page never sets it and keeps "tu".
 * `frenchVoice.test.ts` exempts the `form_guest_*` family from the tu rule.
 */
export const GUEST_VOICE = Symbol('guest-voice');

/** Called once by the guest page's script: every component below it speaks "vous". */
export function provideGuestVoice(): void {
  Log.d('GuestVoice', 'guest voice provided: the shared fill components say vous');
  setContext(GUEST_VOICE, true);
}

/** True under a guest page. Safe outside component init (an async handler): then false. */
export function inGuestVoice(): boolean {
  try {
    return getContext<boolean | undefined>(GUEST_VOICE) === true;
  } catch {
    // No component is initialising: not a guest render. Logged, it is a call from the wrong place.
    Log.d('GuestVoice', 'inGuestVoice read outside component init: member voice');
    return false;
  }
}
