import { Log } from '$lib/utils/Log';
import { previousCrumb, type Crumb } from '$lib/components/navigation/breadcrumb';

/** The arrow of a page header: where it leads and what assistive technology calls it. */
export interface HeaderBack {
  href: string;
  label: string;
}

/**
 * Decides what the ONE back arrow of a page header is (owner, 2026-12-08: a single arrow at the top
 * left, no text, the title beside it, on every platform).
 *
 * The target is always an EXPLICIT parent route the page passes (`backHref`), or the previous
 * crumb of a path (`crumbs`), never `history.back()` here: the arrow stays a link, and
 * `backToOrigin.ts` turns it into a history step only when the app itself navigated to the page
 * from the parent's section. `backHref` wins over `crumbs`; a page without either has no arrow.
 *
 * @param backHref the parent route the page is a sub-page OF
 * @param backLabel the accessible name for `backHref`; falls back to `fallbackLabel`
 * @param crumbs a whole path, root first; its second-to-last crumb is the parent
 * @param labels the already-localized names (`generic` for "Retour", `named` for "Retour : <label>")
 */
export function resolveHeaderBack(
  backHref: string | undefined,
  backLabel: string | undefined,
  crumbs: readonly Crumb[] | undefined,
  labels: { generic: string; named: (label: string) => string }
): HeaderBack | undefined {
  if (backHref) {
    Log.d('pageHeader', `back arrow to ${backHref} (explicit parent)`);
    return { href: backHref, label: backLabel || labels.generic };
  }
  const parent = crumbs ? previousCrumb(crumbs) : undefined;
  if (parent) {
    Log.d('pageHeader', `back arrow to ${parent.href} (previous crumb)`);
    return { href: parent.href, label: labels.named(parent.label) };
  }
  Log.d('pageHeader', 'no back arrow: a top-level page');
  return undefined;
}
