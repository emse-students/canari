/**
 * THE GRID IN A UNIT TEST (WP-D1b): campuses and formations are data the app reads from the server,
 * so a test that renders a picker or a label needs a grid. Every test starts with the six couples the
 * owner kept on 2026-12-24 (saint-etienne: ICM, FISA, PDIS, Autre; gardanne: ISMIN, Autre); a test of
 * the grid itself applies its own.
 */
import { beforeEach } from 'vitest';
import { applyCampusGrid, type CampusGrid } from '$lib/grid/campusGrid.svelte';

export const TEST_CAMPUS_GRID: CampusGrid = {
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

beforeEach(() => {
  applyCampusGrid(TEST_CAMPUS_GRID);
});
