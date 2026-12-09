import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { POSTER_ENTRIES_MAX } from './poster.dto';

/**
 * The carte editor splits a write into batches of the FRONTEND constant, so it must equal the
 * server's cap or a full batch is refused (the WAF's 1000-leaf ceiling,
 * docs/wiki/infrastructure/request-body-ceiling.md). Same drift-test shape as
 * `SUPPORTED_QUESTION_TYPES` in forms/dto/form.dto.spec.ts.
 */
describe('POSTER_ENTRIES_MAX mirrors the frontend batch size', () => {
  it('equals POSTER_ENTRIES_MAX in frontend/src/lib/associations/posterEntryBatches.ts', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../../../frontend/src/lib/associations/posterEntryBatches.ts'),
      'utf8'
    );
    const found = /export const POSTER_ENTRIES_MAX = (\d+);/.exec(source);
    expect(found).not.toBeNull();
    expect(Number(found?.[1])).toBe(POSTER_ENTRIES_MAX);
  });
});
