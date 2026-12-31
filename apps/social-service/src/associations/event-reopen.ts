import type { NotificationType } from '../push/notification-client-floor';

/**
 * WHY A VALIDATED EVENT WENT BACK TO THE QUEUE - a typed cause, carried from the write that did it
 * (F7 of `docs/wiki/spaces-and-audiences-reform.md`), never a sentence parsed afterwards.
 *
 * Since WP-E (reform section 4.2) the queue is cut per SPACE SLICE, and a write re-opens only the
 * slices it concerns:
 * - `date_moved`: an edit that really moved `startsAt` or `endsAt` (`updateCalendarEvent`) - EVERY
 *   slice goes back; for a recurring series a single moved session goes back alone
 *   (`decideCalendarOccurrenceMove`, owner 2026-12-24);
 * - `coorganiser_joined`: a partner association ACCEPTED to co-organise it
 *   (`CoorganisationService.apply`) - only the governors whose set of spaces it changed are re-asked;
 * - `coorganiser_left`: a partner left or was removed - a set that only SHRANK keeps its validation (owner, 2026-12-28), nothing is re-asked;
 * - `audience_changed`: the organiser's or a partner's audience was edited;
 * - `reach_changed`: an institution's ticked spaces were edited;
 * - `governor_changed`: a space changed governor (announced by the admin action that did it; the new
 *   governor has no decision, so it is pending there by construction).
 * - `space_added`: a couple was attached, a new space joined the platform admin's slice;
 * The rule stays that whoever the event concerns is told WHY.
 */
export type EventReopenReason =
  | 'date_moved'
  | 'coorganiser_joined'
  | 'coorganiser_left'
  | 'audience_changed'
  | 'reach_changed'
  | 'governor_changed'
  | 'space_added';

/**
 * The bell and push type each cause is announced under. The type IS the sentence's key on every
 * surface (the bell row, the three native tables), so each cause owns one. A cause with NO entry has
 * no sentence for the event's PARTIES yet (it needs its own type in the three native tables and the
 * client floor): its validators are still told (the proposal's notice, `meta.reason` carrying the
 * cause), and the parties' omission is logged, never silent.
 */
export const EVENT_REOPEN_NOTIFICATION_TYPE: Partial<Record<EventReopenReason, NotificationType>> =
  {
    date_moved: 'event_pending',
    coorganiser_joined: 'event_pending_coorganiser',
    // One sentence for the four space causes: the spaces the event reaches changed.
    audience_changed: 'event_pending_spaces',
    reach_changed: 'event_pending_spaces',
    governor_changed: 'event_pending_spaces',
    space_added: 'event_pending_spaces',
  };

/** The columns the announcement needs of the event, read AFTER the write has committed. */
export interface ReopenedEvent {
  id: string;
  associationId: string;
  title: string;
}
