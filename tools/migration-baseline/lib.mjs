// The migration baseline, as code: how a per-service baseline is BUILT from the entities and the
// migration chain, and how it is PROVEN equal to the chain it replaces.
// Design and safety argument: docs/wiki/infrastructure/migration-baseline.md.
//
// WHY THE SCHEMA IS BUILT IN TWO PARTS. The migration files are deltas, not a schema: the entities'
// tables only ever came from TypeORM `synchronize` (disabled on both estates), and the files were
// applied on top. So "the schema as the chain builds it" is `synchronize(entities)` THEN the chain,
// which is exactly what `buildReference` does - in PGlite (real PostgreSQL compiled to wasm), so the
// builder needs neither Docker nor a server and runs the same on a laptop and in CI.
//
// FROZEN AT THE CUT. A baseline is a snapshot of the schema at a stable tag, so it is built from the entities
// AND the files as they were AT THAT TAG (`git archive`), never from HEAD: HEAD's entities would bake later
// changes into it and make the equality proof compare it with itself. HEAD's entities are used only by `check`,
// which asks whether baseline + newer files still equal them. The tag must be fetched.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgDump } from '@electric-sql/pglite-tools/pg_dump';
import { createRequire } from 'node:module';
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Every service that owns migrations, in the order the deploy sorts their paths. */
export const SERVICES = ['chat-delivery-service', 'core-service', 'media-service', 'social-service'];
/** The services whose tables TypeORM builds (media-service has no entity: its chain IS its schema). */
export const ORM_SERVICES = ['chat-delivery-service', 'core-service', 'social-service'];

/** Where a service's baseline lives. Outside `migrations/` on purpose: the deploy treats every `.sql` there as a delta. */
export const baselinePath = (service) => `apps/${service}/src/baseline/baseline.sql`;
export const migrationsDir = (service) => `apps/${service}/src/migrations`;

/**
 * Migration files that cannot run on the ORM-built base AS WRITTEN, and why. They were written
 * against a column the entities no longer have (`archived`, `isBDE`, `pinned`), at a time the column
 * existed; on an EMPTY database their data statements touch no row, so skipping the statement that
 * names the vanished column is exact. Each is asserted to fail for that reason and no other
 * (`runMigrationFile`), so a new file that fails here is an error, never an addition to this list
 * by accident. The effect that matters survives: 071 still seeds the ten `spaces` rows.
 */
export const EMPTY_DATABASE_NOOPS = {
  'apps/social-service/src/migrations/046_channels_are_deleted_not_archived.sql':
    'DELETEs the archived channels, then drops the column; the entities have no `archived`',
  'apps/social-service/src/migrations/071_spaces.sql':
    'seeds `spaces`, then points the BDE space at `associations."isBDE"`, a column the entities dropped',
  'apps/social-service/src/migrations/128_move_global_pin_to_spaces.sql':
    'moves `posts.pinned` into `post_space_pins`; the column is gone and no row exists to move'
};

/** SQLSTATEs a tolerated file may raise: an undefined column, then the aborted transaction it leaves. */
const TOLERATED_CODES = new Set(['42703', '25P02']);

/**
 * The migration files of every service, in the order the deploy applies them: its
 * `find apps/*\/src/migrations -name '*.sql' | sort` is path order, service-major.
 */
export function listMigrations(root = REPO) {
  const out = [];
  for (const service of SERVICES) {
    const dir = join(root, migrationsDir(service));
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      out.push(`${migrationsDir(service)}/${f}`);
    }
  }
  return out;
}

/** The service a repo-relative path belongs to. */
export const serviceOf = (path) => /^apps\/([^/]+)\//.exec(path)?.[1];

/**
 * Cuts SQL into top-level statements the way psql does: on a `;` outside a string, a quoted name, a
 * comment or a dollar-quoted body. Comment-only fragments are dropped. Used to run a file statement by
 * statement - psql sends each as its own autocommit query, which is what lets a
 * `CREATE INDEX CONCURRENTLY` run, and what one `exec` of the whole file (one implicit transaction)
 * cannot reproduce.
 */
