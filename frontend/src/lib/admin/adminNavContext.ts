import { getContext } from 'svelte';

/**
 * Context key set by the admin layout: "the path above this page is already drawn, once".
 *
 * An admin page is wrapped by the layout's breadcrumb (`adminTrail`), so a `PageHeader` drawing its
 * own back link or crumbs below it stacked a SECOND navigation bar (owner, 2026-12-08, on the person
 * page). The header reads this key and drops its own, so every admin page has exactly one.
 */
export const ADMIN_NAV_OWNED = Symbol('admin-nav-owned');

/** Whether the current component tree sits under the admin layout's own breadcrumb. */
export function adminNavOwned(): boolean {
  return getContext<boolean | undefined>(ADMIN_NAV_OWNED) === true;
}

/**
 * The back link / crumbs a header may draw: none under the admin layout, the caller's own elsewhere.
 * Pure so the decision is testable without mounting.
 */
export function headerNavVisible(owned: boolean, hasBackOrCrumbs: boolean): boolean {
  if (owned && hasBackOrCrumbs) {
    console.debug('[ADMIN] header back/crumbs dropped: the admin layout already draws the path');
  }
  return !owned && hasBackOrCrumbs;
}
