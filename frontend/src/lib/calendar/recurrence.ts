import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { localizedWeekdays } from './monthGrid';

/**
 * RECURRING EVENTS, THE FORM'S HALF (owner, 2026-12-24;
 * docs/wiki/frontend/modules/calendar-recurrence.md). The server owns the rule, its validation and
 * its expansion (`calendar-recurrence.ts` in social-service); this file only turns what the form
 * holds into the rule the server stores, and a stored rule into words.
 *
 * Weekdays are ISO numbers (1 = Monday ... 7 = Sunday), like the server's, so no mapping hides
 * between the two.
 */

/** The rule as the server stores and serves it. `until` is a `YYYY-MM-DD` date, inclusive. */
export interface RecurrenceRule {
  weekdays: number[];
  intervalWeeks: number;
  until: string;
}

/** What the form holds while the author edits the repetition. */
export interface RecurrenceDraft {
  enabled: boolean;
  weekdays: number[];
  intervalWeeks: number;
  /** `YYYY-MM-DD`, empty until chosen. */
  until: string;
  /** The event already is a series: switching it off must SEND `null`, never stay silent. */
  stored: boolean;
}

/** The "every N weeks" steps the form offers (the server allows up to 12). */
export const INTERVAL_CHOICES = [1, 2, 3, 4] as const;

const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` of a local date. */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of the local date a `datetime-local` value names. */
export function isoWeekdayOf(start: string): number | null {
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return null;
  return d.getDay() === 0 ? 7 : d.getDay();
}

/**
 * THE END DATE PROPOSED BY DEFAULT: the end of the school year (owner, 2026-12-24) - 30 June, of this
 * year while it is still before July, otherwise of the next. The author may change it; it is never
 * empty, and a series with no end does not exist.
 */
export function defaultSeriesEnd(from: Date): string {
  const year = from.getMonth() >= 6 ? from.getFullYear() + 1 : from.getFullYear();
  return `${year}-06-30`;
}

/** A form with no repetition: the draft a NEW event opens with. */
export function blankRecurrenceDraft(): RecurrenceDraft {
  return { enabled: false, weekdays: [], intervalWeeks: 1, until: '', stored: false };
}

/** The draft an existing event opens with: its stored rule, or none. */
export function recurrenceDraftFrom(rule: RecurrenceRule | null | undefined): RecurrenceDraft {
  if (!rule) return blankRecurrenceDraft();
  return {
    enabled: true,
    weekdays: [...rule.weekdays].sort((a, b) => a - b),
    intervalWeeks: rule.intervalWeeks,
    until: rule.until,
    stored: true,
  };
}

/**
 * Switching "Repeat" on: the weekday of the start is ticked and the end proposed. Idempotent on a
 * draft that already holds a choice (a second tap never erases what was typed).
 */
export function enableRecurrence(draft: RecurrenceDraft, start: string): RecurrenceDraft {
  const wd = isoWeekdayOf(start);
  const from = new Date(start);
  Log.d('recurrence', `enabled on ${start}`);
  return {
    enabled: true,
    stored: draft.stored,
    intervalWeeks: draft.intervalWeeks,
    weekdays: draft.weekdays.length > 0 ? draft.weekdays : wd ? [wd] : [],
    until: draft.until || (Number.isNaN(from.getTime()) ? '' : defaultSeriesEnd(from)),
  };
}

/** The refusal the form shows before sending, or `null` when the repetition is sendable. */
export function recurrenceRefusal(draft: RecurrenceDraft, start: string): (() => string) | null {
  if (!draft.enabled) return null;
  if (draft.weekdays.length === 0) return m.calendar_recurrence_error_weekdays;
  const wd = isoWeekdayOf(start);
  if (wd !== null && !draft.weekdays.includes(wd)) {
    return m.calendar_recurrence_error_start_weekday;
  }
  if (!draft.until) return m.calendar_recurrence_error_until_required;
  const first = new Date(start);
  if (!Number.isNaN(first.getTime()) && draft.until < localDate(first)) {
    return m.calendar_recurrence_error_until_before_start;
  }
  return null;
}

/** The rule a payload carries, or `null` when the form does not repeat. */
export function recurrencePayload(draft: RecurrenceDraft): RecurrenceRule | null {
  if (!draft.enabled) return null;
  return {
    weekdays: [...draft.weekdays].sort((a, b) => a - b),
    intervalWeeks: draft.intervalWeeks,
    until: draft.until,
  };
}

/**
 * The rule in words for a card or a detail: "Tous les lundis, jusqu'au 30 juin" or "Un mercredi sur
 * deux ...". The weekday names come from `Intl`, the frame from Paraglide.
 */
export function describeRecurrence(rule: RecurrenceRule, locale: string): string {
  const names = localizedWeekdays(locale, 'long');
  const days = [...rule.weekdays]
    .sort((a, b) => a - b)
    .map((d) => names[d - 1].toLowerCase())
    .join(', ');
  const until = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(
    new Date(`${rule.until}T12:00:00`)
  );
  return rule.intervalWeeks === 1
    ? m.calendar_recurrence_summary_weekly({ days, until })
    : m.calendar_recurrence_summary_every({ days, weeks: rule.intervalWeeks, until });
}
