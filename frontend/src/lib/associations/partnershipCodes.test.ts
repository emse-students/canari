import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PARTNERSHIP_CODES_MAX_PER_REQUEST, chunkPartnershipCodes } from './partnershipCodes';

const CONTRACT = JSON.parse(
  readFileSync(join(process.cwd(), '..', 'libs', 'contracts', 'partnership-codes.json'), 'utf8')
);

describe('partnership codes cap', () => {
  it('equals libs/contracts/partnership-codes.json, the server reads the same file', () => {
    expect(PARTNERSHIP_CODES_MAX_PER_REQUEST).toBe(CONTRACT.maxCodesPerRequest);
  });

  it('chunks keep order and never exceed the cap', () => {
    const codes = Array.from({ length: 1001 }, (_, i) => `C${i}`);
    const chunks = chunkPartnershipCodes(codes);
    expect(chunks.map((c) => c.length)).toEqual([500, 500, 1]);
    expect(chunks.flat()).toEqual(codes);
  });
});
