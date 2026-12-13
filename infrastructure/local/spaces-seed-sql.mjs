// Prints the SQL that seeds the local `spaces` table with EVERY formation x campus pair.
//
// WHY. Migration 071 seeded the ten pairs, but the local replay skips data files (and 187 narrowed the
// formation CHECK, so 071's own seed names a value the table now refuses). The pairs are therefore read
// from the entity's own constants (`SPACE_FORMATIONS`, `SPACE_CAMPUSES` in space.entity.ts), never copied
// from a migration. Idempotent: `ON CONFLICT DO NOTHING` on the (formation, campus) unique key.
// Usage: bun infrastructure/local/spaces-seed-sql.mjs | psql ...   (the Makefile does it after the replay)
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENTITY = 'apps/social-service/src/spaces/space.entity.ts';

/** The string members of `export const <name> = [...] as const;` in `source`. Throws when absent. */
export function readConstant(source, name) {
  const m = source.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`));
  if (!m) throw new Error(`${name} not found in ${ENTITY}`);
  const values = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  if (values.length === 0) throw new Error(`${name} is empty in ${ENTITY}`);
  for (const v of values) {
    if (!/^[A-Za-z0-9-]+$/.test(v)) throw new Error(`${name} holds an unsafe value: ${v}`);
  }
  return values;
}

/** The seed statement for the pairs `source` declares. */
export function spacesSeedSql(source) {
  const formations = readConstant(source, 'SPACE_FORMATIONS');
  const campuses = readConstant(source, 'SPACE_CAMPUSES');
  const rows = formations.flatMap((f) => campuses.map((c) => `('${f}', '${c}')`));
  return `INSERT INTO spaces (formation, campus) VALUES ${rows.join(', ')} ON CONFLICT (formation, campus) DO NOTHING;\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.stdout.write(spacesSeedSql(readFileSync(join(ROOT, ENTITY), 'utf8')));
}
