import {
  assertGuestMenuConfig,
  isGuestMenu,
  normaliseGuestMenus,
  occurrencesOf,
  settleGuestMenus,
} from './guest-menu';

const menu = (over: Record<string, unknown> = {}) => ({
  id: 'q1',
  type: 'single_choice',
  label: 'Menu',
  quotaPerGuest: true,
  options: [
    { id: 'meat', priceModifier: 0 },
    { id: 'veg', priceModifier: 0 },
  ],
  ...over,
});
const visible = new Set(['q1']);

describe('isGuestMenu and normaliseGuestMenus', () => {
  it('marks single-choice and drop-down questions only', () => {
    expect(isGuestMenu(menu())).toBe(true);
    expect(isGuestMenu(menu({ type: 'dropdown' }))).toBe(true);
    expect(isGuestMenu(menu({ type: 'multiple_choice' }))).toBe(false);
    expect(isGuestMenu(menu({ quotaPerGuest: false }))).toBe(false);
  });

  it('keeps a valid mark untouched and drops it from another type', () => {
    const ok = menu();
    expect(normaliseGuestMenus([ok])[0]).toBe(ok);
    const [text] = normaliseGuestMenus([menu({ type: 'short_text' })]);
    expect(text).not.toHaveProperty('quotaPerGuest');
  });
});

describe('assertGuestMenuConfig', () => {
  it('accepts an unpriced menu', () => {
    expect(() => assertGuestMenuConfig([menu()], null)).not.toThrow();
  });

  it.each([
    ['an option supplement', { options: [{ id: 'a', priceModifier: 200 }] }],
    ['an "Autre"', { options: [{ id: 'a', other: true }] }],
  ])('refuses %s with the typed 400', (_name, over) => {
    expect(() => assertGuestMenuConfig([menu(over)], null)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'FORM_GUEST_MENU_CONFIG' }),
      })
    );
  });
});

describe('occurrencesOf', () => {
  it('counts a list element by element and a string once', () => {
    expect(occurrencesOf(['a', 'b', 'a'], 'a')).toBe(2);
    expect(occurrencesOf('a', 'a')).toBe(1);
    expect(occurrencesOf(undefined, 'a')).toBe(0);
  });
});

describe('settleGuestMenus', () => {
  it('turns a string of one seat into a one-element list and keeps a full list', () => {
    expect(settleGuestMenus([menu()], { q1: 'veg' }, visible, 1)).toEqual({ q1: ['veg'] });
    expect(settleGuestMenus([menu()], { q1: ['veg', 'meat'] }, visible, 2)).toEqual({
      q1: ['veg', 'meat'],
    });
  });

  it.each([
    ['too few picks', { q1: ['veg'] }, 2],
    ['too many picks', { q1: ['veg', 'veg'] }, 1],
    ['an unknown option', { q1: ['veg', 'fish'] }, 2],
    ['a string for a party', { q1: 'veg' }, 2],
    ['a non-string element', { q1: ['veg', 3] }, 2],
  ])('refuses %s', (_name, answers, seats) => {
    expect(() => settleGuestMenus([menu()], answers, visible, seats)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'FORM_ANSWER_NOT_AN_OPTION' }),
      })
    );
  });

  it('an UNMARKED single choice takes a string only: a list is refused, a string left alone', () => {
    const plain = menu({ quotaPerGuest: false });
    expect(settleGuestMenus([plain], { q1: 'veg' }, visible, 3)).toEqual({ q1: 'veg' });
    for (const seats of [1, 3]) {
      expect(() => settleGuestMenus([plain], { q1: ['veg'] }, visible, seats)).toThrow(
        /one option per seat/
      );
    }
    // ... and an edit turning a legacy string on 3 seats into a short list is refused too.
    expect(() => settleGuestMenus([plain], { q1: ['veg'] }, visible, 3, { q1: 'veg' })).toThrow(
      /one option per seat/
    );
    expect(() => settleGuestMenus([menu()], { q1: ['veg'] }, visible, 3, { q1: 'veg' })).toThrow(
      /one option per seat/
    );
  });

  it('does not judge an answer an edit leaves as stored (a legacy string on a party)', () => {
    const stored = { q1: 'veg' };
    expect(settleGuestMenus([menu()], { q1: 'veg' }, visible, 3, stored)).toEqual({ q1: 'veg' });
    expect(() => settleGuestMenus([menu()], { q1: 'meat' }, visible, 3, stored)).toThrow(
      /one option per seat/
    );
  });

  it('leaves an empty answer to the required check, and a hidden or unmarked question alone', () => {
    expect(settleGuestMenus([menu()], { q1: [] }, visible, 2)).toEqual({ q1: [] });
    expect(settleGuestMenus([menu()], { q1: ['zzz'] }, new Set(), 1)).toEqual({ q1: ['zzz'] });
    const plain = menu({ quotaPerGuest: false });
    expect(settleGuestMenus([plain], { q1: 'veg' }, visible, 3)).toEqual({ q1: 'veg' });
  });
});
