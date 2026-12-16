import { describe, expect, it } from 'vitest';
import { MAX_PACKED_MOVES, packMoves, unpackMoves, type PackedMove } from './movePacking';

const sample: PackedMove[] = [
  { type: 'reveal', x: 16, y: 30, t: 0 },
  { type: 'flag', x: 14, y: 29, t: 675 },
  { type: 'reveal', x: 0, y: 63, t: 675 },
  { type: 'reveal', x: 63, y: 0, t: 7_200_000 },
];

describe('movePacking', () => {
  it('round-trips a log', () => {
    expect(unpackMoves(packMoves(sample))).toEqual(sample);
  });

  it('round-trips a time that goes back, which a log never does but the codec need not assume', () => {
    const back: PackedMove[] = [
      { type: 'reveal', x: 1, y: 1, t: 500 },
      { type: 'reveal', x: 2, y: 2, t: 100 },
    ];
    expect(unpackMoves(packMoves(back))).toEqual(back);
  });

  it('is an order of magnitude smaller than the JSON', () => {
    let t = 0;
    const game: PackedMove[] = Array.from({ length: 500 }, (_, k) => ({
      type: k % 9 === 0 ? 'flag' : 'reveal',
      x: (k * 7) % 18,
      y: (k * 11) % 32,
      t: (t += 300 + ((k * 37) % 2500)),
    }));
    expect(packMoves(game).length).toBeLessThan(JSON.stringify(game).length / 6);
    expect(unpackMoves(packMoves(game))).toEqual(game);
  });

  it.each([
    ['empty', ''],
    ['foreign characters', 'ab+/=='],
    ['a truncated move', 'AA'],
    ['a move with no time', 'AAA'],
    ['a type word out of range', '_wAA'],
  ])('refuses %s', (_name, text) => {
    expect(unpackMoves(text)).toBeNull();
  });

  it('refuses a time past the cap and a log past the move cap', () => {
    expect(unpackMoves(packMoves([{ type: 'reveal', x: 0, y: 0, t: 21_600_001 }]))).toBeNull();
    const many = Array.from({ length: MAX_PACKED_MOVES + 1 }, () => ({
      type: 'reveal' as const,
      x: 0,
      y: 0,
      t: 0,
    }));
    expect(unpackMoves(packMoves(many))).toBeNull();
  });
});
