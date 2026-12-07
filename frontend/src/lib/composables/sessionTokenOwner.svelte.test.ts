// @vitest-environment happy-dom
/**
 * THE ACCESS TOKEN HAS ONE OWNER: the in-memory token `getToken` renews.
 *
 * The session used to keep `authToken`, a copy taken at sign-in and never renewed, stale after the
 * access token's 15 minutes - the trap behind the sign-out push `HTTP 401`. A copy cannot be
 * wrong if it does not exist, so the session exposes none and a reader asks `getToken` after a
 * refresh. Both halves are pinned here: no copy on the session, and the owner answering with the
 * renewed token.
 */
import { describe, it, expect } from 'vitest';

describe('the session and the access token', () => {
  it(
    'keeps no copy of the token, so nothing can read a stale one',
    { timeout: 60_000 },
    async () => {
      const { useChatSession } = await import('./useChatSession.svelte');
      const session = useChatSession();
      expect('authToken' in session).toBe(false);
    }
  );

  it('a reader called after a refresh gets the renewed token', async () => {
    const { getToken, setToken } = await import('$lib/stores/auth');
    setToken('signin-token');
    expect(await getToken()).toBe('signin-token');
    // What a refresh does to the owner: it replaces the in-memory token.
    setToken('renewed-token');
    expect(await getToken()).toBe('renewed-token');
  });
});
