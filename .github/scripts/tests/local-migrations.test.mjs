// Guards the CLASSIFICATION of every migration file for the local replay (infrastructure/local).
//
// A new migration must be either `replay` (every statement schema-only and idempotent) or `skip` (it
// moves, rewrites or deletes data) in `migrations-local-replay.txt` - decided by the classifier, written
// by `bun infrastructure/local/migration-class.mjs --write`, and checked here - so nothing new is
// silently replayed over a developer's data, and nothing that creates schema is silently missed.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { classify, migrationFiles } from '../../../infrastructure/local/migration-class.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
let pass = 0;
let failed = 0;
const check = (cond, msg) => {
  if (cond) {
    pass++;
    console.log(`  ok   ${msg}`);
  } else {
    failed++;
    console.log(`  FAIL ${msg}`);
  }
};

const entries = readFileSync(join(ROOT, 'infrastructure/local/migrations-local-replay.txt'), 'utf8')
  .split('\n')
  .filter((l) => l && !l.startsWith('#'))
  .map((l) => {
    const [kind, path, ...why] = l.split(' ');
    return { kind, path, why: why.join(' ') };
  });
const byPath = new Map();
for (const e of entries) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e]);
const files = migrationFiles(ROOT);

for (const f of files) {
  const rows = byPath.get(f) ?? [];
  if (rows.length !== 1) {
    check(false, `${f} is listed ${rows.length} time(s) - run: bun infrastructure/local/migration-class.mjs --write`);
    continue;
  }
  const want = classify(readFileSync(join(ROOT, f), 'utf8')).kind === 'schema' ? 'replay' : 'skip';
  if (rows[0].kind !== want) check(false, `${f} is listed '${rows[0].kind}' but classifies '${want}' - regenerate the list`);
  if (!rows[0].why) check(false, `${f} carries no reason`);
}
for (const p of byPath.keys()) if (!files.includes(p)) check(false, `${p} is listed and does not exist`);
check(failed === 0, `all ${files.length} migration files are classified exactly once, consistently, with a reason`);

