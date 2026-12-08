import { describe, expect, it, vi } from 'vitest';
import { headerNavVisible } from './adminNavContext';

describe('headerNavVisible', () => {
  it('draws the header navigation outside the admin console', () => {
    expect(headerNavVisible(false, true)).toBe(true);
    expect(headerNavVisible(false, false)).toBe(false);
  });
  it('never draws a second bar under the admin layout', () => {
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(headerNavVisible(true, true)).toBe(false);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
