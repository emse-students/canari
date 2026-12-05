import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_MENTION_USER_ID, mentionTokenInTextRegex } from './mentions';

/**
 * ONE MENTION GRAMMAR. The server and the erasure SQL cannot import the frontend, so this guard reads
 * their source and asserts it still says what `MENTION_TOKEN_IN_TEXT_SOURCE` says: a token drawn is a
 * token that notifies, and a rename on one side fails here, not in production.
 */
const repo = resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(resolve(repo, p), 'utf8');

describe('the mention token grammar is the same on every side', () => {
  it("is the server's MENTION_TOKEN_RE (push-content.ts), character for character", () => {
    const src = read('apps/social-service/src/push/push-content.ts');
    const literal = /export const MENTION_TOKEN_RE = \/(.+)\/gi;/.exec(src)?.[1];
    expect(literal, 'MENTION_TOKEN_RE literal found').toBeDefined();
    expect(new RegExp(literal!, 'gi').source).toBe(mentionTokenInTextRegex().source);
  });

  it('is the one the account erasure SQL redacts, which is broader on purpose (no guard)', () => {
    const src = read('apps/social-service/src/internal/account-erasure.ts');
    // `@\[` + the id + `\]`: the same literal brackets around the same id.
    expect(src).toContain(String.raw`'@\[' || regexp_replace($1`);
    expect(src).toContain(String.raw`|| '\]'`);
  });

  it('reads the token the composer writes', () => {
    expect(`x@[${EXAMPLE_MENTION_USER_ID}]`.match(mentionTokenInTextRegex())).toHaveLength(1);
  });
});
