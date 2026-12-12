import {
  CAMERA_PLACE,
  isFullScreenPlace,
  mobileNavPlaces,
  type AppPlace,
  type PlaceGates,
} from '$lib/navigation/places';
import { historyOverlayStackDepth } from '$lib/utils/historyOverlayStack';
import { isSwipeNavViewport as isSwipeViewportQuery } from './viewport';

/** Routes where horizontal tab swipe must not change the main app section. */
const SWIPE_NAV_EXCLUDED_PREFIXES = [
  '/associations',
  '/profile',
  '/forms',
  '/f',
  '/events',
  '/admin',
  '/auth',
  '/dev',
  '/account',
  '/legal',
  '/login',
] as const;

/**
 * The places a horizontal swipe walks through, in order: the CAMERA, then EXACTLY the places the
 * bottom bar draws (`mobileNavPlaces(gates)`, the one list `BottomNav` and the native iOS bar read).
 *
 * THE SWIPE WALKS THE BAR, NOT A COPY OF IT (owner, 2026-12-10, 1.10.0-alpha.2: the swipe skipped
 * the mail page relative to the bottom bar's order). It used to read the four UNGATED places, so
 * with the Mail tab open the swipe went Chats -> Dashboard while the bar showed Chats, Mail,
 * Dashboard. The gates are therefore an argument, read by the caller the way the bars read them
 * (`mailTabVisible()`), and a gate that opens or shuts re-orders the swipe with the bar.
 *
 * THE CAMERA IS THE ONLY ADDITION (C5, user 2026-09-29: the camera is a tab LEFT of the feed). It is
 * not a `mobileNav` place, which would have drawn a fifth icon in the bars and the desktop sidebar;
 * it is reached by swiping right from the feed and by nothing else, so it lives here alone.
 */
export function swipePlaces(gates: PlaceGates): readonly Pick<AppPlace, 'id' | 'href'>[] {
  return [CAMERA_PLACE, ...mobileNavPlaces(gates)];
}

/**
 * A FIXED 60px WAS A TAP'S WORTH OF DRIFT AND IT CHANGED THE PAGE (user, 2026-09-29: *"le swipe est
 * un peu trop sensible, parfois un clic un peu baveux change de page"*).
 *
 * The number was the whole rule: travel 60px horizontally, in any manner, over any duration, and
 * the tab changed. A thumb pressing a card and rolling as it lifts covers that on a phone - it is
 * 15% of a 390px screen - so the gesture fired on touches nobody meant as a gesture, and the only
 * way to stop it was to hold perfectly still.
 *
 * So the release now asks the question a pager asks: was this carried FAR, or was it THROWN?
 * A quarter of the screen commits at any speed, a flick commits at any length above the floor, and
 * a tap is neither - it drifts a little, slowly, and is refused. The floor exists because a
 * velocity alone would let a 20px twitch through on the strength of being brief.
 */
const SWIPE_MIN_TRAVEL_PX = 56;
const SWIPE_TRAVEL_FRACTION = 0.25;
const SWIPE_FLICK_PX_PER_MS = 0.5;
const HORIZONTAL_DOMINANCE_RATIO = 1.5;

/**
 * THE LOCK MUST SIT UNDER THE ENGINE'S TOUCH SLOP, OR THE ENGINE DECIDES FIRST (Mi 9T, 2026-10-21).
 *
 * Chrome dispatches no `touchmove` inside its slop (Android's 8 dp, which is 8 CSS px in a WebView),
 * and the first move it does dispatch is the one that decides who owns the touch: left unclaimed,
 * Chrome starts its own gesture and every later move arrives `cancelable=false`. At 12 px a slow
 * thumb's first move (9-11 px) was still `pending`, nothing claimed it, and `claimTouchMove` then
 * stood the swipe down - the camera swipe that "sometimes did nothing" (design-reference). At 8 the
 * first delivered move always locks a direction, so a horizontal one is claimed in time.
 */
export const GESTURE_LOCK_PX = 8;

export type SwipeNavDirection = 'prev' | 'next';

export type SwipeNavGestureState = {
  startX: number;
  startY: number;
  /** `performance.now()` at touch start - the release reads it to tell a flick from a drift. */
  startedAt: number;
  phase: 'pending' | 'vertical' | 'horizontal' | 'ignored';
  dragPx: number;
};

/**
 * True on phone / coarse-pointer layouts where swipe-between-tabs is enabled.
 *
 * Width OR pointer, and the pointer half is the point: swiping between tabs needs a finger, so a
 * touch laptop gets it at any width while a narrow mouse window does not. `viewport.ts` keeps that
 * distinct from the overlay question for exactly this reason.
 */
