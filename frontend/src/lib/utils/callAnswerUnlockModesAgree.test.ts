import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CALL_ANSWER_UNLOCK_MODES } from './appVersion';

/**
 * THE CHECKPOINT-SKIP SWITCH IS SPELLED IN FOUR PLACES, AND THEY MUST SPELL IT THE SAME - the
 * reasoning of `livesModesAgree.test.ts`: the SQL CHECK decides what the column may hold, core's
 * entity what the admin route accepts, this client's list what `/api/version` is read as, and the
 * admin page labels every one. A drift here reads silently as `off` on every client, so the switch
 * would look moved and change nothing. Read as TEXT, since two copies live in another package.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

/** The quoted values of the first match of `pattern`'s single capture group. */
function quotedValues(text: string, pattern: RegExp): string[] {
  const match = pattern.exec(text);
  expect(match, `no match for ${pattern}`).not.toBeNull();
  return [...match![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

describe('the four copies of the call-answer modes', () => {
  const expected = [...CALL_ANSWER_UNLOCK_MODES];

  it("the SQL CHECK of migration 040, whose default is today's lock", () => {
    const sql = read(
      'apps/core-service/src/migrations/040_platform_config_call_answer_unlock_mode.sql'
    );
    expect(quotedValues(sql, /CHECK \(call_answer_unlock_mode IN \(([^)]*)\)\)/)).toEqual(expected);
    expect(sql).toMatch(/call_answer_unlock_mode VARCHAR\(16\) NOT NULL DEFAULT 'off'/);
  });

  it.each([
    ['core-service', 'apps/core-service/src/platform/entities/platform-config.entity.ts'],
    ['the frontend', 'frontend/src/lib/utils/appVersion.ts'],
  ])('the CallAnswerUnlockMode type and CALL_ANSWER_UNLOCK_MODES list of %s', (_service, path) => {
    const source = read(path);
    expect(quotedValues(source, /export type CallAnswerUnlockMode = ([^;]*);/)).toEqual(expected);
    expect(
      quotedValues(source, /export const CALL_ANSWER_UNLOCK_MODES[^=]*= \[([^\]]*)\]/)
    ).toEqual(expected);
  });

  it('the admin page offers CALL_ANSWER_UNLOCK_MODES and labels every one', () => {
    const page = read('frontend/src/routes/admin/platform/+page.svelte');
    expect(page).toContain('CALL_ANSWER_UNLOCK_MODES.map(');
    for (const mode of expected) expect(page).toMatch(new RegExp(`\\b${mode}: m\\.`));
  });
});
