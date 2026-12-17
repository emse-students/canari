import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { readThroughCopy } from '$lib/localCopies/readThroughCopy';

/** The slot of the agenda windows this device displayed. */
const AGENDA_SLOT = 'copy:agenda';

/** Windows kept: a few surfaces times a few months, the oldest leaving. */
const MAX_AGENDA_WINDOWS = 24;

const cache = createLastAnswerCache<AssociationCalendarFeedEvent[]>({
  slot: AGENDA_SLOT,
  max: MAX_AGENDA_WINDOWS,
  parse: (value) =>
    Array.isArray(value) &&
    value.every(
      (e) => !!e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string'
    )
      ? (value as AssociationCalendarFeedEvent[])
      : null,
});

/** What one window read produced: the events, and whether they are the device's saved copy. */
interface AgendaWindowRead {
  events: AssociationCalendarFeedEvent[];
  fromCopy: boolean;
}

/**
 * Reads one agenda window and keeps its answer (the contract is `readThroughCopy`'s). The caller
 * says `fromCopy` to the reader.
 *
 * @param key identifies the window: the surface, its filters and the window's position.
 */
export async function readAgendaWindow(
  key: string,
  load: () => Promise<AssociationCalendarFeedEvent[]>
): Promise<AgendaWindowRead> {
  const read = await readThroughCopy(cache, 'AGENDA-COPY', key, load);
  return { events: read.value, fromCopy: read.fromCopy };
}