export function isSwipeNavViewport(): boolean {
  return isSwipeViewportQuery();
}

/**
 * Places whose DESCENDANTS are detail pages, not tabs: the place itself swipes, `/posts/<id>` does
 * not. A post is reached by going deeper (from the feed, a conversation, a notification), and the
 * section-navigation model walks tabs, never a page the reader went DOWN into. Swiping from a
 * post opened from a conversation opened the camera and, closed, the page forgot the conversation
 * (the camera's close REPLACES its own entry, so the post's origin was lost): the gesture claimed
 * a page that is not one of its places, so it no longer does.
 */
const SWIPE_NAV_DETAIL_ONLY_PREFIXES = ['/posts'] as const;

/** True when the pathname is a main mobile tab (not association edit, profile, a post page, etc.). */
export function isSwipeNavRoute(pathname: string, gates: PlaceGates): boolean {
  if (SWIPE_NAV_EXCLUDED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return false;
  }
  if (SWIPE_NAV_DETAIL_ONLY_PREFIXES.some((p) => pathname.startsWith(`${p}/`))) {
    return false;
  }
  return swipePlaces(gates).some(
    (place) => pathname === place.href || pathname.startsWith(`${place.href}/`)
  );
}

/**
 * Returns true when the touch target lies inside a horizontally scrollable region, a text input,
 * or an element (or ancestor) marked with `data-swipe-nav-ignore` - which is how a header opts
 * itself out (`Navbar.svelte`, `MobileHeader.svelte`) rather than this function naming element
 * TYPES that happen to live there.
 *
 * A PLAIN LINK OR BUTTON IS NOT EXCLUDED (2026-09-22, user: *"the swipe should occur when
 * starting something else than empty space"*). It used to be, which meant almost nothing in a
 * feed of post/form/association cards - each one an `<a>` - could start the gesture, and "empty
 * space" was the one region small enough that a reader had to hunt for it. `classifySwipeRelease`
 * already tells a stationary tap from a real horizontal drag by DISPLACEMENT (`GESTURE_LOCK_PX`,
 * the travel and flick rules, the dominance ratio), independent of what element the touch started on -
 * a tap that never moves enough never reaches `preventDefault`, so a card's own click still fires
 * exactly as before. Only regions with their OWN horizontal meaning stay excluded: a text field
 * (dragging to select text), a horizontally-scrollable strip (dragging to scroll it), and anything
 * carrying its own competing gesture (`data-swipe-reply` message bubbles, and anything marked
 * `data-owns-horizontal-swipe`: mail rows, video scrubbers, drag handles).
 */
