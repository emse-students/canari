import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import { createLastAnswerCache } from '$lib/localCopies/lastAnswerCache';
import { isTransportFailure } from '$lib/utils/transportFailure';

/** The slot of the agenda windows this device displayed. */
export const AGENDA_SLOT = 'copy:agenda';

/** Windows kept: a few surfaces times a few months, the oldest leaving. */
export const MAX_AGENDA_WINDOWS = 24;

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
export interface AgendaWindowRead {
  events: AssociationCalendarFeedEvent[];
  fromCopy: boolean;
}

/**
 * Reads one agenda window and keeps its answer: the server's when it answers (remembered), the
 * device's last answer for the SAME window when the request could not reach it at all. A refusal the
 * server chose (a 401, a 403, a 500) is an answer and is rethrown, never covered by a copy; so is a
 * transport failure with nothing stored. The caller says `fromCopy` to the reader.
 *
 * @param key identifies the window: the surface, its filters and the window's position.
 */
export async function readAgendaWindow(
  key: string,
  load: () => Promise<AssociationCalendarFeedEvent[]>
): Promise<AgendaWindowRead> {
  try {
    const events = await load();
    void cache.remember(key, events);
    return { events, fromCopy: false };
  } catch (error) {
    if (!isTransportFailure(error)) {
      console.warn(`[AGENDA-COPY] ${key}: the server answered with a refusal - no copy drawn`);
      throw error;
    }
    const saved = await cache.recall(key);
    if (saved === null) {
      console.warn(`[AGENDA-COPY] ${key}: unreachable and nothing stored: ${String(error)}`);
      throw error;
    }
    console.warn(`[AGENDA-COPY] ${key}: unreachable - drawing the saved copy`);
    return { events: saved, fromCopy: true };
  }
}
