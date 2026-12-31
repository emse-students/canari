import { describe, expect, it } from 'vitest';
import {
  guestMenuAllowed,
  guestMenuComplete,
  guestMenuPayload,
  isGuestMenu,
  resizeGuestMenu,
  seatLabelsOf,
} from './guestMenu';
import { isItemAnswered, visibleAnswers } from './fillAnswers';

const menu = { id: 'q', label: 'Menu', required: true, type: 'single_choice', quotaPerGuest: true };

describe('the mark', () => {
  it('holds on a single-choice or drop-down question only', () => {
    expect(isGuestMenu(menu)).toBe(true);
    expect(isGuestMenu({ ...menu, type: 'dropdown' })).toBe(true);
    expect(isGuestMenu({ ...menu, type: 'multiple_choice' })).toBe(false);
    expect(isGuestMenu({ ...menu, quotaPerGuest: false })).toBe(false);
  });

  it('is shut by a priced option or an "Autre", and then never sent', () => {
    expect(guestMenuAllowed({ ...menu, options: [{ priceModifier: 0 }] })).toBe(true);
    expect(guestMenuAllowed({ ...menu, options: [{ priceModifier: 100 }] })).toBe(false);
    expect(guestMenuAllowed({ ...menu, options: [{ other: true }] })).toBe(false);
    expect(guestMenuPayload({ ...menu, options: [{ other: true }] })).toEqual({});
    expect(guestMenuPayload({ ...menu, options: [] })).toEqual({ quotaPerGuest: true });
  });
});

describe('resizeGuestMenu', () => {
  it('keeps the first picks, pads new seats empty and reads a string as one seat', () => {
    expect(resizeGuestMenu(['a', 'b', 'c'], 2)).toEqual(['a', 'b']);
    expect(resizeGuestMenu(['a'], 3)).toEqual(['a', '', '']);
    expect(resizeGuestMenu('a', 2)).toEqual(['a', '']);
    expect(resizeGuestMenu('', 1)).toEqual(['']);
  });
});

describe('a half-filled menu is no answer', () => {
  it('is complete only when every seat has a pick', () => {
    expect(guestMenuComplete(['a', 'b'])).toBe(true);
    expect(guestMenuComplete(['a', ''])).toBe(false);
    expect(guestMenuComplete([])).toBe(false);
    expect(guestMenuComplete('a')).toBe(false);
  });

  it('blocks a required question and is left out of what is sent', () => {
    expect(isItemAnswered(menu as any, ['a', ''])).toBe(false);
    expect(isItemAnswered(menu as any, ['a', 'b'])).toBe(true);
    expect(visibleAnswers([menu as any], { q: ['a', ''] })).toEqual({});
    expect(visibleAnswers([menu as any], { q: ['a', 'b'] })).toEqual({ q: ['a', 'b'] });
  });
});

describe('seatLabelsOf', () => {
  it('names the respondent, then each guest by name or number', () => {
    const words = { you: 'You', guest: (n: number) => `Guest ${n}` };
    expect(seatLabelsOf(3, ['Ada', ' '], words)).toEqual(['You', 'Ada', 'Guest 2']);
    expect(seatLabelsOf(1, [], words)).toEqual(['You']);
  });
});
