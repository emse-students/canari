/// <reference types="jest" />
import { BadRequestException } from '@nestjs/common';
import { decodePullCursor, encodePullCursor, PULL_CURSOR_PREFIX } from './pull-cursor';

const ID = '0f0f0f0f-0000-4000-8000-00000000a1b2';
const T = '2026-12-17T10:00:00.123456';

describe('pull cursor token', () => {
  it('round-trips an instant at microsecond resolution and the row id', () => {
    const token = encodePullCursor({ instant: T, id: ID });
    expect(token.startsWith(PULL_CURSOR_PREFIX)).toBe(true);
    expect(decodePullCursor(token)).toEqual({ instant: T, id: ID });
  });

  it("pins the token's wire form (the cross-client harness mints the same one: gap-selftest.mjs holds this vector)", () => {
    expect(encodePullCursor({ instant: T, id: ID })).toBe(
      'k1.MjAyNi0xMi0xN1QxMDowMDowMC4xMjM0NTZ8MGYwZjBmMGYtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDBhMWIy'
    );
  });

  it('refuses what it did not mint, as a client error', () => {
    const good = encodePullCursor({ instant: T, id: ID });
    const bad = [
      '',
      '2026-12-17T10:00:00.123Z',
      'k1.',
      'k1.!!!',
      good.slice(0, -4),
      PULL_CURSOR_PREFIX + Buffer.from(`${T}|not-a-uuid`).toString('base64url'),
      PULL_CURSOR_PREFIX + Buffer.from(`2026-12-17T10:00:00.123|${ID}`).toString('base64url'),
      PULL_CURSOR_PREFIX + Buffer.from(`${T}|${ID}|x`).toString('base64url'),
      // The right SHAPE, not a real instant: the database's CAST would answer these with a 500.
      ...[
        '2026-13-17T10:00:00.123456',
        '2026-12-17T99:00:00.123456',
        '2026-02-30T10:00:00.123456',
        '2026-12-17T10:60:00.123456',
        '1969-12-31T23:59:59.000000',
      ].map(
        (instant) => PULL_CURSOR_PREFIX + Buffer.from(`${instant}|${ID}`).toString('base64url')
      ),
    ];
    for (const token of bad) {
      expect(() => decodePullCursor(token)).toThrow(BadRequestException);
    }
  });

  it('refuses to mint a token it could not read back', () => {
    expect(() => encodePullCursor({ instant: '2026-12-17T10:00:00.123', id: ID })).toThrow(
      'unencodable'
    );
  });
});
