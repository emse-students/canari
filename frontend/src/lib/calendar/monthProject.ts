import { DEFAULT_EXPORT_OPTIONS, type CalendarExportOptions } from '$lib/utils/calendarExport';
import { eventOwners } from '$lib/calendar/feedEvents';
import { eventKey } from '$lib/calendar/eventKey';
import { sha256HexOfText } from '$lib/utils/sha256Hex';
import type { AssociationCalendarFeedEvent } from '$lib/associations/api';
import {
  CAMPUSES,
  FORMATIONS,
  campusLabel,
  formationLabel,
  type Campus,
  type Formation,
} from '$lib/profile/miconnectProfile';
import { m } from '$lib/paraglide/messages';
import { refusalCode } from '$lib/utils/apiRefusal';

/**
 * A MONTH OF THE AGENDA AS A SAVED PROJECT (owner, 2026-12-01), the pure half of the export page:
 * what a month key is, which of the page's options a month stores, and the two fingerprints that
 * let the editor say the published sheet is older than the saved settings or the live events.
 * docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it freezes
 * two files".
 */

/** Every setting a month stores: the export page's options minus the photo, which is a media id. */
export type SheetSettings = Required<Omit<CalendarExportOptions, 'bgDataUrl'>>;

/** The keys of {@link SheetSettings}, in the order the defaults list them. */
const SHEET_SETTING_KEYS = Object.keys(DEFAULT_EXPORT_OPTIONS) as Array<keyof SheetSettings>;

/** `2026-12` for any day of December 2026, in the reader's own calendar. */
export function monthKeyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** The first day of the month `key` names, or null for anything that is not `YYYY-MM`. */
export function dateOfMonthKey(key: string): Date | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : null;
}

/** The settings `opts` holds, every key present and nothing else (the photo stays out). */
export function sheetSettingsOf(opts: CalendarExportOptions): SheetSettings {
  const full = { ...DEFAULT_EXPORT_OPTIONS, ...opts };
  return Object.fromEntries(SHEET_SETTING_KEYS.map((k) => [k, full[k]])) as SheetSettings;
}

/** Whether two settings draw the same sheet (a colour compared without its case). */
export function sameSettings(a: SheetSettings, b: SheetSettings): boolean {
  return SHEET_SETTING_KEYS.every((k) => {
    const x = a[k];
    const y = b[k];
    return typeof x === 'string' && typeof y === 'string'
      ? x.toLowerCase() === y.toLowerCase()
      : x === y;
  });
}

/**
 * Fingerprint of what the SAVED settings and photo draw: the same input on every device, so the one
 * stored at publish time and the one recomputed when the editor reopens compare.
 */
export async function settingsFingerprint(
  settings: SheetSettings,
  photoMediaId: string | null
): Promise<string> {
  const canonical = SHEET_SETTING_KEYS.map((k) => {
    const v = settings[k];
    return [k, typeof v === 'string' ? v.toLowerCase() : v];
  });
  return sha256HexOfText(JSON.stringify({ v: 1, settings: canonical, photoMediaId }));
}

/**
 * Fingerprint of the events a month's sheet draws: what `buildCalendarHtml` reads of each (its
 * title, its times, its kind and presentation, its organisers' names, colours and logos), sorted by
 * id. A field the sheet does not draw (a description, a signature, a validator) is left out, so
 * editing it does not call the published sheet old.
 */
export async function eventsFingerprint(
  month: string,
  events: readonly AssociationCalendarFeedEvent[]
): Promise<string> {
  const drawn = [...events]
    .sort((a, b) => {
      const ka = eventKey(a);
      const kb = eventKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    })
    .map((ev) => [
      eventKey(ev),
      ev.title,
      ev.startsAt,
      ev.endsAt,
      ev.kind,
      ev.presentation,
      ev.neutralEventColor ?? null,
      eventOwners(ev).map((o) => [o.associationId, o.name, o.color, o.logoUrl]),
    ]);
  return sha256HexOfText(JSON.stringify({ v: 1, month, events: drawn }));
}

/** What a published month's files are older than, if anything. */
export interface PublicationStaleness {
  /** The saved settings or photo changed since the files were rendered. */
  settings: boolean;
  /** An event the sheet draws changed, appeared or went since the files were rendered. */
  events: boolean;
}

/**
 * Compares what was published with what is saved and live now. Both sides are fingerprints
 * computed by the functions above, so a sheet published and reopened unchanged reads current.
 */
export function publicationStaleness(
  published: { settingsFingerprint: string; eventsFingerprint: string },
  now: { settingsFingerprint: string; eventsFingerprint: string }
): PublicationStaleness {
  return {
    settings: published.settingsFingerprint !== now.settingsFingerprint,
    events: published.eventsFingerprint !== now.eventsFingerprint,
  };
}

/** Where a save takes the photo from - the server copies, the client never names a media id. */
export type PhotoSource = 'current' | 'none' | string;

/**
 * The photo source of a save, from what the editor shows: the month's own photo (`current`), none,
 * or the pre-filled photo of an earlier month (that month's key), for a month never saved.
 */
export function photoSourceOf(editorPhoto: {
  mediaId: string | null;
  fromMonth: string | null;
}): PhotoSource {
  if (editorPhoto.mediaId === null) return 'none';
  return editorPhoto.fromMonth ?? 'current';
}

/**
 * A space named for a reader: `ICM · Saint-Etienne`. A campus or formation this client does not
 * know is shown as the server wrote it rather than dropped - the sheet exists, so it is offered.
 */
export function monthSpaceLabel(space: { formation: string; campus: string }): string {
  const formation = (FORMATIONS as readonly string[]).includes(space.formation)
    ? formationLabel(space.formation as Formation)
    : space.formation;
  const campus = (CAMPUSES as readonly string[]).includes(space.campus)
    ? campusLabel(space.campus as Campus)
    : space.campus;
  return m.calendar_month_space_label({ formation, campus });
}

/** The stable key of a set of spaces: sorted ids joined, so two orders of one set compare equal. */
export function keyOfSpaces(ids: readonly string[]): string {
  return [...new Set(ids)].sort().join(',');
}

/** Several spaces named for a reader, in one line: `ICM · Saint-Etienne, FISE · Gardanne`. */
export function monthSpacesLabel(
  spaces: ReadonlyArray<{ formation: string; campus: string }>
): string {
  return spaces.map(monthSpaceLabel).join(', ');
}

/**
 * The sheets a save would replace, named for the warning: the spaces of each, and `(live)` when
 * its publication goes with it. One line per save, `; `-separated.
 */
export function absorbedSheetsLabel(
  absorbed: ReadonlyArray<{
    spaces: ReadonlyArray<{ formation: string; campus: string }>;
    published: boolean;
  }>
): string {
  return absorbed
    .map(
      (a) =>
        monthSpacesLabel(a.spaces) + (a.published ? ` (${m.calendar_month_absorbs_live()})` : '')
    )
    .join('; ');
}

/**
 * The sentence of a refused month write: the refusal a multi-space month adds gets its own words
 * (decided from the error's CODE, never its prose), anything else the caller's generic line.
 */
export function monthWriteFailureText(err: unknown, generic: string): string {
  const code = refusalCode(err);
  if (code === 'CALENDAR_MONTH_SPACES_NOT_SAVED') return m.calendar_month_spaces_not_saved();
  return generic;
}
