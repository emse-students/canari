import { gridHasCouple } from '$lib/grid/campusGrid.svelte';
import {
  CAMPUSES,
  FORMATIONS,
  campusLabel,
  formationLabel,
  holdsStaffPost,
  type Campus,
  type CursusEntry,
  type Formation,
  type Post,
} from '$lib/profile/miconnectProfile';
import { m } from '$lib/paraglide/messages';
import type { PickerOption } from '$lib/components/ui/picker';

/**
 * WHICH AGENDA A FEED OR AN EXPORT IS FOR (D40, docs/wiki/profiles-and-access.md): the public agenda
 * is one feed per selection, and the server REFUSES a bare anonymous one. So every surface that
 * builds a feed URL (the subscribe modal) or asks for a month to print (the PDF export) holds one of
 * these. An empty side means "any".
 */
export interface AgendaSelection {
  campus: Campus | '';
  formation: Formation | '';
}

/** Nothing chosen: not a selection, and the server refuses it. */
export const EMPTY_AGENDA_SELECTION: AgendaSelection = { campus: '', formation: '' };

/** The reader's own facts the default is read from (a `UserProfile` carries both, WP3). */
export interface AgendaReader {
  campus?: Campus | null;
  cursus?: CursusEntry[] | null;
  posts?: Post[] | null;
}

/** One formation x campus couple of a reader, the unit a space is made of. */
export interface ReaderCouple {
  formation: Formation;
  campus: Campus;
}

/**
 * The couples a reader lives in: each cursus entry on ITS campus (D6 amended 2026-12-24; an entry with
 * no campus of its own takes the account's), kept only when the grid holds the couple - a profile
 * outside the grid opens no space, so it offers no agenda either.
 */
export function readerCouples(reader: AgendaReader | null | undefined): ReaderCouple[] {
  const couples: ReaderCouple[] = [];
  for (const entry of reader?.cursus ?? []) {
    const campus = entry.campus ?? reader?.campus ?? '';
    if (campus && gridHasCouple(entry.formation, campus)) {
      couples.push({ formation: entry.formation, campus });
    }
  }
  return couples;
}

/**
 * The selection a reader starts from: the FIRST couple of their cursus - the space they live in.
 * Whatever is unknown stays empty, so a reader with no space starts with nothing (staff: their home
 * campus alone) and must choose; a default is never invented.
 */
export function defaultAgendaSelection(reader: AgendaReader | null | undefined): AgendaSelection {
  const first = readerCouples(reader)[0];
  if (first) return { campus: first.campus, formation: first.formation };
  return { campus: CAMPUSES.find((c) => c === reader?.campus) ?? '', formation: '' };
}

/** Whether the selection names at least a campus or a formation - what the server asks for. */
export function isAgendaSelected(selection: AgendaSelection): boolean {
  return selection.campus !== '' || selection.formation !== '';
}

/**
 * The campus choices - the campuses of the reader's OWN couples, plus their home campus (a staff
 * reader follows it whole), with no "any campus" once they have one (user, 2026-10-07): an agenda is
 * the one of a space, and an event across campuses reaches both through a co-organiser partnership
 * (D39). A reader with no campus keeps the lone "any".
 */
export function campusSelectOptions(reader: AgendaReader | null | undefined): PickerOption[] {
  const held = new Set<string>(readerCouples(reader).map((c) => c.campus));
  if (reader?.campus) held.add(reader.campus);
  const own = CAMPUSES.filter((c) => held.has(c)).map((c) => ({
    value: c as string,
    label: campusLabel(c),
  }));
  return own.length > 0 ? own : [{ value: '', label: m.calendar_selection_any_campus() }];
}

/**
 * The formation choices - the formations of the reader's couples (on `campus` when one is chosen);
 * staff, tied to none, get "all".
 */
export function formationSelectOptions(
  reader: AgendaReader | null | undefined,
  campus: Campus | '' = ''
): PickerOption[] {
  const own = new Set(
    readerCouples(reader)
      .filter((c) => campus === '' || c.campus === campus)
      .map((c) => c.formation)
  );
  const mine = FORMATIONS.filter((f) => own.has(f)).map((f) => ({
    value: f as string,
    label: formationLabel(f),
  }));
  return mine.length > 0 ? mine : [{ value: '', label: m.calendar_selection_any_formation() }];
}

/**
 * A STAFF reader (a post EMSE or ME, owner 2026-11-24) with a campus and no space of their own may
 * follow their OWN campus whole ("all formations"), the one thing the server signs for them (D40,
 * user 2026-10-07; `campusWideReaderCampus`). A reader with an own space keeps own-spaces, staff or
 * not; one with neither a space nor a staff post has nothing to follow.
 */
export function isCampusWideReader(reader: AgendaReader | null | undefined): boolean {
  return (
    CAMPUSES.some((c) => c === reader?.campus) &&
    holdsStaffPost(reader?.posts) &&
    defaultAgendaSelection(reader).formation === ''
  );
}

/**
 * Whether the reader has anything to subscribe to: an own space (a campus and a known formation),
 * or, for staff, their campus whole. Neither campus nor cursus - or a campus-less student - is none.
 */
export function hasAgendaSpace(reader: AgendaReader | null | undefined): boolean {
  const own = defaultAgendaSelection(reader);
  return (own.campus !== '' && own.formation !== '') || isCampusWideReader(reader);
}
