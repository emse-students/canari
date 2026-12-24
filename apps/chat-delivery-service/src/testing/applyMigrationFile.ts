import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';

/**
 * A migration's statements one by one, as psql sends them (no `--single-transaction`: `CREATE INDEX
 * CONCURRENTLY` refuses a transaction block). Splits on a `;` ending a line, outside a `$` body.
 */
// Only handles files of this shape: whole-line `--` comments and untagged `$$` bodies.
export function migrationStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let inBody = false;
  for (const line of sql.split('\n')) {
    if (/^\s*--/.test(line) && !inBody) continue;
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    if (!inBody && /;\s*$/.test(line)) {
      out.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Reads a file of `src/migrations/` (integration specs only). */
export function readMigration(file: string): string {
  return readFileSync(join(__dirname, '..', 'migrations', file), 'utf8');
}

/** Applies a migration over ONE session, statement by statement, as the deploy's psql does. */
export async function applyMigrationFile(ds: DataSource, file: string): Promise<void> {
  const runner = ds.createQueryRunner();
  await runner.connect();
  try {
    for (const statement of migrationStatements(readMigration(file))) {
      await runner.query(statement);
    }
  } finally {
    await runner.release();
  }
}
