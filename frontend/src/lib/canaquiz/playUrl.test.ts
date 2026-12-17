import { describe, expect, it } from 'vitest';
import { joinedGameUrl, leftGameUrl, rejoinableGameId } from './playUrl';

describe('the play page URL', () => {
  it('carries the joined game and drops the spent code', () => {
    const url = joinedGameUrl({ href: 'https://x.test/canaquiz/play?code=123456' }, 'g-1');
    expect(url).toBe('/canaquiz/play?game=g-1');
    expect(rejoinableGameId(new URL(url, 'https://x.test').searchParams)).toBe('g-1');
  });

  it('a scanned code wins over an older game', () => {
    expect(rejoinableGameId(new URLSearchParams('game=g-1&code=123456'))).toBeNull();
  });

  it('forgets a game the server refuses', () => {
    expect(leftGameUrl({ href: 'https://x.test/canaquiz/play?game=g-1' })).toBe('/canaquiz/play');
    expect(rejoinableGameId(new URLSearchParams(''))).toBeNull();
  });
});