export function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  let meaningful = false;
  const flush = () => {
    if (meaningful) out.push(cur.trim());
    cur = '';
    meaningful = false;
  };
  while (i < sql.length) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      cur += sql.slice(i, stop);
      i = stop;
    } else if (two === '/*') {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth--;
          j += 2;
        } else j++;
      }
      cur += sql.slice(i, j);
      i = j;
    } else if (c === "'" || c === '"') {
      const escapes = c === "'" && /[eE]$/.test(cur) && !/[A-Za-z0-9_]$/.test(cur.slice(0, -1));
      let j = i + 1;
      while (j < sql.length) {
        if (escapes && sql[j] === '\\') j += 2;
        else if (sql[j] === c) {
          if (sql[j + 1] === c) j += 2;
          else break;
        } else j++;
      }
      cur += sql.slice(i, j + 1);
      i = j + 1;
      meaningful = true;
    } else if (c === '$') {
      const tag = /^\$[A-Za-z_]?[A-Za-z0-9_]*\$/.exec(sql.slice(i))?.[0];
      if (tag && !/[A-Za-z0-9_]$/.test(cur)) {
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        cur += sql.slice(i, stop);
        i = stop;
        meaningful = true;
      } else {
        cur += c;
        i++;
        meaningful = true;
      }
    } else if (c === ';') {
      cur += c;
      i++;
      flush();
    } else {
      cur += c;
      if (!/\s/.test(c)) meaningful = true;
      i++;
    }
  }
  flush();
  return out;
}

/**
 * Runs one migration file the way `psql -v ON_ERROR_STOP=1 < file` does: statement by statement, the
 * first error stops it. A file in {@link EMPTY_DATABASE_NOOPS} may skip a statement that fails on a
 * vanished column (and the aborted-transaction errors that follow), and nothing else.
 * Returns the number of statements skipped.
 */
export async function runMigrationFile(db, path, sql) {
  const tolerated = path in EMPTY_DATABASE_NOOPS;
  let skipped = 0;
  try {
    for (const statement of splitStatements(sql)) {
      try {
        await db.exec(statement);
      } catch (err) {
        if (tolerated && TOLERATED_CODES.has(err.code)) {
          skipped++;
          continue;
        }
        throw new Error(`${path} failed (${err.code ?? 'no code'}): ${err.message}`);
      }
    }
  } finally {
    // A file that ended inside an aborted transaction would poison the next; psql's connection dies.
    await db.exec('ROLLBACK').catch(() => {});
    await db.exec('RESET ALL');
  }
  if (tolerated && skipped === 0) {
    throw new Error(`${path} is listed as an empty-database no-op but ran clean - drop it from EMPTY_DATABASE_NOOPS`);
  }
  return skipped;
}

/** Applies a baseline file the way the runner does: ONE transaction, the first error stops it. */
export async function applyBaselineFile(db, path, sql) {
  await db.exec('BEGIN');
  try {
    for (const statement of splitStatements(sql)) await db.exec(statement);
    await db.exec('COMMIT');
  } catch (err) {
    await db.exec('ROLLBACK').catch(() => {});
    throw new Error(`baseline ${path} failed (${err.code ?? 'no code'}): ${err.message}`);
  } finally {
    // psql's session ends with the file; the baseline empties `search_path` for itself only.
    await db.exec('RESET ALL');
  }
}

export async function newDb() {
  return PGlite.create({ extensions: { btree_gist, pg_trgm, unaccent, uuid_ossp } });
}

const BUILD_DIR = '.baseline-build';
const TSC_EXCLUDE = ['node_modules', 'test', 'dist', 'scripts', 'src/testing', '**/*spec.ts', '**/*.it-fixture.ts', BUILD_DIR];

/** The migration files present in a git tag: what a cut replaces. Sorted the way the deploy sorts them. */
export function filesAtTag(tag, root = REPO) {
  const r = spawnSync('git', ['ls-tree', '-r', '--name-only', tag, '--', ...SERVICES.map((s) => migrationsDir(s))], {
    cwd: root,
    encoding: 'utf8'
  });
  if (r.status !== 0) throw new Error(`git ls-tree ${tag} failed (is the tag fetched?): ${r.stderr}`);
  return r.stdout.split('\n').filter((f) => f.endsWith('.sql')).sort();
}

