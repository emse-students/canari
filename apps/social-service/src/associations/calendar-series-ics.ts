/**
 * A SERIES AS iCalendar (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md).
 *
 * One VEVENT carrying `RRULE`, an `EXDATE` per cancelled session and, per session an exception moved
 * or reworded, a second VEVENT with the same UID and a `RECURRENCE-ID`: the shape a phone calendar
 * already knows, so "this session only" is the calendar app's own idea too. The calendar app expands
 * the rule itself; nothing here lists sessions that were not changed.
 *
 * LOCAL TIME, NOT UTC: the rest of the feed is UTC (`ics.ts`), which would make "18:00 every Monday"
 * drift an hour at each DST change. A series is written with `TZID=Europe/Paris` and the VTIMEZONE
 * block that defines it, so the calendar app keeps 18:00 at 18:00. `UNTIL` must be UTC (RFC 5545,
 * section 3.3.10, when DTSTART has a TZID): it is the last minute of the last day, in Paris.
 *
 * The RFC 5545 text rules are `ics.ts`'s (it is a declared byte-identical copy of the client's, so it
 * is imported, never edited for this).
 */
import { formatIcsUtc, icsEndOrDefault, icsEscapeText, truncateIcsDescription } from './ics';
import {
  dateToEpochDay,
  parisInstant,
  parisWall,
  SERIES_TIME_ZONE,
  type RecurrenceRule,
} from './calendar-recurrence';
import type { SeriesChange } from './calendar-series-read';

/** The Europe/Paris definition (EU rules since 1996): both clients and servers read it the same. */
export const PARIS_VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  `TZID:${SERIES_TIME_ZONE}`,
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

const ICS_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

const two = (n: number) => String(n).padStart(2, '0');

/** `YYYYMMDDTHHmmss` of an instant, read on the Paris wall clock. */
function localStamp(instant: Date): string {
  const w = parisWall(instant);
  return `${w.year}${two(w.month)}${two(w.day)}T${two(w.hour)}${two(w.minute)}00`;
}

/** What the series VEVENT needs of its row. */
export interface SeriesIcsRow {
  id: string;
  title: string;
  /** The organisers (or the neutral label) the feed appends to every title, as `calendar-ics.util.ts` does. */
  suffix: string;
  description: string | null;
  url: string;
  startsAt: string;
  endsAt: string | null;
  recurrence: RecurrenceRule;
  seriesChanges: SeriesChange[];
}

/** The RRULE value of a rule (the end is the last minute of the last day, Paris, in UTC). */
export function rruleOf(rule: RecurrenceRule): string {
  const until = dateToEpochDay(rule.until);
  const parts = [
    'FREQ=WEEKLY',
    `INTERVAL=${rule.intervalWeeks}`,
    'WKST=MO',
    `BYDAY=${[...rule.weekdays]
      .sort((a, b) => a - b)
      .map((d) => ICS_DAYS[d - 1])
      .join(',')}`,
  ];
  if (until !== null) parts.push(`UNTIL=${formatIcsUtc(parisInstant(until, 23 * 60 + 59))}`);
  return parts.join(';');
}

/** The VEVENT lines of one series: the master and one override per changed session. */
export function seriesVeventLines(row: SeriesIcsRow, now: Date): string[] {
  const start = new Date(row.startsAt);
  const end = icsEndOrDefault(start, row.endsAt);
  const uid = `UID:${icsEscapeText(row.id)}@canari`;
  const text = (title: string, description: string | null): string[] => {
    const lines = [`SUMMARY:${icsEscapeText(`${title} - ${row.suffix}`)}`];
    if (description?.trim()) {
      lines.push(`DESCRIPTION:${icsEscapeText(truncateIcsDescription(description))}`);
    }
    lines.push(`URL:${icsEscapeText(row.url)}`);
    return lines;
  };
  const cancelled = row.seriesChanges.filter((c) => c.state === 'cancelled');
  const lines = [
    'BEGIN:VEVENT',
    uid,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART;TZID=${SERIES_TIME_ZONE}:${localStamp(start)}`,
    `DTEND;TZID=${SERIES_TIME_ZONE}:${localStamp(end)}`,
    `RRULE:${rruleOf(row.recurrence)}`,
    ...cancelled.map(
      (c) => `EXDATE;TZID=${SERIES_TIME_ZONE}:${localStamp(new Date(c.originalStart))}`
    ),
    ...text(row.title, row.description),
    'END:VEVENT',
  ];
  for (const c of row.seriesChanges.filter((x) => x.state === 'changed')) {
    const cStart = new Date(c.startsAt);
    const cEnd = icsEndOrDefault(cStart, c.endsAt);
    lines.push(
      'BEGIN:VEVENT',
      uid,
      `DTSTAMP:${formatIcsUtc(now)}`,
      `RECURRENCE-ID;TZID=${SERIES_TIME_ZONE}:${localStamp(new Date(c.originalStart))}`,
      `DTSTART;TZID=${SERIES_TIME_ZONE}:${localStamp(cStart)}`,
      `DTEND;TZID=${SERIES_TIME_ZONE}:${localStamp(cEnd)}`,
      ...text(c.title ?? row.title, c.description ?? row.description),
      'END:VEVENT'
    );
  }
  return lines;
}
