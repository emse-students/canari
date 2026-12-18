import { describe, expect, it } from 'vitest';
import { shouldConfirmLeave } from './leaveGuard';
import { companionsOf } from './companions';
import { CHARACTER_SIZES, DEFAULT_CHARACTER, validateCharacter } from './character';

const elsewhere = { willUnload: false, to: { url: { pathname: '/canaquiz' } } };
const inGame = (status: string, removed = false) =>
  ({ status, me: { removed } }) as Parameters<typeof shouldConfirmLeave>[0];

describe('shouldConfirmLeave', () => {
  it.each(['lobby', 'question', 'reveal', 'ranking'])('asks first in a %s', (status) => {
    expect(shouldConfirmLeave(inGame(status), elsewhere, '/canaquiz/play')).toBe(true);
  });
  it('asks nothing on the code screen, in a finished game or for a removed player', () => {
    expect(shouldConfirmLeave(null, elsewhere, '/canaquiz/play')).toBe(false);
    expect(shouldConfirmLeave(inGame('finished'), elsewhere, '/canaquiz/play')).toBe(false);
    expect(shouldConfirmLeave(inGame('question', true), elsewhere, '/canaquiz/play')).toBe(false);
  });
  it('leaves a reload, an external link and the page own address rewrite alone', () => {
    expect(
      shouldConfirmLeave(inGame('question'), { ...elsewhere, willUnload: true }, '/canaquiz/play')
    ).toBe(false);
    expect(shouldConfirmLeave(inGame('question'), { willUnload: false, to: null }, '/x')).toBe(
      false
    );
    const same = { willUnload: false, to: { url: { pathname: '/canaquiz/play' } } };
    expect(shouldConfirmLeave(inGame('question'), same, '/canaquiz/play')).toBe(false);
  });
});

describe('companionsOf', () => {
  it('draws two valid friends that differ from the player and from each other, the same every time', () => {
    const [a, b] = companionsOf({ ...DEFAULT_CHARACTER });
    expect(validateCharacter(a).ok).toBe(true);
    expect(validateCharacter(b).ok).toBe(true);
    expect(a).not.toEqual(DEFAULT_CHARACTER);
    expect(a).not.toEqual(b);
    for (const field of ['skin', 'hair', 'hairColor', 'hat', 'outfit', 'outfitColor'] as const) {
      expect(CHARACTER_SIZES[field]).toBeGreaterThanOrEqual(3);
      expect(new Set([DEFAULT_CHARACTER[field], a[field], b[field]]).size).toBe(3);
    }
    expect(a.accessory).toBe(DEFAULT_CHARACTER.accessory);
    expect(companionsOf({ ...DEFAULT_CHARACTER })).toEqual([a, b]);
  });
});
