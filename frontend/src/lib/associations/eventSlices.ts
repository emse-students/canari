import type { AssociationCalendarEvent } from '$lib/associations/api';
import { Log } from '$lib/utils/Log';

/** One governor's decision on an event (reform 4.3); `governorName` is null for the platform admin's slice. */
export interface EventSliceLine {
  /** The governor's id (null: the platform admin's slice); the stable key of a line. */
  governorId: string | null;
  governorName: string | null;
  verdict: 'validated' | 'rejected' | 'pending';
  reason: string | null;
}

/** The slice lines grouped by verdict, in the order the line is read: validated, pending, refused. */
export interface GroupedSlices {
  validated: EventSliceLine[];
  pending: EventSliceLine[];
  rejected: EventSliceLine[];
}

/**
 * Groups the slices of one event by verdict, so the line reads "Valide : X - En attente : Y - Refuse : Z".
 * A server older than WP-E sends none: the answer is then empty groups and no line is drawn.
 */
export function groupSlices(slices: readonly EventSliceLine[] | undefined): GroupedSlices {
  const grouped: GroupedSlices = { validated: [], pending: [], rejected: [] };
  for (const s of slices ?? []) grouped[s.verdict].push(s);
  Log.d(
    'ASSOCIATIONS',
    `groupSlices validated=${grouped.validated.length} pending=${grouped.pending.length} rejected=${grouped.rejected.length}`
  );
  return grouped;
}

/**
 * True when a validated event still waits on, or was refused by, some slice: the people who propose it
 * must see which campus has not published it yet. Only a validated summary can be "partly" validated.
 */
export function isPartlyValidated(
  ev: Pick<AssociationCalendarEvent, 'status' | 'slices'>
): boolean {
  if (ev.status !== 'validated') return false;
  const g = groupSlices(ev.slices);
  return g.validated.length > 0 && g.pending.length + g.rejected.length > 0;
}
