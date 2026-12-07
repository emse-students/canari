// @vitest-environment happy-dom
/**
 * THE ACCESS TOKEN HAS ONE OWNER: the in-memory token `getToken` renews. The session used to keep
 * a never-renewed copy (`authToken`, the trap behind the sign-out push `HTTP 401`); it exposes
 * none, so nothing can read a stale one.
 */
import { describe, it, expect } from 'vitest';

describe('the session and the access token', () => {
  it(
    'keeps no copy of the token, so nothing can read a stale one',
    { timeout: 60_000 },
    async () => {
      const { useChatSession } = await import('./useChatSession.svelte');
      expect('authToken' in useChatSession()).toBe(false);
    }
  );
});
