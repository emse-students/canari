/**
 * THE GRID IN A UNIT SPEC (WP-D1b): `loadGrid` reads three tables, and a unit spec has no database
 * behind its hand-made repositories. This setup file (registered in `package.json`, `jest`) answers
 * every `loadGrid` with the six couples the owner kept (`TEST_GRID`), so a spec exercises the rule it
 * is about and not the plumbing of a read it cannot make. A spec that needs another grid declares its
 * own `jest.mock('../grid/grid', ...)`; the specs of the grid itself and every integration spec that
 * reads the real tables call `jest.unmock` and use the real reader.
 */
import { TEST_GRID } from './grid.fixture';

jest.mock('./grid', () => ({
  ...jest.requireActual('./grid'),
  loadGrid: async () => TEST_GRID,
}));
