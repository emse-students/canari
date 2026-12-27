// @vitest-environment happy-dom
/**
 * THE PROFILE BIO AS AN OWED WRITE (offline audit row 40): kept before the first attempt, latest wins,
 * sent once after a kill, a verdict told with the text kept, a down server never a verdict, and the
 * server's profile handed to the section that listens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ updateMyProfile: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/stores/user', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/user')>()),
  updateMyProfile: h.updateMyProfile,
}));
vi.mock('$lib/utils/chat/channelCrypto', () => ({}));
vi.mock('$lib/utils/chat/messaging', () => ({ liveSalonSendIds: () => new Set() }));
vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: vi.fn(),
}));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  listOwedWrites,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { m } from '$lib/paraglide/messages';
import { onBioSaved, owedBio, tapProfileBio } from './profileBioWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));

let stop = () => {};
const heard: unknown[] = [];

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  heard.length = 0;
  stop = onBioSaved((p) => heard.push(p));
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  stop();
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a bio saved with no network', () => {
  it('goes at once online and the listener hears the served profile', async () => {
    h.updateMyProfile.mockResolvedValue({ id: ME, bio: 'hello' });
    expect(await tapProfileBio(ME, 'hello')).toBe('sent');
    expect(h.updateMyProfile).toHaveBeenCalledWith({ bio: 'hello' });
    expect(heard).toEqual([{ id: ME, bio: 'hello' }]);
    expect(owedBio(ME)).toBeNull();
  });

  it('is kept (latest wins), shown as left, and sent ONCE after a kill', async () => {
    h.updateMyProfile.mockImplementation(unreachable);
    await tapProfileBio(ME, 'first');
    expect(await tapProfileBio(ME, 'second')).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);
    expect(owedBio(ME)).toBe('second');

    resetOwedWritesForTest();
    registerOwedWriteHandlers();
    h.updateMyProfile.mockReset().mockResolvedValue({ id: ME, bio: 'second' });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    expect(h.updateMyProfile).toHaveBeenCalledTimes(1);
    expect(h.updateMyProfile).toHaveBeenCalledWith({ bio: 'second' });
    expect(owedBio(ME)).toBeNull();
  });

  it('a verdict (400) drops it and tells it with the text kept', async () => {
    h.updateMyProfile.mockImplementation(() =>
      Promise.reject(new ApiRefusalError(400, null, 'too long'))
    );
    expect(await tapProfileBio(ME, 'too much')).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(
      m.profile_bio_not_applied({ text: 'too much' }),
      'error'
    );
    expect(owedBio(ME)).toBeNull();
  });

  it('a down server (503) is not a verdict: it stays owed', async () => {
    h.updateMyProfile.mockImplementation(() =>
      Promise.reject(new ApiRefusalError(503, null, 'down'))
    );
    expect(await tapProfileBio(ME, 'later')).toBe('pending');
    expect(owedBio(ME)).toBe('later');
    expect(h.showToast).not.toHaveBeenCalled();
  });
});
