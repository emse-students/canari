/**
 * RECURRING CALENDAR EVENTS: THE RULE, ITS VALIDATION AND ITS EXPANSION (owner, 2026-12-24;
 * docs/wiki/decisions/2026-12-24/recurring-calendar-events.md, docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * PURE: no database, no clock, no Nest. A series is ONE row (its first session, `startsAt`/`endsAt`,
 * plus a rule); sessions are computed on read inside a window and never stored, so nothing here can
 * grow without bound (the end date is mandatory and the session count is capped).
 *
 * WALL TIME IN Europe/Paris: "18:00 on Mondays" stays 18:00 across the two DST changes, because every
 * session is built from a local date and the first session's local time of day, then converted to an
 * instant. A fixed UTC step would drift an hour twice a year.
 *
 * IDENTITY: a session is named by its ORIGINAL instant, `t<ms>` (the scheme of the personal layer,
 * decisions/2026-12-19/calendrier-personal-layer-in-mes-notes.md). Moving a session changes its
 * shown time, never its key, so a note or a hide a member put on it survives.
 */

/** The zone the school lives in; every wall time of a series is read in it. */
export const SERIES_TIME_ZONE = 'Europe/Paris';

/** Hard cap on the sessions one series may hold (about a school year of three weekly slots). */
export const MAX_SERIES_OCCURRENCES = 200;
/** The furthest end date from the first session, in days (a school year and a margin). */
export const MAX_SERIES_SPAN_DAYS = 400;
/** The largest "every N weeks" step offered. */
export const MAX_INTERVAL_WEEKS = 12;
/** A moved session may not leave its own neighbourhood: at most one week either way, in minutes. */
export const MAX_SHIFT_MINUTES = 7 * 24 * 60;

/** The stored rule. `weekdays` are ISO days (1 = Monday ... 7 = Sunday); `until` is a Paris date, inclusive. */
export interface RecurrenceRule {
  weekdays: number[];
  intervalWeeks: number;
  until: string;
}

/** The typed reasons a rule is refused; the service maps each to an association refusal code. */
export type RecurrenceErrorCode =
  | 'RECURRENCE_UNTIL_REQUIRED'
  | 'RECURRENCE_UNTIL_INVALID'
  | 'RECURRENCE_UNTIL_BEFORE_START'
  | 'RECURRENCE_UNTIL_TOO_FAR'
  | 'RECURRENCE_WEEKDAYS_INVALID'
  | 'RECURRENCE_INTERVAL_INVALID'
  | 'RECURRENCE_START_NOT_ON_WEEKDAY'
  | 'RECURRENCE_TOO_MANY_SESSIONS';

/** A refused rule, as a type: callers branch on `code`, never on the message. */
export class RecurrenceError extends Error {
  constructor(
    readonly code: RecurrenceErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'RecurrenceError';
  }
}

/** One stored exception to a series. A `following` row applies to every session from its key on. */
export interface SeriesException {
  originalStart: Date;
  scope: 'one' | 'following';
  cancelled: boolean;
  title: string | null;
  description: string | null;
  /** Wall-clock minutes the session is moved by (negative = earlier); null = not moved. */
  shiftMinutes: number | null;
  /** Wall-clock minutes the session lasts; null = as the series. */
  durationMinutes: number | null;
}

/** One session of a series, with what an exception made of it. */
export interface SeriesOccurrence {
  /** The ORIGINAL instant: the identity of the session, whatever moved it. */
  originalStart: Date;
  /** `t<ms>` of {@link originalStart}: the key every client and the iCal export agree on. */
  key: string;
  startsAt: Date;
  endsAt: Date | null;
  title: string | null;
  description: string | null;
  /** `regular`: as the rule says. `changed`: an exception moved or reworded it. `cancelled`: dropped. */
  state: 'regular' | 'changed' | 'cancelled';
}

const DAY_MS = 86_400_000;

const PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: SERIES_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** The wall clock of an instant in Paris. `epochDay` counts days since 1970-01-01 of the LOCAL date. */
export function parisWall(instant: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  epochDay: number;
  isoWeekday: number;
} {
  const get: Record<string, number> = {};
  for (const p of PARTS.formatToParts(instant)) {
    if (p.type !== 'literal') get[p.type] = Number(p.value);
  }
  const epochDay = Math.floor(Date.UTC(get.year, get.month - 1, get.day) / DAY_MS);
  // 1970-01-01 was a Thursday (ISO 4).
  const isoWeekday = ((((epochDay + 3) % 7) + 7) % 7) + 1;
  return {
    year: get.year,
    month: get.month,
    day: get.day,
    hour: get.hour,
    minute: get.minute,
    epochDay,
    isoWeekday,
  };
}

