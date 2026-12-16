#!/usr/bin/env bun
/**
 * THE MODERATION AUTHORITY GRID AND ITS SPECS SAY THE SAME ROWS, AND THE SAME GAPS.
 *
 * WHY. docs/wiki/moderation-authority.md is the ONE copy of who may do what to whom, and the two grid
 * specs (`apps/social-service/src/moderation/moderation-authority.grid.integration.spec.ts`,
 * `apps/chat-delivery-service/src/controllers/members.controller.grid.spec.ts`) assert it on the real
 * predicates. A row added to the page without a test, or a test row the page no longer carries, is the
 * drift that spec exists to stop - and a gap (a grid cell carrying a bracketed tag) closed or opened
 * on the page without the matching `it.todo` would turn a visible gap into a silent pass.
 *
 * It fails when:
 *   1. a row of a grid of the page (its `Action` column, the first one) has no `{ grid, action }` row
 *      in either spec, or a spec row names none of the page (the reverse);
 *   2. the number of `it.todo` titled `[TAG] <grid>: <action>` for one cell differs from the number
 *      of cells carrying that tag in that row, or the number of todos per tag differs from the page's.
 *
 * Action keys: the first cell of the row, markdown stripped, cut at its first " (", ": " or " - ".
 * Usage: bun .github/scripts/tests/moderation-grid-parity.test.mjs [repo root]
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '..', '..'));
const PAGE = join(ROOT, 'docs', 'wiki', 'moderation-authority.md');
const SPECS = [
  'apps/social-service/src/moderation/moderation-authority.grid.integration.spec.ts',
  'apps/social-service/src/moderation/moderation-authority.grid.gaps.spec.ts',
  'apps/chat-delivery-service/src/controllers/members.controller.grid.spec.ts',
];

/** A `###` heading of the grids section -> the `grid:` word the specs use; `null` = out of scope. */
const GRID_OF_HEADING = [
  [/^Posts\b/, 'posts'],
  [/^Comments\b/, 'comments'],
  [/^Lives\b/, 'lives'],
  [/^Agenda events\b/, 'agenda'],
  [/^Forms and polls\b/, 'forms'],
  [/^People\b/, 'people'],
  [/^Communities and salons\b/, null], // unchanged, asserted by its own channel specs
  [/^DMs and groups\b/, 'groups'],
  [/^Reports\b/, 'reports'],
  [/^The journal and the notice\b/, 'journal'],
  [/^Blocks\b/, null], // prose only, no table
];

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const no = (m, details = []) => {
  failures++;
  console.error(`  FAIL  ${m}`);
  for (const d of details) console.error(`          ${d}`);
};

/** The action key of a first-column cell. */
export function actionKey(cell) {
  const plain = cell.replace(/\*\*|`|\*/g, '').trim();
  const cuts = [' (', ': ', ' - '].map((s) => plain.indexOf(s)).filter((i) => i >= 0);
  return (cuts.length ? plain.slice(0, Math.min(...cuts)) : plain).trim();
}

/** The gap tags of one row: a `[TAG]` not followed by `(` (a link), one per occurrence. */
export function gapTags(text) {
  return [...text.matchAll(/\[([A-Z0-9]+)\](?!\()/g)].map((m) => m[1]);
}

/** Splits a markdown table row into cells. */
const cellsOf = (line) =>
  line
    .replace(/^\|/, '')
    .replace(/\|\s*$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/** Reads the grids of the page: `{ rows: Set('grid\u0000key'), gaps: Map('tag\u0000grid\u0000key' -> n) }`. */
export function readPage(markdown) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => l.startsWith('## The grids'));
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## Sanctions'));
  if (start < 0 || end < 0) throw new Error('the page lost "## The grids" or "## Sanctions"');
  const rows = new Set();
  const gaps = new Map();
  const unknown = [];
  let grid = null;
  let known = false;
  let tableLine = 0;
  for (const line of lines.slice(start + 1, end)) {
    const heading = /^### (.*)$/.exec(line);
    if (heading) {
      const hit = GRID_OF_HEADING.find(([re]) => re.test(heading[1]));
      known = !!hit;
      grid = hit ? hit[1] : null;
      if (!hit) unknown.push(heading[1]);
      tableLine = 0;
      continue;
    }
    if (!line.startsWith('|')) {
      tableLine = 0;
      continue;
    }
    tableLine++;
    if (tableLine <= 2 || !grid || !known) continue; // header and separator, or out of scope
    const cells = cellsOf(line);
    const key = actionKey(cells[0]);
    rows.add(`${grid}\u0000${key}`);
    for (const tag of gapTags(cells.join(' | '))) {
      const id = `${tag}\u0000${grid}\u0000${key}`;
      gaps.set(id, (gaps.get(id) ?? 0) + 1);
    }
  }
  return { rows, gaps, unknown };
}

/** Reads the spec sources: the `{ grid, action }` rows and the `it.todo` names. */
export function readSpecs(sources) {
  const rows = new Set();
  const todos = [];
  for (const src of sources) {
    for (const m of src.matchAll(
      /grid:\s*(['"])([a-z]+)\1,\s*action:\s*(['"`])((?:(?!\3)[^\\]|\\.)*)\3/g
    )) {
      rows.add(`${m[2]}\u0000${m[4].replace(/\\(['"`])/g, '$1')}`);
    }
    for (const m of src.matchAll(/it\.todo\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) {
      todos.push(m[2].replace(/\\(['"`])/g, '$1'));
    }
  }
  return { rows, todos };
}

