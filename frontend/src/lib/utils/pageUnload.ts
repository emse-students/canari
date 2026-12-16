/**
 * WHETHER THIS DOCUMENT IS LEAVING - a fact the page is told, never one a failed request infers.
 *
 * A reload or a navigation away cancels the document's own requests in flight. Firefox does it as
 * soon as the navigation starts and rejects each `fetch` with the contract's transport shape
 * (`TypeError: NetworkError when attempting to fetch resource.`) - the very shape of a server that
 * does not answer. Read as one, a tab's OWN reload was reported as `[CONNECTIVITY] server
 * unreachable`, and every request it cut became a W or an E line of its own (`[DISPLAYNAME]`,
 * `[followState]`, `[FORMS]`, `[POSTS]`: owner web log `1.8.3`, 2026-11-28 21:03:12, 70 ms after
 * "Leader promoted - reloading"). The server had answered everything around them.
 *
 * The browser says when the document MAY be leaving: `beforeunload`, which fires before the
 * navigation cancels anything. It is not a departure (reviews of #4223): a handler may cancel it
 * (`unsavedChanges.ts` through SvelteKit's `nav.cancel`, the map and space editors' prompts), a
 * `mailto:` or `tel:` link fires it without leaving, and a navigation may be abandoned (the stop
 * button, a `204`, a download). Nor is anything the event carries a proof either way: a prompt the
 * member answers "Leave" still leaves with `defaultPrevented` set, and an engine with no sticky user
 * activation skips the prompt and leaves anyway; an answer to a request started after the event
 * proves nothing either, because the old document keeps running - and booting - until the new one
 * commits. So the model is three states, each moved by an event only:
 * - `beforeunload`: MAYBE LEAVING - a request the engine cuts is held, not reported;
 * - `pagehide` without `persisted`, from MAYBE LEAVING only: LEFT - the held requests stay held:
 *   settling them would run every caller's error branch in a dying document, which is the very noise
 *   this removes. A `pagehide` with no `beforeunload` before it moves nothing (one debug line);
 * - a pointer or a key, the page becoming visible, or ANY `pageshow`: STAYED - each held rejection
 *   settles (the caller's transport failure; `PageUnloadAbortError` from the bfcache). A `pageshow`
 *   lifts even LEFT, so no state is one nothing can leave.
 * The bound, with no clock: a navigation abandoned without a `pagehide` holds its cut requests until
 * the member next acts on the page or shows it again. A single-flight token refresh or a serialized
 * MLS step behind such a hold waits as long - accepted, and why, on the wiki page below.
 *
 * The same transitions are told to what only a LIVING document may hold ({@link onPageDeparture}):
 * the tab leader's Web Lock is released at LEFT, never at `beforeunload`; the gateway socket says
 * `disconnect` at LEFT and is reconnected when the page STAYED after closing while it might leave.
 *
 * @see docs/wiki/frontend/offline-and-weak-network.md ("A request the page cancelled by leaving is not a transport failure")
 */

import { inPageDocument } from '$lib/utils/pageScope';
import { Log } from '$lib/utils/Log';

/** Where this document stands: not leaving, maybe leaving (`beforeunload`), or left (`pagehide`). */
let state: 'here' | 'maybe-leaving' | 'left' = 'here';

/** A held rejection, settled one way or the other when the fact is lifted. */
interface Held {
  /** The page stayed: the request really got no answer, said as the caller's own transport failure. */
  stayed: () => void;
  /** The bfcache brought the page back: the leaving cut it ({@link PageUnloadAbortError}). */
  restored: () => void;
}

/**
 * What a holder of something only a LIVING document may hold is told (see {@link onPageDeparture}),
 * each transition of the three-state model once, as it happens. Every member is optional.
 */
export interface PageDepartureListener {
  /** `beforeunload`: this document MAY be leaving - a question, never a departure. */
  maybeLeaving?: () => void;
  /** `pagehide` (not `persisted`) after `beforeunload`: this document is going, for certain. */
  left?: () => void;
  /**
   * The page STAYED: a pointer, a key, `visible` or a `pageshow` lifted MAYBE LEAVING or LEFT.
   * `fromLeft` is true when it lifted LEFT - a `pageshow` after a departure that was certain.
   */
  stayed?: (fromLeft: boolean) => void;
}

const departureListeners = new Set<PageDepartureListener>();

/**
 * Registers `listener` for the transitions this module decides, so no second model of "is this page
 * leaving" is written elsewhere: `beforeunload` alone is never a departure (a prompt, a `mailto:`, an
 * abandoned navigation) - only `maybeLeaving` is told at it, and only `left` releases anything.
 * Returns the removal.
 */
