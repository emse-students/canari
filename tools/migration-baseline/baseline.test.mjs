// The baselines are GENERATED, so what needs a test is the generator's contract:
//   1. the committed baselines are what the generator produces today (no drift, no hand edit)
//   2. baseline + the newer migrations builds the same schema as the whole old chain (THE equivalence)
//   3. that equivalence test can fail: a tampered baseline, a dropped newer file, a missing baseline each
//      make `check` report a difference (the mutation proofs, run on every CI pass)
//   4. the header each baseline carries is what the shell runner reads, and is consistent
// THE BASELINES ARE FROZEN AT THEIR CUT: generated from the entities and the migration files exactly as the
// cut tag held them, so neither an entity PR nor the deletion of the replaced files rewrites or breaks them.
// The tag must be fetched (git fetch --depth=1 origin tag <cut>): the test fails, never skips, without it.
// Run: cd tools/migration-baseline && bun test (the services' node_modules must be installed: the
// entities are compiled with tsc to get decorator metadata).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIVE_ONLY, check, compare, diffBlocks, parseCompareArgs } from './cli.mjs';
import { deadCandidates, statementKinds } from './churn.mjs';
import { canonTableSpelling, equate, interchangeableNames } from './equivalence.mjs';
import {
  EMPTY_DATABASE_NOOPS, REPO, RETIRED_COLUMNS, SERVICES, buildCutReference, buildFromBaseline, buildHeadReference, dumpSchema, canonArrayCasts, cleanBuilds, compileService,
  cutOf, filesAtTag, tagCommit, verifyCutCommit, generateBaselines, listMigrations, newDb, newerFiles, normaliseDump, ORM_SERVICES, parseDump,
  readBaselines, replacedFiles, seedBlocks, splitStatements
} from './lib.mjs';

const MINUTES = 60_000;
const baselines = readBaselines();
const NL = String.fromCharCode(10);

describe('splitStatements', () => {
  test('cuts on a top-level semicolon and drops comment-only fragments', () => {
    expect(splitStatements('SELECT 1; -- trailing' + NL + 'SELECT 2;' + NL + '-- only a comment' + NL)).toEqual([
      'SELECT 1;', '-- trailing' + NL + 'SELECT 2;'
    ]);
  });
  test('a semicolon inside a string, a quoted name, a comment or a dollar body does not cut', () => {
    const sql = [
      "INSERT INTO t VALUES ('a;b');",
      'SELECT "x;y" FROM t;',
      '/* a; b */ SELECT 3;',
      'DO $$ BEGIN PERFORM 1; PERFORM 2; END $$;',
      'SELECT $tag$ ; $tag$;'
    ].join(NL);
    expect(splitStatements(sql)).toHaveLength(5);
  });
  test('an escaped quote does not end the string early', () => {
    expect(splitStatements("SELECT 'it''s; fine'; SELECT 2;")).toHaveLength(2);
  });
});

const dumpOf = (...tables) =>
  tables
    .map(([name, cols]) => ['--', `-- Name: ${name}; Type: TABLE; Schema: public; Owner: -`, '--', '', `CREATE TABLE public.${name} (`, cols.map((c) => '    ' + c).join(',' + NL), ');', ''].join(NL))
    .join(NL) + NL + '--' + NL + '-- PostgreSQL database dump complete' + NL;

describe('the comparison form of a dump', () => {
  test('both deparsings of a text[] CHECK compare equal', () => {
    const first = "CHECK ((kind = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))";
    const second = "CHECK ((kind = ANY (ARRAY[('a'::character varying)::text, ('b'::character varying)::text])))";
    expect(canonArrayCasts(first)).toBe(canonArrayCasts(second));
    expect(canonArrayCasts(first)).not.toContain(')::text[]');
  });
  test('the order of objects and of table columns does not matter, their content does', () => {
    const a = dumpOf(['t', ['a integer', 'b text']], ['u', ['x integer']]);
    const b = dumpOf(['u', ['x integer']], ['t', ['b text', 'a integer']]);
    expect(normaliseDump(a)).toBe(normaliseDump(b));
    expect(normaliseDump(a)).not.toBe(normaliseDump(b.replace('b text', 'b bigint')));
  });
  test('parseDump gives every block a type and a name', () => {
    const blocks = parseDump(dumpOf(['t', ['a integer']]));
    expect(blocks.map((x) => x.key)).toEqual(['TABLE|t']);
  });
});

