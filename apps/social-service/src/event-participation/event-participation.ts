import { localDate, localTime } from '../bookings/zoned-time';

/**
 * PARTICIPATION IN AN AGENDA EVENT - the pure half (docs/wiki/event-participation.md).
 *
 * Owner decisions of 2026-12-24 (docs/wiki/decisions/2026-12-24/event-participation-and-reminders.md):
 * participation is the ORGANISER's choice, one setting with three values; a reminder is each
 * person's own choice among four delays (charter principle 3: attention is opt-in).
 */

/** The organiser's one setting "Inscription" (migration 250). */
export const PARTICIPATION_MODES = ['none', 'simple', 'form'] as const;
export type ParticipationMode = (typeof PARTICIPATION_MODES)[number];

/** The mode of an event that names none: no button, what every event filed before has. */
export const DEFAULT_PARTICIPATION_MODE: ParticipationMode = 'none';

/**
 * The delays a person may choose, in minutes before the start: 1 h, 1 day, 1 day and 1 h. "None" is
 * `null`, never a number (migration 250's CHECK pins the same three).
 */
export const REMINDER_DELAYS = [60, 1440, 1500] as const;
export type ReminderDelay = (typeof REMINDER_DELAYS)[number];

/** Whether `minutes` is one of the offered delays. */
export function isReminderDelay(minutes: unknown): minutes is ReminderDelay {
  return typeof minutes === 'number' && (REMINDER_DELAYS as readonly number[]).includes(minutes);
}

/**
 * The key of a session of a series: the ORIGINAL instant, `t<ms>`, which does not move when the
 * session does (docs/wiki/decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md). '' is a
 * single event. The same grammar as migration 250's CHECK.
 */
export const OCCURRENCE_KEY_RE = /^(|t[0-9]{1,16})$/;

/** Whether `value` is a well-formed occurrence key (the empty string included). */
export function isOccurrenceKey(value: unknown): value is string {
  return typeof value === 'string' && OCCURRENCE_KEY_RE.test(value);
}

/** The typed codes of every refusal, the client words them through Paraglide. */
export const PARTICIPATION_ERROR_CODES = {
  /** The event takes no registration, or one that goes through its form. */
  NOT_SIMPLE: 'EVENT_PARTICIPATION_NOT_SIMPLE',
  /** Every seat of the session is taken (raised by the database's trigger). */
  FULL: 'EVENT_PARTICIPATION_FULL',
  /** The reader is not registered: a reminder is only for those who are. */
  NOT_REGISTERED: 'EVENT_PARTICIPATION_NOT_REGISTERED',
  /** The event is not on the agenda for this reader (or is gone). */
  NOT_FOUND: 'EVENT_PARTICIPATION_NOT_FOUND',
  /** The list belongs to the organisers. */
  ORGANISER_ONLY: 'EVENT_PARTICIPANTS_ORGANISER_ONLY',
  /** The event has started or is over: nobody joins it any more. */
  OVER: 'EVENT_PARTICIPATION_OVER',
  /** Switching away from "simple" while people are registered. */
  MODE_HAS_PARTICIPANTS: 'EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS',
  /** The limit is below the number already registered. */
  LIMIT_BELOW_COUNT: 'EVENT_PARTICIPATION_LIMIT_BELOW_COUNT',
  /** "Par formulaire" needs a linked form. */
  FORM_REQUIRED: 'EVENT_PARTICIPATION_FORM_REQUIRED',
  /** The reminder delay is not one of the offered ones. */
  BAD_DELAY: 'EVENT_PARTICIPATION_BAD_DELAY',
  /** "Toutes les seances" on an event that is no series. */
  NOT_A_SERIES: 'EVENT_PARTICIPATION_NOT_A_SERIES',
  /** The occurrence key is malformed, names no live session, or is missing where a session is needed. */
  BAD_OCCURRENCE: 'EVENT_PARTICIPATION_BAD_OCCURRENCE',
} as const;

/** The SQLSTATE and message the migration's trigger raises when the session is full. */
export const LIMIT_REACHED_SQLSTATE = '23514';
export const LIMIT_REACHED_MESSAGE = 'event_participant_limit_reached';

/**
 * Whether a database error is the seat limit's refusal: its code AND its message, so another CHECK
 * failure (a bad delay, a bad key) is never taken for a full session.
 */
export function isLimitReached(e: unknown): boolean {
  const err = e as { code?: string; message?: string; driverError?: { code?: string } } | null;
  const code = err?.code ?? err?.driverError?.code;
  return code === LIMIT_REACHED_SQLSTATE && (err?.message ?? '').includes(LIMIT_REACHED_MESSAGE);
}

/**
 * What an event's mode and its link say together: the mode an event EFFECTIVELY has. "Par
 * formulaire" with its form unlinked (an older client edits the link away, it knows no mode) takes
 * no registration, rather than a button leading nowhere.
 */
export function effectiveMode(
  mode: ParticipationMode,
  linkedFormId: string | null | undefined
): ParticipationMode {
  return mode === 'form' && !linkedFormId ? 'none' : mode;
}

/**
 * The instant a participant's reminder is due: the start minus their delay. A person whose delay
 * was chosen after that instant gets none (a join inside the delay, as for a booking, Q-R6) - the
 * same rule the scheduler's predicate states in SQL.
 */
export function reminderDueAt(startsAt: Date, reminderMinutes: number): Date {
  return new Date(startsAt.getTime() - reminderMinutes * 60_000);
}

/**
 * The reminder's push line: the event's title and its start, locale-neutral (the native tables draw
 * it verbatim, as the bookings' does). The date leads when the reminder is sent on another local day
 * than the event's.
 */
export function eventReminderLine(
  title: string,
  startsAtMs: number,
  sentAtMs: number,
  zone: string
): string {
  const time = localTime(startsAtMs, zone).slice(0, 5);
  const day = localDate(startsAtMs, zone);
  const when =
    day === localDate(sentAtMs, zone) ? time : `${day.slice(8, 10)}/${day.slice(5, 7)} ${time}`;
  return `${title} · ${when}`;
}

/** The zone every agenda event is read in: the campus' clock. */
export const EVENT_ZONE = 'Europe/Paris';
