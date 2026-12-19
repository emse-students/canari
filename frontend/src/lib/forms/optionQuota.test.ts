import { describe, expect, it } from 'vitest';
import {
  OPTION_QUOTA_MAX,
  hasOptionQuota,
  isOptionFull,
  isOptionShutFor,
  quotaPayload,
} from './optionQuota';

describe('quotaPayload', () => {
  it('keeps a whole number from 1 to the maximum, typed or as a field string', () => {
    expect(quotaPayload(50)).toBe(50);
    expect(quotaPayload('30')).toBe(30);
    expect(quotaPayload(OPTION_QUOTA_MAX)).toBe(OPTION_QUOTA_MAX);
  });

  it('sends no key for an empty, zero, fractional, negative, huge or non-numeric field', () => {
    for (const raw of [
      undefined,
      null,
      '',
      ' ',
      0,
      '0',
      2.5,
      -1,
      OPTION_QUOTA_MAX + 1,
      'abc',
      NaN,
    ]) {
      expect(quotaPayload(raw)).toBeUndefined();
    }
  });
});

describe('hasOptionQuota', () => {
  it('is true when any option of any question is limited', () => {
    expect(hasOptionQuota([{ options: [{}, { quota: 4 }] }])).toBe(true);
  });
  it('is false for none, or a limit that would not be sent', () => {
    expect(hasOptionQuota([{ options: [{}, { quota: 0 }] }, { options: null }, {}])).toBe(false);
  });
});

describe('isOptionFull / isOptionShutFor', () => {
  const full = [{ itemId: 'q1', optionId: 'a' }];
  it('names the full option of its own question only', () => {
    expect(isOptionFull(full, 'q1', 'a')).toBe(true);
    expect(isOptionFull(full, 'q2', 'a')).toBe(false);
    expect(isOptionFull(full, 'q1', 'b')).toBe(false);
    expect(isOptionFull(undefined, 'q1', 'a')).toBe(false);
    expect(isOptionFull(full, 'q1', undefined)).toBe(false);
  });

  it('keeps open a full option the person already holds (their answer being changed)', () => {
    expect(isOptionShutFor(full, 'q1', 'a', { q1: 'a' })).toBe(false);
    expect(isOptionShutFor(full, 'q1', 'a', { q1: ['b', 'a'] })).toBe(false);
    expect(isOptionShutFor(full, 'q1', 'a', { q1: 'b' })).toBe(true);
    expect(isOptionShutFor(full, 'q1', 'a', null)).toBe(true);
  });
});
