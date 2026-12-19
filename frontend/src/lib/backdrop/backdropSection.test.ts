import { describe, expect, it } from 'vitest';
import {
  BACKDROP_SECTIONS,
  READING_SECTIONS,
  backdropSectionOf,
  hasReadingSurfaces,
} from './backdropSection';

describe('the section a page wears', () => {
  it.each([
    ['/posts', 'feed'],
    ['/posts/123', 'feed'],
    ['/calendar', 'agenda'],
    ['/chat', 'chat'],
    ['/communities', 'communities'],
    ['/mail', 'mail'],
    ['/mail/abc', 'mail'],
    ['/games', 'games'],
    ['/games/play/minesweeper', 'games'],
    ['/canaquiz', 'quiz'],
    ['/canaquiz/game/7', 'quiz'],
    ['/settings', 'settings'],
    ['/settings/security', 'settings'],
    ['/shop', 'shop'],
  ] as const)('%s is %s', (path, section) => {
    expect(backdropSectionOf(path)).toBe(section);
  });

  it('gives nothing to a page outside the nine sections', () => {
    for (const path of ['/', '/login', '/legal/privacy', '/camera', '/dashboard', '/postscript']) {
      expect(backdropSectionOf(path)).toBeNull();
    }
  });

  it('does not match a path that merely starts with a section name', () => {
    expect(backdropSectionOf('/shopping')).toBeNull();
    expect(backdropSectionOf('/chatter')).toBeNull();
  });

  it('maps every one of the nine sections from some route', () => {
    const reached = new Set(
      [
        '/posts',
        '/calendar',
        '/chat',
        '/communities',
        '/mail',
        '/games',
        '/canaquiz',
        '/settings',
        '/shop',
      ].map(backdropSectionOf)
    );
    expect([...reached].sort()).toEqual([...BACKDROP_SECTIONS].sort());
  });
});

describe('which sections have translucent surfaces', () => {
  it('is the six reading pages and not Discussions, Communities or Mail', () => {
    expect([...READING_SECTIONS].sort()).toEqual(
      ['agenda', 'feed', 'games', 'quiz', 'settings', 'shop'].sort()
    );
    for (const opaque of ['chat', 'communities', 'mail'] as const) {
      expect(hasReadingSurfaces(opaque)).toBe(false);
    }
    expect(hasReadingSurfaces(null)).toBe(false);
  });
});
