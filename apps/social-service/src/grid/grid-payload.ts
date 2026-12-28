// The grid's DOCUMENT: the types and the one function that shapes what Canari publishes. Free of every
// framework import on purpose, so the parity test (.github/scripts/tests/campus-grid-parity.test.mjs) can
// load THIS file under bun and feed the real output through MiConnect's expressions.

/** One campus of the grid: its slug is what profiles and rules store, its label what people read. */
export interface GridCampus {
  slug: string;
  label: string;
}

/** One formation, with the slugs of the campuses it is attached to (its couples). */
export interface GridFormation {
  slug: string;
  label: string;
  campuses: string[];
}

/**
 * THE CAMPUS AND FORMATION GRID (WP-D1b, owner 2026-12-24): campuses, formations and the couples
 * between them, read from the database (`campuses`, `formations`, `formation_campuses`). It replaces
 * the `SPACE_FORMATIONS` / `SPACE_CAMPUSES` constants: nothing in the code names a campus or a
 * formation any more.
 */
export interface Grid {
  campuses: GridCampus[];
  formations: GridFormation[];
}

/** How long a client may keep the public grid: an admin's edit reaches every reader within it. */
export const GRID_CACHE_CONTROL = 'public, max-age=60';

/** The public payload of `GET /api/public/campus-grid`, served to the app AND pushed into MiConnect (parity test). */
export function publicGridPayload(grid: Grid): Grid {
  return {
    campuses: grid.campuses.map((c) => ({ slug: c.slug, label: c.label })),
    formations: grid.formations.map((f) => ({
      slug: f.slug,
      label: f.label,
      campuses: [...f.campuses],
    })),
  };
}
