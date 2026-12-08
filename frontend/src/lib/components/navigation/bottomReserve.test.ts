import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { bottomReserveValue } from './bottomReserve';

describe('bottomReserveValue', () => {
  it('never lets a short measure reserve less than the web bar does', () => {
    const v = bottomReserveValue(49);
    expect(v).toBe(
      'max(49px, var(--bottom-nav-height) + 1px + var(--safe-area-inset-bottom, 0px))'
    );
  });

  it('keeps a hidden bar at zero, not at the floor', () => {
    expect(bottomReserveValue(0)).toBe('0px');
    expect(bottomReserveValue(Number.NaN)).toBe('0px');
  });

  it('spells the floor with the same tokens as :root', () => {
    const css = readFileSync('src/app.css', 'utf8');
    expect(css).toContain(
      '--bottom-nav-reserve: calc(var(--bottom-nav-height) + 1px + var(--safe-area-inset-bottom, 0px))'
    );
  });
});
