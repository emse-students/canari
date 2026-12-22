/**
 * THE PURE PART OF THE TIMETABLE VIEWS: days, weeks, months, the overlap columns of a day, the
 * window a read asks for, and what is recognised about a pasted link. No DOM, no network, no clock
 * read (the callers pass `now`), so every rule here is asserted by `timetableLogic.test.ts`.
 *
 * All dates are LOCAL wall-clock dates: a lesson belongs to the day it is on for the person looking.
 */
import { intlLocale } from '$lib/utils/intlLocale';
import type { LinkRead, TimetableEvent, TimetableLinkView } from './api';
import { PAST_KEEP_DAYS, pastEdgeOf } from './personalLayer';

const DAY_MS = 86_400_000;

/** A lesson ready to draw: dates parsed, its link's colour and name attached. */
export interface CalEvent {
  /** Unique across links and occurrences. */
  key: string;
  linkId: string;
  linkName: string;
  color: string;
  uid: string;
  /** The occurrence key of the session: see `TimetableEvent.occ`. */
  occ: string | null;
  title: string;
  allDay: boolean;
  start: Date;
  /** For an all-day event the first day AFTER it (the ICS convention). */
  end: Date;
  room: string | null;
  description: string | null;
  teacher: string | null;
}

/** The colours a link is offered. Data, chosen by the person; the views tint them with the tokens. */
export const LINK_PALETTE = [
  '#2f6fed',
  '#1a7f5a',
  '#c0392b',
  '#d98a00',
  '#8e44ad',
  '#0f8b9d',
  '#d6336c',
  '#5c6b7a',
] as const;

/** Where the school portal's links live: the one host the section recognises. */
const EMSE_PORTAL_HOST = 'portail.emse.fr';

/** Local midnight of the day holding `d`. */
export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** `d` moved by `n` days, keeping the wall-clock time (a daylight change does not shift it). */
export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
}

/** `YYYY-MM-DD` of a local day. */
export function dayKey(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function sameDay(a: Date, b: Date): boolean {
  return dayKey(a) === dayKey(b);
}

/** The Monday of the week holding `d`, at local midnight. */
export function startOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const back = (day.getDay() + 6) % 7;
  return addDays(day, -back);
}

/** The seven days of the week holding `d`, Monday first. */
export function weekDays(d: Date): Date[] {
  const monday = startOfWeek(d);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** The weeks a month view draws (Monday first): every week touching the month. */
export function monthGrid(anchor: Date): Date[][] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const weeks: Date[][] = [];
  for (let monday = startOfWeek(first); monday <= last; monday = addDays(monday, 7)) {
    weeks.push(weekDays(monday));
  }
  return weeks;
}

/** A `YYYY-MM-DD` as a local midnight (an all-day event's own date), or null. */
function localDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function parseWhen(value: string, allDay: boolean): Date | null {
  const d = allDay ? localDate(value) : new Date(value);
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/**
 * The lessons of a read, with their link's colour and name, HIDDEN LINKS LEFT OUT ("Mes liens"),
 * sorted by start. A lesson whose dates do not parse is dropped (the server only sends valid ones).
 */
export function toCalEvents(
  reads: readonly LinkRead[],
  links: readonly TimetableLinkView[]
): CalEvent[] {
  const byId = new Map(links.map((l) => [l.id, l]));
  const out: CalEvent[] = [];
  for (const read of reads) {
    const link = byId.get(read.linkId);
    if (!link || link.hidden) continue;
    read.events.forEach((e: TimetableEvent, i) => {
      const start = parseWhen(e.start, e.allDay);
      const end = parseWhen(e.end, e.allDay);
      if (!start || !end) return;
      out.push({
        key: `${link.id}:${e.uid}:${e.start}:${i}`,
        linkId: link.id,
        linkName: link.name,
        color: link.color,
        uid: e.uid,
        occ: e.occ ?? null,
        title: e.title,
        allDay: e.allDay,
        start,
        end,
        room: e.room,
        description: e.description,
        teacher: e.teacher,
      });
    });
  }
  return out.sort(
    (a, b) => a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title)
  );
}

/** Whether `e` touches the local day `day` (a zero-length lesson counts on the day it starts). */
export function touchesDay(e: CalEvent, day: Date): boolean {
  const from = startOfDay(day).getTime();
  const to = from + DAY_MS;
  if (e.allDay) return e.start.getTime() < to && e.end.getTime() > from;
  if (e.end.getTime() <= e.start.getTime())
    return e.start.getTime() >= from && e.start.getTime() < to;
  return e.start.getTime() < to && e.end.getTime() > from;
}

/** The events of one day: all-day first, then by start. */
export function eventsOnDay(events: readonly CalEvent[], day: Date): CalEvent[] {
  return events
    .filter((e) => touchesDay(e, day))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime());
}

/** One timed event placed in a day column: minutes from midnight, and its overlap column. */
export interface PlacedEvent {
  event: CalEvent;
  /** Minutes from the day's midnight, clipped to the day. */
  startMin: number;
  endMin: number;
  /** 0-based column among the events it overlaps, and how many columns that group needs. */
  column: number;
  columns: number;
}

