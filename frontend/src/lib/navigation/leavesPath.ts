import { Log } from '$lib/utils/Log';

/** The part of SvelteKit's `Navigation` a leave decision reads. */
export interface LeavingNavigation {
  willUnload?: boolean;
  from: { url: { pathname: string } } | null;
  to: { url: { pathname: string } } | null;
}

/**
 * Whether a navigation LEAVES the current path for another one: not a page unload, not a navigation
 * that stays on the same path, and not an arrival (`to` null).
 *
 * `from` is NULL on the first navigation of a cold start (the boot redirect to login runs before any
 * page was entered), so it is read through one explicit branch here, never chained inline at a call
 * site: an unguarded `nav.from.url.pathname` threw on that navigation and the boot redirect swallowed
 * it (`[LAYOUT] the boot redirect to login failed`, iOS 1.12.1). A null `from` is a leave: nothing was
 * entered, so no path is being stayed on.
 */
export function leavesPath(nav: LeavingNavigation | null | undefined): boolean {
  if (!nav || nav.willUnload) return false;
  const to = nav.to ? nav.to.url.pathname : '';
  if (!to) return false;
  const from = nav.from ? nav.from.url.pathname : null;
  if (from === null)
    Log.d('NAV', `leave to ${to} with no origin (first navigation of the document)`);
  return from !== to;
}
