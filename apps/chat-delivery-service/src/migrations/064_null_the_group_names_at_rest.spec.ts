import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Migration 064 (sealed names, slice D) overwrites data it cannot give back, so its SHAPE is asserted
 * without a database: it is HELD, it touches groups only, it spares a key-shaped name, it deletes no
 * row and changes no schema. The behaviour is `064_null_the_group_names_at_rest.integration.spec.ts`.
 */
const sql = readFileSync(join(__dirname, '064_null_the_group_names_at_rest.sql'), 'utf8');
const code = sql
  .split('\n')
  .filter((l) => !l.trimStart().startsWith('--'))
  .join('\n');

describe('migration 064 file shape', () => {
  it('carries the owner-hold marker', () => {
    expect(sql).toMatch(/^-- canari:hold-for-owner/m);
  });

  it('updates only group rows that do not look like a DM key (an allowlist)', () => {
    const update = code.match(/UPDATE dm_groups SET name = NULL\s+WHERE ([^;]*);/);
    expect(update).not.toBeNull();
    const where = update![1];
    expect(where).toContain(`"isGroup" = true`);
    expect(where).toContain('name IS NOT NULL');
    expect(where).toContain(`name !~ '^[^:]+::[^:]+$'`);
  });

  it('refuses when a name outside the key shape survives the update', () => {
    expect(code).toMatch(/IF named_after <> key_shaped THEN\s+RAISE EXCEPTION/);
  });

  it('looks the table up with to_regclass', () => {
    expect(code).toContain("to_regclass('dm_groups')");
  });

  it('deletes no row and changes no schema', () => {
    expect(code).not.toMatch(/\b(DELETE|DROP|TRUNCATE|ALTER\s+TABLE)\b/i);
  });

  it('logs a before and an after count', () => {
    expect(code).toContain('[064] before:');
    expect(code).toContain('[064] after:');
    expect(code).toContain("LIKE '% & %'");
  });
});
