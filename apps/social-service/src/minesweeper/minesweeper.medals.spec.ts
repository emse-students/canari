import { STRIP_SIZE, resolveStrip, sharePercent } from './minesweeper.medals';

const ORDER = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const NONE = { strip: null, masked: [] };

describe('resolveStrip', () => {
  it('defaults to the five RAREST medals held, rarest first', () => {
    const rarity = { a: 40, b: 1, c: 9, d: 3, e: 25, f: 2, g: 60 };
    expect(resolveStrip(ORDER, NONE, rarity, ORDER, true)).toEqual(['b', 'f', 'd', 'c', 'e']);
    expect(STRIP_SIZE).toBe(5);
  });

  it('breaks a tie by the catalogue order, so the answer is deterministic', () => {
    expect(resolveStrip(['c', 'a', 'b'], NONE, { a: 5, b: 5, c: 5 }, ORDER, true)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('holds back a medal not held, and treats a medal with no known share as the rarest', () => {
    expect(resolveStrip(['a', 'b'], NONE, { a: 5 }, ORDER, true)).toEqual(['b', 'a']);
  });

  it('keeps a chosen strip in its own order, drops what is no longer held, and caps it at five', () => {
    const choice = { strip: ['g', 'x', 'a', 'b', 'c', 'd', 'e'], masked: [] };
    expect(resolveStrip(ORDER, choice, {}, ORDER, false)).toEqual(['g', 'a', 'b', 'c', 'd']);
  });

  it('never shows another member a masked medal, in the default or in a chosen strip', () => {
    const rarity = { a: 1, b: 2, c: 3 };
    expect(
      resolveStrip(['a', 'b', 'c'], { strip: null, masked: ['a'] }, rarity, ORDER, true)
    ).toEqual(['b', 'c']);
    expect(
      resolveStrip(['a', 'b'], { strip: ['a', 'b'], masked: ['a'] }, rarity, ORDER, true)
    ).toEqual(['b']);
  });

  it('shows the player their own chosen strip even when a medal in it is hidden from the others', () => {
    expect(
      resolveStrip(['a', 'b'], { strip: ['a', 'b'], masked: ['a'] }, {}, ORDER, false)
    ).toEqual(['a', 'b']);
  });
});

describe('sharePercent', () => {
  it('is a percentage with one decimal, and 0 with no player', () => {
    expect(sharePercent(1, 3)).toBe(33.3);
    expect(sharePercent(2, 1000)).toBe(0.2);
    expect(sharePercent(0, 0)).toBe(0);
  });
});