/** One file as the tag holds it. The cut's files are read from here, never from the working tree, so deleting them from the tree breaks nothing. */
export function readAtTag(tag, path, root = REPO) {
  const r = spawnSync('git', ['show', `${tag}:${path}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git show ${tag}:${path} failed: ${r.stderr}`);
  return r.stdout;
}

/** The cut tag a set of baselines was generated from (every baseline carries the same one). */
export function cutOf(baselines) {
  const cuts = new Set(Object.values(baselines).map((sql) => /^-- canari:cut (.+)$/m.exec(sql)?.[1]));
  if (cuts.size !== 1 || cuts.has(undefined)) throw new Error(`the baselines name no single cut: ${[...cuts].join(', ')}`);
  return [...cuts][0];
}

/** The commit a tag points at now (peeled), or throws: the tag must be fetched. */
export function tagCommit(tag, root = REPO) {
  const r = spawnSync('git', ['rev-parse', '--verify', `${tag}^{commit}`], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git rev-parse ${tag} failed (is the tag fetched?): ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * THE CUT IS FROZEN BY COMMIT TOO. This repository moves a stable tag onto the shipped alpha's commit, so a
 * tag name alone does not pin what the baselines were built from: every baseline records the commit
 * (`canari:cut-commit`) and this throws when the tag no longer points at it. Returns the commit.
 */
export function verifyCutCommit(baselines, root = REPO) {
  const tag = cutOf(baselines);
  const recorded = new Set(Object.values(baselines).map((sql) => /^-- canari:cut-commit ([0-9a-f]{40})$/m.exec(sql)?.[1]));
  if (recorded.size !== 1 || recorded.has(undefined)) {
    throw new Error(`the baselines record no single canari:cut-commit: ${[...recorded].join(', ')}`);
  }
  const [want] = recorded;
  const have = tagCommit(tag, root);
  if (have !== want) {
    throw new Error(
      `the cut tag ${tag} points at ${have} but the baselines were built from ${want}: the tag moved. ` +
        `Move it back, or re-cut on purpose with \`generate --cut-tag ${tag}\` and review the diff.`
    );
  }
  return want;
}

/** Extracts one service's sources AS THE TAG HELD THEM into `dir`: the entities of the cut, not of HEAD. */
function extractServiceAt(tag, service, dir) {
  const paths = ['src', 'package.json', 'tsconfig.json', 'tsconfig.build.json'].map((f) => `apps/${service}/${f}`);
  const tar = spawnSync('git', ['archive', '--format=tar', tag, '--', ...paths], { cwd: REPO, maxBuffer: 512 * 1024 * 1024 });
  if (tar.status !== 0) throw new Error(`git archive ${tag} failed for ${service}: ${tar.stderr}`);
  mkdirSync(dir, { recursive: true });
  const x = spawnSync('tar', ['-x', '--strip-components=2'], { cwd: dir, input: tar.stdout });
  if (x.status !== 0) throw new Error(`tar failed for ${service}: ${x.stderr}`);
}

/**
 * Compiles a service's TypeScript so its entities load with the decorator metadata TypeORM reads (bun's
 * own transpiler emits none). With `tag`, the entities are the ones that tag held (extracted with git
 * archive): a baseline is the schema AS OF its cut, so it must never be built from today's entities.
 * Both builds live under the service's `.baseline-build/`, inside the service so the compiled files
 * resolve `typeorm` from its node_modules.
 */
export function compileService(service, { rebuild = false, tag } = {}) {
  const root = join(REPO, 'apps', service);
  const base = join(root, BUILD_DIR);
  const which = tag ? `at-${tag}` : 'head';
  const out = join(base, which);
  if (existsSync(out) && !rebuild) return out;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });
  let extendsPath = '../tsconfig.build.json';
  let include = '../src/**/*';
  let exclude = TSC_EXCLUDE.map((e) => `../${e}`);
  if (tag) {
    const src = join(base, `${which}-src`);
    rmSync(src, { recursive: true, force: true });
    extractServiceAt(tag, service, src);
    extendsPath = `./${which}-src/tsconfig.build.json`;
    include = `./${which}-src/src/**/*`;
    exclude = TSC_EXCLUDE.map((e) => `./${which}-src/${e}`);
  }
  const wrapper = join(base, `${which}.tsconfig.json`);
  writeFileSync(
    wrapper,
    JSON.stringify({ extends: extendsPath, include: [include], exclude, compilerOptions: { outDir: `./${which}`, incremental: false } })
  );
  const tsc = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.exe' : 'tsc');
  const bin = existsSync(tsc) ? tsc : join(root, 'node_modules', '.bin', 'tsc');
  const r = spawnSync(bin, ['-p', wrapper], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tsc failed for ${service} (${which}):\n${r.stdout}${r.stderr}`);
  return out;
}

/** Removes every compiled copy `compileService` left in the apps. */
export function cleanBuilds() {
  for (const service of ORM_SERVICES) rmSync(join(REPO, 'apps', service, BUILD_DIR), { recursive: true, force: true });
}

/**
 * Builds the schema TypeORM `synchronize` would, for one service's entities, into `db`. Extensions come
 * first, as `synchronize-prerequisites.ts` does. A throwaway socket server fronts the PGlite instance
 * because TypeORM speaks the wire protocol. With `tag`, the entities are the tag's, not HEAD's.
 */
export async function synchronizeService(db, service, { port = 54399, tag } = {}) {
  const root = join(REPO, 'apps', service);
  const buildDir = compileService(service, { tag });
  const req = createRequire(join(root, 'package.json'));
  req('reflect-metadata');
  const { DataSource } = req('typeorm');
  const entities = globSync('**/*.entity.js', { cwd: buildDir }).map((f) => join(buildDir, f));
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await server.start();
  try {
    const ds = new DataSource({
      type: 'postgres',
      url: `postgres://postgres@127.0.0.1:${port}/postgres`,
      entities,
      extra: { max: 1 },
      synchronize: false,
      logging: false
    });
    await ds.initialize();
    try {
      await ds.query('CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public');
      await ds.synchronize();
    } finally {
      await ds.destroy();
    }
  } finally {
    await server.stop();
  }
  return entities.length;
}

