import { settings } from '$lib/stores/settingsStore.svelte';
import { isAppInView } from '$lib/utils/appForeground';
import { Log } from '$lib/utils/Log';
import { scoreSound, type SoundName } from '$lib/utils/soundPalette';
import { playTone } from '$lib/utils/toneOutput';

/** The in-app sounds of the Gazouillis family that mark an event (not a message: those are the composable's). */
export type EventSoundName = Extract<
  SoundName,
  'mail' | 'comment' | 'payment' | 'confirm' | 'callEnd' | 'error' | 'delivered'
>;

/** Two of the same event inside this window are one sound: a burst never stacks the trills. */
const MIN_GAP_MS = 600;

const lastPlayedAt = new Map<EventSoundName, number>();

/**
 * Plays one event sound, in the ONE place every event sound goes through. Silent when the user turned
 * "Bruitages" off (principle 3: nothing sounds unasked) or when the app is not in view (a background
 * event is the OS notification's, never the app's); a call holding the app's sound is `toneOutput`'s
 * gate. Rate-limited per name.
 *
 * @returns whether the tone was handed to the output.
 */
export function playAppSound(name: EventSoundName): boolean {
  if (typeof window === 'undefined') return false;
  if (!settings.soundsEnabled) {
    Log.d('AUDIO', `${name} sound skipped - in-app sounds are off`);
    return false;
  }
  if (!isAppInView()) {
    Log.d('AUDIO', `${name} sound skipped - the app is not in view`);
    return false;
  }
  const now = Date.now();
  const last = lastPlayedAt.get(name);
  if (last !== undefined && now - last < MIN_GAP_MS) {
    Log.d('AUDIO', `${name} sound skipped - rate limit`);
    return false;
  }
  lastPlayedAt.set(name, now);
  Log.d('AUDIO', `playing the ${name} sound`);
  return playTone(name, (ctx, startAt) => scoreSound(name, ctx, startAt)).length > 0;
}

/**
 * Whether the user gestured a moment ago, by the platform's own signal (transient user activation:
 * a tap or a key press in the last seconds). Absent where the engine has no such signal.
 */
function userGesturedJustNow(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation;
  return activation?.isActive === true;
}

/**
 * The error sound, ONLY for a failure that answers the user's own tap: the one decision lives here
 * and `showToast` (every action's failure speaks through a toast) calls it, so no screen decides
 * alone. A background retry or a poll that fails has no gesture behind it and stays silent
 * (principle 3: a failure the user did not cause is no reason to make a noise).
 */
export function playErrorSoundForUserAction(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (!userGesturedJustNow()) {
    Log.d('AUDIO', 'error sound skipped - no user gesture behind the failure');
    return false;
  }
  return playAppSound('error');
}

/** Test hook: forgets the rate-limit memory. */
export function resetAppSoundForTest(): void {
  lastPlayedAt.clear();
}
