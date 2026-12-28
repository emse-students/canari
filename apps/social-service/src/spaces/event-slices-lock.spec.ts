import * as fs from 'fs';
import * as path from 'path';

/**
 * THE EVENT-SLICES LOCK IS TAKEN BY EVERY WRITER OF A SLICE (WP-E, round 4).
 *
 * `lockEventSlices` must be the first statement of every transaction that decides a slice or changes
 * which spaces an event reaches. This spec enumerates every non-test call site of the slice writers
 * and fails when the enclosing method is not covered: it takes the lock itself, goes through
 * `withEventLock`, is reached through the proposal `lockFirst` hook, or is a private helper whose every
 * caller is covered. A new writer that forgets the helper fails here, before it can deadlock in production.
 */

const SRC = path.resolve(__dirname, '..');
const WRITERS =
  /\b(decideSlices|clearDecisions|reopenChangedSlices|reopenChangedEventsOfAssociation|reopenAfterSpaceAdded|settleMove|settlePendingMoves|recomputeEventSummaries|recomputeEventSummary|carryPastDecisions|decideMoves)\(/;
const METHOD_HEADER =
  /^ {2}(?:(?:private|public|protected|static|async) )*([A-Za-z_]\w*)(?:<[^>]*>)?\(|^(?:export )?(?:async )?function (\w+)/;

/** Methods whose lock is taken by a mechanism this spec cannot see in their own body. */
const COVERED_BY_CONTRACT: Record<string, string> = {
  // ProposalsService.lockInOrder calls handler.lockFirst before applying a kind.
  'coorganisation/coorganisation.service.ts#apply': 'CoorganisationService.lockFirst',
};

interface Fn {
  name: string;
  start: number;
  end: number;
  body: string;
}

function functionsOf(file: string): { lines: string[]; fns: Fn[] } {
  const lines = fs.readFileSync(path.join(SRC, file), 'utf8').split('\n');
  const heads: { name: string; start: number }[] = [];
  lines.forEach((line, i) => {
    const m = METHOD_HEADER.exec(line);
    if (m) heads.push({ name: m[1] ?? m[2], start: i });
  });
  const fns = heads.map((h, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].start : lines.length;
    return { ...h, end, body: lines.slice(h.start, end).join('\n') };
  });
  return { lines, fns };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(SRC, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name).replace(/\\/g, '/');
    if (e.isDirectory()) sourceFiles(rel, out);
    else if (rel.endsWith('.ts') && !/\.(spec|it-fixture)\.ts$|\.d\.ts$/.test(rel)) out.push(rel);
  }
  return out;
}

const OWN_LOCK = /lockEventSlices\(|withEventLock[<(]|EVENT_SLICES_LOCK_SQL/;

describe('event-slices lock coverage', () => {
  const files = sourceFiles('.').filter(
    (f) => f !== 'associations/event-decisions.ts' && f !== 'spaces/event-slices-lock.ts'
  );
  const sites: { file: string; line: number; fn: string }[] = [];
  const byFile = new Map<string, ReturnType<typeof functionsOf>>();
  for (const file of files) {
    const text = fs.readFileSync(path.join(SRC, file), 'utf8');
    if (!WRITERS.test(text)) continue;
    const parsed = functionsOf(file);
    byFile.set(file, parsed);
    parsed.lines.forEach((line, i) => {
      if (!WRITERS.test(line) || METHOD_HEADER.test(line)) return;
      const fn = parsed.fns.filter((f) => f.start <= i && i < f.end).pop();
      if (fn) sites.push({ file, line: i + 1, fn: fn.name });
    });
  }

  /** True when `fn` takes the lock, is covered by contract, or every caller of it is covered. */
  function covered(file: string, name: string, seen = new Set<string>()): boolean {
    const key = `${file}#${name}`;
    if (seen.has(key)) return true;
    seen.add(key);
    const parsed = byFile.get(file) ?? functionsOf(file);
    const fn = parsed.fns.find((f) => f.name === name);
    if (!fn) return false;
    if (OWN_LOCK.test(fn.body) || COVERED_BY_CONTRACT[key]) return true;
    const callers = parsed.fns.filter(
      (f) => f.name !== name && new RegExp(`\\b${name}[<(]`).test(f.body)
    );
    return callers.length > 0 && callers.every((c) => covered(file, c.name, seen));
  }

  it('finds the known writers (the enumeration itself is not vacuous)', () => {
    const names = new Set(sites.map((s) => `${s.file}#${s.fn}`));
    for (const expected of [
      'associations/associations.service.ts#remove',
      'associations/associations.service.ts#decideEventSlices',
      'coorganisation/coorganisation.service.ts#apply',
      'grid/grid.service.ts#attach',
      'grid/grid.service.ts#detach',
      'spaces/spaces.service.ts#setBde',
      'spaces/spaces.service.ts#setAudiences',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('every call site of a slice writer is under the event-slices lock', () => {
    const uncovered = sites.filter((s) => !covered(s.file, s.fn));
    expect(uncovered.map((s) => `${s.file}:${s.line} in ${s.fn}`)).toEqual([]);
  });

  it('the lock is the FIRST statement of the transactions that name it', () => {
    const cases: [string, string, RegExp][] = [
      [
        'associations/associations.service.ts',
        'withEventLock',
        /transaction\(async \(manager\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(manager\);/,
      ],
      [
        'associations/associations.service.ts',
        'remove',
        /transaction\(async \(manager\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(manager\);/,
      ],
      [
        'spaces/spaces.service.ts',
        'setBde',
        /transaction\([^\n]*async \(manager\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(manager\);/,
      ],
      [
        'spaces/spaces.service.ts',
        'setAudiences',
        /transaction\([^\n]*async \(manager\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(manager\);/,
      ],
      [
        'grid/grid.service.ts',
        'attach',
        /async \(m\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(m\);/,
      ],
      [
        'grid/grid.service.ts',
        'detach',
        /async \(m\) => \{\s*(?:[/][/][^\n]*\s*)*await lockEventSlices\(m\);/,
      ],
      [
        'internal/account-erasure.ts',
        'eraseSocialRows',
        /async function eraseSocialRows[^{]*\{\s*(?:\/\/[^\n]*\s*)*await db\.read\(EVENT_SLICES_LOCK_SQL/,
      ],
    ];
    for (const [file, name, pattern] of cases) {
      const fn = functionsOf(file).fns.find((f) => f.name === name);
      expect(`${file}#${name} ${fn ? 'found' : 'MISSING'}`).toContain('found');
      expect(`${file}#${name}: ${pattern.test(fn!.body)}`).toBe(`${file}#${name}: true`);
    }
  });
});
