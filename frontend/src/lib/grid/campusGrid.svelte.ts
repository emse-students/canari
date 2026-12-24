import { Log } from '$lib/utils/Log';
import { socialUrl } from '$lib/utils/apiUrl';
import { m } from '$lib/paraglide/messages';

/**
 * THE CAMPUS AND FORMATION GRID, as data (WP-D1b, owner 2026-12-24). The campuses, the formations and
 * which campuses each formation is attached to are rows the platform admin edits, no longer lists in the
 * code. Every picker, label and filter of the app reads THIS module; the server's twin is
 * `social-service` `grid/grid.ts`, and MiConnect's enrolment reads the same public answer.
 *
 * `CAMPUSES` and `FORMATIONS` are reactive arrays of slugs, mutated in place (never reassigned) so a
 * component that reads them in a template or a `$derived` re-renders when the grid arrives or changes.
 * They are empty until the grid is known: the last answer is kept on the device (a public, personal-data
 * free list) and applied at once, then the server's answer replaces it. A failed read keeps what is held
 * and says so in the log; there is no list written in this app to fall back on.
 */

/** One campus as the public route serves it. */
export interface GridCampus {
  slug: string;
  label: string;
}

/** One formation, with the campuses it is attached to (it may span several). */
export interface GridFormation {
  slug: string;
  label: string;
  campuses: string[];
}

/** The payload of `GET /api/public/campus-grid`. */
export interface CampusGrid {
  campuses: GridCampus[];
  formations: GridFormation[];
}

const CACHE_KEY = 'canari.campus-grid.v1';

/** The campus slugs, in the admin's order. Reactive; mutated in place. */
export const CAMPUSES: string[] = $state([]);
/** The formation slugs, in the admin's order. Reactive; mutated in place. */
export const FORMATIONS: string[] = $state([]);

const held: { grid: CampusGrid } = $state({ grid: { campuses: [], formations: [] } });

/** The grid the app holds right now. */
export function currentGrid(): CampusGrid {
  return held.grid;
}

/** Whether a grid has been applied (cached or fetched): an empty app grid means "not known yet". */
export function gridKnown(): boolean {
  return held.grid.campuses.length > 0;
}

/** Shape check of a payload: a cached or fetched value that is not a grid is refused, not applied. */
export function isCampusGrid(value: unknown): value is CampusGrid {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const text = (x: unknown) =>
    !!x &&
    typeof x === 'object' &&
    typeof (x as { slug?: unknown }).slug === 'string' &&
    typeof (x as { label?: unknown }).label === 'string';
  return (
    Array.isArray(v.campuses) &&
    v.campuses.every(text) &&
    Array.isArray(v.formations) &&
    v.formations.every(
      (f) =>
        text(f) &&
        Array.isArray((f as GridFormation).campuses) &&
        (f as GridFormation).campuses.every((c) => typeof c === 'string')
    )
  );
}

/** Makes `grid` the one the app reads, replacing the reactive arrays' content. */
export function applyCampusGrid(grid: CampusGrid): void {
  Log.d(
    'campusGrid',
    `applied ${grid.campuses.length} campus(es), ${grid.formations.length} formation(s)`
  );
  held.grid = grid;
  CAMPUSES.splice(0, CAMPUSES.length, ...grid.campuses.map((c) => c.slug));
  FORMATIONS.splice(0, FORMATIONS.length, ...grid.formations.map((f) => f.slug));
}

/** The formations attached to `campus`, in the admin's order. */
export function formationsOfCampus(campus: string): string[] {
  return held.grid.formations.filter((f) => f.campuses.includes(campus)).map((f) => f.slug);
}

/** Whether the couple exists in the grid the app holds. */
export function gridHasCouple(formation: string, campus: string): boolean {
  return held.grid.formations.some((f) => f.slug === formation && f.campuses.includes(campus));
}

/** The admin-set name of a campus; the slug itself while the grid does not know it. */
export function gridCampusLabel(campus: string): string {
  return held.grid.campuses.find((c) => c.slug === campus)?.label ?? campus;
}

/**
 * The name of a formation in the reader's language: a KNOWN slug has a Paraglide message ("Autre" is
 * "Other" in English), any other slug the admin-set label of the grid, and the slug itself while the grid
 * does not know it. A message only ever translates a name the grid still holds.
 */
export function gridFormationLabel(formation: string): string {
  const known = held.grid.formations.find((f) => f.slug === formation);
  if (known && formation === 'Autre') return m.grid_formation_label_autre();
  return known?.label ?? formation;
}

/** Applies the grid the device kept from the last answer, if it still reads as a grid. */
export function applyCachedCampusGrid(): void {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!isCampusGrid(parsed)) {
      Log.w('campusGrid', 'the kept grid is not a grid: dropped');
      localStorage.removeItem(CACHE_KEY);
      return;
    }
    applyCampusGrid(parsed);
  } catch (e) {
    Log.w('campusGrid', 'the kept grid could not be read', e);
  }
}

let inFlight: Promise<void> | null = null;

/**
 * Reads the grid from the server and applies it, once at a time. A transport failure or an answer
 * that is not a grid keeps what is held (the cached copy) and is logged, never silent.
 */
export function refreshCampusGrid(fetchImpl: typeof fetch = fetch): Promise<void> {
  if (inFlight) return inFlight;
  Log.d('campusGrid', 'refresh');
  inFlight = (async () => {
    try {
      const res = await fetchImpl(`${socialUrl()}/api/public/campus-grid`);
      if (!res.ok) {
        Log.w('campusGrid', `the server answered ${res.status}: keeping the held grid`);
        return;
      }
      const body: unknown = await res.json();
      if (!isCampusGrid(body)) {
        Log.w('campusGrid', 'the answer is not a grid: keeping the held grid');
        return;
      }
      applyCampusGrid(body);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(body));
      } catch (e) {
        Log.w('campusGrid', 'the grid could not be kept on the device', e);
      }
    } catch (e) {
      Log.w('campusGrid', 'the grid could not be read: keeping the held grid', e);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** App start: the kept grid first (synchronous), then the server's answer. */
export function startCampusGrid(): void {
  applyCachedCampusGrid();
  void refreshCampusGrid();
}
