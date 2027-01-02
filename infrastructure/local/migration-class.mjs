// Classifies a migration file as SCHEMA-ONLY (the local replay may run it) or OTHER (it is skipped).
//
// WHY. The local database is a developer's: it holds their communities, salons and MLS state. Most
// migration files are not schema - they backfill, rewrite, delete (042 deletes every community, chat-delivery
// 015 every distribution group, 130 raises on partial data). Replaying them on every start would destroy
// that data, so the replay is an ALLOWLIST: only a file whose every statement is on the list below runs.
// The synchronized schema already carries what the entities declare; what only a migration creates
// (a table, an index, a function) is exactly what these statements add, and each is idempotent.
//
// ALLOWED statements (conservative: when unsure, OTHER - a skipped file is reported, a destroyed row is not):
//   CREATE TABLE IF NOT EXISTS (not `AS SELECT`), CREATE [UNIQUE] INDEX IF NOT EXISTS,
//   CREATE SEQUENCE IF NOT EXISTS, CREATE EXTENSION IF NOT EXISTS, COMMENT ON, SET lock_timeout /
//   statement_timeout, BEGIN/COMMIT around them, ALTER TABLE ... ADD COLUMN IF NOT EXISTS (nothing else in the statement),
//   and ALTER TABLE <t> ALTER COLUMN <c> DROP NOT NULL ending the statement (a relaxed column, idempotent),
//   and ALTER TABLE <t> DROP CONSTRAINT IF EXISTS <one identifier> ending the statement (a bare or a
//   double-quoted name, so neither `,DROP "a"` nor a glued `CASCADE` can ride along),
//   and CREATE OR REPLACE FUNCTION ... (the body is a dollar quote, never run by the CREATE), DROP TRIGGER IF
//   EXISTS <n> ON <t> and CREATE TRIGGER <n> ... ON <t> (no row is read or rewritten; a replay leaves the
//   same function and trigger),
//   and ALTER TABLE <t> ADD CONSTRAINT <n> CHECK (...) ONLY inside a BEGIN/COMMIT and only after the
//   file's own `ALTER TABLE <t> DROP CONSTRAINT IF EXISTS <n>` (a drop-and-add of one check, atomic and
//   idempotent: a replay leaves the same constraint, and no row is rewritten).
//   and a DEFINE-ONLY file of plain functions (`CREATE OR REPLACE FUNCTION ... RETURNS <not trigger>
//   LANGUAGE plpgsql|sql AS $$`, with only SET timeouts, BEGIN/COMMIT and COMMENT ON around): there alone a
//   body may name INSERT (migration 275), since nothing in the file calls it and no trigger can attach it.
// Anything else - INSERT, UPDATE, DELETE, any other DROP, TRUNCATE, DO, BEGIN/COMMIT, ADD CONSTRAINT, TYPE changes,
// RENAME, a backslash meta-command - makes the whole file OTHER.
//
// `bun infrastructure/local/migration-class.mjs --write` regenerates `migrations-local-replay.txt`; the
// guard test (`local-migrations.test.mjs`) fails when the list and this classifier disagree.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Strips comments and string/dollar-quote contents, leaving statement skeletons split on `;`. */
export function statements(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      while (i < sql.length && sql[i] !== '\n') i++;
    } else if (two === '/*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql.slice(i, i + 2) === '/*') (depth++, (i += 2));
        else if (sql.slice(i, i + 2) === '*/') (depth--, (i += 2));
        else i++;
      }
      out += ' ';
    } else if (c === "'") {
      // An E'...' string reads backslash escapes (' does not end it), so this scanner cannot know where
      // it ends: unreadable. A backslash in ANY string, or a string never closed, is unreadable too.
      if (/[Ee]/.test(sql[i - 1] ?? '') && !/[A-Za-z0-9_$]/.test(sql[i - 2] ?? ' ')) return null;
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === '\\') return null;
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          closed = true;
          break;
        } else i++;
      }
      if (!closed) return null;
      i++;
      out += "''";
    } else if (c === '"') {
      const j = sql.indexOf('"', i + 1);
      if (j < 0) return null; // unterminated: unreadable (indexOf -1 would also rewind the loop)
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === '$' && /^\$[A-Za-z_0-9]*\$/.test(sql.slice(i))) {
      const tag = sql.slice(i).match(/^\$[A-Za-z_0-9]*\$/)[0];
      const j = sql.indexOf(tag, i + tag.length);
      if (j < 0) return null; // unterminated: unreadable, so OTHER
      out += '$$';
      i = j + tag.length;
    } else {
      out += c;
      i++;
    }
  }
  // Strings, comments and dollar quotes are gone: a backslash left is a psql meta-command (\gexec, \!).
  if (out.includes('\\')) return null;
  return out
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const DROP_RE =
  /^ALTER TABLE (IF EXISTS )?(ONLY )?("[^"]+"|[A-Za-z_][A-Za-z0-9_$.]*) DROP CONSTRAINT IF EXISTS ("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)$/i;
