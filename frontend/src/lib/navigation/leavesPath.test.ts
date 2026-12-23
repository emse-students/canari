import { describe, expect, it } from 'vitest';
import { leavesPath } from './leavesPath';

const at = (pathname: string) => ({ url: { pathname } });

describe('leavesPath', () => {
  it('is a leave when the path changes', () => {
    expect(leavesPath({ from: at('/chat'), to: at('/mail') })).toBe(true);
  });
  it('is not a leave on the same path', () => {
    expect(leavesPath({ from: at('/chat'), to: at('/chat') })).toBe(false);
  });
  it('is a leave, and does not throw, on the first navigation (from is null)', () => {
    expect(leavesPath({ from: null, to: at('/login') })).toBe(true);
  });
  it('is not a leave on an unload, without a destination, or without a navigation', () => {
    expect(leavesPath({ willUnload: true, from: at('/a'), to: at('/b') })).toBe(false);
    expect(leavesPath({ from: at('/a'), to: null })).toBe(false);
    expect(leavesPath(undefined)).toBe(false);
  });
});
