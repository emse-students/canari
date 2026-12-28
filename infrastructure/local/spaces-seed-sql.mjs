// Prints the SQL that gives the LOCAL database the campus and formation GRID and its spaces.
//
// WHY. The grid is DATA since 2026-12-24 (WP-D1b: `campuses`, `formations`, `formation_campuses`), created
// and seeded by social-service migration 247, then narrowed to the six couples the owner kept by 248. Both
// are data files, which the local replay skips (`apply-local-migrations.sh`), so this script runs them
// itself - the migration files, read verbatim and never copied - and seeds one `spaces` row per couple
// between the two (248 deletes the four spaces that must not exist). Idempotent: both files are, and the
// insert is `ON CONFLICT DO NOTHING`.
// Usage: bun infrastructure/local/spaces-seed-sql.mjs | psql ...   (the Makefile does it after the replay)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS = 'apps/social-service/src/migrations';
export const GRID_MIGRATION = `${MIGRATIONS}/247_campus_formation_grid.sql`;
export const COUPLES_MIGRATION = `${MIGRATIONS}/248_remove_nonexistent_couples.sql`;

/** The statements of the grid seed, from the two migration files' text. */
export function spacesSeedSql(grid, couples) {
  if (!/CREATE TABLE IF NOT EXISTS formation_campuses/.test(grid)) {
    throw new Error(`${GRID_MIGRATION} no longer creates formation_campuses`);
  }
  return [
    grid.trimEnd(),
    'INSERT INTO spaces (formation, campus) SELECT formation, campus FROM formation_campuses ON CONFLICT (formation, campus) DO NOTHING;',
    couples.trimEnd(),
    '',
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.stdout.write(
    spacesSeedSql(
      readFileSync(join(ROOT, GRID_MIGRATION), 'utf8'),
      readFileSync(join(ROOT, COUPLES_MIGRATION), 'utf8')
    )
  );
}