/** The todo titles that name one gap cell: `[TAG] grid: action` then the end or " - ". */
export function todosOf(todos, tag, grid, key) {
  const head = `[${tag}] ${grid}: ${key}`;
  return todos.filter((t) => t === head || t.startsWith(`${head} - `));
}

function main() {
  const page = readPage(readFileSync(PAGE, 'utf8'));
  const specs = readSpecs(SPECS.map((p) => readFileSync(join(ROOT, p), 'utf8')));

  if (page.unknown.length)
    no('every grid heading of the page is mapped to a spec grid', [
      ...page.unknown,
      'add it to GRID_OF_HEADING (with null when it is deliberately out of scope)',
    ]);
  else ok('every grid heading of the page is mapped');

  // A floor: a regex that stopped matching would otherwise make every comparison below vacuous.
  if (page.rows.size === 0)
    no('the page yields rows', ['no grid row was read from the page: the table format changed?']);
  if (specs.rows.size === 0)
    no('the specs yield rows', ['no `grid:`/`action:` row was read from the specs: the spec shape changed?']);

  const label = (id) => id.replace('\u0000', ': ');
  const missing = [...page.rows].filter((r) => !specs.rows.has(r)).map(label);
  if (missing.length) no('every row of the page has a row in a grid spec', missing);
  else ok(`every one of the ${page.rows.size} rows of the page has a row in a grid spec`);

  const stray = [...specs.rows].filter((r) => !page.rows.has(r)).map(label);
  if (stray.length) no('every row of a grid spec is a row of the page', stray);
  else ok(`every one of the ${specs.rows.size} rows of the specs is a row of the page`);

  const mismatched = [];
  const perTagPage = new Map();
  for (const [id, n] of page.gaps) {
    const [tag, grid, key] = id.split('\u0000');
    perTagPage.set(tag, (perTagPage.get(tag) ?? 0) + n);
    const found = todosOf(specs.todos, tag, grid, key).length;
    if (found !== n) mismatched.push(`[${tag}] ${grid}: ${key} - page ${n}, it.todo ${found}`);
  }
  if (mismatched.length) no('each gap cell has exactly its it.todo rows', mismatched);
  else ok(`each of the ${page.gaps.size} gap rows has exactly its it.todo rows`);

  const perTagSpec = new Map();
  for (const t of specs.todos) {
    const tag = /^\[([A-Z0-9]+)\]/.exec(t)?.[1] ?? '(untagged)';
    perTagSpec.set(tag, (perTagSpec.get(tag) ?? 0) + 1);
  }
  const tags = new Set([...perTagPage.keys(), ...perTagSpec.keys()]);
  const drift = [...tags]
    .filter((t) => (perTagPage.get(t) ?? 0) !== (perTagSpec.get(t) ?? 0))
    .map((t) => `[${t}] page ${perTagPage.get(t) ?? 0}, it.todo ${perTagSpec.get(t) ?? 0}`);
  if (drift.length) no('the it.todo count per tag equals the page count per tag', drift);
  else ok(`the it.todo count per tag equals the page's (${[...tags].sort().join(', ')})`);

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

if (import.meta.main) main();
