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
 * The browser says when the document starts leaving: `beforeunload`, which fires before the
 * navigation cancels anything. BUT A `beforeunload` IS NOT A DEPARTURE (review of #4223): a handler
 * may cancel it (`unsavedChanges.ts` through SvelteKit's `nav.cancel`, the space editor's prompt),
 * and a `mailto:` or `tel:` link fires it without the page going anywhere. So the fact is held only
 * while nothing contradicts it, and it is lifted on the first PROOF THAT THE PAGE STAYED:
 * - the event itself was prevented (`defaultPrevented`, or a `returnValue` set to prompt) - read
 *   when the fact is asked, so a handler that runs after ours still counts;
 * - a request STARTED after the event got an answer ({@link noteAnswerSince});
 * - the member acted on the page (a pointer or a key);
 * - the page became visible again;
 * - the back/forward cache restored it (`pageshow`, `persisted`).
 * The error the lift guards against is the safe one: a request cut by a real departure that is
 * then read as a transport failure is a noisy line, never a request held for ever.
 *
 * @see docs/wiki/frontend/offline-and-weak-network.md ("A request the page cancelled by leaving is not a transport failure")
 */

import { Log } from '$lib/utils/Log';

/** The `beforeunload` this document is leaving on, or `null` when it is not leaving. */
let leavingOn: BeforeUnloadEvent | null = null;
/** Counts the `beforeunload` events heard, so a request knows whether it began after the current one. */
let departures = 0;

/** A held rejection, settled one way or the other when the fact is lifted. */
interface Held {
  /** The page stayed: the request really got no answer, said as the caller's own transport failure. */
  stayed: () => void;
  /** The bfcache brought the page back: the leaving cut it ({@link PageUnloadAbortError}). */
  restored: () => void;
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

/** Whether a `beforeunload` was cancelled: prevented, or given a `returnValue` that prompts. */
function wasCancelled(ev: BeforeUnloadEvent): boolean {
  // `returnValue` is deprecated, but it is still how a legacy handler asks for the prompt.
  const asked: unknown = ev.returnValue;
  return ev.defaultPrevented || (typeof asked === 'string' ? asked !== '' : asked === false);
}

/** Lifts the fact and settles every held rejection, `how` the proof says. */
function lift(proof: string, how: 'stayed' | 'restored'): void {
  if (leavingOn === null) return;
  leavingOn = null;
  const settle = held.splice(0);
  Log.d('PAGE', `not leaving after all (${proof}) - ${settle.length} held rejection(s) settled`);
  for (const h of settle) h[how]();
}

function watch(): void {
  if (watched || typeof window === 'undefined') return;
  watched = true;
  window.addEventListener('beforeunload', (ev) => {
    departures += 1;
    leavingOn = ev;
  });
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) lift('shown again from the back/forward cache', 'restored');
  });
  const acted = () => lift('the member acted on the page', 'stayed');
  window.addEventListener('pointerdown', acted, { capture: true });
  window.addEventListener('keydown', acted, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') lift('the page became visible', 'stayed');
  });
}

/** Whether this document has started leaving (reload, navigation away, close) and nothing says it stayed. */
export function isPageLeaving(): boolean {
  watch();
  if (leavingOn !== null && wasCancelled(leavingOn)) lift('the unload was cancelled', 'stayed');
  return leavingOn !== null;
}

/** A mark to take when a request starts, for {@link noteAnswerSince}. */
export function departureMark(): number {
  return departures;
}

/**
 * A request started at `mark` got an answer. When it began AFTER the current `beforeunload`, the
 * page is still running requests to completion: proof that it stayed. One that began before proves
 * nothing - an answer can land in the window between the event and the cut.
 */
export function noteAnswerSince(mark: number): void {
  if (leavingOn !== null && mark === departures)
    lift('a request started since was answered', 'stayed');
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
  leavingOn = null;
  held.length = 0;
}

// Watch from the first import: `beforeunload` must be heard before the first request is cut.
watch();