// The classifier itself: the destructive shapes seen in this repository must never be `schema`.
const mustSkip = {
  'a DELETE': 'DELETE FROM channel_messages;',
  'an unconditional DELETE in a transaction': 'BEGIN; DELETE FROM dm_groups; COMMIT;',
  'a DO block': 'DO $$ BEGIN RAISE EXCEPTION $x$partial$x$; END $$;',
  'a body deleting after a referential action': 'DO $$ BEGIN ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES u ON DELETE CASCADE; DELETE FROM u; END $$;',
  'an UPDATE backfill': 'UPDATE association_members SET permissions = permissions | 4;',
  'a DROP': 'DROP TABLE IF EXISTS gone;',
  'a TRUNCATE': 'TRUNCATE users;',
  'a table filled by SELECT': 'CREATE TABLE IF NOT EXISTS t AS SELECT * FROM users;',
  'a CREATE TABLE next to an INSERT': 'CREATE TABLE IF NOT EXISTS t (a int); INSERT INTO t VALUES (1);',
  'a function that is not a trigger (arbitrary SQL body kept)': 'CREATE OR REPLACE FUNCTION wipe() RETURNS void LANGUAGE sql AS $$ DELETE FROM users $$;',
  'an inserting function next to a call of it': "CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE sql AS $$ INSERT INTO t VALUES (1) $$; SELECT f();",
  'an inserting function next to a table': 'CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE sql AS $$ INSERT INTO t VALUES (1) $$; CREATE TABLE IF NOT EXISTS u (a int);',
  'an inserting trigger function': 'CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO t VALUES (1); RETURN NEW; END $$;',
  'an inserting function with a trigger on it': 'CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO t VALUES (1); RETURN NEW; END $$; CREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION f();',
  'a define-only function whose body deletes': 'CREATE OR REPLACE FUNCTION f(a int) RETURNS text LANGUAGE plpgsql AS $$ BEGIN DELETE FROM users; END $$;',
  'a define-only function whose body upserts': 'CREATE OR REPLACE FUNCTION f(a int) RETURNS void LANGUAGE sql AS $$ INSERT INTO t VALUES (a) ON CONFLICT (a) DO UPDATE SET a = 1 $$;',
  'an inserting DO block next to a function': 'CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$; DO $$ BEGIN INSERT INTO t VALUES (1); END $$;',
  'a trigger function whose body deletes': 'CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN DELETE FROM users; RETURN NEW; END $f$;',
  'a trigger function whose body updates': 'CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE users SET a = 1; RETURN NEW; END $$;',
  'a trigger function whose body runs dynamic SQL': 'CREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN EXECUTE format(\'x\'); RETURN NEW; END $f$;',
  'a trigger with an UPDATE event and no column list': 'CREATE TRIGGER t BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION f();',
  'a trigger with a WHEN that calls a function': 'CREATE TRIGGER t BEFORE UPDATE OF a ON users FOR EACH ROW WHEN (f(a)) EXECUTE FUNCTION g();',
  'an AFTER trigger': 'CREATE TRIGGER t AFTER UPDATE OF a ON users FOR EACH ROW EXECUTE FUNCTION g();',
  'a trigger on several columns': 'CREATE TRIGGER t BEFORE UPDATE OF a, b ON users FOR EACH ROW EXECUTE FUNCTION g();',
  'a DROP TRIGGER without IF EXISTS': 'DROP TRIGGER t ON users;',
  'a column type change': 'ALTER TABLE t ADD COLUMN IF NOT EXISTS a int, ALTER COLUMN b TYPE text;',
  'a RENAME': 'ALTER TABLE t RENAME TO u;',
  'a constraint dropped, then a column': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS c, DROP COLUMN a;',
  'a constraint dropped without IF EXISTS': 'ALTER TABLE t DROP CONSTRAINT c;',
  'a column dropped glued after a constraint (review repro)': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS c,DROP"a";',
  'a CASCADE glued to a quoted constraint (review repro)': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS "c"CASCADE;',
  'a CASCADE after a constraint': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS c CASCADE;',
  'a NOT NULL dropped next to a column drop': 'ALTER TABLE t ALTER COLUMN a DROP NOT NULL, DROP COLUMN b;',
  'a NOT NULL dropped glued to a CASCADE': 'ALTER TABLE t ALTER COLUMN a DROP NOT NULL CASCADE;',
  'a NOT NULL SET (it can fail on existing rows)': 'ALTER TABLE t ALTER COLUMN a SET NOT NULL;',
  'an ADD CONSTRAINT with no drop before it': 'BEGIN; ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0); COMMIT;',
  'a drop and an ADD CONSTRAINT outside a transaction': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS c; ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0);',
  'an ADD CONSTRAINT of another name than the one dropped': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS c; ALTER TABLE t ADD CONSTRAINT d CHECK (a > 0); COMMIT;',
  'an ADD CONSTRAINT that is not a CHECK': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS c; ALTER TABLE t ADD CONSTRAINT c FOREIGN KEY (a) REFERENCES u (id); COMMIT;',
  'a CHECK followed by a column drop in the same ALTER (review repro)': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS c; ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0), DROP COLUMN x; COMMIT;',
  'a drop in one transaction, the ADD in the next': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS c; COMMIT; BEGIN; ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0); COMMIT;',
  'a drop outside the transaction that holds the ADD': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS c; BEGIN; ALTER TABLE t ADD CONSTRAINT c CHECK (a > 0); COMMIT;',
  'an unbalanced BEGIN': 'BEGIN; CREATE TABLE IF NOT EXISTS t (a int);',
  'a psql meta-command': '\\gexec',
  'an E-string whose \' hides a DELETE (reviewed repro)': "COMMENT ON TABLE t IS E'it\\''; DELETE FROM t; COMMENT ON TABLE t IS 'x';",
  'an e-string': "COMMENT ON TABLE t IS e'x';",
  'a backslash inside a plain string': "COMMENT ON TABLE t IS 'a\\b';",
  'an unterminated string': "COMMENT ON TABLE t IS 'x;",
  'an unterminated quoted identifier': 'CREATE TABLE IF NOT EXISTS "t (a int);',
  'a meta-command mid-line': 'CREATE TABLE IF NOT EXISTS t (a int); SELECT 1 \gexec',
  'a function (an older body must never overwrite a newer one)': 'CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql;',
  'a DELETE hidden after a comment': '-- harmless\nDELETE FROM t; -- x',
  'a DELETE after a string holding a semicolon': "SELECT ';'; DELETE FROM t;",
};
for (const [name, sql] of Object.entries(mustSkip)) check(classify(sql).kind === 'other', `${name} is skipped`);
const mustReplay = {
  'a BEFORE UPDATE OF trigger with a plain WHEN (migration 268)': 'CREATE TRIGGER t BEFORE UPDATE OF "a" ON users FOR EACH ROW WHEN (OLD."a" IS DISTINCT FROM NEW."a") EXECUTE FUNCTION g();',
  'a trigger function, its drop-and-create trigger (migration 262)': "CREATE OR REPLACE FUNCTION stamp() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$; DROP TRIGGER IF EXISTS trg ON t; CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION stamp();",
  'a define-only function that inserts when called (migration 275)': "SET lock_timeout = '5s'; CREATE OR REPLACE FUNCTION f(\n  p_a uuid,\n  p_b timestamptz\n) RETURNS text\nLANGUAGE plpgsql\nAS $fn$ BEGIN INSERT INTO t VALUES (p_a) ON CONFLICT DO NOTHING; RETURN 'stored'; END $fn$;",
  'a table, an index and a column': 'CREATE TABLE IF NOT EXISTS t (a int); CREATE UNIQUE INDEX IF NOT EXISTS i ON t (a); ALTER TABLE t ADD COLUMN IF NOT EXISTS b int NOT NULL DEFAULT 0;',
  'a wrapped table': 'BEGIN; CREATE TABLE IF NOT EXISTS t (a int); COMMIT;',
  'a statement with no final semicolon': 'CREATE INDEX IF NOT EXISTS i ON t (a)',
  'a sequence': 'CREATE SEQUENCE IF NOT EXISTS s AS integer NO CYCLE;',
  'a check dropped and added again in a transaction': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS "c"; ALTER TABLE t ADD CONSTRAINT "c" CHECK ("a" IN (\'x\', \'y\')); COMMIT;',
  'a check with nested parentheses': 'BEGIN; ALTER TABLE t DROP CONSTRAINT IF EXISTS c; ALTER TABLE t ADD CONSTRAINT c CHECK ((a > 0) AND (b IN (1, 2))); COMMIT;',
  'a constraint dropped if it exists': 'ALTER TABLE t DROP CONSTRAINT IF EXISTS t_name_check;',
  'a column relaxed (DROP NOT NULL) next to a new column': 'ALTER TABLE t ALTER COLUMN "a" DROP NOT NULL; ALTER TABLE t ADD COLUMN IF NOT EXISTS b timestamptz NULL;',
};
for (const [name, sql] of Object.entries(mustReplay)) check(classify(sql).kind === 'schema', `${name} is replayed`);

// A referential action is not a statement, so the reason names what does keep the file out.
check(
  classify('DO $$ BEGIN ALTER TABLE t ADD FOREIGN KEY (a) REFERENCES u ON DELETE SET NULL ON UPDATE CASCADE; END $$;').reason === 'DO $$ is not schema-only',
  'ON DELETE / ON UPDATE of a foreign key is not read as a data-changing body'
);

// An unterminated quote must END, not loop: run it in a child with a bound.
const hang = spawnSync(
  process.execPath,
  ['-e', `import('${pathToFileURL(join(ROOT, 'infrastructure/local/migration-class.mjs')).href}').then(m => process.exit(m.classify('CREATE TABLE "t').kind === 'other' ? 0 : 1))`],
  { timeout: 10000 }
);
check(hang.status === 0, 'an unterminated double quote classifies as other and terminates (no hang)');

console.log(failed ? `${failed} of ${pass + failed} checks FAILED` : `all ${pass} checks passed`);
process.exit(failed ? 1 : 0);
