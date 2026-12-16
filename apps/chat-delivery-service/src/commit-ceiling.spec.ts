import { BadRequestException } from '@nestjs/common';
import {
  COMMIT_FIXED_LEAVES,
  COMMIT_LEAVES_PER_ENTRY,
  MAX_COMMIT_LIST_ENTRIES,
  MAX_GROUP_PEOPLE,
  assertCommitListCeiling,
} from './commit-ceiling';
import { MAX_DEVICES_PER_USER } from './retention.constants';
import { PACKED_ROUTES } from './packed-routes';

describe('commit ceiling', () => {
  const logger = { warn: jest.fn() };
  beforeEach(() => logger.warn.mockClear());

  it('is derived from the largest group and the device cap, not chosen', () => {
    expect(MAX_COMMIT_LIST_ENTRIES).toBe(MAX_GROUP_PEOPLE * MAX_DEVICES_PER_USER);
  });

  it('accepts lists at the ceiling and absent or non-array lists', () => {
    const atCeiling = Array.from({ length: MAX_COMMIT_LIST_ENTRIES }, () => 'x');
    expect(() =>
      assertCommitListCeiling({ admits: atCeiling, removes: atCeiling }, logger, 't')
    ).not.toThrow();
    expect(() => assertCommitListCeiling({ admits: 'nope' }, logger, 't')).not.toThrow();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(['admits', 'removes', 'excludeDeviceIds'])('refuses %s over it, logged', (field) => {
    const over = Array.from({ length: MAX_COMMIT_LIST_ENTRIES + 1 }, () => 'x');
    expect(() => assertCommitListCeiling({ [field]: over }, logger, 't')).toThrow(
      BadRequestException
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(`field=${field}`));
  });

  it('keeps the packed-route leaf cap above the three lists at the ceiling, and no looser', () => {
    const route = PACKED_ROUTES[0];
    expect(route.maxLeaves).toBe(
      MAX_COMMIT_LIST_ENTRIES * COMMIT_LEAVES_PER_ENTRY + COMMIT_FIXED_LEAVES
    );
    // Strictly under the 10 MB body parser, so the parser is never the first bound.
    expect(route.maxChars).toBeLessThan(10 * 1024 * 1024);
  });
});
