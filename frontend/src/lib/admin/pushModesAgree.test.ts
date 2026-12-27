import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUSH_MODES } from './pushMode';

/**
 * THE RETIRED PUSH SWITCH (owner, 2026-12-24: every push is a wake) IS STILL SPELLED IN THREE PLACES, AND THEY MUST SPELL IT THE SAME - the reasoning of
 * `livesModesAgree.test.ts`: the SQL CHECK decides what the column may hold, core's entity what its
 * type says, this list what the journal labels, and the journal labels every one: read here as TEXT,
 * since one copy lives in another package.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

/** The quoted values of the first match of `pattern`'s single capture group. */
function quotedValues(text: string, pattern: RegExp): string[] {
  const match = pattern.exec(text);
  expect(match, `no match for ${pattern}`).not.toBeNull();
  return [...match![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe('the three copies of the push modes', () => {
  const expected = [...PUSH_MODES];

  it("the SQL CHECK of migration 018, whose default is today's payload", () => {
    const sql = read('apps/core-service/src/migrations/018_platform_config_push_mode.sql');
    expect(quotedValues(sql, /CHECK \(push_mode IN \(([^)]*)\)\)/)).toEqual(expected);
    expect(sql).toMatch(/push_mode VARCHAR\(16\) NOT NULL DEFAULT 'full'/);
  });

  it('the PushMode type and PUSH_MODES list of the frontend (core-service dropped its copy: WP-W7)', () => {
    const source = read('frontend/src/lib/admin/pushMode.ts');
    expect(quotedValues(source, /export type PushMode = ([^;]*);/)).toEqual(expected);
    expect(quotedValues(source, /export const PUSH_MODES[^=]*= \[([^\]]*)\]/)).toEqual(expected);
  });

  it('the platform options offer PUSH_MODES and labels every one', () => {
    const page = read('frontend/src/lib/admin/platformOptions.ts');
    expect(page).toContain('PUSH_MODES,');
    for (const mode of expected) expect(page).toMatch(new RegExp(`\\b${mode}: m\\.`));
  });
});
