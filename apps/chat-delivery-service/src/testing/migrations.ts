import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * This service's migrations, the one source of every table an integration spec builds. The same
 * helper as core-service's `src/testing/migrations.it-fixture.ts`: each service is its own build
 * unit (`rootDir`), so neither can import the other's.
 */
export const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

/** One migration file, by name and SQL. */
export interface MigrationFile {
  file: string;
  sql: string;
}

/**
 * EVERY migration that shapes `table`, in filename order (the order the deploy applies them): each
 * file whose SQL, comments stripped, names the table as a word.
 *
 * WHY NOT A FILE NAMED IN THE SPEC: a spec that named `016_session_push_endings.sql` built a table
 * without the column migration 037 added, and failed every session end in CI the day 037 shipped -
 * twice, in two core-service specs (review of #4427). Read from the directory, a later migration of the table is
 * applied without any spec being edited.
 *
 * Throws when fewer than `minimum` files are found - the read itself failing (a wrong directory, a
 * renamed table) must not pass as an empty schema.
 */
export function migrationsShaping(
  table: string,
  minimum: number,
  dir: string = MIGRATIONS_DIR
): MigrationFile[] {
  const word = new RegExp(`\\b${table}\\b`);
  const found = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(dir, file), 'utf8') }))
    .filter(({ sql }) => word.test(sql.replace(/--[^\n]*/g, '')));
  if (found.length < minimum) {
    throw new Error(
      `${found.length} migration(s) shape ${table} in ${dir}, fewer than the ${minimum} this spec ` +
        `expects: ${found.map((m) => m.file).join(', ') || 'none'}`
    );
  }
  return found;
}

/**
 * Applies {@link migrationsShaping} to `ds`, in order, `times` times over (2 proves each file a no-op
 * on replay, as the deploy ledger may replay it). Returns the files applied, for a spec to name.
 */
export async function applyMigrationsShaping(
  ds: { query: (sql: string) => Promise<unknown> },
  table: string,
  minimum: number,
  times = 1
): Promise<string[]> {
  const files = migrationsShaping(table, minimum);
  for (let pass = 0; pass < times; pass++) {
    for (const { sql } of files) await ds.query(sql);
  }
  return files.map((m) => m.file);
}
