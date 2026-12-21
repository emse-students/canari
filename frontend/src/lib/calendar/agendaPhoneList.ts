import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import {
  eventAccentColor,
  eventCardsOnDay,
  breaksOnDay,
  type EventDayGroup,
} from '$lib/calendar/feedEvents';
import { Log } from '$lib/utils/Log';

/**
 * THE PHONE AGENDA'S PURE RULES: a week strip over a list of days that starts today (owner,
 * 2026-12-21, [agenda-phone-list-first](docs/wiki/decisions/2026-12-21/agenda-phone-list-first.md)).
 *
 * The component owns the pixels; everything that can be wrong without a screen - which Monday a
 * date belongs to, which row a tapped day scrolls to, whether a week needs more data than the
 * window holds - is here, dated explicitly so a test never asserts a wall clock.
 */

/** Local midnight of `day`, never shifted: the identity of a calendar square. */
export function squareOf(day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate());
}

/** `YYYY-MM-DD` of a local day: the stable anchor a list row carries and a scroll looks up. */
export function dayKey(day: Date): string {
  const month = String(day.getMonth() + 1).padStart(2, '0');
  const date = String(day.getDate()).padStart(2, '0');
  return `${day.getFullYear()}-${month}-${date}`;
}

/** The Monday of the week holding `day`, at local midnight (the grid is Monday-first). */
export function weekStartOf(day: Date): Date {
  const square = squareOf(day);
  const mondayIndex = (square.getDay() + 6) % 7;
  return new Date(square.getFullYear(), square.getMonth(), square.getDate() - mondayIndex);
}

/** The seven days of the week starting at `weekStart`, stepped by calendar date (DST-safe). */
export function weekDaysOf(weekStart: Date): Date[] {
  return Array.from(
    { length: 7 },
    (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i)
  );
}

/** `weekStart` moved by whole weeks (negative goes back). */
export function shiftWeek(weekStart: Date, weeks: number): Date {
  return new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7 * weeks);
}

/**
 * The month a week is TITLED with: the one its Thursday falls in (the ISO rule), so a week split
 * between two months carries the name of the one holding most of it.
 */
export function weekTitleMonth(weekStart: Date): Date {
  return new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 3);
}

/**
 * Whether the strip may go back a week: never before the week holding the window's first day,
 * because the window has no past (the past is a desktop question, owner 2026-09-20).
 */
export function canShowPreviousWeek(weekStart: Date, windowFrom: Date): boolean {
  return weekStart.getTime() > weekStartOf(windowFrom).getTime();
}

/** Whether the strip may go forward a week: the next Monday must still be inside the horizon. */
export function canShowNextWeek(weekStart: Date, horizonEnd: Date): boolean {
  return shiftWeek(weekStart, 1).getTime() <= squareOf(horizonEnd).getTime();
}

/** Whether the week reaches past what the window has loaded, so the list must ask for more. */
export function weekNeedsData(weekStart: Date, loadedTo: Date): boolean {
  const sunday = shiftWeek(weekStart, 1);
  sunday.setDate(sunday.getDate() - 1);
  return sunday.getTime() > squareOf(loadedTo).getTime();
}

/**
 * Where the list scrolls for a tapped day, and what it needs first.
 *
 *   - `load`: the day is beyond what is loaded and more can be asked for - ask, then plan again.
 *   - `scroll`: the first drawn row at or after the day (the days with nothing are not rows).
 *   - `end`: the day is past the last row and nothing more will come - the foot of the list.
 *
 * A day before the window's first day lands on its first row: the list has no past.
 */
export type ScrollPlan = { kind: 'scroll'; index: number } | { kind: 'load' } | { kind: 'end' };

export function planScrollToDay(
  groups: readonly Pick<EventDayGroup, 'date'>[],
  day: Date,
  loaded: { to: Date; complete: boolean }
): ScrollPlan {
  const target = squareOf(day).getTime();
  if (target > squareOf(loaded.to).getTime()) {
    const plan: ScrollPlan = loaded.complete ? { kind: 'end' } : { kind: 'load' };
    Log.d(`calendar.phone: day ${dayKey(day)} is past the loaded window -> ${plan.kind}`);
    return plan;
  }
  const index = groups.findIndex((group) => squareOf(group.date).getTime() >= target);
  if (index < 0) {
    Log.d(`calendar.phone: no row at or after ${dayKey(day)} in the loaded window -> end`);
    return loaded.complete ? { kind: 'end' } : { kind: 'load' };
  }
  return { kind: 'scroll', index };
}

/**
 * The list's days, guaranteed to open on `firstDay`: when nothing is on that day an EMPTY group
 * stands in for it, so the reader sees "today" and its "nothing planned" instead of a list that
 * starts days later without saying so.
 */
export function withEmptyFirstDay(groups: EventDayGroup[], firstDay: Date): EventDayGroup[] {
  const first = squareOf(firstDay);
  if (groups.length > 0 && squareOf(groups[0].date).getTime() === first.getTime()) return groups;
  return [{ date: first, day: first.getDate(), events: [] }, ...groups];
}

/** What a day of the strip shows under its number. */
export interface DayMarks {
  /** Up to `max` accent colours, one per event card (breaks excluded). */
  colours: string[];
  /** How many event cards the day holds in all. */
  count: number;
  /** A no-course or vacation entry covers the day. */
  isBreak: boolean;
}

/** The colours, the count and the break flag of one dated day. */
export function dayMarks(events: AssociationCalendarFeedEvent[], day: Date, max = 3): DayMarks {
  const cards = eventCardsOnDay(events, day, day.getDate());
  return {
    colours: cards.slice(0, max).map((event) => eventAccentColor(event)),
    count: cards.length,
    isBreak: breaksOnDay(events, day, day.getDate()).length > 0,
  };
}

/**
 * "Lundi 8 mars": the day header of a list, first letter up. One implementation for the phone
 * list and the desktop "A venir" column, which wrote the same three lines twice.
 */
export function dayHeadingLabel(day: Date, localeTag: string): string {
  const label = new Intl.DateTimeFormat(localeTag, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(day);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** A month as one number, so two months compare without building dates. */
function monthIndex(day: Date): number {
  return day.getFullYear() * 12 + day.getMonth();
}

/** The month sheet may go back only as far as the month holding the window's first day. */
export function canShowPreviousMonth(month: Date, windowFrom: Date): boolean {
  return monthIndex(month) > monthIndex(windowFrom);
}

/** The month sheet may go forward only as far as the month holding the horizon's last day. */
export function canShowNextMonth(month: Date, horizonEnd: Date): boolean {
  return monthIndex(month) < monthIndex(horizonEnd);
}

/** The last day of `month`'s month: what the window must have loaded for the sheet to be true. */
export function monthEndOf(month: Date): Date {
  return new Date(month.getFullYear(), month.getMonth() + 1, 0);
}
