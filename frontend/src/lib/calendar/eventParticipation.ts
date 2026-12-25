import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { SocialApiError, socialRefusal } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { describeApiRefusal } from '$lib/utils/apiRefusal';
import { Log } from '$lib/utils/Log';

/**
 * PARTICIPATION IN AN AGENDA EVENT, client side (docs/wiki/event-participation.md; owner decisions of
 * 2026-12-24). The organiser's setting "Inscription" has three values; the server decides who is
 * registered and how many, this file only asks and words the answer.
 */

/** The organiser's setting: no button, "Je participe", or the linked form. */
export type ParticipationMode = 'none' | 'simple' | 'form';

/** The reminder delays a person may choose, in minutes before the start; null = none. */
export const REMINDER_DELAYS = [60, 1440, 1500] as const;

/** What the server says of one event's participation for the signed-in reader. */
export interface ParticipationState {
  mode: ParticipationMode;
  limit: number | null;
  count: number;
  full: boolean;
  joined: boolean;
  reminderMinutes: number | null;
  defaultReminderMinutes: number | null;
  canSeeList: boolean;
  over: boolean;
  linkedFormId: string | null;
}

/** One line of the organisers' list. */
export interface ParticipantRow {
  userId: string;
  name: string;
  joinedAt: string;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${socialUrl()}${path}`, init as never);
  if (!res.ok) throw await socialRefusal(res);
  const raw = await res.text();
  return (raw ? JSON.parse(raw) : undefined) as T;
}

/** The query naming a session of a series; nothing for a single event. */
function occurrenceQuery(occurrence: string): string {
  return occurrence ? `?occurrence=${encodeURIComponent(occurrence)}` : '';
}

const base = (eventId: string) =>
  `/api/associations/calendar/events/${encodeURIComponent(eventId)}`;

/** The reader's view of the event's participation. */
export function getParticipationState(
  eventId: string,
  occurrence = ''
): Promise<ParticipationState> {
  Log.d('eventParticipation', `state event=${eventId.slice(0, 8)} occ="${occurrence}"`);
  return call(`${base(eventId)}/participation${occurrenceQuery(occurrence)}`);
}

/** "Je participe". */
export function joinEvent(eventId: string, occurrence = ''): Promise<ParticipationState> {
  Log.i('eventParticipation', `join event=${eventId.slice(0, 8)} occ="${occurrence}"`);
  return call(`${base(eventId)}/participation${occurrenceQuery(occurrence)}`, { method: 'PUT' });
}

/** Leaves. */
export function leaveEvent(eventId: string, occurrence = ''): Promise<ParticipationState> {
  Log.i('eventParticipation', `leave event=${eventId.slice(0, 8)} occ="${occurrence}"`);
  return call(`${base(eventId)}/participation${occurrenceQuery(occurrence)}`, { method: 'DELETE' });
}

/** Sets the reader's own delay for this event (`null` = no reminder). */
export function setEventReminder(
  eventId: string,
  minutes: number | null,
  occurrence = ''
): Promise<ParticipationState> {
  Log.i('eventParticipation', `reminder event=${eventId.slice(0, 8)} minutes=${minutes}`);
  return call(`${base(eventId)}/participation/reminder`, {
    method: 'PATCH',
    body: JSON.stringify({ minutes, ...(occurrence ? { occurrence } : {}) }),
  });
}

/** The organisers' list (everyone else is refused with a 403). */
export function listParticipants(
  eventId: string,
  occurrence = ''
): Promise<{ count: number; participants: ParticipantRow[] }> {
  Log.d('eventParticipation', `list event=${eventId.slice(0, 8)} occ="${occurrence}"`);
  return call(`${base(eventId)}/participants${occurrenceQuery(occurrence)}`);
}

/** The reader's default delay for new participations. */
export function getReminderDefault(): Promise<{ reminderMinutes: number | null }> {
  return call('/api/associations/calendar/reminder-default');
}

/** Sets (or clears, `null`) the reader's default delay. */
export function setReminderDefault(
  minutes: number | null
): Promise<{ reminderMinutes: number | null }> {
  Log.i('eventParticipation', `default minutes=${minutes}`);
  return call('/api/associations/calendar/reminder-default', {
    method: 'PUT',
    body: JSON.stringify({ minutes }),
  });
}

/** One delay in the reader's words. */
export function eventReminderLabel(minutes: number | null): string {
  switch (minutes) {
    case 60:
      return m.event_participation_reminder_1h();
    case 1440:
      return m.event_participation_reminder_1d();
    case 1500:
      return m.event_participation_reminder_1d1h();
    default:
      return m.event_participation_reminder_none();
  }
}

/** The `Select` options of a reminder field. Values are strings: `none` stands for `null`. */
export function eventReminderOptions(): { value: string; label: string }[] {
  return [null, ...REMINDER_DELAYS].map((v) => ({
    value: v === null ? 'none' : String(v),
    label: eventReminderLabel(v),
  }));
}

/** A `Select` value back to a delay; anything unreadable is "no reminder", never a guess. */
export function eventReminderFromValue(value: string): number | null {
  const n = Number(value);
  return (REMINDER_DELAYS as readonly number[]).includes(n) ? n : null;
}

const BY_CODE: Record<string, () => string> = {
  EVENT_PARTICIPATION_FULL: m.event_participation_error_full,
  EVENT_PARTICIPATION_OVER: m.event_participation_error_over,
  EVENT_PARTICIPATION_NOT_SIMPLE: m.event_participation_error_not_simple,
  EVENT_PARTICIPATION_NOT_REGISTERED: m.event_participation_error_not_registered,
  EVENT_PARTICIPATION_NOT_FOUND: m.event_participation_error_gone,
  EVENT_PARTICIPANTS_ORGANISER_ONLY: m.event_participation_error_organiser_only,
  EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS: m.event_participation_error_mode_has_participants,
  EVENT_PARTICIPATION_LIMIT_BELOW_COUNT: m.event_participation_error_limit_below_count,
  EVENT_PARTICIPATION_FORM_REQUIRED: m.event_participation_error_form_required,
};

/** Codes the event FORM's save may be refused with: the calendar mapper reads this table too. */
export const PARTICIPATION_FORM_CODES: Record<string, () => string> = BY_CODE;

/** The sentence a refused participation call reads as, from the server's CODE. */
export function participationErrorMessage(e: unknown): string {
  const refusal = e instanceof SocialApiError ? e : null;
  const known = refusal?.code == null ? undefined : BY_CODE[refusal.code];
  if (known) return known();
  Log.i('eventParticipation', `refusal without a sentence: status=${refusal?.status ?? 'none'}`);
  return (
    describeApiRefusal(refusal?.status, m.event_participation_action()) ??
    m.event_participation_error_generic()
  );
}
