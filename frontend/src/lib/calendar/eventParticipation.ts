import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { SocialApiError, socialRefusal } from '$lib/associations/api';
import { m } from '$lib/paraglide/messages';
import { describeApiRefusal } from '$lib/utils/apiRefusal';
import { Log } from '$lib/utils/Log';
import { intlLocale } from '$lib/utils/intlLocale';
import type { PickerOption } from '$lib/components/ui/picker';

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
  /** The session this state is about: '' for a single event, `t<ms>` for a session of a series. */
  occurrence: string;
  /** The UPCOMING sessions of a "simple" series (picker and shortcut); null for any other event. */
  sessions: SessionSummary[] | null;
}

/** One upcoming session of a series. */
export interface SessionSummary {
  key: string;
  startsAt: string;
  count: number;
  full: boolean;
  joined: boolean;
}

/** What "toutes les seances" did, session by session. */
export interface SeriesJoinResult {
  sessions: number;
  joined: number;
  alreadyIn: number;
  /** Sessions with no seat left: the reader is NOT in them. */
  full: number;
  state: ParticipationState;
}

/** What leaving every upcoming session did. */
export interface SeriesLeaveResult {
  left: number;
  state: ParticipationState;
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

/**
 * "Toutes les seances": joins every upcoming session in one gesture. `shown` is the session the page
 * displays, so the state that comes back is about it.
 */
export function joinSeries(eventId: string, shown = ''): Promise<SeriesJoinResult> {
  Log.i('eventParticipation', `join-series event=${eventId.slice(0, 8)}`);
  return call(`${base(eventId)}/participation/series${occurrenceQuery(shown)}`, { method: 'PUT' });
}

/** Leaves every upcoming session of the series. */
export function leaveSeries(eventId: string, shown = ''): Promise<SeriesLeaveResult> {
  Log.i('eventParticipation', `leave-series event=${eventId.slice(0, 8)}`);
  return call(`${base(eventId)}/participation/series${occurrenceQuery(shown)}`, {
    method: 'DELETE',
  });
}

/**
 * Which series shortcuts make sense for these sessions. With fewer than two there is nothing to
 * shortcut (the one session has its own button); joining needs a session still open to the reader
 * (not joined, not full); leaving needs a session the reader is in.
 */
export function seriesShortcuts(sessions: readonly SessionSummary[] | null): {
  join: boolean;
  leave: boolean;
} {
  if (!sessions || sessions.length < 2) return { join: false, leave: false };
  return {
    join: sessions.some((s) => !s.joined && !s.full),
    leave: sessions.some((s) => s.joined),
  };
}

/** The picker's options: each upcoming session by its day and time, with where the reader stands. */
export function sessionOptions(sessions: readonly SessionSummary[]): PickerOption[] {
  const fmt = new Intl.DateTimeFormat(intlLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return sessions.map((s) => ({
    value: s.key,
    label: fmt.format(new Date(s.startsAt)),
    ...(s.joined
      ? { description: m.event_participation_session_joined() }
      : s.full
        ? { description: m.event_participation_session_full() }
        : {}),
  }));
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
  EVENT_PARTICIPATION_NOT_A_SERIES: m.event_participation_error_not_a_series,
  EVENT_PARTICIPATION_BAD_OCCURRENCE: m.event_participation_error_bad_session,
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