const DUMP_FLAGS = ['--no-owner', '--no-privileges'];

export async function dumpSchema(db) {
  const f = await pgDump({ pg: db, args: ['--schema-only', ...DUMP_FLAGS] });
  await db.exec('ROLLBACK').catch(() => {}); // pg_dump leaves its transaction open and empties search_path on this session
  await db.exec('RESET ALL');
  return f.text();
}

/**
 * Cuts a pg_dump into its blocks. A block is the `-- Name: x; Type: T; Schema: s; Owner: o` comment
 * and the SQL under it; `key` is `Type|Name` (a constraint's name carries its table), unique per object.
 * The preamble (SET lines) is dropped: every baseline carries one fixed preamble instead, so the
 * dump's PostgreSQL major never leaks into a file production's major must read.
 */
export function parseDump(text) {
  const re = /^--\n-- (Data for )?Name: (.*?); Type: (.*?); Schema: (.*?); Owner: (.*)\n--\n/gm;
  const heads = [...text.matchAll(re)];
  return heads.map((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : text.indexOf('\n--\n-- PostgreSQL database dump complete', m.index);
    const body = text.slice(m.index + m[0].length, end === -1 ? text.length : end).trim();
    const data = Boolean(m[1]);
    const type = m[3];
    const name = m[2];
    return { key: `${data ? 'DATA ' : ''}${type}|${name}`, type, name, data, sql: body };
  });
}

