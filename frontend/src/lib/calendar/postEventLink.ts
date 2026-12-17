import {
  getCalendarEventById,
  getCalendarEventLinkedToPost,
  type AssociationCalendarFeedEvent,
} from '$lib/associations/api';
import { CALENDAR_EVENT_PARAM } from '$lib/posts/notificationTarget';
import type { AgendaMonthState } from '$lib/calendar/agendaMonth.svelte';
import { refusalStatus } from '$lib/utils/apiRefusal';
import { Log } from '$lib/utils/Log';

/** The query parameter a post's event chip carries: the POST id, the only id the chip has. */
export const FROM_POST_PARAM = 'fromPost';

/** Reads `?fromPost=` from a URL, trimmed; `''` when absent. */
export function fromPostOf(url: { searchParams: { get(name: string): string | null } }): string {
  return url.searchParams.get(FROM_POST_PARAM)?.trim() ?? '';
}

/** Where a post's event chip leads: the global agenda, which opens the event from the post id. */
export function postEventHref(postId: string): string {
  return `/calendar?${FROM_POST_PARAM}=${encodeURIComponent(postId)}`;
}

/**
 * Opens, in an agenda's own detail modal, the event a post links to.
 *
 * The lookup is the server's reverse link, which respects the reader's visibility, so a post whose
 * event the reader cannot see opens nothing (debug line, agenda untouched). The modal opens
 * REGARDLESS of the agenda's active space or association filter: the reader followed a link to this
 * event, and a filter that hid it would make the link look broken.
 *
 * `showItsMonth` (the global agenda) makes this call the agenda's FIRST load: a month-grid layout is
 * first moved to the event's month so the grid behind the modal shows it, the phone's rolling window
 * (which always starts today) is left where it is, and both are then reloaded. The caller must NOT
 * have started its own first reload (two overlapping loads of different months race).
 *
 * @returns true when an event was opened.
 */
export async function openEventLinkedToPost(
  agenda: AgendaMonthState,
  postId: string,
  opts: { showItsMonth?: boolean } = {}
): Promise<boolean> {
  try {
    const { linkedEvent } = await getCalendarEventLinkedToPost(postId);
    if (!linkedEvent) {
      Log.d('calendar', `post ${postId} links no visible event`);
      return false;
    }
    await showEvent(agenda, linkedEvent, opts);
    return true;
  } catch (err) {
    Log.w('calendar', 'opening the event of a post failed', err);
    return false;
  }
}

/** Reads `?event=` from a URL, trimmed; `''` when absent. */
export function eventParamOf(url: { searchParams: { get(name: string): string | null } }): string {
  return url.searchParams.get(CALENDAR_EVENT_PARAM)?.trim() ?? '';
}

/**
 * Opens, in the agenda's detail modal, the event a notification or a push names by id.
 *
 * The server answers by the agenda's own rules (`GET /calendar/events/:id`), so an event the reader
 * may not see and one that is gone give the same 404 here: nothing is opened and the caller says so.
 * Like {@link openEventLinkedToPost} it ignores the active filters and, with `showItsMonth`, makes
 * the agenda's first load the event's month.
 *
 * @returns true when an event was opened.
 */
export async function openEventById(
  agenda: AgendaMonthState,
  eventId: string,
  opts: { showItsMonth?: boolean } = {}
): Promise<boolean> {
  Log.d('calendar', `opening event ${eventId.slice(0, 8)} named by a link`);
  try {
    await showEvent(agenda, await getCalendarEventById(eventId), opts);
    return true;
  } catch (err) {
    // A 404 is the expected answer for a deleted or unseen event; anything else is a failure to read.
    // 404: deleted or unseen; 400: not an id at all (a typed address). Both are expected answers.
    const status = refusalStatus(err);
    if (status === 404 || status === 400) {
      Log.d('calendar', `event ${eventId.slice(0, 8)} is not shown to this reader`);
    } else Log.w('calendar', 'opening an event named by a link failed', err);
    return false;
  }
}

/** Shows `event` in the agenda's detail modal, first moving the agenda to its month when asked. */
async function showEvent(
  agenda: AgendaMonthState,
  event: AssociationCalendarFeedEvent,
  opts: { showItsMonth?: boolean }
): Promise<void> {
  if (opts.showItsMonth) {
    if (!agenda.scheduleLayout) {
      const start = new Date(event.startsAt);
      agenda.focusDate = new Date(start.getFullYear(), start.getMonth(), 1);
      agenda.selectedDay = null;
    }
    await agenda.reload();
  }
  agenda.openDetail(event);
}
