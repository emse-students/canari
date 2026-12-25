import type { Grid } from './grid';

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
 * A stand-in for `DataSource.query` that answers the three reads of `loadGrid` from {@link TEST_GRID},
 * for the specs whose fake data source has no database behind it.
 */
export async function testGridQuery(sql: string): Promise<unknown[]> {
  if (sql.includes('FROM campuses')) return TEST_GRID.campuses.map((c) => ({ ...c }));
  if (sql.includes('FROM formation_campuses')) {
    return TEST_GRID.formations.flatMap((f) =>
      f.campuses.map((campus) => ({ formation: f.slug, campus }))
    );
  }
  if (sql.includes('FROM formations')) {
    return TEST_GRID.formations.map((f) => ({ slug: f.slug, label: f.label }));
  }
  throw new Error(`testGridQuery: unexpected query ${sql}`);
}
