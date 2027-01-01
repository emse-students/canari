import { excludeLeftEdgeOver, excludeRightEdgeOver } from '$lib/mobile/edgeGestureExclusion';
import { Log } from '$lib/utils/Log';

/**
 * THE ONE DECLARATIVE OPT-OUT OF THE EDGE-SWIPE BACK, for a surface a finger plays on (a game
 * board): `{@attach fromAction(edgeBackOff)}` on the element, for as long as it is mounted.
 *
 * WHY (user, 2026-12-15, the minesweeper: *"le swipe depuis le bord revient en arriere pendant
 * qu'on joue"*): a board is panned and tapped right up to the screen edges, and a stroke that starts
 * inside Android's back-gesture inset (about 30 CSS px) is taken by the system as Back - the page
 * sees only a `touchcancel` and the player is thrown out of the game. Two mechanisms exist in this
 * app and this action answers both:
 *
 * - THE ANDROID SYSTEM GESTURE, by `setSystemGestureExclusionRects` through the `canariGestures`
 *   bridge (`edgeGestureExclusion.ts`): both edges are excluded over the element. Android honours
 *   200 dp per edge, so a taller board keeps the middle of the left edge and the bottom of the right
 *   one (native's anchors); the rest of the edge keeps the system Back. The hardware or 3-button
 *   Back is NOT a gesture and is untouched: it still leaves the game.
 * - THE APP'S OWN `swipeBack` ACTIONS (conversation, modal, camera): the element carries
 *   `data-swipe-back-off`, which they already read, so a board inside a modal does not close it.
 *
 * iOS needs nothing: the WKWebView is built without back-forward navigation gestures
 * (`back_forward_navigation_gestures: false`), so no edge swipe is a Back there.
 */
export function edgeBackOff(node: HTMLElement) {
  Log.d('GESTURE', 'edgeBackOff: board mounted, edge back swipe off');
  node.setAttribute('data-swipe-back-off', '');
  const releaseLeft = excludeLeftEdgeOver(node);
  const releaseRight = excludeRightEdgeOver(node);
  return {
    destroy() {
      Log.d('GESTURE', 'edgeBackOff: board gone, edge back swipe restored');
      releaseLeft();
      releaseRight();
      node.removeAttribute('data-swipe-back-off');
    },
  };
}
