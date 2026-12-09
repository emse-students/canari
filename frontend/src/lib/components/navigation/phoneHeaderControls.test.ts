import { describe, it, expect } from 'vitest';
import { phoneHeaderControls } from './phoneHeaderControls';

describe('phoneHeaderControls', () => {
  it('draws the bell, the launcher and the avatar on every tab', () => {
    for (const path of ['/chat', '/mail', '/communities', '/profile', '/shop']) {
      expect(phoneHeaderControls(path)).toEqual(['bell', 'launcher', 'avatar']);
    }
  });

  it('adds "+" and the magnifier on the home feed, which has no row of its own', () => {
    expect(phoneHeaderControls('/posts')).toEqual([
      'compose',
      'bell',
      'search',
      'launcher',
      'avatar',
    ]);
    expect(phoneHeaderControls('/posts/abc')).toContain('compose');
  });
});
