import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * EVERY END OF A SESSION ENDS THE PHONE'S UPLOADS (`awayUpload.ts`): a chosen sign-out, a device
 * revoke (`wipeRevokedDevice` signs out with that cause) and another tab's account deletion.
 */
const erase = vi.hoisted(() => vi.fn((_reason: string) => {}));

vi.mock('$lib/utils/awayUpload', () => ({ eraseAwayUploads: erase }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));

const { clearAuth, clearAuthLocally } = await import('$lib/stores/auth');

describe('a sign-out ends the uploads the phone holds', () => {
  beforeEach(() => {
    erase.mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200 }))
    );
  });

  it.each(['chosen', 'device-revoked'] as const)('on %s', async (cause) => {
    await clearAuth(cause);
    expect(erase).toHaveBeenCalledExactlyOnceWith('signed out');
  });

  it('on the local sign-out another tab makes', async () => {
    await clearAuthLocally();
    expect(erase).toHaveBeenCalledExactlyOnceWith('signed out');
  });
});
