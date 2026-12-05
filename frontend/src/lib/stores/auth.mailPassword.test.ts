// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * EVERY Canari sign-out forgets the school mailbox's remembered password of the account that leaves
 * (mail D6, lead 2026-11-29): a signed-out device keeps no sealed password open to an offline guess
 * against the PIN. Both ways out go through `clearAuthUnderway`; another account's entry is untouched.
 */
const user = vi.hoisted(() => ({ id: 'u-leaving' as string | null }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  currentUserId: () => user.id,
  clearUserLocally: () => {
    user.id = null;
  },
}));

const { clearAuth, clearAuthLocally } = await import('$lib/stores/auth');

const SEALED = JSON.stringify({ v: 1, iv: 'aXY=', ct: 'Y3Q=' });

beforeEach(() => {
  localStorage.clear();
  user.id = 'u-leaving';
  localStorage.setItem(ACCOUNT_KEY.mailSealedPassword('u-leaving'), SEALED);
  localStorage.setItem(ACCOUNT_KEY.mailSealedPassword('u-other'), SEALED);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 }))
  );
});

describe('a Canari sign-out forgets the remembered mailbox password', () => {
  it("clearAuth removes the leaving account's entry, and only it", async () => {
    await clearAuth('chosen');
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword('u-leaving'))).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword('u-other'))).toBe(SEALED);
  });

  it('clearAuthLocally removes it too', async () => {
    await clearAuthLocally();
    expect(localStorage.getItem(ACCOUNT_KEY.mailSealedPassword('u-leaving'))).toBeNull();
  });
});
