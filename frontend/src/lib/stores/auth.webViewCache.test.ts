// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearHttpCache = vi.hoisted(() => vi.fn(async (_everythingIsGoing: boolean) => {}));
vi.mock('$lib/utils/webViewHttpCache', () => ({ clearWebViewHttpCache: clearHttpCache }));

/**
 * EVERY sign-out clears the WebView's HTTP cache, not only the chosen one: the PIN gate, the
 * suspension and platform overlays, the identity split and an expiry all end in `clearAuth`.
 */
const { clearAuth, clearAuthLocally } = await import('$lib/stores/auth');

beforeEach(() => {
  clearHttpCache.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 }))
  );
});

describe("a sign-out clears the WebView's HTTP cache", () => {
  it.each(['chosen', 'pin-gate', 'account-suspended', 'identity-split'] as const)(
    'clearAuth(%s), never as a factory wipe',
    async (cause) => {
      await clearAuth(cause);
      expect(clearHttpCache).toHaveBeenCalledWith(false);
    }
  );

  it('clearAuthLocally too', async () => {
    await clearAuthLocally();
    expect(clearHttpCache).toHaveBeenCalledWith(false);
  });
});
