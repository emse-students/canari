import { describe, expect, it } from 'vitest';
import { cookieValueOf } from './androidCookies';

describe('cookieValueOf', () => {
  it('finds a cookie among several', () => {
    expect(cookieValueOf('a=1; canari_refresh=tok.en=; b=2', 'canari_refresh')).toBe('tok.en=');
  });
  it('does not match a longer name or an empty value', () => {
    expect(cookieValueOf('xcanari_refresh=1', 'canari_refresh')).toBeNull();
    expect(cookieValueOf('canari_refresh=', 'canari_refresh')).toBeNull();
    expect(cookieValueOf(null, 'canari_refresh')).toBeNull();
  });
});
