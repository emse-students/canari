import { describe, expect, it } from 'vitest';
import { ecosystemTapRoute, ecosystemTapTarget } from './ecosystemTap';

describe('ecosystemTapTarget', () => {
  it('reads the MiGallery new-photos tap: the site and its /mes-photos path', () => {
    const t = ecosystemTapTarget('migallery', '/mes-photos');
    expect(t?.site.id).toBe('migallery');
    expect(t?.dest).toBe('/mes-photos');
  });

  it('a missing dest is the site home', () => {
    expect(ecosystemTapTarget('sky', null)?.dest).toBe('/');
    expect(ecosystemTapTarget('sky', '')?.dest).toBe('/');
  });

  it('refuses an unknown site', () => {
    expect(ecosystemTapTarget('evil', '/')).toBeNull();
    expect(ecosystemTapTarget(undefined, '/')).toBeNull();
  });

  it('refuses a path off the site allowlist (the confirm page is not on it)', () => {
    expect(ecosystemTapTarget('migallery', '/mes-photos/confirmer')).toBeNull();
    expect(ecosystemTapTarget('migallery', 'https://evil.example/')).toBeNull();
    expect(ecosystemTapTarget('le-cercle', '/mes-photos')).toBeNull();
  });
});

describe('ecosystemTapRoute', () => {
  it('encodes dest whole so it cannot add a parameter', () => {
    expect(ecosystemTapRoute('migallery', '/mes-photos')).toBe(
      '/ecosystem/migallery?dest=%2Fmes-photos'
    );
    expect(ecosystemTapRoute('migallery', '/a&b=1')).toBe('/ecosystem/migallery?dest=%2Fa%26b%3D1');
  });
});
