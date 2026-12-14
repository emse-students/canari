import { describe, expect, it } from 'vitest';
import { LINK_DISPLAY_MAX_CHARS, shortUrlForDisplay, splitShortUrl } from './linkDisplay';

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

  it('bounds a very long path but never the host', () => {
    const { host, rest } = splitShortUrl(`https://example.com/${'a'.repeat(500)}`);
    expect(rest.length).toBe(LINK_DISPLAY_MAX_CHARS);
    expect(host).toBe('example.com');
    const long = 'accounts.google.com.sign-in.evil-example.com';
    expect(splitShortUrl(`https://${long}/x`).host).toBe(long);
  });

  it('bounds a non-http or relative href too, unchanged when short', () => {
    expect(shortUrlForDisplay('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(shortUrlForDisplay('mailto:a@b.example')).toBe('mailto:a@b.example');
    expect(shortUrlForDisplay('/posts/abc')).toBe('/posts/abc');
    expect(shortUrlForDisplay(`javascript:${'x'.repeat(500)}`).length).toBe(LINK_DISPLAY_MAX_CHARS);
    expect(shortUrlForDisplay(`/${'p'.repeat(500)}`).length).toBe(LINK_DISPLAY_MAX_CHARS);
  });

  it('returns an unparsable input unchanged', () => {
    expect(shortUrlForDisplay('  not a url ')).toBe('not a url');
  });
});
