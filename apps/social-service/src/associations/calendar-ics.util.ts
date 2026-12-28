import { buildIcsDocument, type IcsEvent } from './ics';
import { readStoredRule, type RecurrenceRule } from './calendar-recurrence';
import type { SeriesChange } from './calendar-series-read';
import { PARIS_VTIMEZONE, seriesVeventLines } from './calendar-series-ics';
import { isNeutralEvent, NEUTRAL_EVENT_LABEL } from './event-presentation';

/** One aggregated agenda row as the feed query returns it. */
export type AggregatedCalendarIcsRow = {
  id: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  associationName: string;
  associationSlug: string;
  /** The accepted co-organisers, in display order (D39); absent on a single-owner row. */
  coOwners?: Array<{ name: string }>;
  /** `neutral` names "Campus" and links the agenda, never the owner (`event-presentation.ts`). */
  presentation?: string;
  /** The series rule when this row is a series served `raw` (`calendar-series-read.ts`). */
  recurrence?: RecurrenceRule | null;
  /** What the association changed in the series: the EXDATE and RECURRENCE-ID of the export. */
  seriesChanges?: SeriesChange[];
};

/**
 * The organisers as ONE summary suffix - the SAME rule as the client's `organisersLabel`: the name
 * alone, `A + B` for two, `A + N autres` from three on (up to four associations may run an event).
 * An entry in a subscriber's calendar named only the owner and hid up to three co-organisers.
 * French because the feed is anonymous and carries no locale, like the rest of this file's output.
 */
export function organisersSummary(owners: string[]): string {
  if (owners.length <= 2) return owners.join(' + ');
  return `${owners[0]} + ${owners.length - 1} autres`;
}

/**
 * Builds a VCALENDAR (UTC) for aggregated association agenda rows.
 * `frontendBaseUrl` is used for per-event URL (association page).
 *
 * Every RFC 5545 decision is in `ics.ts`, which the client carries a byte-identical copy of: a
 * feed someone subscribes to here and a file they export there must describe the same evening.
 * What is decided HERE is only what an aggregated feed adds - the association's name in the
 * summary, since a subscriber sees every association at once and a bare title says whose it is.
 */
export function buildAggregatedCalendarIcs(
  rows: AggregatedCalendarIcsRow[],
  opts: { frontendBaseUrl: string }
): string {
  const base = opts.frontendBaseUrl.replace(/\/+$/, '');
  // A neutral row reaches here already masked (no owner fields); it is named by its label and
  // points at the agenda, never at an association page.
  const suffixOf = (r: AggregatedCalendarIcsRow) =>
    isNeutralEvent(r)
      ? NEUTRAL_EVENT_LABEL
      : organisersSummary(
          [r.associationName, ...(r.coOwners ?? []).map((co) => co.name)].filter(
            (n) => n.trim() !== ''
          )
        );
  const urlOf = (r: AggregatedCalendarIcsRow) =>
    isNeutralEvent(r)
      ? `${base}/calendar`
      : `${base}/associations/${encodeURIComponent(r.associationSlug)}`;

  const series: string[][] = [];
  const events: IcsEvent[] = [];
  const now = new Date();
  for (const r of rows) {
    const rule = readStoredRule(r.recurrence);
    if (rule) {
      series.push(
        seriesVeventLines(
          {
            id: r.id,
            title: r.title,
            suffix: suffixOf(r),
            description: r.description,
            url: urlOf(r),
            startsAt: r.startsAt,
            endsAt: r.endsAt,
            recurrence: rule,
            seriesChanges: r.seriesChanges ?? [],
          },
          now
        )
      );
      continue;
    }
    events.push({
      uid: r.id,
      summary: `${r.title} - ${suffixOf(r)}`,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      description: r.description,
      url: urlOf(r),
    });
  }
  const body = buildIcsDocument(events);
  if (series.length === 0) return body;
  // The series are spliced in before the closing line, with the zone they are written in.
  const end = 'END:VCALENDAR';
  return `${body.slice(0, body.lastIndexOf(end))}${[...PARIS_VTIMEZONE, ...series.flat()].join('\r\n')}\r\n${end}`;
}