describe('seed rows are deterministic', () => {
  test('a column with a volatile default is left to its default, the rest is ordered', async () => {
    const db = await newDb();
    await db.exec(`CREATE TABLE seeds (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), at timestamptz DEFAULT now() NOT NULL, kind text NOT NULL, note text);
      INSERT INTO seeds (kind, note) VALUES ('b', NULL), ('a', 'it''s');`);
    const [block] = await seedBlocks(db, 'seeds');
    expect(block.sql.split(NL)).toEqual([
      'INSERT INTO public.seeds ("kind", "note") VALUES (' + "'a', 'it''s');",
      'INSERT INTO public.seeds ("kind", "note") VALUES (' + "'b', NULL);"
    ]);
    await db.exec('CREATE TABLE refs (seed uuid REFERENCES seeds(id))');
    expect(await seedBlocks(db, 'seeds')).toHaveLength(1);
    await db.exec('INSERT INTO refs SELECT id FROM seeds LIMIT 1');
    await expect(seedBlocks(db, 'seeds')).rejects.toThrow(/reference it/);
    await db.close();
  });
});

describe('the committed baselines are well formed', () => {
  test('every service has one, with its header', () => {
    expect(Object.keys(baselines).sort()).toEqual([...SERVICES].sort());
    for (const [service, sql] of Object.entries(baselines)) {
      expect(sql.split(NL, 1)[0]).toBe(`-- canari:baseline ${service}`);
      expect(sql).toMatch(/^-- canari:cut v\d+\.\d+\.\d+$/m);
      expect(sql).toMatch(/^-- canari:cut-commit [0-9a-f]{40}$/m);
      expect(sql).toContain('GENERATED');
      expect(sql.includes('\r')).toBe(false);
    }
  });
  test('a baseline replaces only files of its own service, that its cut tag holds, once', () => {
    const seen = new Set();
    const atCut = new Set(filesAtTag(cutOf(baselines)));
    for (const [service, sql] of Object.entries(baselines)) {
      const files = replacedFiles(sql);
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        expect(f.startsWith(`apps/${service}/src/migrations/`)).toBe(true);
        expect(atCut.has(f)).toBe(true);
        expect(seen.has(f)).toBe(false);
        seen.add(f);
      }
    }
  });
  test('a replaced set is a prefix of its service chain: no newer file sorts before a replaced one', () => {
    for (const [service, sql] of Object.entries(baselines)) {
      const replaced = new Set(replacedFiles(sql));
      const chain = [...new Set([...replaced, ...listMigrations()])].sort().filter((f) => f.startsWith(`apps/${service}/`));
      const firstNewer = chain.findIndex((f) => !replaced.has(f));
      if (firstNewer === -1) continue;
      expect(chain.slice(firstNewer).some((f) => replaced.has(f))).toBe(false);
    }
  });
  test('every tolerated empty-database no-op is inside a replaced set (else the list is stale)', () => {
    const replaced = new Set(Object.values(baselines).flatMap(replacedFiles));
    for (const f of Object.keys(EMPTY_DATABASE_NOOPS)) expect(replaced.has(f)).toBe(true);
  });
  test('no data statement of the baseline touches a table its header does not name as seeded', () => {
    for (const sql of Object.values(baselines)) {
      const seeded = new Set([...sql.matchAll(/^-- canari:seeded (\S+)$/gm)].map((m) => m[1]));
      for (const m of sql.matchAll(/^INSERT INTO (?:public\.)?"?(\w+)"?/gm)) expect(seeded.has(m[1])).toBe(true);
    }
  });
});

