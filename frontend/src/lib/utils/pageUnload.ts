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
 * navigation cancels anything. Nothing in this app cancels an unload (no handler calls
 * `preventDefault` on it; `tabLeader.ts` already releases the leader lock on that same event, a
 * decision it could not take back either), so from that event the document is gone. A document the
 * back/forward cache restores says so with `pageshow` (`persisted`), which lifts the fact.
 *
 * @see docs/wiki/frontend/offline-and-weak-network.md ("A request the page cancelled by leaving is not a transport failure")
 */

import { Log } from '$lib/utils/Log';

let leaving = false;
/** Rejections held while the document leaves, settled if it is shown again (see {@link heldWhileLeaving}). */
const held: Array<() => void> = [];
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

function watch(): void {
  if (watched || typeof window === 'undefined') return;
  watched = true;
  window.addEventListener('beforeunload', () => {
    leaving = true;
  });
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || !leaving) return;
    leaving = false;
    const settle = held.splice(0);
    Log.d(
      'PAGE',
      `shown again from the back/forward cache - ${settle.length} held rejection(s) settled`
    );
    for (const reject of settle) reject();
  });
}

/** Whether this document has started leaving (reload, navigation away, close). */
export function isPageLeaving(): boolean {
  watch();
  return leaving;
}

/**
 * The rejection of a request the leaving page cancelled, HELD until the page is shown again.
 *
 * A document that is leaving has no reader for that answer: everything waiting on it is torn down
 * with it, and settling it only produces lines about a failure nobody had (the server was never
 * asked to answer). So the promise stays pending - for ever when the document is discarded, which
 * is what an unload does - and rejects with the typed {@link PageUnloadAbortError} only if the
 * back/forward cache brings this document back, when its readers exist again and are owed the
 * truth: their request got no answer. Termination comes from that event, never from a clock.
 */
export function heldWhileLeaving(raw: unknown): Promise<never> {
  return new Promise<never>((_, reject) => {
    held.push(() => reject(new PageUnloadAbortError(raw)));
  });
}

/** Test seam: forget the fact and every held rejection. */
export function resetPageLeavingForTests(): void {
  leaving = false;
  held.length = 0;
}

// Watch from the first import: `beforeunload` must be heard before the first request is cut.
watch();