/** The head of one ADD CONSTRAINT ... CHECK ( ; the parenthesis must close at the END of the statement. */
const ADD_CHECK_HEAD_RE =
  /^ALTER TABLE (IF EXISTS )?(ONLY )?("[^"]+"|[A-Za-z_][A-Za-z0-9_$.]*) ADD CONSTRAINT ("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*) CHECK \(/i;

/**
 * One CHECK constraint and nothing else in the statement: the `(` opening the CHECK closes exactly
 * at the last character. A greedy `.*\)` crossed commas, so `CHECK (a > 0), DROP COLUMN x` (a column
 * dropped next to the constraint) matched. Strings and comments are already gone from `s`.
 * @returns the head's match, or null
 */
function matchAddCheck(s) {
  const head = s.match(ADD_CHECK_HEAD_RE);
  if (!head) return null;
  let depth = 1;
  for (let i = head[0].length; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth === 0) return i === s.length - 1 ? head : null;
    }
  }
  return null;
}

/** A function that is NOT a trigger one: parameters are bare names and types (no parenthesis, no default call). */
const FUNCTION_RE =
  /^CREATE OR REPLACE FUNCTION [A-Za-z_][A-Za-z0-9_]*\([A-Za-z0-9_, ]*\) RETURNS (?!(?:event_)?trigger\b)[A-Za-z_][A-Za-z0-9_]* LANGUAGE (?:plpgsql|sql) AS \$\$$/i;

/** What may stand next to such a function in a file that only defines: nothing that could call or attach it. */
const DEFINE_ONLY_COMPANIONS = /^(SET (LOCAL )?(lock_timeout|statement_timeout)\b|COMMENT ON |(BEGIN|COMMIT|START TRANSACTION)( TRANSACTION)?$)/i;

