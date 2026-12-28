import { SocialApiError } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { describeApiRefusal } from '$lib/utils/apiRefusal';
import { PARTICIPATION_FORM_CODES } from '$lib/calendar/eventParticipation';
import {
  CO_ORGANISER_CAP_CODE,
  MAX_CO_ORGANISERS,
  MAX_ORGANISING_ASSOCIATIONS,
} from '$lib/calendar/coOrganiserCap';
import {
  INSTITUTION_REACH_INVALID,
  INSTITUTION_REACH_NOT_OFFERED,
  INSTITUTION_REACH_OUTSIDE_AUDIENCE,
  INSTITUTION_REACH_REQUIRED,
} from '$lib/posts/institutionReach';

/**
 * The sentence a calendar write's refusal reads as, chosen from the server's CODE.
 *
 * `endsAt must be after startsAt` reached a French reader verbatim: the global agenda's deposit
 * modal did `e instanceof Error ? e.message : <fallback>`, and `request()` throws with the server's
 * text, so the English won every time and the localized half was dead code. The association page's
 * own modal had the opposite failure - it showed "Impossible d'enregistrer" for all three date
 * refusals, so the reader was told something went wrong and never which rule they broke.
 *
 * One implementation for both, because they call the SAME two endpoints and a second copy is how
 * one of them comes to translate a code the other does not.
 *
 * **A code nobody has translated yet reads as the generic line, never as the server's English.**
 * That is the half that closes the defect rather than the three sentences: translating the known
 * codes fixes three messages, refusing to print `.message` is what stops the fourth.
 */
const BY_CODE: Record<string, () => string> = {
  CALENDAR_INVALID_START: m.calendar_error_invalid_start,
  CALENDAR_INVALID_END: m.calendar_error_invalid_end,
  CALENDAR_END_BEFORE_START: m.calendar_error_end_before_start,
  CALENDAR_PARTNER_ORGANISER_ONLY: m.calendar_error_partner_organiser_only,
  CALENDAR_EVENT_REWRITE_ORGANISER_ONLY: m.calendar_error_event_rewrite_organiser_only,
  CALENDAR_NEUTRAL_NOT_A_BDE: m.calendar_error_neutral_not_a_bde,
  CALENDAR_NEUTRAL_NO_PARTNERS: m.calendar_error_neutral_no_partners,
  CALENDAR_NEUTRAL_NO_FORM: m.calendar_error_neutral_no_form,
  CALENDAR_NEUTRAL_LINKED_POST: m.calendar_error_neutral_linked_post,
  // An owed (offline) edit meeting a newer state, or an event that is gone.
  EVENT_EDIT_STALE: m.calendar_error_event_edit_stale,
  EVENT_NOT_FOUND: m.calendar_error_event_gone,
  // A recurring event (owner, 2026-12-24): the server's typed refusals of a rule.
  RECURRENCE_UNTIL_REQUIRED: m.calendar_recurrence_error_until_required,
  RECURRENCE_UNTIL_INVALID: m.calendar_recurrence_error_until_invalid,
  RECURRENCE_UNTIL_BEFORE_START: m.calendar_recurrence_error_until_before_start,
  RECURRENCE_UNTIL_TOO_FAR: m.calendar_recurrence_error_until_too_far,
  RECURRENCE_WEEKDAYS_INVALID: m.calendar_recurrence_error_weekdays,
  RECURRENCE_INTERVAL_INVALID: m.calendar_recurrence_error_interval,
  RECURRENCE_START_NOT_ON_WEEKDAY: m.calendar_recurrence_error_start_weekday,
  RECURRENCE_TOO_MANY_SESSIONS: m.calendar_recurrence_error_too_many,
  RECURRENCE_NOT_FOR_BREAK: m.calendar_recurrence_error_break,
  RECURRENCE_TIME_IN_DST_GAP: m.calendar_recurrence_error_dst_gap,
  // One session of a series (owner, 2026-12-24).
  OCCURRENCE_NOT_FOUND: m.calendar_occurrence_error_not_found,
  OCCURRENCE_SHIFT_TOO_FAR: m.calendar_occurrence_error_shift_too_far,
  OCCURRENCE_DURATION_INVALID: m.calendar_occurrence_error_duration,
  OCCURRENCE_CANCEL_ALL: m.calendar_occurrence_error_cancel_all,
  OCCURRENCE_MOVE_NOT_PENDING: m.calendar_occurrence_error_move_not_pending,
  // An institution's reach (owner, 2026-11-13): the posts' four codes, an event's sentences.
  [INSTITUTION_REACH_REQUIRED]: m.event_reach_required,
  [INSTITUTION_REACH_NOT_OFFERED]: m.event_reach_not_offered,
  [INSTITUTION_REACH_INVALID]: m.event_reach_invalid,
  [INSTITUTION_REACH_OUTSIDE_AUDIENCE]: m.event_reach_outside_audience,
  ...PARTICIPATION_FORM_CODES,
  [CO_ORGANISER_CAP_CODE]: () =>
    m.calendar_error_coorganiser_cap({
      total: MAX_ORGANISING_ASSOCIATIONS,
      others: MAX_CO_ORGANISERS,
    }),
};

/**
 * Maps a thrown calendar-write error to a localized sentence.
 *
 * THREE STEPS, MOST PRECISE FIRST. A CODE beats a STATUS beats the caller's generic line, because
 * each says strictly less than the one before it: `CALENDAR_END_BEFORE_START` names the rule the
 * reader broke, a 403 names only that they may not do this at all, and the fallback names nothing.
 *
 * The middle step is new (2026-09-15) and it is the one the defect was about. Depositing an event
 * without the right grant answers 403 from `global-admin-or-association-role.guard.ts`, whose bare
 * `ForbiddenException` carries NO code - so this mapper fell straight through to "Erreur lors de la
 * sauvegarde", and a refusal the reader could have acted on was indistinguishable from a server
 * fault they could not. The status was in the response all along and `request()` was discarding it.
 */
export function calendarErrorMessage(e: unknown, fallback: () => string): string {
  const refusal = e instanceof SocialApiError ? e : null;
  const known = refusal?.code == null ? undefined : BY_CODE[refusal.code];
  if (known) return known();
  return describeApiRefusal(refusal?.status, m.calendar_action_deposit()) ?? fallback();
}
