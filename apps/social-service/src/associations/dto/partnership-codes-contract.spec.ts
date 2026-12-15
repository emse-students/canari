import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PARTNERSHIP_CODES_MAX } from './partnership.dto';

describe('PARTNERSHIP_CODES_MAX', () => {
  it('equals libs/contracts/partnership-codes.json, the client chunks by the same file', () => {
    const contract = JSON.parse(
      readFileSync(
        join(
          __dirname,
          '..',
          '..',
          '..',
          '..',
          '..',
          'libs',
          'contracts',
          'partnership-codes.json'
        ),
        'utf8'
      )
    ) as { maxCodesPerRequest: number };
    expect(PARTNERSHIP_CODES_MAX).toBe(contract.maxCodesPerRequest);
  });
});
