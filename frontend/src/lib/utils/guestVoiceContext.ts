import { getContext, setContext } from 'svelte';
import { Log } from '$lib/utils/Log';

/**
 * The neutral half of the guest voice (owner, 2026-12-18): a Svelte context any component, `ui/`
 * included, may read without depending on `forms/`. `forms/guestVoice.ts` is what SETS it, from the
 * public guest pages; the member pages never do and keep "tu".
 */
export const GUEST_VOICE = Symbol('guest-voice');

/** Marks every component below the caller as speaking to a stranger ("vous"). Init-time only. */
export function setGuestVoice(): void {
  Log.d('GuestVoice', 'guest voice set: the components below say vous');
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
