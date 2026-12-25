import type { Grid } from './grid';
import type { GridService } from './grid.service';

/**
 * The grid a unit spec reads: the SIX couples the owner kept on 2026-12-24 (saint-etienne: ICM, FISA,
 * PDIS, Autre; gardanne: ISMIN, Autre). Specs that need another shape build their own `Grid`.
 */
export const TEST_GRID: Grid = {
  campuses: [
    { slug: 'saint-etienne', label: 'Saint-Étienne' },
    { slug: 'gardanne', label: 'Gardanne' },
  ],
  formations: [
    { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne'] },
    { slug: 'ISMIN', label: 'ISMIN', campuses: ['gardanne'] },
    { slug: 'FISA', label: 'FISA', campuses: ['saint-etienne'] },
    { slug: 'PDIS', label: 'PDIS', campuses: ['saint-etienne'] },
    { slug: 'Autre', label: 'Autre', campuses: ['saint-etienne', 'gardanne'] },
  ],
};

/**
 * Every pair, FIVE formations x TWO campuses: what an integration spec seeds when it wants the whole
 * old rectangle (the tables hold the ten pairs until migration 248 removes four).
 */
export const FULL_GRID: Grid = {
  ...TEST_GRID,
  formations: TEST_GRID.formations.map((f) => ({
    ...f,
    campuses: TEST_GRID.campuses.map((c) => c.slug),
  })),
};

/** A `GridService` stand-in for a controller spec: `read` answers {@link TEST_GRID}. */
export function testGridService(grid: Grid = TEST_GRID): GridService {
  return { read: async () => grid } as unknown as GridService;
}

/** The six-couple grid as the `Grid` a pure function takes (alias for readability in specs). */
export const sixCouples = TEST_GRID;
