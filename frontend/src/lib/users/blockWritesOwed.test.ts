// @vitest-environment happy-dom
/**
 * A BLOCK OR AN UNBLOCK TAPPED OFFLINE IS OWED (offline audit row 55): kept on the device before the
 * first attempt, sent ONCE however many triggers fire, replayed after a kill under the account that
 * owes it and no other, and a refusal is told. A block is a safety act: while it is owed the tap says
 * `pending`, which the screen turns into "not in force yet".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({ blockUser: vi.fn(), unblockUser: vi.fn(), showToast: vi.fn() }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/users/blocks', () => ({ blockUser: h.blockUser, unblockUser: h.unblockUser }));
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
import { tapUserBlock } from './blockWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a block tapped with no network', () => {
  it('goes at once online', async () => {
    h.blockUser.mockResolvedValue({ ok: true });
    expect(await tapUserBlock(ME, 'p2', true)).toBe('sent');
    expect(h.blockUser).toHaveBeenCalledWith('p2');
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is kept (pending), survives a kill, and is sent ONCE at the reconnect', async () => {
    h.blockUser.mockImplementationOnce(unreachable);
    expect(await tapUserBlock(ME, 'p2', true)).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    resetOwedWritesForTest(); // the kill: page-life facts gone, the ledger stays on the device
    registerOwedWriteHandlers();
    h.blockUser.mockReset().mockResolvedValue({ ok: true });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'session start');
    expect(h.blockUser).toHaveBeenCalledTimes(1);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('block then unblock offline owes the unblock alone', async () => {
    h.blockUser.mockImplementation(unreachable);
    h.unblockUser.mockImplementation(unreachable);
    await tapUserBlock(ME, 'p2', true);
    await tapUserBlock(ME, 'p2', false);
    expect(listOwedWrites(ME)).toHaveLength(1);
    h.blockUser.mockReset();
    h.unblockUser.mockReset().mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.blockUser).not.toHaveBeenCalled();
    expect(h.unblockUser).toHaveBeenCalledTimes(1);
  });

  it('a refusal is told and the entry dropped; a 401 stays for the next session', async () => {
    h.blockUser.mockRejectedValueOnce(new ApiRefusalError(403, null, 'no'));
    expect(await tapUserBlock(ME, 'p2', true)).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(m.profile_block_not_applied(), 'error');
    expect(listOwedWrites(ME)).toEqual([]);

    h.showToast.mockReset();
    h.blockUser.mockRejectedValueOnce(new ApiRefusalError(401, null, 'expired'));
    expect(await tapUserBlock(ME, 'p3', true)).toBe('pending');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('lifting a block that is not there (404) is settled, not refused', async () => {
    h.unblockUser.mockRejectedValue(new ApiRefusalError(404, null, 'none'));
    expect(await tapUserBlock(ME, 'p2', false)).toBe('sent');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('never goes under another account, nor with nobody signed in', async () => {
    h.blockUser.mockImplementationOnce(unreachable);
    await tapUserBlock(ME, 'p2', true);
    h.blockUser.mockReset().mockResolvedValue({ ok: true });
    setCurrentUserId('Member-2');
    await flushOwedWrites(ME, 'session start');
    setCurrentUserId(null);
    await flushOwedWrites(ME, 'foreground');
    expect(h.blockUser).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
    expect(listOwedWrites('Member-2')).toEqual([]);
  });
});

describe('an owed block at last in force', () => {
  it('is SAID when it goes through at the reconnect, and not for a block that went at once', async () => {
    h.blockUser.mockResolvedValue({ ok: true });
    await tapUserBlock(ME, 'p2', true);
    expect(h.showToast).not.toHaveBeenCalled();

    h.blockUser.mockImplementationOnce(unreachable);
    await tapUserBlock(ME, 'p3', true);
    await flushOwedWrites(ME, 'reconnect');
    expect(h.showToast).toHaveBeenCalledWith(m.profile_block_now_in_force(), 'info');
  });
});