/** The table a block belongs to, when it belongs to one: how a constraint, index or trigger follows its table's owner. */
export function blockTable(block) {
  if (block.type === 'TABLE' || block.type === 'TABLE DATA') return block.name;
  const on = /^(?:CREATE (?:UNIQUE )?INDEX \S+ ON (?:ONLY )?public\.|CREATE (?:CONSTRAINT )?TRIGGER .*? ON public\.|ALTER TABLE (?:ONLY )?public\.)("?[\w]+"?)/m.exec(
    block.sql
  );
  return on ? on[1].replace(/"/g, '') : null;
}

/** pg_dump orders the columns of a CREATE TABLE as the table has them; a table grown by ALTER differs from one built whole only in that order. */
function sortColumns(sql) {
  const m = /^(CREATE TABLE [^\n]*\(\n)([\s\S]*?)(\n\);?)$/m.exec(sql);
  if (!m) return sql;
  const lines = m[2].split('\n').map((l) => l.replace(/,$/, ''));
  lines.sort();
  return sql.replace(m[0], `${m[1]}${lines.join(',\n')}${m[3]}`);
}

/**
 * PostgreSQL parses `(ARRAY['a'::varchar, 'b'::varchar])::text[]` into `ARRAY[('a'::varchar)::text, ...]`: the
 * same expression, deparsed differently the first time a dumped CHECK or partial index is loaded again.
 * Both spellings are reduced to the second so a dump and its reload compare equal.
 */
export function canonArrayCasts(sql) {
  return sql.replace(/\(ARRAY\[((?:'(?:[^']|'')*'::character varying(?:, )?)+)\]\)::text\[\]/g, (_, items) =>
    `ARRAY[${items.replace(/('(?:[^']|'')*'::character varying)/g, '($1)::text')}]`
  );
}

/**
 * A dump reduced to what a comparison may rely on: blocks sorted by key, no ordering of columns, no
 * header. Two databases that hold the same schema produce the same string, whatever order their
 * objects were created in.
 */
export function normaliseDump(text) {
  return parseDump(text)
    .filter((b) => !(b.type === 'EXTENSION' && b.name === 'plpgsql') && !(b.type === 'COMMENT' && b.name === 'EXTENSION plpgsql'))
    .map((b) => `-- ${b.key}\n${canonArrayCasts(b.type === 'TABLE' ? sortColumns(b.sql) : b.sql)}`)
    .sort()
    .join('\n\n');
}

export const PREAMBLE = [
  "SET client_encoding = 'UTF8';",
  'SET standard_conforming_strings = on;',
  "SELECT pg_catalog.set_config('search_path', '', false);",
  'SET check_function_bodies = false;',
  'SET client_min_messages = warning;'
].join('\n');

const readChain = (path) => readFileSync(join(REPO, path), 'utf8');

/**
 * THE REFERENCE: the schema the production chain builds. TypeORM `synchronize` of every service's
 * entities (the base both estates once had), then each service's migration files in deploy order.
 * Every block of the final dump is attributed to the SERVICE whose phase first produced its key, so
 * a baseline holds exactly what its service's entities and files brought. Returns the database too,
 * for the analyses that read its catalog.
 *
 * `entitiesTag` names the tag whose entities are synchronized (default: HEAD's); `read` returns a
 * file's text (default: the working tree). A cut's reference takes BOTH from the tag, so it needs
 * nothing that a later PR may delete or change; the HEAD check keeps HEAD's entities on purpose, so a
 * changed entity without its migration shows as a difference.
 */
export async function buildReference({ files, read = readChain, entitiesTag, retired = [], log = () => {} }) {
  const db = await newDb();
  const owners = new Map();
  const snapshot = async (owner) => {
    for (const b of parseDump(await dumpSchema(db))) if (!owners.has(b.key)) owners.set(b.key, owner);
  };
  for (const service of ORM_SERVICES) {
    const n = await synchronizeService(db, service, { tag: entitiesTag });
    log(`synchronize ${service}: ${n} entity files${entitiesTag ? ` at ${entitiesTag}` : ''}`);
    await snapshot(service);
  }
  const ormObjects = await catalogObjects(db);
  for (const service of SERVICES) {
    const mine = files.filter((f) => serviceOf(f) === service);
    for (const path of mine) await runMigrationFile(db, path, read(path));
    log(`chain ${service}: ${mine.length} files`);
    await snapshot(service);
  }
  // A column unmapped from its entity but not yet dropped: the entities no longer declare it, the held
  // drop migration has not shipped, so the database still has it (decided with the unmap-then-drop rule).
  for (const { table, column, type, enumType } of retired) {
    log(`retired column kept until its drop ships: ${table}.${column}`);
    // An enum column also owns its type, which synchronize no longer creates once the entity unmaps it.
    if (enumType) {
      const labels = enumType.values.map((v) => `'${v}'`).join(', ');
      await db.query(`DO $$ BEGIN CREATE TYPE public.${enumType.name} AS ENUM (${labels}); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    }
    await db.query(`ALTER TABLE public."${table}" ADD COLUMN IF NOT EXISTS "${column}" ${type}`);
  }
  return { db, owners, ormObjects };
}

/** THE CUT'S REFERENCE: the entities and the migration files exactly as `tag` held them. What a baseline is generated from. */
export function buildCutReference({ tag, log }) {
  return buildReference({ files: filesAtTag(tag), read: (p) => readAtTag(tag, p), entitiesTag: tag, log });
}

/**
 * Columns the entities no longer map whose drop is a later, held migration (unmap in one release, drop in
 * a later one: durable-rules-release-deploy). The HEAD reference keeps each, so an unmapping alone is no
 * difference against the baselines; DELETE the entry in the pull request that adds the drop migration (empty
 * between two unmap-then-drop pairs).
 */
export const RETIRED_COLUMNS = [
  // spaces.openedAt: unmapped by WP-R5 stage one, its DROP COLUMN is a held migration a release later.
  { table: 'spaces', column: 'openedAt', type: 'timestamp with time zone DEFAULT now() NOT NULL' },
  // dm_group_members.role: unmapped from the group-member entity, its DROP COLUMN (and the enum type) is a held migration a release later.
  {
    table: 'dm_group_members',
    column: 'role',
    type: "public.dm_group_members_role_enum DEFAULT 'member'::public.dm_group_members_role_enum NOT NULL",
    enumType: { name: 'dm_group_members_role_enum', values: ['admin', 'member'] },
  },
];

/**
 * THE WHOLE CHAIN AS IT STANDS TODAY, over HEAD's entities: the files the baselines replace (read from
 * the cut tag, so they may be deleted from the tree) followed by every file on disk no baseline replaces.
 */
export function buildHeadReference({ baselines, retired = RETIRED_COLUMNS, log }) {
  const tag = cutOf(baselines);
  const replaced = new Set(Object.values(baselines).flatMap(replacedFiles));
  const newer = newerFiles(baselines);
  const files = [...replaced, ...newer].sort();
  return buildReference({ files, read: (p) => (replaced.has(p) ? readAtTag(tag, p) : readChain(p)), retired, log });
}

/** Every public table holding a row: the reference data the chain wrote (the schema dump carries none). */
export async function seededTables(db) {
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  const out = [];
  for (const { tablename } of rows) {
    const c = (await db.query(`SELECT count(*)::int AS c FROM "${tablename}"`)).rows[0].c;
    if (c > 0) out.push(tablename);
  }
  return out;
}

/** A column default evaluated at install time: re-running it gives another value, so its stored value is no reference data. */
const VOLATILE_DEFAULT = /uuid_generate_v|gen_random_uuid|now\(\)|CURRENT_TIMESTAMP|clock_timestamp|nextval\(|random\(\)/i;

/**
 * The seed rows of one table as a deterministic INSERT block. A column whose default is volatile (a random
 * uuid, now()) is left out so the default fires on the fresh database: the dump would otherwise carry the
 * ids and timestamps of whichever replay generated it, and every regeneration would differ. Rows are
 * ordered by the kept columns. A volatile column no row of another table references is the only kind
 * dropped; one a seeded row points at would break the seed, so that is an error.
 */
export async function seedBlocks(db, table) {
  const { rows: cols } = await db.query(
    `SELECT a.attname AS name, pg_get_expr(d.adbin, d.adrelid) AS dflt
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    [`public."${table}"`]
  );
  const kept = cols.filter((c) => !(c.dflt && VOLATILE_DEFAULT.test(c.dflt))).map((c) => c.name);
  const dropped = cols.filter((c) => !kept.includes(c.name)).map((c) => c.name);
  if (dropped.length) {
    const { rows: fks } = await db.query(
      `SELECT conrelid::regclass::text AS from_table FROM pg_constraint
        WHERE contype = 'f' AND confrelid = $1::regclass AND conrelid <> confrelid`,
      [`public."${table}"`]
    );
    for (const { from_table } of fks) {
      const { rows: n } = await db.query(`SELECT count(*)::int AS c FROM ${from_table}`);
      if (n[0].c > 0) throw new Error(`seeded table ${table} has volatile columns (${dropped}) and rows of ${from_table} reference it`);
    }
  }
  const list = kept.map((c) => `"${c}"`).join(', ');
  const { rows } = await db.query(`SELECT ${list} FROM public."${table}" ORDER BY ${list}`);
  const lit = (v) => (v === null ? 'NULL' : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`);
  const sql = rows.map((r) => `INSERT INTO public.${table} (${list}) VALUES (${kept.map((c) => lit(r[c])).join(', ')});`).join(String.fromCharCode(10));
  return [{ key: `DATA TABLE DATA|${table}`, type: 'TABLE DATA', name: table, data: true, sql }];
}

/**
 * The baseline text of each service, from a reference. `replaces` names the migration files the
 * baseline stands for; the runner reads those header lines and nothing else of this file.
 */
export async function generateBaselines({ reference, replaces, cut, cutCommit }) {
  const { db, owners } = reference;
  const schema = parseDump(await dumpSchema(db));
  const seeded = await seededTables(db);
  const data = [];
  for (const t of seeded) data.push(...(await seedBlocks(db, t)));
  const tableOwner = new Map(schema.filter((b) => b.type === 'TABLE').map((b) => [b.name, owners.get(b.key)]));
  const out = {};
  for (const service of SERVICES) {
    const own = (b) => {
      if (b.type === 'EXTENSION' && b.name === 'plpgsql') return false;
      const table = blockTable(b);
      return (b.data || table ? tableOwner.get(table) ?? owners.get(b.key) : owners.get(b.key)) === service;
    };
    const blocks = [...schema.filter(own), ...data.filter(own)];
    const seededHere = seeded.filter((t) => tableOwner.get(t) === service);
    const lines = [
      `-- canari:baseline ${service}`,
      `-- canari:cut ${cut}`,
      `-- canari:cut-commit ${cutCommit}`,
      ...replaces.filter((f) => serviceOf(f) === service).map((f) => `-- canari:replaces ${f}`),
      ...seededHere.map((t) => `-- canari:seeded ${t}`),
      '-- GENERATED by `bun tools/migration-baseline/cli.mjs generate` from the entities and the migration chain; never hand-edited.',
      '-- Design, safety argument and the runner: docs/wiki/infrastructure/migration-baseline.md',
      '',
      PREAMBLE,
      ''
    ];
    for (const b of blocks) lines.push(`--\n-- ${b.data ? 'Data for ' : ''}Name: ${b.name}; Type: ${b.type}\n--\n\n${b.sql}\n`);
    out[service] = `${lines.join('\n')}`.replace(/\n+$/, '\n');
  }
  return out;
}

/** The migration files a baseline replaces, from its header. */
export function replacedFiles(baselineSql) {
  return [...baselineSql.matchAll(/^-- canari:replaces (\S+)$/gm)].map((m) => m[1]);
}

export function readBaselines(root = REPO) {
  const out = {};
  for (const service of SERVICES) {
    const p = join(root, baselinePath(service));
    if (existsSync(p)) out[service] = readFileSync(p, 'utf8');
  }
  return out;
}

/**
 * THE FRESH INSTALL, as the runner performs it: every baseline in service order, then the migration
 * files no baseline replaces, in deploy order.
 */
export async function buildFromBaseline({ baselines, newer, log = () => {} }) {
  const db = await newDb();
  for (const service of SERVICES) {
    if (!baselines[service]) continue;
    await applyBaselineFile(db, baselinePath(service), baselines[service]);
    log(`baseline ${service} applied`);
  }
  for (const path of newer) await runMigrationFile(db, path, readChain(path));
  log(`${newer.length} newer file(s) applied`);
  return db;
}

/** The migration files on disk that no baseline replaces. */
export function newerFiles(baselines, root = REPO) {
  const replaced = new Set(Object.values(baselines).flatMap(replacedFiles));
  return listMigrations(root).filter((f) => !replaced.has(f));
}

/**
 * Every named object of a database's public schema, one string each (`table:t`, `column:t.c`,
 * `index:i`, `constraint:t.c`, `trigger:n`, `function:f`, `type:t`). The vocabulary the churn and
 * dead-object analyses compare.
 */
export async function catalogObjects(db) {
  const q = async (sql) => (await db.query(sql)).rows.map((r) => r.o);
  const out = new Set();
  const add = (kind, rows) => rows.forEach((r) => out.add(`${kind}:${r}`));
  add('table', await q("SELECT tablename AS o FROM pg_tables WHERE schemaname = 'public'"));
  add('column', await q("SELECT table_name || '.' || column_name AS o FROM information_schema.columns WHERE table_schema = 'public'"));
  add('index', await q("SELECT indexname AS o FROM pg_indexes WHERE schemaname = 'public'"));
  add(
    'constraint',
    await q(
      "SELECT c.relname || '.' || k.conname AS o FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid WHERE c.relnamespace = 'public'::regnamespace"
    )
  );
  add('trigger', await q('SELECT tgname AS o FROM pg_trigger WHERE NOT tgisinternal'));
  add(
    'function',
    await q(
      "SELECT proname AS o FROM pg_proc p WHERE pronamespace = 'public'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')"
    )
  );
  add(
    'type',
    await q("SELECT typname AS o FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typtype IN ('e', 'd')")
  );
  return out;
}
