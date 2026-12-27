// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAMPUSES,
  FORMATIONS,
  applyCachedCampusGrid,
  applyCampusGrid,
  formationsOfCampus,
  gridCampusLabel,
  gridFormationLabel,
  gridHasCouple,
  isCampusGrid,
  refreshCampusGrid,
  type CampusGrid,
} from './campusGrid.svelte';

const GRID: CampusGrid = {
  campuses: [
    { slug: 'a', label: 'Alpha' },
    { slug: 'b', label: 'Beta' },
  ],
  formations: [
    { slug: 'X', label: 'Ex', campuses: ['a', 'b'] },
    { slug: 'Y', label: 'Why', campuses: ['b'] },
  ],
};

beforeEach(() => {
  localStorage.clear();
  applyCampusGrid({ campuses: [], formations: [] });
});
afterEach(() => vi.restoreAllMocks());

describe('the campus grid store (WP-D1b)', () => {
  it('holds the lists the pickers read, in place, in the admin order', () => {
    const campuses = CAMPUSES;
    applyCampusGrid(GRID);
    expect(CAMPUSES).toBe(campuses);
    expect([...CAMPUSES]).toEqual(['a', 'b']);
    expect([...FORMATIONS]).toEqual(['X', 'Y']);
  });

  it('a formation attached to two campuses is one formation offered on both', () => {
    applyCampusGrid(GRID);
    expect(formationsOfCampus('a')).toEqual(['X']);
    expect(formationsOfCampus('b')).toEqual(['X', 'Y']);
    expect(gridHasCouple('X', 'a')).toBe(true);
    expect(gridHasCouple('Y', 'a')).toBe(false);
  });

  it('names come from the data, the slug itself while the grid does not know it', () => {
    applyCampusGrid(GRID);
    expect(gridCampusLabel('a')).toBe('Alpha');
    expect(gridFormationLabel('Y')).toBe('Why');
    expect(gridCampusLabel('zz')).toBe('zz');
  });

  it('refuses what is not a grid', () => {
    expect(isCampusGrid(GRID)).toBe(true);
    expect(isCampusGrid({ campuses: [{ slug: 1 }], formations: [] })).toBe(false);
    expect(isCampusGrid(null)).toBe(false);
  });

  it('refresh applies the server answer and keeps it on the device', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(GRID)));
    await refreshCampusGrid(f as unknown as typeof fetch);
    expect([...CAMPUSES]).toEqual(['a', 'b']);
    applyCampusGrid({ campuses: [], formations: [] });
    applyCachedCampusGrid();
    expect([...CAMPUSES]).toEqual(['a', 'b']);
  });

  it('a failed read keeps the held grid, and an answer that is not a grid is not applied', async () => {
    applyCampusGrid(GRID);
    await refreshCampusGrid((async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch);
    expect([...CAMPUSES]).toEqual(['a', 'b']);
    await refreshCampusGrid(
      (async () => new Response('{"campuses":3}')) as unknown as typeof fetch
    );
    expect([...CAMPUSES]).toEqual(['a', 'b']);
    await refreshCampusGrid(
      (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    );
    expect([...CAMPUSES]).toEqual(['a', 'b']);
  });

  it('a kept copy that is not a grid is dropped', () => {
    localStorage.setItem('canari.campus-grid.v1', '{"campuses":"no"}');
    applyCachedCampusGrid();
    expect([...CAMPUSES]).toEqual([]);
    expect(localStorage.getItem('canari.campus-grid.v1')).toBeNull();
  });
});