/** The shortest a block is drawn, in minutes, so a zero-length lesson stays visible and tappable. */
const MIN_BLOCK_MINUTES = 20;

/**
 * Places the timed events of a day in overlap columns: events that overlap in time share a group,
 * and inside a group each takes the first free column, so two simultaneous lessons sit side by side
 * and a later one that no longer overlaps takes the full width again.
 */
export function layoutDay(events: readonly CalEvent[], day: Date): PlacedEvent[] {
  const dayStart = startOfDay(day).getTime();
  const items = events
    .filter((e) => !e.allDay && touchesDay(e, day))
    .map((event) => {
      const startMin = Math.max(0, Math.round((event.start.getTime() - dayStart) / 60_000));
      const rawEnd = Math.min(1440, Math.round((event.end.getTime() - dayStart) / 60_000));
      return { event, startMin, endMin: Math.max(rawEnd, startMin + MIN_BLOCK_MINUTES) };
    })
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  const placed: PlacedEvent[] = [];
  let group: PlacedEvent[] = [];
  let groupEnd = -1;
  let columnEnds: number[] = [];
  const closeGroup = (): void => {
    for (const p of group) p.columns = columnEnds.length;
    placed.push(...group);
    group = [];
    columnEnds = [];
    groupEnd = -1;
  };
  for (const it of items) {
    if (group.length > 0 && it.startMin >= groupEnd) closeGroup();
    let column = columnEnds.findIndex((end) => end <= it.startMin);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(it.endMin);
    } else columnEnds[column] = it.endMin;
    groupEnd = Math.max(groupEnd, it.endMin);
    group.push({ ...it, column, columns: 1 });
  }
  closeGroup();
  return placed;
}

/** The hours an hourly grid draws: 8h-19h at least, widened to hold every event of the days. */
export function hourBounds(placed: readonly PlacedEvent[]): { first: number; last: number } {
  let first = 8;
  let last = 19;
  for (const p of placed) {
    first = Math.min(first, Math.floor(p.startMin / 60));
    last = Math.max(last, Math.ceil(p.endMin / 60));
  }
  return { first: Math.max(0, first), last: Math.min(24, last) };
}

/** Minutes from midnight of `now`, for the now-line. */
export function minutesOfDay(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

/**
 * The window one read asks for around `anchor`: {@link PAST_KEEP_DAYS} (62) days back - the same edge
 * the personal layer ages its entries at - and 183 ahead (245, under the server's
 * 400). Navigating outside it asks for a new one centred there.
 */
export function readWindow(anchor: Date): { from: Date; to: Date } {
  // ONE CONVENTION, UTC days, for both edges: `from` is the layer's age-out edge (`pastEdgeOf`).
  const from = pastEdgeOf(anchor.getTime());
  return { from: new Date(from), to: new Date(from + (PAST_KEEP_DAYS + 183) * 86_400_000) };
}

/** Whether `[from, to)` lies inside a read's window. */
export function windowCovers(
  read: { from: string; to: string } | null,
  from: Date,
  to: Date
): boolean {
  return (
    read !== null &&
    new Date(read.from).getTime() <= from.getTime() &&
    new Date(read.to).getTime() >= to.getTime()
  );
}

/** The https form of a pasted link: `webcal://` and `webcals://` mean https. */
export function toHttpsLink(raw: string): string {
  return raw.trim().replace(/^webcals?:\/\//i, 'https://');
}

/** Whether a pasted link is the school portal's (so the name can be suggested). */
export function isEmsePortalLink(raw: string): boolean {
  try {
    return new URL(toHttpsLink(raw)).hostname.toLowerCase() === EMSE_PORTAL_HOST;
  } catch {
    return false;
  }
}

/** A long date for a header ("lundi 9 novembre"). */
export function formatDayLong(d: Date): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(d);
}

/** "9 - 15 novembre 2026" style title of a week. */
export function formatWeekTitle(days: readonly Date[]): string {
  const loc = intlLocale();
  const a = days[0];
  const b = days[days.length - 1];
  const month = (d: Date): string => new Intl.DateTimeFormat(loc, { month: 'long' }).format(d);
  const year = b.getFullYear();
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()} - ${b.getDate()} ${month(b)} ${year}`
    : `${a.getDate()} ${month(a)} - ${b.getDate()} ${month(b)} ${year}`;
}

/** "novembre 2026". */
export function formatMonthTitle(d: Date): string {
  return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(d);
}

/** "08:00". */
export function formatTime(d: Date): string {
  return new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit' }).format(d);
}

/** The views the page can show; the step below depends on which one is on screen. */
export type TimetableView = 'week' | 'month' | 'day' | 'list';

/**
 * Where the previous / next arrows take the anchor. EVERY view but the month moves by ONE WEEK
 * (7 days), the phone's Jour included: the selected day moves by 7, so the same weekday stays
 * selected (owner, 2026-12-21). The month view moves by one calendar month, to its first day.
 */
export function stepAnchor(view: TimetableView, anchor: Date, direction: 1 | -1): Date {
  if (view === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
  return addDays(anchor, 7 * direction);
}