export function shouldIgnoreSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  let node: Element | null = target;
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      if (node.dataset.swipeNavIgnore !== undefined) return true;
      // A region with a horizontal stroke of its own (a row swipe, a scrubber, a drag handle): the
      // gesture is decided HERE, at its start, from the target - never by a race of thresholds.
      if (node.dataset.ownsHorizontalSwipe !== undefined) return true;
      if (node.dataset.swipeReply !== undefined) return true;
      const tag = node.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable) {
        return true;
      }
      const { overflowX } = getComputedStyle(node);
      if (
        (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') &&
        node.scrollWidth > node.clientWidth + 2
      ) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

export function resolveSwipeNavIndex(pathname: string, gates: PlaceGates): number {
  return swipePlaces(gates).findIndex(
    (p) => pathname === p.href || pathname.startsWith(`${p.href}/`)
  );
}

export function swipeNavTargetHref(
  pathname: string,
  direction: SwipeNavDirection,
  gates: PlaceGates
): string | null {
  const places = swipePlaces(gates);
  const index = resolveSwipeNavIndex(pathname, gates);
  if (index === -1) return null;
  const nextIndex = direction === 'next' ? index + 1 : index - 1;
  if (nextIndex < 0 || nextIndex >= places.length) return null;
  return places[nextIndex].href;
}

/**
 * How far a deliberate drag must travel to commit: a quarter of the screen, never less than the
 * floor. Proportional because 60px is a third of a thumb on a phone and a rounding error on a
 * tablet, and one constant cannot mean "a deliberate stroke" on both.
 */
export function swipeCommitTravelPx(): number {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  if (width <= 0) return SWIPE_MIN_TRAVEL_PX * 1.5;
  return Math.max(SWIPE_MIN_TRAVEL_PX, width * SWIPE_TRAVEL_FRACTION);
}

export function classifySwipeRelease(
  dx: number,
  dy: number,
  phase: SwipeNavGestureState['phase'],
  elapsedMs: number
): SwipeNavDirection | null {
  if (phase !== 'horizontal') return null;

  const travel = Math.abs(dx);
  if (travel < SWIPE_MIN_TRAVEL_PX) return null;
  if (travel < Math.abs(dy) * HORIZONTAL_DOMINANCE_RATIO) return null;

  const flicked = elapsedMs > 0 && travel / elapsedMs >= SWIPE_FLICK_PX_PER_MS;
  if (!flicked && travel < swipeCommitTravelPx()) return null;

  return dx < 0 ? 'next' : 'prev';
}

export function createSwipeNavGestureState(
  clientX: number,
  clientY: number,
  startedAt: number
): SwipeNavGestureState {
  return { startX: clientX, startY: clientY, startedAt, phase: 'pending', dragPx: 0 };
}

export function updateSwipeNavGesture(
  state: SwipeNavGestureState,
  clientX: number,
  clientY: number
): SwipeNavGestureState {
  const dx = clientX - state.startX;
  const dy = clientY - state.startY;

  if (state.phase === 'pending') {
    if (Math.abs(dx) < GESTURE_LOCK_PX && Math.abs(dy) < GESTURE_LOCK_PX) {
      return { ...state, dragPx: dx };
    }
    if (Math.abs(dy) > Math.abs(dx) * 1.15) {
      return { ...state, phase: 'vertical', dragPx: 0 };
    }
    return { ...state, phase: 'horizontal', dragPx: dx };
  }

  if (state.phase === 'horizontal') {
    return { ...state, dragPx: dx };
  }

  return state;
}

/** The id svelte-dnd-action gives the clone it drags (its `DRAGGED_ELEMENT_ID`); present only while a drag is live. */
export const DND_DRAGGED_ELEMENT_ID = 'dnd-action-dragged-el';

/**
 * A SWIPE NEVER OUTLIVES A REORDER. Hearing the touch start in the capture phase (see
 * {@link bindSwipeNavTouchListeners}) means a drag of a channel row or a community-rail icon is also
 * a touch the shell tracks; once svelte-dnd-action has picked an item up, the finger belongs to the
 * reorder, so the swipe stands down ('ignored') and cannot navigate mid-drag. Before any drag starts
 * (a quick swipe over a row, a swipe over a rail icon that was not picked up) it is untouched and
 * navigates like on every other surface.
 */
export function standDownForDndDrag(state: SwipeNavGestureState): SwipeNavGestureState {
  if (typeof document === 'undefined' || document.getElementById(DND_DRAGGED_ELEMENT_ID) === null) {
    return state;
  }
  return { startX: 0, startY: 0, startedAt: 0, phase: 'ignored', dragPx: 0 };
}

export type SwipeNavContext = {
  pathname: string;
  mobileConvoOpen: boolean;
  keyboardOpen: boolean;
  /** The bar's gates (`mailTabVisible()`): the swipe walks what the bar draws. */
  gates: PlaceGates;
};

/**
 * Whether this SCREEN can ever swipe - the coarse half of the question, and the ONLY half that may
 * decide whether a touch LISTENER EXISTS.
 *
 * THE TWO HALVES ARE NOT THE SAME QUESTION, AND CONFLATING THEM COST EVERY SCROLL IN THE APP.
 * `isSwipeNavActive` below answers "may THIS gesture navigate", which depends on things that change
 * under the finger - a keyboard, an open conversation, an overlay on the history stack. That answer
 * is read inside the handlers, at gesture time, and it is right to read it late.
 *
 * But a NON-PASSIVE `touchmove` listener costs its scroller whether or not its handler ever does
 * anything: the engine cannot know the handler will return immediately, so it marks the region
 * non-fast-scrollable and hands every move to the main thread BEFORE it is allowed to scroll. The
 * root layout bound one unconditionally - on every route and every platform, `/associations` and
 * the nine other swipe-EXCLUDED prefixes included - so every scroll in the app paid for a gesture
 * most screens cannot perform. Reported from an iPhone 2026-09-20 as unpainted bands during a
 * scroll of the feed, which is what a compositor shows when rasterisation is waiting on a blocked
 * main thread.
 *
 * So arming asks only what a screen IS - its route and its viewport - and never what the moment is.
 * Both of those change through a re-render the listener set can follow; none of the others can.
 *
 * `swipeViewport` is passed in rather than read here because the caller that matters holds it as
 * reactive state (a `matchMedia` read answers once and never again, and the listener set has to
 * follow a rotation). One implementation, two callers.
 */
export function isSwipeNavArmed(
  pathname: string,
  swipeViewport: boolean,
  gates: PlaceGates
): boolean {
  return swipeViewport && isSwipeNavRoute(pathname, gates);
}

/** Whether swipe-between-tabs should be active for the current UI state. */
export function isSwipeNavActive(ctx: SwipeNavContext): boolean {
  if (!isSwipeNavArmed(ctx.pathname, isSwipeNavViewport(), ctx.gates)) return false;
  if (ctx.mobileConvoOpen || ctx.keyboardOpen) return false;
  if (historyOverlayStackDepth() > 0) return false;
  return true;
}

export function swipeDragResistancePx(
  dragPx: number,
  direction: SwipeNavDirection | null,
  canGoNext: boolean,
  canGoPrev: boolean
): number {
  const max = typeof window !== 'undefined' ? window.innerWidth * 0.42 : 160;
  let clamped = Math.max(-max, Math.min(max, dragPx));
  if (clamped < 0 && !canGoNext) clamped *= 0.28;
  if (clamped > 0 && !canGoPrev) clamped *= 0.28;
  return clamped;
}

/**
 * How far the finger had already carried the outgoing page when it let go, as a MAGNITUDE.
 *
 * The release animation hands this to CSS as `--swipe-nav-from`, and the four keyframes it feeds
 * spell their own direction (`calc(-100% + var(...))` for a page leaving left, `calc(100% -
 * var(...))` for the one arriving behind it). So the sign is the DIRECTION's to carry, not this
 * number's: passing it signed would mean every keyframe worked for one direction and silently
 * inverted for the other, which is the kind of mirror-image defect a phone shows and a test does
 * not. Clamped to a viewport so a bad `dragPx` cannot place a page beyond the screen it slides in
 * from.
 */
export function swipeNavSlideOriginPx(offsetPx: number): number {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const magnitude = Math.abs(offsetPx);
  return width > 0 ? Math.min(magnitude, width) : magnitude;
}

/**
 * Whether the bottom bar is drawn on the page a swipe lands on - the one decision that says if the
 * bar's OLD view-transition capture may stay painted. A full-screen place (the camera, whose
 * `BottomNav` is not mounted: `+layout.svelte` `showBottomNav`) has no new capture to cover the old
 * one, which would then float over the sliding pages until the transition ends. Same predicate as the
 * shell's (`isFullScreenPlace`), so the two cannot disagree.
 */
export function swipeDestinationDrawsBar(href: string): boolean {
  return !isFullScreenPlace(href);
}

export const swipeNavTransitionMs = 220;
/**
 * How far a computed `transform` moves its element sideways, as a magnitude in px.
 *
 * `getComputedStyle().transform` reports the value MID-TRANSITION - `matrix(a, b, c, d, tx, ty)` or
 * `matrix3d(...)` with `tx` at index 12 - which is what the swipe needs: the released page keeps
 * moving (`+layout.svelte`, `commitSwipeNav`), and the view transition must start from wherever it
 * has got to, or the strip jumps back to the release point. `none` is no movement.
 */
export function transformTranslateXPx(transform: string): number {
  const m = /^matrix(3d)?\(([^)]*)\)$/.exec(transform.trim());
  if (!m) return 0;
  const values = m[2].split(',').map((v) => Number.parseFloat(v));
  const tx = values[m[1] ? 12 : 4];
  return Number.isFinite(tx) ? Math.abs(tx) : 0;
}

/**
 * Wires the swipe-nav touch listeners on the shell. THE START IS HEARD IN THE CAPTURE PHASE:
 * svelte-dnd-action calls `stopPropagation()` on the `touchstart` of every draggable row it owns
 * (the channel rows of a community the viewer manages), so a bubble-phase listener on the shell
 * never saw a swipe that began on one - no gesture state, no claim, the page stood still while the
 * browser's own pan took the move (#84). Capture runs before any descendant can stop it, and the
 * start is passive so it cannot cost a scroll. The move stays non-passive so it can be claimed.
 * @returns a function that removes both listeners.
 */
export function bindSwipeNavTouchListeners(
  node: HTMLElement,
  onStart: (e: TouchEvent) => void,
  onMove: (e: TouchEvent) => void
): () => void {
  node.addEventListener('touchstart', onStart, { passive: true, capture: true });
  node.addEventListener('touchmove', onMove, { passive: false });
  return () => {
    node.removeEventListener('touchstart', onStart, { capture: true });
    node.removeEventListener('touchmove', onMove);
  };
}
