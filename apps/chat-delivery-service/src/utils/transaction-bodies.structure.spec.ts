/// <reference types="jest" />

import * as fs from 'fs';
import * as path from 'path';

/**
 * THE NO-DEADLOCK RULE, ASSERTED: a transaction body in this service uses ITS OWN manager (the
 * callback's parameter) and never reaches back for a repository, the data source or the outer manager.
 *
 * WHY. A transaction holds one pooled connection. A named send holds a lock connection
 * (`takeSentFrameLock`) and runs its whole send on that SAME connection (`sendFrame`'s `db`), so it
 * never needs another. A body that reads through `this.someRepo` or the outer manager asks the pool
 * for ANOTHER connection while it holds its own: with the pool drained by such bodies, none of them
 * can finish and none ever frees its connection - a deadlock nothing bounds. So the rule is
 * structural, and this reads the sources to hold it.
 */
const SRC = path.resolve(__dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (full.endsWith('.ts') && !full.endsWith('.spec.ts') && !full.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

/** The body (between the braces) of the callback opening at `open`, brace-counted. */
function bodyFrom(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i);
  }
  return source.slice(open);
}

/** Every `X.transaction(async (param) => { ... })` of a source: its parameter and its body. */
function transactionBodies(source: string): Array<{ param: string; body: string; line: number }> {
  const found: Array<{ param: string; body: string; line: number }> = [];
  const re = /\.transaction\(\s*(?:async\s*)?\(?\s*(\w+)\s*(?::[^)=]+)?\)?\s*=>\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const open = source.indexOf('{', m.index + m[0].length - 1);
    found.push({
      param: m[1],
      body: bodyFrom(source, open),
      line: source.slice(0, m.index).split('\n').length,
    });
  }
  return found;
}

/** What a body reaches for that is not its own manager: a repository, the data source, an outer manager. */
function outerReaches(param: string, body: string): string[] {
  const reaches = new Set<string>();
  for (const m of body.matchAll(/this\.(\w*[Rr]epo\w*|dataSource|manager|connection)\b/g)) {
    reaches.add(`this.${m[1]}`);
  }
  for (const m of body.matchAll(
    /(?<![\w.])(manager|dataSource|connection|\w*Repo\w*)\.(?!transaction\b)\w+/g
  )) {
    if (m[1] !== param) reaches.add(m[1]);
  }
  return [...reaches];
}

describe('transaction bodies use their own manager only', () => {
  it('finds the bodies it is meant to read (the scan is not vacuous)', () => {
    const total = sourceFiles(SRC).flatMap((f) => transactionBodies(fs.readFileSync(f, 'utf8')));
    expect(total.length).toBeGreaterThan(20);
  });

  it('no transaction body in src reaches a repository, the data source or an outer manager', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const source = fs.readFileSync(file, 'utf8');
      for (const { param, body, line } of transactionBodies(source)) {
        const reaches = outerReaches(param, body);
        if (reaches.length > 0) {
          offenders.push(
            `${path.relative(SRC, file)}:${line} (${param}) reaches ${reaches.join(', ')}`
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the reader itself catches the shapes that deadlock', () => {
    const bad = `await this.repo.manager.transaction(async (tx) => {
      await tx.query('x');
      await this.groupRepo.findOne({});
      await manager.query('y');
    });`;
    const [t] = transactionBodies(bad);
    expect(outerReaches(t.param, t.body).sort()).toEqual(['manager', 'this.groupRepo']);
    const good = `await manager.transaction(async (tx) => { await tx.query('x'); await tx.getRepository(A).find(); });`;
    const [g] = transactionBodies(good);
    expect(outerReaches(g.param, g.body)).toEqual([]);
  });

  it('sendFrame reaches the database only through its `db`, never a repository or the outer manager', () => {
    const source = fs.readFileSync(path.join(SRC, 'services', 'messaging.service.ts'), 'utf8');
    const start = source.indexOf('private async sendFrame(');
    const end = source.indexOf('async validateCommit(', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    // The ONLY allowed mentions: the unnamed send's defaults (it holds no lock connection, so `db`
    // is undefined and the pool's repositories serve it), and `create`, which builds an entity in
    // memory and asks the database nothing.
    const withoutDefault = body
      .replace(/db \? db\.getRepository\((\w+)\) : this\.\w+Repo\b/g, 'db.getRepository($1)')
      .replace(/db \?\? this\.queuedMessageRepo\.manager/g, 'db')
      .replace(/this\.queuedMessageRepo\.create\(/g, 'create(');
    const reaches = [
      ...withoutDefault.matchAll(/this\.(\w*[Rr]epo\w*|dataSource|manager|connection)\b/g),
    ].map((m) => `this.${m[1]}`);
    expect(reaches).toEqual([]);
  });
});