const ALLOWED = [
  [FUNCTION_RE, 'CREATE OR REPLACE FUNCTION'],
  [/^CREATE TABLE IF NOT EXISTS /i, 'CREATE TABLE', (s) => !/\bAS SELECT\b/i.test(s)],
  [/^CREATE (UNIQUE )?INDEX (CONCURRENTLY )?IF NOT EXISTS /i, 'CREATE INDEX'],
  // A new sequence holds no row of anyone's; IF NOT EXISTS leaves an existing one (and its value) as it is.
  [/^CREATE SEQUENCE IF NOT EXISTS /i, 'CREATE SEQUENCE'],
  [/^CREATE EXTENSION IF NOT EXISTS /i, 'CREATE EXTENSION'],
  [/^COMMENT ON /i, 'COMMENT'],
  // A transaction wrapper changes no data; what is inside it is judged statement by statement.
  [/^(BEGIN|COMMIT|START TRANSACTION)( TRANSACTION)?$/i, 'transaction wrapper'],
  [/^SET (LOCAL )?(lock_timeout|statement_timeout)\b/i, 'SET timeout'],
  // Removing a constraint rewrites no row, and IF EXISTS makes it a no-op the second time. ONE
  // identifier, bare or double-quoted, then the end: `\S+` let `c,DROP"a"` (a column) and `"c"CASCADE`
  // through (review of #4464).
  [
    /^ALTER TABLE (IF EXISTS )?(ONLY )?("[^"]+"|[A-Za-z_][A-Za-z0-9_$.]*) DROP CONSTRAINT IF EXISTS ("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)$/i,
    'DROP CONSTRAINT IF EXISTS',
  ],
  // Relaxing a column rewrites no row and is a no-op the second time (an already nullable column). ONE
  // identifier each, then the end, so nothing rides along (`DROP NOT NULL, DROP COLUMN x`). Without it a
  // migration pairing a new column with a relaxed one is skipped and the column the code reads is missing.
  [
    /^ALTER TABLE (IF EXISTS )?(ONLY )?("[^"]+"|[A-Za-z_][A-Za-z0-9_$.]*) ALTER COLUMN ("[^"]+"|[A-Za-z_][A-Za-z0-9_$]*) DROP NOT NULL$/i,
    'DROP NOT NULL',
  ],
  // A function is only DEFINED here (its body is a dollar quote, stripped above); a trigger fires on later
  // writes and rewrites nothing now. DROP TRIGGER IF EXISTS is the re-create idiom, ONE name on ONE table.
  [/^CREATE OR REPLACE FUNCTION [A-Za-z_][A-Za-z0-9_]*\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$$/i, 'CREATE OR REPLACE FUNCTION (trigger)'],
  [/^DROP TRIGGER IF EXISTS [A-Za-z_][A-Za-z0-9_]* ON [A-Za-z_][A-Za-z0-9_]*$/i, 'DROP TRIGGER IF EXISTS'],
  // BEFORE INSERT, or BEFORE UPDATE OF <one column>, each with an optional WHEN of plain comparisons (no
  // parenthesis inside, so no function call): it stamps the row being written and nothing else, the body being
  // held to that by the data-changing-word check in classify().
  [
    /^CREATE TRIGGER [A-Za-z_][A-Za-z0-9_]* BEFORE (?:INSERT|UPDATE OF (?:[A-Za-z_][A-Za-z0-9_]*|"[A-Za-z_][A-Za-z0-9_]*")) ON [A-Za-z_][A-Za-z0-9_]* FOR EACH ROW (?:WHEN \([A-Za-z0-9_."' <>=!]*\) )?EXECUTE FUNCTION [A-Za-z_][A-Za-z0-9_]*\(\)$/i,
    'CREATE TRIGGER',
  ],
  [
    /^ALTER TABLE (IF EXISTS )?(ONLY )?\S+ ADD COLUMN IF NOT EXISTS /i,
    'ADD COLUMN IF NOT EXISTS',
    (s) =>
      !/\b(DROP|RENAME|ALTER COLUMN|ADD CONSTRAINT|SET DATA|TYPE)\b/i.test(
        s.replace(/\b(DEFAULT|CHECK)\b[^,]*/gi, '')
      ),
  ],
];

/** A foreign key's referential action, whole: nothing else that starts with `ON DELETE` or `ON UPDATE`. */
const REFERENTIAL_ACTION_RE = /\bON\s+(DELETE|UPDATE)\s+(CASCADE|RESTRICT|NO\s+ACTION|SET\s+(NULL|DEFAULT))\b/gi;

/** @returns {{kind: 'schema'|'other', reason: string}} */
export function classify(sql) {
  // A trigger function is only DEFINED by its CREATE, but it RUNS on every later write, so it is replay-safe
  // only when its body cannot change data other than the row it stamps. A dollar-quoted body naming a data-
  // changing or dynamic statement is never replayed, whatever the statement around it looks like. The one
  // exception is INSERT in a define-only file of plain functions (see the header): nothing there runs it.
  const list = statements(sql);
  const defineOnly =
    list !== null &&
    list.some((s) => FUNCTION_RE.test(s)) &&
    list.every((s) => FUNCTION_RE.test(s) || DEFINE_ONLY_COMPANIONS.test(s));
  const forbidden = defineOnly
    ? /\b(DELETE|UPDATE|TRUNCATE|EXECUTE|DROP)\b/i
    : /\b(DELETE|UPDATE|INSERT|TRUNCATE|EXECUTE|DROP)\b/i;
  for (const m of sql.matchAll(/\$([A-Za-z_0-9]*)\$([\s\S]*?)\$\1\$/g)) {
    // `ON DELETE CASCADE` declares what a foreign key does later; it is not a statement of the body.
    const hit = m[2].replace(REFERENTIAL_ACTION_RE, ' ').match(forbidden);
    if (hit) return { kind: 'other', reason: `a function body names ${hit[1].toUpperCase()}, not schema-only` };
  }
  if (list === null) return { kind: 'other', reason: 'unreadable (an E-string, a backslash, or an unterminated quote or dollar quote)' };
  if (list.length === 0) return { kind: 'other', reason: 'no statement' };
  const opens = list.filter((s) => /^(BEGIN|START TRANSACTION)/i.test(s)).length;
  const closes = list.filter((s) => /^COMMIT/i.test(s)).length;
  if (opens !== closes) return { kind: 'other', reason: 'an unbalanced BEGIN/COMMIT would leak a transaction into the session' };
  const kinds = new Set();
  const dropped = new Set(); // `<transaction>|<table>|<constraint>`, dropped IF EXISTS in THAT transaction
  let depth = 0;
  let txn = 0; // which transaction a statement is in: an ADD may only follow a DROP of its own
  for (const s of list) {
    if (/^(BEGIN|START TRANSACTION)/i.test(s)) (depth++, txn++);
    else if (/^COMMIT/i.test(s)) depth--;
    const drop = s.match(DROP_RE);
    if (drop && depth > 0) dropped.add(`${txn}|${drop[3]}|${drop[4]}`.toLowerCase());
    const add = matchAddCheck(s);
    if (add) {
      if (depth > 0 && dropped.has(`${txn}|${add[3]}|${add[4]}`.toLowerCase())) {
        kinds.add('DROP + ADD CHECK in a transaction');
        continue;
      }
      return { kind: 'other', reason: 'ADD CONSTRAINT outside a transaction, or not after its own DROP IF EXISTS, is not schema-only' };
    }
    const hit = ALLOWED.find(([re, , extra]) => re.test(s) && (!extra || extra(s)));
    if (!hit) return { kind: 'other', reason: `${s.split(' ').slice(0, 3).join(' ')} is not schema-only` };
    kinds.add(hit[1]);
  }
  return { kind: 'schema', reason: [...kinds].join(', ') };
}

/** Every migration file, repo-relative, in the deploy's order. */
export function migrationFiles(root = ROOT) {
  const files = [];
  for (const app of readdirSync(join(root, 'apps')).sort()) {
    const dir = join(root, 'apps', app, 'src', 'migrations');
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) if (n.endsWith('.sql')) files.push(`apps/${app}/src/migrations/${n}`);
  }
  return files.sort();
}

/** The committed list's text for the current files. */
export function render(root = ROOT) {
  const head = `# THE LOCAL REPLAY'S ALLOWLIST (infrastructure/local/apply-local-migrations.sh). GENERATED: bun infrastructure/local/migration-class.mjs --write
#
# One line per migration file, \`replay|skip <repo-relative path> <why>\`. Only \`replay\` files run on the
# local database; a \`skip\` is reported at each start. A file is \`replay\` only when EVERY statement is
# schema-only and idempotent (migration-class.mjs); everything else (backfills, deletes, rewrites) would
# alter a developer's data and is skipped. \`local-migrations.test.mjs\` fails when a file is missing here,
# listed twice, or classified differently from this list, so nothing new is silently replayed or missed.
`;
  const lines = migrationFiles(root).map((f) => {
    const { kind, reason } = classify(readFileSync(join(root, f), 'utf8'));
    return `${kind === 'schema' ? 'replay' : 'skip'} ${f} ${reason}`;
  });
  return head + lines.join('\n') + '\n';
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === '') {
  const at = process.argv.indexOf('--root');
  const root = at > 0 ? process.argv[at + 1] : ROOT;
  if (process.argv.includes('--write')) {
    writeFileSync(join(root, 'infrastructure/local/migrations-local-replay.txt'), render(root));
  } else {
    process.stdout.write(render(root));
  }
}
