// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const forgetChannel = vi.hoisted(() => vi.fn<(id: string) => Promise<void>>());
vi.mock('$lib/utils/chat/channelNameMirror', () => ({ forgetChannelNameMirror: forgetChannel }));
vi.mock('$lib/utils/chat/groupNameMirror', () => ({
  forgetGroupNameMirror: vi.fn(async () => {}),
}));
vi.mock('$lib/mail/mailFacesMirror', () => ({ forgetMailFacesMirror: vi.fn(async () => {}) }));

import { clearUserLocally, saveUserLocally } from './user';

/**
 * THE SALON NAMES' NATIVE COPY LEAVES WITH THE SIGN-OUT, AWAITED: the removal is part of the
 * sequence (its promise is returned for `auth.ts` to await), a refusal is said at WARN with a typed
 * reason and never rejects, and no salon name reaches the line.
 */
describe('the salon names copy and the sign-out', () => {
  beforeEach(() => {
    localStorage.clear();
    forgetChannel.mockReset();
    forgetChannel.mockResolvedValue(undefined);
    saveUserLocally({ id: 'Alpha' });
  });

  it('removes the leaving account copy and settles only once it has', async () => {
    let done = false;
    forgetChannel.mockImplementation(async () => {
      await Promise.resolve();
      done = true;
    });
    const settled = clearUserLocally();
    expect(forgetChannel).toHaveBeenCalledWith('Alpha');
    expect(done).toBe(false);
    await settled;
    expect(done).toBe(true);
  });

  it('says a refusal at WARN with a typed reason, never a name, and does not reject', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    forgetChannel.mockRejectedValue(new Error('disk refused'));
    await expect(clearUserLocally()).resolves.toBeUndefined();
    const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(line).toContain('forgetFailed');
    expect(line).toContain('salon names');
    warn.mockRestore();
  });
});
