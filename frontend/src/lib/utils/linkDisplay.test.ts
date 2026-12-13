import { describe, expect, it } from 'vitest';
import { LINK_DISPLAY_MAX_CHARS, shortUrlForDisplay } from './linkDisplay';

describe('shortUrlForDisplay', () => {
  it('drops the scheme, www and the trailing slash', () => {
    expect(shortUrlForDisplay('https://www.youtube.com/')).toBe('youtube.com');
    expect(shortUrlForDisplay('http://canari.emse.fr/bookings/')).toBe('canari.emse.fr/bookings');
  });

  it('keeps host, path and query but never the hash', () => {
    expect(shortUrlForDisplay('https://youtube.com/watch?v=abc#t=5')).toBe(
      'youtube.com/watch?v=abc'
    );
  });

  it('keeps a non-default port', () => {
    expect(shortUrlForDisplay('https://example.com:8443/a')).toBe('example.com:8443/a');
  });

  it('shows an IDN host in its punycode form, never decoded', () => {
    const shown = shortUrlForDisplay('https://аpple.com/login');
    expect(shown).toMatch(/^xn--/);
    expect(shown).not.toContain('а');
  });

  it('never shows a userinfo part: the host shown is the host reached', () => {
    expect(shortUrlForDisplay('https://canari.emse.fr@evil.example/x')).toBe('evil.example/x');
  });

  it('bounds a very long URL', () => {
    const out = shortUrlForDisplay(`https://example.com/${'a'.repeat(500)}`);
    expect(out.length).toBe(LINK_DISPLAY_MAX_CHARS);
    expect(out.startsWith('example.com/')).toBe(true);
  });

  it('returns an unparsable input unchanged', () => {
    expect(shortUrlForDisplay('  not a url ')).toBe('not a url');
  });
});
