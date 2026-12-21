import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { eventOwners, isNeutralEvent } from '$lib/calendar/feedEvents';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * THE AGENDA'S ASSOCIATION FILTER (owner, 2026-12-18): a menu of associations with their colour,
 * each one shown or hidden, remembered per reader like the space filter.
 *
 * IT STORES WHAT IS HIDDEN, NOT WHAT IS SHOWN. A new association must appear by default, and a
 * "shown" list would have hidden it from everyone who ever touched the menu. It narrows the VIEW
 * only: the feed is already restricted to what the reader may see, and an `?association=` deep link
 * asks the server for that one association whole (the menu is not drawn meanwhile).
 */

/**
 * Whether `event` stays on the agenda under `hidden`.
 *
 * A BREAK (no course, vacation) is the sheet's own band, never an association's event, and a NEUTRAL
 * "Campus" event names no association to hide: both always stay. A co-owned event stays while ANY of
 * its owners is shown - hiding one co-organiser must not make the other's event vanish.
 */
export function eventIsShown(
  event: AssociationCalendarFeedEvent,
  hidden: ReadonlySet<string>
): boolean {
  if (hidden.size === 0) return true;
  if (event.kind === 'break' || isNeutralEvent(event)) return true;
  return eventOwners(event).some((owner) => !hidden.has(owner.associationId));
}

/** The events that stay under `hidden`; the same array when nothing is hidden. */
export function applyAssociationFilter(
  events: AssociationCalendarFeedEvent[],
  hidden: ReadonlySet<string>
): AssociationCalendarFeedEvent[] {
  if (hidden.size === 0) return events;
  return events.filter((event) => eventIsShown(event, hidden));
}

/**
 * The associations the filter menu lists (owner, 2026-12-21: "only the ones that have events").
 *
 * An association is listed when at least one event of `events` names it as owner or co-owner.
 * `events` MUST be the period's events BEFORE the hide filter: the list is what would show if
 * nothing were hidden, so a hidden association with events stays listed (unchecked) and one without
 * is not listed, its hidden state kept untouched by the caller. `associations` keeps its order.
 * Breaks and neutral "Campus" events own no listed association.
 *
 * "THE PERIOD" IS WHAT IS LOADED: a month on the desktop grid, but on the phone the rolling window,
 * which grows by three months as the reader scrolls. An association whose events all lie in months
 * the window has not reached yet is missing from the menu until the reader scrolls there (accepted,
 * owner brief 2026-12-21: asking the server for who has events would be a second endpoint for a menu).
 */
export function associationsWithEvents<T extends { id: string }>(
  associations: readonly T[],
  events: readonly AssociationCalendarFeedEvent[]
): T[] {
  const active = new Set<string>();
  for (const event of events) {
    if (event.kind === 'break' || isNeutralEvent(event)) continue;
    for (const owner of eventOwners(event)) active.add(owner.associationId);
  }
  const listed = associations.filter((a) => active.has(a.id));
  Log.d(
    `calendar.associationFilter: ${listed.length}/${associations.length} associations listed (${active.size} with events)`
  );
  return listed;
}

/** `hidden` with `id` flipped: hidden becomes shown and the other way round. */
export function toggleHiddenAssociation(hidden: ReadonlySet<string>, id: string): Set<string> {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain copy, returned and stored whole
  const next = new Set(hidden);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Drops hidden ids the reader's associations no longer include (an association deleted, or left),
 * so an invisible choice cannot keep hiding nothing forever. An empty `known` list is NOT evidence
 * that nothing exists (the list failed to load): the choice is kept then.
 */
export function coerceHiddenAssociations(
  hidden: ReadonlySet<string>,
  known: readonly string[]
): Set<string> {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain copy, returned and stored whole
  if (known.length === 0) return new Set(hidden);
  const offered = new Set(known);
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain copy, returned and stored whole
  const kept = new Set<string>();
  for (const id of hidden) {
    if (offered.has(id)) kept.add(id);
    else Log.d(`calendar.associationFilter: "${id}" is no longer offered, shown again`);
  }
  return kept;
}

/** The ids this reader last hid. A read that fails, or a value that is not a list, is no choice. */
export function readRememberedHiddenAssociations(userId: string | null): Set<string> {
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a plain set, returned and stored whole
  const none = new Set<string>();
  if (!userId || typeof localStorage === 'undefined') return none;
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.agendaAssociationFilter(userId));
    if (!raw) return none;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      Log.d('calendar.associationFilter: remembered choice is not a list, ignored');
      return none;
    }
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && id !== ''));
  } catch (err) {
    Log.d('calendar.associationFilter: remembered choice unreadable', err);
    return none;
  }
}

/** Remembers the choice for this reader only (nothing hidden forgets it). A view setting: failure is logged. */
export function rememberHiddenAssociations(
  userId: string | null,
  hidden: ReadonlySet<string>
): void {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    const key = ACCOUNT_KEY.agendaAssociationFilter(userId);
    if (hidden.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...hidden].sort()));
  } catch (err) {
    Log.d('calendar.associationFilter: choice could not be remembered', err);
  }
}