export function onPageDeparture(listener: PageDepartureListener): () => void {
  watch();
  departureListeners.add(listener);
  return () => departureListeners.delete(listener);
}

/** Tells every departure listener, each isolated: one that throws must not keep the others from hearing it. */
function tellDeparture(
  which: keyof PageDepartureListener,
  tell: (listener: PageDepartureListener) => void
): void {
  for (const listener of departureListeners) {
    try {
      tell(listener);
    } catch (e) {
      Log.w('PAGE', `a page-departure listener threw on ${which}: ${String(e)}`);
    }
  }
}

/** Rejections held while the document leaves (see {@link heldWhileLeaving}). */
const held: Held[] = [];
let watched = false;

/**
 * A request this document cancelled by LEAVING: the reload or navigation, not the network, ended it.
 *
 * Not a {@link import('$lib/utils/transportFailure').TransportFailureError}: nothing failed to
 * answer, so `isTransportFailure` is false for it and the connectivity store never reads it as the
 * server being unreachable. The raw rejection is kept in `cause` for the log - never for a decision.
 */
export class PageUnloadAbortError extends Error {
  constructor(readonly cause: unknown) {
    super(`request cancelled by this page leaving: ${String(cause)}`);
    this.name = 'PageUnloadAbortError';
  }
}

/** The page stayed: lifts the fact and settles every held rejection, `how` the proof says. */
function stayed(proof: string, how: 'stayed' | 'restored'): void {
  if (state === 'here') return;
  const wasLeft = state === 'left';
  state = 'here';
  const settle = held.splice(0);
  Log.d('PAGE', `not leaving after all (${proof}) - ${settle.length} held rejection(s) settled`);
  for (const h of settle) h[how]();
  tellDeparture('stayed', (l) => l.stayed?.(wasLeft));
}

function watch(): void {
  if (watched || !inPageDocument()) return;
  watched = true;
  window.addEventListener('beforeunload', () => {
    if (state !== 'here') return;
    state = 'maybe-leaving';
    tellDeparture('maybeLeaving', (l) => l.maybeLeaving?.());
  });
  window.addEventListener('pagehide', (ev) => {
    if (ev.persisted) return;
    // Only a departure announced by `beforeunload` is confirmed: a `pagehide` with none before it
    // moves nothing, so `left` is never reached from `here`.
    if (state === 'maybe-leaving') {
      state = 'left';
      tellDeparture('left', (l) => l.left?.());
    } else if (state === 'here')
      Log.d('PAGE', 'pagehide with no beforeunload before it - still here');
  });
  // ANY `pageshow` proves the document alive, so nothing stays `left` once one is seen.
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) stayed('shown again from the back/forward cache', 'restored');
    else stayed('shown again', 'stayed');
  });
  const acted = () => {
    if (state === 'maybe-leaving') stayed('the member acted on the page', 'stayed');
  };
  window.addEventListener('pointerdown', acted, { capture: true });
  window.addEventListener('keydown', acted, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state === 'maybe-leaving') {
      stayed('the page became visible', 'stayed');
    }
  });
}

/** Whether this document may be leaving (reload, navigation away, close) and nothing says it stayed. */
export function isPageLeaving(): boolean {
  watch();
  return state !== 'here';
}

/**
 * The rejection of a request the leaving page cancelled, HELD while the page is leaving.
 *
 * A document that is leaving has no reader for that answer: everything waiting on it is torn down
 * with it, and settling it only produces lines about a failure nobody had. So the promise stays
 * pending - for ever when the document is discarded, which is what an unload does. If the page turns
 * out to have stayed, it rejects with `asStayed(raw)` (the caller's own transport failure: the
 * request really got no answer); if the back/forward cache brings it back, with the typed
 * {@link PageUnloadAbortError}. Termination comes from those events, never from a clock.
 */
export function heldWhileLeaving(raw: unknown, asStayed: (raw: unknown) => Error): Promise<never> {
  Log.d('PAGE', `a request cut while this page is leaving is held, not reported: ${String(raw)}`);
  return new Promise<never>((_, reject) => {
    held.push({
      stayed: () => reject(asStayed(raw)),
      restored: () => reject(new PageUnloadAbortError(raw)),
    });
  });
}

/** Test seam: forget the fact and every held rejection. */
export function resetPageLeavingForTests(): void {
  state = 'here';
  held.length = 0;
}

// Watch from the first import: `beforeunload` must be heard before the first request is cut.
watch();
