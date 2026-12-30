/**
 * THE BENCH SEATS, CHECKED AGAINST THE ENTITIES AND THE RULES THE READINGS RELY ON.
 * Run by `make test-ci-scripts`: `bun test ./tools/dev-seed/`.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSchema } from './entities';
import { BENCH_FLAG_BITS, BENCH_ROLE, buildBenchRows, renderBenchSql } from './bench';
import { REPO_ROOT, buildSeed, uuid } from './seed';

const SUBJECT = 'bench-subject-0001';
const schema = readSchema(REPO_ROOT);

describe('the bench rows', () => {
  const rows = buildBenchRows(SUBJECT);

  test('every table and column is declared by an entity, and nothing required is left out', () => {
    for (const [table, list] of Object.entries(rows)) {
      const declared = schema.get(table);
      expect(declared).toBeDefined();
      for (const row of list) {
        for (const column of Object.keys(row)) expect(declared!.columns.has(column)).toBe(true);
        for (const [name, c] of declared!.columns) {
          if (!c.optional && !c.readOnly) expect(Object.keys(row)).toContain(name);
        }
      }
    }
  });

  test('the flags are the entity enum bits, and the seat names the BDE of the seed', () => {
    const source = readFileSync(
      join(REPO_ROOT, 'apps/social-service/src/associations/entities/association-member.entity.ts'),
      'utf8'
    );
    for (const [flag, bit] of Object.entries(BENCH_FLAG_BITS)) {
      expect(source).toMatch(new RegExp(`${flag}\\s*=\\s*1\\s*<<\\s*${bit}\\b`));
    }
    const seat = rows.association_members[0];
    const bde = buildSeed().associations.find((a) => a.name === 'BDE Fictif');
    expect(seat.associationId).toBe(bde!.id);
    expect(seat.associationId).toBe(uuid('association:bde'));
    expect(seat.role).toBe(BENCH_ROLE);
    expect(seat.permissions).toBe(1 + 2 + 32 + 128);
  });

  test('the event is validated, recurring, with the pair of columns the CHECK ties together', () => {
    const event = rows.association_calendar_events[0];
    expect(event.status).toBe('validated');
    expect(event.validatedBy).toBe(buildSeed().users.find((u) => u.firstName === 'Alice')!.id);
    expect(event.recurrence).not.toBeNull();
    expect(event.recurrenceUntil).not.toBeNull();
    const { expr } = event.recurrence as { expr: string };
    // The weekday comes from the start itself, in Paris: a fixed number would break on the next day.
    expect(expr).toContain('isodow');
    expect(expr).toContain("'Europe/Paris'");
    expect(expr).toContain('intervalWeeks');
  });

  test('every row is fictional: the only free text is French demo copy, the ids are derived', () => {
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(rows.association_members[0].id).toBe(uuid(`bench:member:${SUBJECT}`));
  });
});

describe('the SQL', () => {
  const sql = renderBenchSql(SUBJECT);

  test('it is deterministic and carries only the guard and idempotent INSERTs', () => {
    expect(renderBenchSql(SUBJECT)).toBe(sql);
    const code = sql
      .split('\n')
      .filter((l) => !l.startsWith('--'))
      .join('\n')
      .replace(/'(?:[^']|'')*'/g, "''");
    expect(code).not.toMatch(/\b(TRUNCATE|DELETE|DROP|ALTER|CREATE|GRANT|COPY)\b/i);
    const inserts = sql.split('\n').filter((l) => l.startsWith('INSERT INTO'));
    expect(inserts).toHaveLength(2);
    for (const line of inserts)
      expect(line).toMatch(/ON CONFLICT (\(id\) DO UPDATE SET .+|DO NOTHING);$/);
  });

  test('it refuses, in SQL, a subject with no users row', () => {
    expect(sql).toContain('FROM users WHERE id =');
    expect(sql).toContain('RAISE EXCEPTION');
    expect(sql.indexOf('RAISE EXCEPTION')).toBeLessThan(sql.indexOf('INSERT INTO'));
  });

  test('it refuses, before any insert, a database that is not a seeded dev one', () => {
    const guard = sql.indexOf('not a seeded dev database');
    expect(guard).toBeGreaterThan(sql.indexOf('BEGIN;'));
    expect(guard).toBeLessThan(sql.indexOf('INSERT INTO'));
    expect(guard).toBeLessThan(sql.indexOf('no users row'));
    expect(sql).toContain(
      `FROM associations WHERE id = '${uuid('association:bde')}' AND name = 'BDE Fictif'`
    );
  });

  test('a subject that could close a literal is refused', () => {
    for (const bad of ["x'; DROP TABLE users; --", '', 'a b', 'x'.repeat(256)]) {
      expect(() => buildBenchRows(bad)).toThrow();
    }
  });
});
