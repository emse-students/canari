import { describe, expect, it } from 'vitest';
import {
  DIRECTORY_FIRST_PROMO_YEAR,
  directoryPromoYears,
  effectiveName,
  emptyFilters,
  filterIssues,
  hasCriteria,
  promoOf,
  withoutFilters,
  activeFilterCount,
  type DirectoryFilters,
} from './filters';

const f = (patch: Partial<DirectoryFilters>): DirectoryFilters => ({ ...emptyFilters(), ...patch });

describe('hasCriteria', () => {
  it('is false for an untouched screen and for a one-letter name', () => {
    expect(hasCriteria(emptyFilters())).toBe(false);
    expect(hasCriteria(f({ query: ' a ' }))).toBe(false);
  });

  it('is true for a two-letter name or for any single filter', () => {
    expect(hasCriteria(f({ query: 'al' }))).toBe(true);
    expect(hasCriteria(f({ promo: 2024 }))).toBe(true);
    expect(hasCriteria(f({ formation: 'ICM' }))).toBe(true);
    expect(hasCriteria(f({ associationId: 'a1' }))).toBe(true);
    expect(hasCriteria(f({ campus: 'gardanne' }))).toBe(true);
    expect(hasCriteria(f({ post: 'ALUMNI' }))).toBe(true);
  });
});

describe('what the server would refuse is never a criterion', () => {
  it('rejects a promo that is not an integer of 1816 or more', () => {
    expect(promoOf(f({ promo: 1815 }))).toBeUndefined();
    expect(promoOf(f({ promo: 2024.5 }))).toBeUndefined();
    expect(promoOf(f({ promo: 'abc' }))).toBeUndefined();
    expect(promoOf(f({ promo: 1816 }))).toBe(1816);
    expect(filterIssues(f({ promo: 1815 }))).toEqual({ promo: true });
    expect(hasCriteria(f({ promo: 1815 }))).toBe(false);
  });

  it('caps the name at 200 characters', () => {
    expect(filterIssues(f({ query: 'a'.repeat(200) }))).toEqual({});
    expect(filterIssues(f({ query: 'a'.repeat(201) }))).toEqual({ query: true });
    expect(hasCriteria(f({ query: 'a'.repeat(201) }))).toBe(false);
  });

  it('reports no issue for an empty or cleared field', () => {
    expect(filterIssues(emptyFilters())).toEqual({});
    expect(filterIssues(f({ promo: null }))).toEqual({});
  });
});

describe('promoOf', () => {
  it('reads a cleared number input (null) and an empty string as no promo', () => {
    expect(promoOf(f({ promo: null }))).toBeUndefined();
    expect(promoOf(f({ promo: '' }))).toBeUndefined();
    expect(promoOf(f({ promo: '2025' }))).toBe(2025);
  });
});

describe('withoutFilters and activeFilterCount', () => {
  it('clears every filter, keeps the name, and counts the filters the badge shows', () => {
    const set = f({
      query: 'zoe',
      promo: 2024,
      formation: 'ICM',
      post: 'EMSE',
      campus: 'gardanne',
    });
    expect(activeFilterCount(set)).toBe(4);
    const cleared = withoutFilters(set);
    expect(cleared).toEqual(f({ query: 'zoe' }));
    expect(activeFilterCount(cleared)).toBe(0);
  });
});

describe('effectiveName', () => {
  it('is the trimmed words when long enough, and empty when too short', () => {
    expect(effectiveName('  ali ')).toBe('ali');
    expect(effectiveName('a')).toBe('');
    expect(effectiveName(' a ')).toBe('');
    expect(effectiveName('')).toBe('');
  });
});

describe('directoryPromoYears', () => {
  // Fixed dates, never the wall clock. A promo is an ENTRY year: none lies ahead of the current one.
  it('starts at the current year, not five ahead (December 2026 -> 2026)', () => {
    const years = directoryPromoYears(new Date('2026-12-30T12:00:00Z'));
    expect(years[0]).toBe(2026);
    expect(years).not.toContain(2027);
    expect(years.at(-1)).toBe(DIRECTORY_FIRST_PROMO_YEAR);
  });

  it('is newest first and without a gap', () => {
    const years = directoryPromoYears(new Date('2027-09-15T12:00:00Z'));
    expect(years.slice(0, 3)).toEqual([2027, 2026, 2025]);
    expect(years).toHaveLength(2027 - DIRECTORY_FIRST_PROMO_YEAR + 1);
  });
});
