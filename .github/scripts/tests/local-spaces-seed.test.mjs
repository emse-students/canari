// The local `spaces` seed is read from the entity's constants (never a copy of migration 071): a new
// formation or campus there reaches the local estate, and a malformed constant is refused, not guessed.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTITY, readConstant, spacesSeedSql } from '../../../infrastructure/local/spaces-seed-sql.mjs';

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

const real = readFileSync(join(ROOT, ENTITY), 'utf8');
const sql = spacesSeedSql(real);
const formations = readConstant(real, 'SPACE_FORMATIONS');
const campuses = readConstant(real, 'SPACE_CAMPUSES');
check(formations.includes('FISA') && !formations.includes('FSSS'), 'the real entity names the current formations (FISA, not 187-narrowed FSSS)');
check((sql.match(/\('/g) ?? []).length === formations.length * campuses.length, 'one row per formation x campus pair');
check(/ON CONFLICT \(formation, campus\) DO NOTHING;\n$/.test(sql), 'idempotent on the unique key');

const fake = `export const SPACE_FORMATIONS = ['A', 'B'] as const;\nexport const SPACE_CAMPUSES = ['x-y'] as const;`;
check(spacesSeedSql(fake).includes("('A', 'x-y'), ('B', 'x-y')"), 'a changed constant changes the seed');
check(throws(() => spacesSeedSql('nothing here')), 'a missing constant is refused');
check(throws(() => spacesSeedSql(fake.replace("'A'", "'A\\'; DROP'"))), 'an unsafe value is refused');
process.exit(failed ? 1 : 0);