/** The offset of Paris from UTC at an instant, in minutes. */
function parisOffsetMinutes(instant: Date): number {
  const w = parisWall(instant);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, 0);
  return Math.round((asUtc - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/**
 * The instant at which Paris reads `epochDay` at `minutesOfDay` (may exceed 1440 or be negative: a
 * shifted session crosses midnight). A time that does not exist (the hour skipped in March) lands an
 * hour later, a repeated one (October) takes its first reading: both deterministic.
 */
export function parisInstant(epochDay: number, minutesOfDay: number): Date {
  const naive = epochDay * DAY_MS + minutesOfDay * 60_000;
  const first = new Date(naive - parisOffsetMinutes(new Date(naive)) * 60_000);
  const second = new Date(naive - parisOffsetMinutes(first) * 60_000);
  return second;
}

/** `YYYY-MM-DD` of an epoch day. */
export function epochDayToDate(epochDay: number): string {
  return new Date(epochDay * DAY_MS).toISOString().slice(0, 10);
}

/** The epoch day of a `YYYY-MM-DD` string, or null when it is not a real calendar date. */
export function dateToEpochDay(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = new Date(ms).toISOString().slice(0, 10);
  return back === date ? Math.floor(ms / DAY_MS) : null;
}

/** The key of a session: `t<ms>` of its original instant. */
export function occurrenceKeyOf(originalStart: Date): string {
  return `t${originalStart.getTime()}`;
}

/** The instant a key names, or null when it is not a `t<ms>` key. */
export function parseOccurrenceKey(key: string): Date | null {
  const m = /^t(\d{1,15})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The rule as stored, cleaned (weekdays sorted and unique), or a typed refusal. `startsAt` is the
 * first session: it must itself fall on one of the weekdays, so the series never opens with a
 * session the rule would not have produced (the first session is never silently moved).
 */
export function normaliseRecurrence(raw: unknown, startsAt: Date): RecurrenceRule {
  const r = (raw ?? {}) as Partial<RecurrenceRule>;
  if (typeof r.until !== 'string' || r.until.trim() === '') {
    throw new RecurrenceError('RECURRENCE_UNTIL_REQUIRED', 'A series needs an end date');
  }
  const untilDay = dateToEpochDay(r.until.trim());
  if (untilDay === null) {
    throw new RecurrenceError('RECURRENCE_UNTIL_INVALID', 'The end date is not a date');
  }
  const weekdays = Array.isArray(r.weekdays) ? [...new Set(r.weekdays)].sort((a, b) => a - b) : [];
  if (weekdays.length === 0 || weekdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new RecurrenceError('RECURRENCE_WEEKDAYS_INVALID', 'Pick between one and seven weekdays');
  }
  const intervalWeeks = r.intervalWeeks;
  if (
    typeof intervalWeeks !== 'number' ||
    !Number.isInteger(intervalWeeks) ||
    intervalWeeks < 1 ||
    intervalWeeks > MAX_INTERVAL_WEEKS
  ) {
    throw new RecurrenceError(
      'RECURRENCE_INTERVAL_INVALID',
      `Repeat every 1 to ${MAX_INTERVAL_WEEKS} weeks`
    );
  }
  const first = parisWall(startsAt);
  if (untilDay < first.epochDay) {
    throw new RecurrenceError('RECURRENCE_UNTIL_BEFORE_START', 'The end date is before the start');
  }
  if (untilDay - first.epochDay > MAX_SERIES_SPAN_DAYS) {
    throw new RecurrenceError(
      'RECURRENCE_UNTIL_TOO_FAR',
      `A series lasts at most ${MAX_SERIES_SPAN_DAYS} days`
    );
  }
  if (!weekdays.includes(first.isoWeekday)) {
    throw new RecurrenceError(
      'RECURRENCE_START_NOT_ON_WEEKDAY',
      'The first session must fall on one of the chosen weekdays'
    );
  }
  const rule: RecurrenceRule = { weekdays, intervalWeeks, until: r.until.trim() };
  if (
    generateOriginals(startsAt, rule, MAX_SERIES_OCCURRENCES + 1).length > MAX_SERIES_OCCURRENCES
  ) {
    throw new RecurrenceError(
      'RECURRENCE_TOO_MANY_SESSIONS',
      `A series holds at most ${MAX_SERIES_OCCURRENCES} sessions`
    );
  }
  return rule;
}

/** The original instants the rule produces, in order, at most `limit` of them. */
function generateOriginals(startsAt: Date, rule: RecurrenceRule, limit: number): Date[] {
  const first = parisWall(startsAt);
  const untilDay = dateToEpochDay(rule.until);
  if (untilDay === null) return [];
  const minutes = first.hour * 60 + first.minute;
  // Monday of the week of the first session: weeks are counted from it, N at a time.
  const week0 = first.epochDay - (first.isoWeekday - 1);
  const out: Date[] = [];
  for (let k = 0; out.length < limit; k += rule.intervalWeeks) {
    const monday = week0 + k * 7;
    if (monday > untilDay) break;
    for (const wd of rule.weekdays) {
      const day = monday + wd - 1;
      if (day < first.epochDay) continue;
      if (day > untilDay) break;
      out.push(day === first.epochDay ? startsAt : parisInstant(day, minutes));
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** The latest exception of each kind that applies to a session: a `following` row from its key on, then its own `one` row. */
function exceptionsFor(original: Date, all: readonly SeriesException[]) {
  const ms = original.getTime();
  const following = all
    .filter((e) => e.scope === 'following' && e.originalStart.getTime() <= ms)
    .sort((a, b) => a.originalStart.getTime() - b.originalStart.getTime());
  const one = all.find((e) => e.scope === 'one' && e.originalStart.getTime() === ms) ?? null;
  return { following, one };
}

/**
 * Every session of a series, cancelled ones included (flagged), with exceptions applied. Not
 * windowed: the cap bounds it. Callers filter with {@link occurrencesInWindow}.
 */
export function expandSeries(
  base: { startsAt: Date; endsAt: Date | null },
  rule: RecurrenceRule,
  exceptions: readonly SeriesException[] = []
): SeriesOccurrence[] {
  const baseMinutes = base.endsAt
    ? Math.round((base.endsAt.getTime() - base.startsAt.getTime()) / 60_000)
    : null;
  return generateOriginals(base.startsAt, rule, MAX_SERIES_OCCURRENCES).map((original) => {
    const { following, one } = exceptionsFor(original, exceptions);
    const layers = one ? [...following, one] : following;
    let title: string | null = null;
    let description: string | null = null;
    let shift: number | null = null;
    let duration: number | null = null;
    let cancelled = false;
    for (const layer of layers) {
      if (layer.title !== null) title = layer.title;
      if (layer.description !== null) description = layer.description;
      if (layer.shiftMinutes !== null) shift = layer.shiftMinutes;
      if (layer.durationMinutes !== null) duration = layer.durationMinutes;
      if (layer.cancelled) cancelled = true;
    }
    const wall = parisWall(original);
    const startsAt =
      shift === null || shift === 0
        ? original
        : parisInstant(wall.epochDay, wall.hour * 60 + wall.minute + shift);
    const length = duration ?? baseMinutes;
    const endsAt = length === null ? null : new Date(startsAt.getTime() + length * 60_000);
    const changed =
      title !== null || description !== null || (shift ?? 0) !== 0 || duration !== null;
    return {
      originalStart: original,
      key: occurrenceKeyOf(original),
      startsAt,
      endsAt,
      title,
      description,
      state: cancelled ? 'cancelled' : changed ? 'changed' : 'regular',
    } satisfies SeriesOccurrence;
  });
}

/** The live (not cancelled) sessions overlapping `[from, to]`; an open bound is not applied. */
export function occurrencesInWindow(
  all: readonly SeriesOccurrence[],
  from: Date | null,
  to: Date | null
): SeriesOccurrence[] {
  return all
    .filter((o) => o.state !== 'cancelled')
    .filter((o) => {
      const end = o.endsAt ?? o.startsAt;
      if (from && end.getTime() < from.getTime()) return false;
      if (to && o.startsAt.getTime() > to.getTime()) return false;
      return true;
    })
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/** The rule as the stored jsonb reads back (pg parses jsonb into an object) - never trusted blindly. */
export function readStoredRule(raw: unknown): RecurrenceRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<RecurrenceRule>;
  if (
    !Array.isArray(r.weekdays) ||
    typeof r.intervalWeeks !== 'number' ||
    typeof r.until !== 'string'
  ) {
    return null;
  }
  return { weekdays: r.weekdays, intervalWeeks: r.intervalWeeks, until: r.until };
}
