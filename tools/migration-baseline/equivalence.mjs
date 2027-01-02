// What `compare` may call equal on a LIVE estate, and nothing else: spellings that mean the same schema.
// `check` and the frozen test never read this: there the two databases are built from one source, so a
// different name or spelling is a finding. Design: docs/wiki/infrastructure/migration-baseline.md.
import { sortColumns } from './lib.mjs';

/** A name TypeORM derives from a hash: it carries no intent, so the other side's name may stand in for it. */
const TYPEORM_NAME = /^(?:PK|FK|UQ|CHK|IDX|REL)_[0-9a-f]{25,32}$/;

const unquote = (name) => name.replace(/^"|"$/g, '');

/** Whether two object names may differ: at least one of them is TypeORM's hash. */
export const interchangeableNames = (a, b) => TYPEORM_NAME.test(unquote(a)) || TYPEORM_NAME.test(unquote(b));

/** The block types that are one named object each, and the pattern that finds that name. */
const NAMED_BLOCKS = {
  CONSTRAINT: /ADD CONSTRAINT ("[^"]+"|\S+) /,
  'FK CONSTRAINT': /ADD CONSTRAINT ("[^"]+"|\S+) /,
  INDEX: /^CREATE (?:UNIQUE )?INDEX ("[^"]+"|\S+) /
};

/**
 * One column default or constraint spelled two ways: `uuid_generate_v4()` and `gen_random_uuid()` both
 * make a random (v4) uuid; `'1'::smallint` and `'1'::bigint` are the integer literal 1; the name PostgreSQL 18 gives a
 * NOT NULL is only a name, the column's nullability is what is compared. Any other difference stays.
 */
export function canonTableSpelling(sql) {
  const spelled = sql
    .replace(/DEFAULT public\.uuid_generate_v4\(\)/g, 'DEFAULT gen_random_uuid()')
    .replace(/DEFAULT '(-?\d+)'::(?:smallint|bigint)/g, 'DEFAULT $1')
    .replace(/CONSTRAINT (?:"[^"]+_not_null"|\w+_not_null) NOT NULL/g, 'NOT NULL');
  return sortColumns(spelled);
}

const CHECK_LINE = /^(\s*CONSTRAINT )("[^"]+"|\S+)( CHECK .*?),?$/;

/**
 * The built side of a TABLE with each TypeORM-named CHECK given the live name of the CHECK that has the
 * same expression, plus what was renamed. A CHECK with no such twin keeps its name and stays a difference.
 */
export function adoptCheckNames(built, live) {
  const checks = (sql) => sql.split('\n').map((line) => CHECK_LINE.exec(line)).filter(Boolean);
  const liveLines = new Set(live.split('\n').map((l) => l.replace(/,$/, '')));
  const builtLines = new Set(built.split('\n').map((l) => l.replace(/,$/, '')));
  const spare = checks(live).filter((m) => !builtLines.has(m[0].replace(/,$/, '')));
  const renamed = [];
  const lines = built.split('\n').map((line) => {
    const mine = CHECK_LINE.exec(line);
    if (!mine || liveLines.has(line.replace(/,$/, ''))) return line;
    const twin = spare.findIndex((m) => m[3] === mine[3] && interchangeableNames(mine[2], m[2]));
    if (twin < 0) return line;
    const [other] = spare.splice(twin, 1);
    renamed.push(`${unquote(mine[2])} = ${unquote(other[2])}`);
    return line.replace(`${mine[1]}${mine[2]}`, `${mine[1]}${other[2]}`);
  });
  return { sql: sortColumns(lines.join('\n')), renamed };
}

/**
 * Removes from two key-to-blocks maps what differs only in name or spelling: TABLE blocks are rewritten
 * in place to their canonical spelling, and a constraint or index present on one side only is paired with
 * the other side's object of the same type and definition when one of the two names is TypeORM's hash.
 * Returns new maps and the pairs, as `renamed` lines.
 */
export function equate(built, live) {
  const a = new Map(built);
  const b = new Map(live);
  const renamed = [];
  for (const key of a.keys()) {
    if (!key.startsWith('TABLE|') || !b.has(key)) continue;
    const want = a.get(key).map(canonTableSpelling);
    const have = b.get(key).map(canonTableSpelling);
    if (want.length === 1 && have.length === 1) {
      const adopted = adoptCheckNames(want[0], have[0]);
      want[0] = adopted.sql;
      renamed.push(...adopted.renamed.map((r) => `${key}: CHECK ${r}`));
    }
    a.set(key, want);
    b.set(key, have);
  }
  const typeOf = (key) => key.slice(0, key.indexOf('|'));
  const oneSided = (from, other) =>
    [...from.keys()].filter((k) => NAMED_BLOCKS[typeOf(k)] && !other.has(k) && from.get(k).length === 1).sort();
  const spare = oneSided(b, a);
  for (const key of oneSided(a, b)) {
    const type = typeOf(key);
    const split = (sql) => {
      const m = NAMED_BLOCKS[type].exec(sql);
      return m ? { name: m[1], shape: sql.replace(m[1], '?') } : { name: '', shape: sql };
    };
    const mine = split(a.get(key)[0]);
    const twin = spare.findIndex((k) => {
      if (typeOf(k) !== type) return false;
      const other = split(b.get(k)[0]);
      return other.shape === mine.shape && interchangeableNames(mine.name, other.name);
    });
    if (twin < 0) continue;
    const [other] = spare.splice(twin, 1);
    renamed.push(`${key} = ${other}`);
    a.delete(key);
    b.delete(other);
  }
  return { built: a, live: b, renamed };
}
