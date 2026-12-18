import { describe, expect, it } from 'vitest';
import { apiAssetUrl, publicMediaSrc, withTrueImageName } from './apiUrl';
import { associationLogoSrc } from '$lib/associations/api';

/**
 * A public image is emitted under its true name (`<id>.webp`) so the host in front of Canari sees a
 * static file, never a distinct dynamic address per logo. Only a bare public-image path is renamed.
 */
describe('withTrueImageName', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('names a bare public image, keeping its buster', () => {
    expect(withTrueImageName(`/api/media/public/${ID}`)).toBe(`/api/media/public/${ID}.webp`);
    expect(withTrueImageName(`/api/media/public/${ID}?v=17`)).toBe(
      `/api/media/public/${ID}.webp?v=17`
    );
  });

  it('leaves everything that is not a bare public image untouched', () => {
    for (const path of [
      `/api/media/public/${ID}.webp`,
      `/api/media/public/live/${ID}/${ID}`,
      `/api/media/public/live-poster/${ID}/${ID}`,
      `/api/media/${ID}`,
      `/api/users/${ID}/avatar`,
      `https://media.example/api/media/public/${ID}`,
    ]) {
      expect(withTrueImageName(path)).toBe(path);
    }
  });

  it('is what every emitter of a public image address goes through', () => {
    expect(publicMediaSrc(ID)).toMatch(new RegExp(`/api/media/public/${ID}\\.webp$`));
    expect(apiAssetUrl(`/api/media/public/${ID}?v=2`)).toMatch(/\.webp\?v=2$/);
    expect(associationLogoSrc(`/api/media/public/${ID}?v=9`)).toMatch(/\.webp\?v=9$/);
    // a live segment is never renamed
    expect(apiAssetUrl(`/api/media/public/live/${ID}/${ID}`)).not.toContain('.webp');
  });
});
