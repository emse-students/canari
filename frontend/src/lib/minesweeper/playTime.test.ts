import { describe, it, expect } from 'vitest';
import { formatPlayTime } from './playTime';

describe('formatPlayTime', () => {
  it('reads seconds, minutes and hours, flooring and padding the minutes', () => {
    expect(formatPlayTime(30_999)).toBe('30 s');
    expect(formatPlayTime(42 * 60_000 + 59_000)).toBe('42 min');
    expect(formatPlayTime(12 * 3_600_000 + 5 * 60_000)).toBe('12 h 05');
    expect(formatPlayTime(-5)).toBe('0 s');
  });
});
