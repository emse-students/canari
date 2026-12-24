// The local grid seed is the migrations' own text (never a copy): migration 246 builds and seeds the grid,
// one `spaces` row per couple follows, migration 247 narrows it to the six couples the owner kept.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUPLES_MIGRATION, GRID_MIGRATION, spacesSeedSql } from '../../../infrastructure/local/spaces-seed-sql.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
let failed = 0;
const check = (cond, msg) => {
  if (!cond) failed++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
};
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

const grid = readFileSync(join(ROOT, GRID_MIGRATION), 'utf8');
const couples = readFileSync(join(ROOT, COUPLES_MIGRATION), 'utf8');
const sql = spacesSeedSql(grid, couples);
const at = (needle) => sql.indexOf(needle);

check(at(grid.trimEnd()) === 0, 'the seed starts with migration 246, verbatim');
check(sql.trimEnd().endsWith(couples.trimEnd()), 'the seed ends with migration 247, verbatim');
check(
  at('INSERT INTO spaces') > at('CREATE TABLE IF NOT EXISTS formation_campuses') &&
    at('INSERT INTO spaces') < at(couples.trimEnd()),
  'the spaces are seeded after the grid exists and before the four couples are removed'
);
check(/ON CONFLICT \(formation, campus\) DO NOTHING;/.test(sql), 'idempotent on the unique key');
check(throws(() => spacesSeedSql('nothing here', couples)), 'a grid migration that lost its table is refused');
process.exit(failed ? 1 : 0);