describe('equivalence with the whole chain, and the proof the test can fail', () => {
  let reference;
  beforeAll(async () => {
    ORM_SERVICES.forEach((s) => compileService(s, { rebuild: true }));
    reference = await buildHeadReference({ baselines });
  }, 15 * MINUTES);
  afterAll(async () => {
    await reference?.db.close();
    cleanBuilds();
  });

  test('baseline + newer migrations == the whole old chain', async () => {
    expect(await check({ baselines, reference })).toEqual([]);
  }, 15 * MINUTES);

  test('MUTATION: a column added to a baseline is reported', async () => {
    const sql = baselines['media-service'];
    const m = /^CREATE TABLE public\.(\w+) \(/m.exec(sql);
    expect(m).not.toBeNull();
    const tampered = { ...baselines, 'media-service': sql.replace(m[0], `${m[0]}${NL}    "smuggled" integer,`) };
    const diffs = await check({ baselines: tampered, reference });
    expect(diffs.some((d) => d.includes(`TABLE|${m[1]}`))).toBe(true);
  }, 15 * MINUTES);

  test('MUTATION: a constraint removed from a baseline is reported', async () => {
    const sql = baselines['social-service'];
    const line = /^ALTER TABLE ONLY public\.\w+\s*$/m.exec(sql);
    expect(line).not.toBeNull();
    const at = sql.indexOf(line[0]);
    const end = sql.indexOf(';', at) + 1;
    const tampered = { ...baselines, 'social-service': sql.slice(0, at) + sql.slice(end) };
    expect((await check({ baselines: tampered, reference })).length).toBeGreaterThan(0);
  }, 15 * MINUTES);

  test('MUTATION: a newer migration the fresh install forgets is reported', async () => {
    const newer = newerFiles(baselines);
    expect(newer.length).toBeGreaterThan(0);
    // Forget the first newer file that CHANGES THE SCHEMA. A data-only file (a held one that nulls
    // values at rest, say) leaves an empty database's schema identical whether it runs or not, so
    // forgetting it is rightly no difference: the equivalence compares schema, and such a file is
    // applied but proves nothing. Picking newer[0] blindly made this test depend on which service
    // sorts first and on whether its newest file is DDL.
    const forgotten = newer.find((f) => statementKinds(readFileSync(join(REPO, f), 'utf8')).ddl);
    expect(forgotten).toBeDefined();
    const diffs = await check({ baselines, newer: newer.filter((f) => f !== forgotten), reference });
    expect(diffs.length).toBeGreaterThan(0);
  }, 15 * MINUTES);

  test('a retired column entry is kept in the HEAD reference: a stale one (its drop already applied) shows as a difference', async () => {
    // The mechanism is proved with an injected entry (a stale one, independent of the live list): queued_message.content is in the baselines and dropped by chat-delivery 244, so
    // an entry naming it re-adds the column the chain no longer has.
    expect(RETIRED_COLUMNS.every((c) => c.table && c.column && c.type)).toBe(true);
    const stale = await buildHeadReference({ baselines, retired: [{ table: 'queued_message', column: 'content', type: 'character varying' }] });
    try {
      const diffs = await check({ baselines, reference: stale });
      expect(diffs.some((d) => d.includes('TABLE|queued_message'))).toBe(true);
    } finally {
      await stale.db.close();
    }
  }, 15 * MINUTES);

  test('MUTATION: a missing baseline (its files not replayed either) is reported', async () => {
    const { ['media-service']: _gone, ...rest } = baselines;
    const diffs = await check({ baselines: rest, newer: newerFiles(rest).filter((f) => !f.includes('media-service')), reference });
    expect(diffs.length).toBeGreaterThan(0);
  }, 15 * MINUTES);
});

describe('a live dump compared with the baselines (Proof 2 of the deletion)', () => {
  // The "live" database: what a deploy of the cut built, plus what only a running estate holds.
  let built;
  let live;
  const release = cutOf(baselines);
  beforeAll(async () => {
    built = await buildFromBaseline({ baselines, newer: [] });
    await built.exec(`CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS unaccent;`);
    live = await dumpSchema(built);
  }, 15 * MINUTES);
  afterAll(async () => built?.close());

  test('the ledger and the boot-time extensions are excused by name, CRLF included', async () => {
    const { differences, expected } = await compare(live.replaceAll(NL, String.fromCharCode(13) + NL), { release });
    expect(differences).toEqual([]);
    expect(expected.map((e) => e.split(' - ')[0]).sort()).toEqual(Object.keys(LIVE_ONLY).sort());
  }, 15 * MINUTES);

  test('MUTATION: a forgotten column, a drifted one and an extra table are each reported with their SQL', async () => {
    await built.exec(`CREATE TABLE smuggled (a integer);
      ALTER TABLE users ADD COLUMN drifted integer;`);
    const { differences } = await compare(await dumpSchema(built), { release });
    expect(differences.find((d) => d.startsWith('TABLE|smuggled: only on the live database'))).toContain('CREATE TABLE public.smuggled');
    expect(differences.find((d) => d.startsWith('TABLE|users: differs'))).toContain('drifted integer');
    await built.exec('DROP TABLE smuggled; DROP TABLE mail_check_round;');
    const after = await compare(await dumpSchema(built), { release });
    expect(after.differences.some((d) => d.startsWith('TABLE|mail_check_round: missing on the live database'))).toBe(true);
  }, 15 * MINUTES);

  test('a constraint named by PostgreSQL and not by TypeORM is no difference, and is reported as name-only', async () => {
    const other = await buildFromBaseline({ baselines, newer: [] });
    try {
      const { rows } = await other.query(`SELECT conname, conrelid::regclass::text AS relation FROM pg_constraint WHERE contype = 'p' AND conname ~ '^PK_[0-9a-f]{27}$' ORDER BY conname LIMIT 1`);
      await other.exec(`ALTER TABLE ${rows[0].relation} RENAME CONSTRAINT "${rows[0].conname}" TO renamed_by_hand_pkey`);
      const { differences, renamed } = await compare(await dumpSchema(other), { release });
      expect(differences).toEqual([]);
      expect(renamed.join(NL)).toContain('renamed_by_hand_pkey');
    } finally {
      await other.close();
    }
  }, 15 * MINUTES);

  test('an input with no schema block is refused, not read as an empty database', async () => {
    await expect(compare('pg_dump: error: connection refused', { release })).rejects.toThrow(/no schema block/);
  });

  test('a truncated dump is refused by its missing footer, not read as missing objects', async () => {
    const cut = live.slice(0, Math.floor(live.length / 2));
    await expect(compare(cut, { release })).rejects.toThrow(/truncated/);
  });

  test('a function body with a blank line then a comment stays one block', async () => {
    const other = await buildFromBaseline({ baselines, newer: [] });
    try {
      await other.exec(`CREATE FUNCTION public.commented() RETURNS integer LANGUAGE plpgsql AS $$
BEGIN

-- a comment after a blank line
RETURN 1;
END $$;`);
      const { differences } = await compare(await dumpSchema(other), { release });
      const mine = differences.filter((d) => d.startsWith('FUNCTION|commented'));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toContain('a comment after a blank line');
      expect(mine[0]).toContain('RETURN 1;');
      expect(differences).toHaveLength(1);
    } finally {
      await other.close();
    }
  }, 15 * MINUTES);

  test('the newer files of a release are listed AND read at its tag, never from the working tree', async () => {
    // A throwaway repository: its tag holds a file this checkout does not have, plus a replaced one that must be skipped.
    const root = mkdtempSync(join(tmpdir(), 'baseline-tag-'));
    const git = (...args) => {
      const identity = { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...identity } });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const added = 'apps/social-service/src/migrations/999_fixture_of_the_tag.sql';
    const replaced = Object.values(baselines).flatMap(replacedFiles)[0];
    const other = await buildFromBaseline({ baselines, newer: [] });
    try {
      git('init', '-q');
      for (const [path, sql] of [[added, 'CREATE TABLE fixture_tagged (a integer);'], [replaced, 'THIS WOULD FAIL IF IT RAN;']]) {
        mkdirSync(join(root, path, '..'), { recursive: true });
        writeFileSync(join(root, path), sql);
      }
      git('add', '-A');
      const commit = git('commit-tree', git('write-tree'), '-m', 'fixture');
      git('update-ref', 'refs/tags/fixture-release', commit);
      writeFileSync(join(root, added), 'CREATE TABLE from_the_working_tree (a integer);');
      await other.exec('CREATE TABLE fixture_tagged (a integer);');
      const result = await compare(await dumpSchema(other), { release: 'fixture-release', root });
      expect(result.differences).toEqual([]);
      expect(result.commit).toBe(commit);
    } finally {
      await other.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 15 * MINUTES);

  test('a live-only key named like a prototype member is a difference, not an excused block', () => {
    const { differences, expected } = diffBlocks(new Map(), new Map([['constructor', ['x']], ['EXTENSION|pg_trgm', ['y']]]));
    expect(differences).toHaveLength(1);
    expect(differences[0]).toStartWith('constructor: only on the live database');
    expect(expected).toHaveLength(1);
  });

  test('only a TypeORM hash name is interchangeable', () => {
    expect(interchangeableNames('"PK_43f7a0e0b0549fe2581e9cb57bc"', 'workspace_invites_pkey')).toBe(true);
    expect(interchangeableNames('users_pkey', '"CHK_51f3c8317d996c7c20cebc0ce3"')).toBe(true);
    expect(interchangeableNames('"UQ_device_signature_key"', 'device_signature_key_key')).toBe(false);
    expect(interchangeableNames('"CHK_user_blocks_not_self"', 'user_blocks_check')).toBe(false);
  });

  const table = (...lines) => `CREATE TABLE public.t (${NL}${lines.map((l) => `    ${l}`).join(`,${NL}`)}${NL});`;
  const one = (key, sql) => new Map([[key, [sql]]]);
  const pk = (name, column = 'id') => one(`CONSTRAINT|t ${name}`, `ALTER TABLE ONLY public.t${NL}    ADD CONSTRAINT ${name} PRIMARY KEY (${column});`);
  const HASH = '"PK_43f7a0e0b0549fe2581e9cb57bc"';
  const CHK = '"CHK_51f3c8317d996c7c20cebc0ce3"';

  test('the same definition under a generated name is equal; another definition or two written names are not', () => {
    expect(diffBlocks(pk(HASH), pk('t_pkey')).differences).toEqual([]);
    expect(diffBlocks(pk(HASH), pk('t_pkey', 'other')).differences).toHaveLength(2);
    expect(diffBlocks(pk('written_one'), pk('written_two')).differences).toHaveLength(2);
    const index = (name, order) => one(`INDEX|${name}`, `CREATE INDEX ${name} ON public.t USING btree (a${order});`);
    expect(diffBlocks(index('"IDX_10d879ff6ab405de7a646a53e0"', ''), index('idx_t_a', '')).differences).toEqual([]);
    expect(diffBlocks(index('"IDX_10d879ff6ab405de7a646a53e0"', ''), index('idx_t_a', ' DESC')).differences).toHaveLength(2);
    const unique = one('INDEX|uq', 'CREATE UNIQUE INDEX uq ON public.t USING btree (a);');
    expect(diffBlocks(index('"IDX_10d879ff6ab405de7a646a53e0"', ''), unique).differences).toHaveLength(2);
    const partial = (name, where) => one(`INDEX|${name}`, `CREATE INDEX ${name} ON public.t USING btree (a)${where};`);
    expect(diffBlocks(partial('"IDX_10d879ff6ab405de7a646a53e0"', ' WHERE (a > 0)'), partial('idx_t_a', ' WHERE (a > 1)')).differences).toHaveLength(2);
    const fk = (name, action) => one(`CONSTRAINT|t ${name}`, `ALTER TABLE ONLY public.t${NL}    ADD CONSTRAINT ${name} FOREIGN KEY (u) REFERENCES public.u(id) ON DELETE ${action};`);
    expect(diffBlocks(fk('"FK_0b0549fe2581e9cb57bc43f7a0e"', 'CASCADE'), fk('t_u_fkey', 'CASCADE')).differences).toEqual([]);
    expect(diffBlocks(fk('"FK_0b0549fe2581e9cb57bc43f7a0e"', 'CASCADE'), fk('t_u_fkey', 'SET NULL')).differences).toHaveLength(2);
  });

  test('a second object of one definition is still reported: each name pairs once', () => {
    const two = new Map([...pk(HASH), ...pk('"PK_0000000000000000000000000a"')]);
    const { differences, renamed } = diffBlocks(two, pk('t_pkey'));
    expect(renamed).toHaveLength(1);
    expect(differences).toHaveLength(1);
  });

  test('equivalent spellings of a default are equal, and every other change of a column is a difference', () => {
    const built = table('id uuid DEFAULT public.uuid_generate_v4() NOT NULL', "n smallint DEFAULT '1'::smallint NOT NULL", "b bigint DEFAULT '0'::bigint NOT NULL", 'w integer NOT NULL');
    const live = table('id uuid DEFAULT gen_random_uuid() NOT NULL', 'n smallint DEFAULT 1 NOT NULL', 'b bigint DEFAULT 0 NOT NULL', 'w integer CONSTRAINT "t_old_not_null" NOT NULL');
    const run = (have) => diffBlocks(one('TABLE|t', built), one('TABLE|t', have)).differences;
    expect(run(live)).toEqual([]);
    for (const drift of [
      live.replace('DEFAULT 1 ', 'DEFAULT 2 '),
      live.replace('DEFAULT gen_random_uuid() ', ''),
      live.replace('w integer', 'w bigint'),
      live.replace('CONSTRAINT "t_old_not_null" NOT NULL', '')
    ]) expect(run(drift)).toHaveLength(1);
    expect(canonTableSpelling(table("s character varying DEFAULT '1'::character varying"))).toContain("'1'::character varying");
  });

  test('a CHECK under a generated name equals the same expression; a changed or absent CHECK does not', () => {
    const check = (name, expr) => `CONSTRAINT ${name} CHECK (${expr})`;
    const built = table(check(CHK, '(a > 0)'), 'a integer');
    const run = (b, have) => diffBlocks(one('TABLE|t', b), one('TABLE|t', have)).differences;
    expect(run(built, table(check('t_a_check', '(a > 0)'), 'a integer'))).toEqual([]);
    expect(run(built, table(check('t_a_check', '(a > 1)'), 'a integer'))).toHaveLength(1);
    expect(run(built, table('a integer'))).toHaveLength(1);
    expect(run(table('a integer'), table(check('t_a_check', '(a > 0)'), 'a integer'))).toHaveLength(1);
    expect(run(table(check('"CHK_written"', '(a > 0)'), 'a integer'), table(check('t_a_check', '(a > 0)'), 'a integer'))).toHaveLength(1);
    expect(equate(one('TABLE|t', built), one('TABLE|t', table(check('t_a_check', '(a > 0)'), 'a integer'))).renamed).toHaveLength(1);
  });

  test('the arguments of compare: both spellings of --release, and nothing it does not know', () => {
    expect(parseCompareArgs(['a.sql'])).toEqual({ file: 'a.sql', release: undefined });
    expect(parseCompareArgs(['a.sql', '--release', 't'])).toEqual({ file: 'a.sql', release: 't' });
    expect(parseCompareArgs(['--release=t', 'a.sql'])).toEqual({ file: 'a.sql', release: 't' });
    for (const args of [[], ['a.sql', '--relase', 't'], ['a.sql', '--relase=t'], ['a.sql', '--verbose'], ['a.sql', '--release'], ['a.sql', '--release='], ['a.sql', 'b.sql'], ['a.sql', '--release', 't', '--release=u']]) {
      expect(() => parseCompareArgs(args)).toThrow();
    }
  });
});

describe('the baselines are frozen at their cut', () => {
  test('regenerating from the cut tag reproduces every committed byte, and HEAD plays no part', async () => {
    const cut = cutOf(baselines);
    const replaces = filesAtTag(cut);
    expect([...replaces].sort()).toEqual(Object.values(baselines).flatMap(replacedFiles).sort());
    ORM_SERVICES.forEach((s) => compileService(s, { rebuild: true, tag: cut }));
    const reference = await buildCutReference({ tag: cut });
    try {
      const regenerated = await generateBaselines({ reference, replaces, cut, cutCommit: tagCommit(cut) });
      for (const service of SERVICES) expect(regenerated[service]).toBe(baselines[service]);
      // MUTATION: one flipped byte in a committed baseline is a difference
      const tampered = baselines['core-service'].replace('CREATE TABLE', 'CREATE  TABLE');
      expect(tampered).not.toBe(regenerated['core-service']);
    } finally {
      await reference.db.close();
      cleanBuilds();
    }
  }, 15 * MINUTES);

  test('the cut tag still points at the commit the baselines were built from', () => {
    // This repo moves a stable tag onto the shipped alpha's commit: the name alone pins nothing.
    expect(verifyCutCommit(baselines)).toBe(tagCommit(cutOf(baselines)));
  });

  test('a moved tag is refused by name (mutation: the recorded commit is not the tag has)', () => {
    const moved = Object.fromEntries(
      Object.entries(baselines).map(([k, sql]) => [k, sql.replace(/^-- canari:cut-commit [0-9a-f]{40}$/m, '-- canari:cut-commit ' + '0'.repeat(40))])
    );
    expect(() => verifyCutCommit(moved)).toThrow(/the tag moved/);
    const bare = Object.fromEntries(Object.entries(baselines).map(([k, sql]) => [k, sql.replace(/^-- canari:cut-commit .*$/m, '')]));
    expect(() => verifyCutCommit(bare)).toThrow(/record no single canari:cut-commit/);
  });

  test('the cut entities are not HEAD entities: the social baseline holds no column a post-cut migration adds', () => {
    // 204 and 206 add these after the cut; a baseline built from HEAD's entities would already hold them.
    expect(baselines['social-service']).not.toContain('packedMoves');
    expect(baselines['social-service']).not.toContain('gapTail');
  });

  test('the baseline files sit where the runner looks for them', () => {
    for (const service of SERVICES) expect(existsSync(join(REPO, 'apps', service, 'src', 'baseline', 'baseline.sql'))).toBe(true);
  });
});

describe('the churn analysis', () => {
  test('statementKinds tells a data fix from DDL and ignores comments', () => {
    expect(statementKinds('-- ALTER TABLE x' + NL + 'UPDATE t SET a = 1;')).toEqual({ ddl: false, data: true });
    expect(statementKinds('ALTER TABLE t ADD COLUMN IF NOT EXISTS a int;')).toEqual({ ddl: true, data: false });
  });
  test('deadCandidates lists a migration-added table or column no source names, and only those', () => {
    const base = new Set(['table:live', 'column:live.id']);
    const final = new Set([...base, 'table:orphan', 'column:orphan.x', 'column:live.used', 'column:live.unused', 'table:schema_migrations']);
    const dead = deadCandidates({ base, final }, 'SELECT used FROM live');
    expect(dead.tables).toEqual(['orphan']);
    expect(dead.columns).toEqual(['orphan.x', 'live.unused']);
    // MUTATION: naming the column in the corpus removes it from the list
    expect(deadCandidates({ base, final }, 'live unused orphan used x').tables).toEqual([]);
  });
});
