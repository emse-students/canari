import * as fs from 'fs';
import * as path from 'path';

/**
 * THE EVENT-SLICES LOCK IS TAKEN BY EVERY WRITER OF A SLICE, IN THE SAME TRANSACTION, BEFORE IT (WP-E).
 *
 * `lockEventSlices` must be the first statement of every transaction that decides a slice or changes
 * which spaces an event reaches. This spec reads every non-test source file (comments and string contents
 * blanked, so neither a commented-out call nor a brace inside SQL counts), finds every call of a slice
 * writer, and requires that the INNERMOST transaction around it (a `transaction(` or `withEventLock(`
 * call) either is `withEventLock` or contains `lockEventSlices(` BEFORE the writer. A writer called from
 * a helper with no transaction of its own is covered only when EVERY caller, in ANY file, is covered in
 * the same way; a function whose lock is taken by a mechanism outside its body is listed in
 * {@link COVERED_BY_CONTRACT} and that mechanism is asserted by its own test below. A new writer that
 * forgets the helper fails here, before it can deadlock in production.
 */

const WRITERS =
  /\b(decideSlices|clearDecisions|reopenChangedSlices|reopenChangedEventsOfAssociation|reopenAfterSpaceAdded|reopenMovesForReturningSlices|settleMove|settlePendingMoves|recomputeEventSummaries|recomputeEventSummary|carryPastDecisions|decideMoves)\(/g;

/** A function header: a class method, a top-level function, or a top-level `const f = (async) (...) =>`. */
const HEADER = new RegExp(
  [
    String.raw`^ {2}(?:(?:private|public|protected|static|async) )*([A-Za-z_]\w*)(?:<[^>]*>)?\(`,
    String.raw`^(?:export )?(?:async )?function (\w+)`,
    String.raw`^(?:export )?const (\w+)\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:\(|\w+\s*=>)`,
  ].join('|')
);

/** The lock is taken by a mechanism this spec cannot see in the function's own body (asserted below). */
const COVERED_BY_CONTRACT: Record<string, string> = {
  // ProposalsService.lockInOrder calls handler.lockFirst before any KEY SHARE; the handler takes the lock.
  'coorganisation/coorganisation.service.ts#apply': 'CoorganisationService.lockFirst',
};

/**
 * The source with comments and the CONTENTS of string, template and regex-free quote literals replaced by
 * spaces (newlines and offsets kept), so brace matching and name searches only see code.
 */
function mask(src: string): string {
  const out = src.split('');
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return out.join('');
}

interface Fn {
  name: string;
  start: number;
  end: number;
}

function functionsOf(masked: string): Fn[] {
  const heads: { name: string; start: number }[] = [];
  let offset = 0;
  for (const line of masked.split('\n')) {
    const m = HEADER.exec(line);
    if (m) heads.push({ name: m[1] ?? m[2] ?? m[3], start: offset });
    offset += line.length + 1;
  }
  return heads.map((h, k) => ({
    ...h,
    end: k + 1 < heads.length ? heads[k + 1].start : masked.length,
  }));
}

/** The innermost `transaction(` / `withEventLock(` call enclosing `pos` in `masked`, if any. */
function enclosingTransaction(
  masked: string,
  pos: number,
  floor: number
): { at: number; viaEventLock: boolean } | null {
  let braces = 0;
  let parens = 0;
  for (let i = pos - 1; i >= floor; i--) {
    const c = masked[i];
    if (c === '}') braces += 1;
    else if (c === '{') {
      if (braces > 0) braces -= 1;
    } else if (c === ')') parens += 1;
    else if (c === '(') {
      if (parens > 0) {
        parens -= 1;
        continue;
      }
      const head = masked.slice(Math.max(floor, i - 40), i);
      if (/withEventLock\s*(<[^>()]*>)?\s*$/.test(head)) return { at: i, viaEventLock: true };
      if (/\btransaction\s*(<[^>()]*>)?\s*$/.test(head)) return { at: i, viaEventLock: false };
    }
  }
  return null;
}

/** The writer call sites that no lock covers, as `file:line in function`. */
function uncoveredWriterSites(sources: Record<string, string>): string[] {
  const masked: Record<string, string> = {};
  const fns: Record<string, Fn[]> = {};
  for (const [file, src] of Object.entries(sources)) {
    masked[file] = mask(src);
    fns[file] = functionsOf(masked[file]);
  }
  const lineOf = (file: string, pos: number) => masked[file].slice(0, pos).split('\n').length;
  const fnAt = (file: string, pos: number) => fns[file].find((f) => f.start <= pos && pos < f.end);

  const covered = (file: string, pos: number, seen: Set<string>): boolean => {
    const key = `${file}@${pos}`;
    if (seen.has(key)) return true;
    seen.add(key);
    const fn = fnAt(file, pos);
    if (!fn) return false;
    const tx = enclosingTransaction(masked[file], pos, fn.start);
    if (tx) {
      return (
        tx.viaEventLock ||
        /\blockEventSlices\(|EVENT_SLICES_LOCK_SQL/.test(masked[file].slice(tx.at, pos))
      );
    }
    if (COVERED_BY_CONTRACT[`${file}#${fn.name}`]) return true;
    // No transaction of its own: every caller, in any file, must be covered.
    const callers: { file: string; pos: number }[] = [];
    const call = new RegExp(String.raw`\b${fn.name}\s*(<[^>()]*>)?\(`, 'g');
    for (const other of Object.keys(masked)) {
      for (const m of masked[other].matchAll(call)) {
        const at = m.index ?? 0;
        const owner = fnAt(other, at);
        // The definition itself (its own header line) is not a caller.
        if (
          owner &&
          owner.name === fn.name &&
          other === file &&
          at ===
            owner.start +
              masked[other].slice(owner.start).search(new RegExp(String.raw`\b${fn.name}`))
        )
          continue;
        callers.push({ file: other, pos: at });
      }
    }
    return callers.length > 0 && callers.every((c) => covered(c.file, c.pos, seen));
  };

  const bad: string[] = [];
  for (const file of Object.keys(masked)) {
    for (const m of masked[file].matchAll(WRITERS)) {
      const at = m.index ?? 0;
      const owner = fnAt(file, at);
      // A function header line that merely shares a writer's name is a definition, not a call.
      if (
        owner &&
        masked[file].slice(owner.start, at).indexOf('\n') === -1 &&
        HEADER.test(masked[file].slice(owner.start, masked[file].indexOf('\n', at)))
      )
        continue;
      if (!covered(file, at, new Set()))
        bad.push(`${file}:${lineOf(file, at)} in ${owner?.name ?? '(top level)'}`);
    }
  }
  return bad;
}

const SRC = path.resolve(__dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(SRC, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name).replace(/\\/g, '/');
    if (e.isDirectory()) sourceFiles(rel, out);
    else if (rel.endsWith('.ts') && !/\.(spec|it-fixture|it-schema)\.ts$|\.d\.ts$/.test(rel))
      out.push(rel);
  }
  return out;
}

const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

describe('event-slices lock coverage (the analysis itself)', () => {
  const tx = (body: string) =>
    `export class A {\n  async f(m) {\n    await this.ds.transaction(async (m) => {\n${body}\n    });\n  }\n}\n`;

  it("accepts the lock taken first in the writer's own transaction, and withEventLock", () => {
    expect(
      uncoveredWriterSites({ 'a.ts': tx('await lockEventSlices(m);\nawait decideSlices(m);') })
    ).toEqual([]);
    expect(
      uncoveredWriterSites({
        'a.ts':
          'export class A {\n  async f() {\n    return this.withEventLock(id, async (r, m) => {\n      await decideSlices(m);\n    });\n  }\n}\n',
      })
    ).toEqual([]);
  });

  it('rejects a writer with no lock, a lock AFTER it, and a lock in ANOTHER transaction of the method', () => {
    expect(uncoveredWriterSites({ 'a.ts': tx('await decideSlices(m);') })).toHaveLength(1);
    expect(
      uncoveredWriterSites({ 'a.ts': tx('await decideSlices(m);\nawait lockEventSlices(m);') })
    ).toHaveLength(1);
    const two =
      'export class A {\n  async f() {\n    await this.ds.transaction(async (m) => {\n      await lockEventSlices(m);\n    });\n    await this.ds.transaction(async (m) => {\n      await decideSlices(m);\n    });\n  }\n}\n';
    expect(uncoveredWriterSites({ 'a.ts': two })).toHaveLength(1);
  });

  it('does not count a lock named in a comment or a string', () => {
    expect(
      uncoveredWriterSites({
        'a.ts': tx(
          '// await lockEventSlices(m);\n/* lockEventSlices( */\nconst s = "lockEventSlices(";\nawait decideSlices(m);'
        ),
      })
    ).toHaveLength(1);
  });

  it('catches a top-level `export const x = async () => {}` writer', () => {
    expect(
      uncoveredWriterSites({
        'a.ts': 'export const run = async (m) => {\n  await decideSlices(m);\n};\n',
      })
    ).toHaveLength(1);
  });

  it('searches the callers of a helper across files', () => {
    const helper = 'export class H {\n  async help(m) {\n    await decideSlices(m);\n  }\n}\n';
    const locked = tx('await lockEventSlices(m);\nawait this.h.help(m);');
    const unlocked = tx('await this.h.help(m);');
    expect(uncoveredWriterSites({ 'h.ts': helper, 'b.ts': locked })).toEqual([]);
    expect(uncoveredWriterSites({ 'h.ts': helper, 'b.ts': unlocked })).toHaveLength(1);
    expect(uncoveredWriterSites({ 'h.ts': helper })).toHaveLength(1);
  });
});

describe('event-slices lock coverage (the real sources)', () => {
  const files = sourceFiles('.').filter(
    (f) => f !== 'associations/event-decisions.ts' && f !== 'spaces/event-slices-lock.ts'
  );
  const sources = Object.fromEntries(files.map((f) => [f, read(f)]));

  it('finds the known writers (the enumeration itself is not vacuous)', () => {
    for (const [file, name] of [
      ['associations/associations.service.ts', 'decideEventSlices'],
      ['coorganisation/coorganisation.service.ts', 'apply'],
      ['grid/grid.service.ts', 'attach'],
      ['grid/grid.service.ts', 'detach'],
      ['spaces/spaces.service.ts', 'setBde'],
      ['spaces/spaces.service.ts', 'setAudiences'],
    ]) {
      const m = mask(sources[file]);
      const fn = functionsOf(m).find((f) => f.name === name);
      expect(`${file}#${name} ${fn ? 'found' : 'MISSING'}`).toContain('found');
      expect(new RegExp(WRITERS.source).test(m.slice(fn!.start, fn!.end))).toBe(true);
    }
  });

  it('every call site of a slice writer is under the event-slices lock, in its own transaction', () => {
    expect(uncoveredWriterSites(sources)).toEqual([]);
  });

  it('the lock is the FIRST statement of the transactions that name it', () => {
    const cases: [string, string, RegExp][] = [
      [
        'associations/associations.service.ts',
        'withEventLock',
        /transaction\(async \(manager\) => \{\s*await lockEventSlices\(manager\);/,
      ],
      [
        'associations/associations.service.ts',
        'remove',
        /transaction\(async \(manager\) => \{\s*await lockEventSlices\(manager\);/,
      ],
      [
        'spaces/spaces.service.ts',
        'setBde',
        /transaction\([^\n]*async \(manager\) => \{\s*await lockEventSlices\(manager\);/,
      ],
      [
        'spaces/spaces.service.ts',
        'setAudiences',
        /transaction\([^\n]*async \(manager\) => \{\s*await lockEventSlices\(manager\);/,
      ],
      ['grid/grid.service.ts', 'attach', /async \(m\) => \{\s*await lockEventSlices\(m\);/],
      ['grid/grid.service.ts', 'detach', /async \(m\) => \{\s*await lockEventSlices\(m\);/],
      [
        'internal/account-erasure.ts',
        'eraseSocialRows',
        /async function eraseSocialRows[^{]*\{\s*await db\.read\(EVENT_SLICES_LOCK_SQL/,
      ],
    ];
    for (const [file, name, pattern] of cases) {
      const m = mask(sources[file] ?? read(file));
      const real = sources[file] ?? read(file);
      const fn = functionsOf(m).find((f) => f.name === name);
      expect(`${file}#${name} ${fn ? 'found' : 'MISSING'}`).toContain('found');
      // Comments are blanked in the masked text; the pattern runs on the masked slice (string contents are blanked,
      // so the patterns name only code).
      const body = m.slice(fn!.start, fn!.end);
      expect(`${file}#${name}: ${pattern.test(body)}`).toBe(`${file}#${name}: true`);
      expect(real.length).toBe(m.length);
    }
  });

  it('a co-organiser decision takes the lock FIRST: lockInOrder calls lockFirst before its KEY SHARE, and the handler takes it', () => {
    const proposals = mask(read('proposals/proposals.service.ts'));
    const fn = functionsOf(proposals).find((f) => f.name === 'lockInOrder')!;
    const body = proposals.slice(fn.start, fn.end);
    const first = body.search(/handler\.lockFirst\s*\(\s*manager\s*\)/);
    expect(first).toBeGreaterThan(-1);
    // Nothing that takes a row lock comes before it (the KEY SHARE statement is a string, whose contents are masked:
    // so assert on the first statement of the body).
    const afterBrace = body.slice(body.indexOf('{', body.indexOf(')')) + 1).trimStart();
    expect(afterBrace.startsWith('if (handler.lockFirst) await handler.lockFirst(manager);')).toBe(
      true
    );
    // The kind that reaches slices implements it with the helper.
    const coorg = mask(read('coorganisation/coorganisation.service.ts'));
    const lockFirst = functionsOf(coorg).find((f) => f.name === 'lockFirst')!;
    expect(coorg.slice(lockFirst.start, lockFirst.end)).toMatch(/await lockEventSlices\(manager\)/);
    // Every decision of a proposal runs through lockInOrder.
    const service = mask(read('proposals/proposals.service.ts'));
    expect((service.match(/this\.lockInOrder\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
