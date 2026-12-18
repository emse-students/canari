import { m } from '$lib/paraglide/messages';

/**
 * The accessible name of the player stage's back arrow: the app's plain "Retour". It is a function in a
 * `.ts` because the arrow itself is the app's ONE component (`layout/BackArrow.svelte`) and the
 * back-pattern guard counts a back message written in a screen file as a hand-made back.
 */
export function playBackLabel(): string {
  return m.common_back();
}
