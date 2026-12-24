import {
  assertRuleInGrid,
  couplesOf,
  hasCouple,
  loadGrid,
  publicGridPayload,
  type Queryable,
} from './grid';
import { TEST_GRID } from './grid.fixture';

const { loadGrid: realLoadGrid } = jest.requireActual<{ loadGrid: typeof loadGrid }>('./grid');

describe('grid helpers (WP-D1b)', () => {
  it('lists the six kept couples, campus by campus', () => {
    expect(couplesOf(TEST_GRID).map((c) => `${c.formation}|${c.campus}`)).toEqual([
      'ICM|saint-etienne',
      'FISA|saint-etienne',
      'PDIS|saint-etienne',
      'Autre|saint-etienne',
      'ISMIN|gardanne',
      'Autre|gardanne',
    ]);
  });

  it('a formation attached to two campuses is ONE formation holding two couples', () => {
    expect(TEST_GRID.formations.filter((f) => f.slug === 'Autre')).toHaveLength(1);
    expect(hasCouple(TEST_GRID, 'Autre', 'gardanne')).toBe(true);
    expect(hasCouple(TEST_GRID, 'Autre', 'saint-etienne')).toBe(true);
    expect(hasCouple(TEST_GRID, 'ISMIN', 'saint-etienne')).toBe(false);
    expect(hasCouple(TEST_GRID, 'ICM', 'gardanne')).toBe(false);
  });

  it('refuses an unknown campus, an unknown formation and an unattached couple with typed codes', () => {
    const code = (rule: { formation?: string | null; campus?: string | null }) => {
      try {
        assertRuleInGrid(TEST_GRID, rule);
        return null;
      } catch (e) {
        return (e as { getResponse(): { code: string } }).getResponse().code;
      }
    };
    expect(code({ formation: 'ICM', campus: 'mars' })).toBe('GRID_UNKNOWN_CAMPUS');
    expect(code({ formation: 'CMP', campus: 'gardanne' })).toBe('GRID_UNKNOWN_FORMATION');
    expect(code({ formation: 'ISMIN', campus: 'saint-etienne' })).toBe('GRID_UNKNOWN_COUPLE');
    // A NULL side is "any": never checked on its own, never refused.
    expect(code({ formation: null, campus: 'gardanne' })).toBeNull();
    expect(code({ formation: 'ICM', campus: null })).toBeNull();
    expect(code({ formation: null, campus: null })).toBeNull();
    expect(code({ formation: 'ICM', campus: 'saint-etienne' })).toBeNull();
  });

  it('the public payload is a copy: mutating it never changes the grid', () => {
    const payload = publicGridPayload(TEST_GRID);
    payload.formations[0].campuses.push('mars');
    expect(TEST_GRID.formations[0].campuses).toEqual(['saint-etienne']);
  });

  it('loadGrid assembles formations with the campuses they are attached to', async () => {
    const answers: Record<string, unknown[]> = {
      campuses: [
        { slug: 'saint-etienne', label: 'Saint-Etienne' },
        { slug: 'gardanne', label: 'Gardanne' },
      ],
      formations: [{ slug: 'ICM', label: 'ICM' }],
      formation_campuses: [
        { formation: 'ICM', campus: 'gardanne' },
        { formation: 'ICM', campus: 'saint-etienne' },
      ],
    };
    const db: Queryable = {
      query: async (sql: string) => {
        const table = /FROM (\w+)/.exec(sql)![1];
        return answers[table];
      },
    } as Queryable;
    const grid = await realLoadGrid(db);
    // Campus order wins, not the order the couples were stored in.
    expect(grid.formations).toEqual([
      { slug: 'ICM', label: 'ICM', campuses: ['saint-etienne', 'gardanne'] },
    ]);
  });
});
