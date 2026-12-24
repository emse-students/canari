// @vitest-environment happy-dom
/**
 * AN ASK, A WITHDRAW OR AN UNFOLLOW TAPPED OFFLINE IS OWED (offline audit row 22): kept on the device
 * before the first attempt, sent ONCE however many triggers fire, replayed after a kill under the
 * account that owes it and no other, latest wins per person, and the server's answers settle it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({
  askToFollow: vi.fn(),
  leaveFollow: vi.fn(),
  withdrawFollowRequest: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/follows/api', async (orig) => ({
  ...(await orig<typeof import('$lib/follows/api')>()),
  askToFollow: h.askToFollow,
  leaveFollow: h.leaveFollow,
  withdrawFollowRequest: h.withdrawFollowRequest,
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
import { describeFollowRefusal } from '$lib/follows/followButton';
import {
  FOLLOW_BLOCKED,
  FOLLOW_REQUEST_ANSWERED,
  FOLLOW_REQUEST_NOT_FOUND,
  type FollowStatus,
} from '$lib/follows/api';
import { setPersonFollowLedgerSink, tapPersonFollow } from './followWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const seen: Array<[string, FollowStatus | null]> = [];

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  seen.length = 0;
  setPersonFollowLedgerSink((id, status) => seen.push([id, status]));
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setPersonFollowLedgerSink(null);
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('a follow tapped with no network', () => {
  it('goes at once online and tells the ledger what the server answered', async () => {
    h.askToFollow.mockResolvedValue('accepted');
    expect(await tapPersonFollow(ME, 'p2', 'ask')).toBe('sent');
    expect(seen).toEqual([['p2', 'accepted']]);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is kept (pending), survives a kill, and is sent ONCE at the reconnect', async () => {
    h.askToFollow.mockImplementationOnce(unreachable);
    expect(await tapPersonFollow(ME, 'p2', 'ask')).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    resetOwedWritesForTest(); // the kill: page-life facts gone, the ledger stays on the device
    registerOwedWriteHandlers();
    h.askToFollow.mockReset().mockResolvedValue('pending');
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'session start');
    expect(h.askToFollow).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([['p2', 'pending']]);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('ask then withdraw offline owes the withdraw alone', async () => {
    h.askToFollow.mockImplementation(unreachable);
    h.withdrawFollowRequest.mockImplementation(unreachable);
    await tapPersonFollow(ME, 'p2', 'ask');
    await tapPersonFollow(ME, 'p2', 'withdraw');
    expect(listOwedWrites(ME)).toHaveLength(1);
    h.askToFollow.mockReset();
    h.withdrawFollowRequest.mockReset().mockResolvedValue(undefined);
    await flushOwedWrites(ME, 'reconnect');
    expect(h.askToFollow).not.toHaveBeenCalled();
    expect(h.withdrawFollowRequest).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([['p2', null]]);
  });

  it('an unfollow is owed too, and leaving a follow that is gone (404) is settled', async () => {
    h.leaveFollow.mockImplementationOnce(unreachable);
    expect(await tapPersonFollow(ME, 'p2', 'leave')).toBe('pending');
    h.leaveFollow.mockReset().mockRejectedValue(new ApiRefusalError(404, null, 'none'));
    await flushOwedWrites(ME, 'reconnect');
    expect(listOwedWrites(ME)).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
    expect(seen).toEqual([['p2', null]]);
  });
});

describe('what the server answers at the replay wins', () => {
  it('a withdraw that raced the acceptance leaves a follow, a missing request is settled', async () => {
    h.withdrawFollowRequest.mockRejectedValueOnce(
      new ApiRefusalError(409, FOLLOW_REQUEST_ANSWERED, 'x')
    );
    expect(await tapPersonFollow(ME, 'p2', 'withdraw')).toBe('sent');
    h.withdrawFollowRequest.mockRejectedValueOnce(
      new ApiRefusalError(404, FOLLOW_REQUEST_NOT_FOUND, 'x')
    );
    expect(await tapPersonFollow(ME, 'p3', 'withdraw')).toBe('sent');
    expect(seen).toEqual([
      ['p2', 'accepted'],
      ['p3', null],
    ]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('a refused ask is told with the profile sentence, the ledger put back, the entry dropped; a 401 stays', async () => {
    h.askToFollow.mockRejectedValueOnce(new ApiRefusalError(403, FOLLOW_BLOCKED, 'no'));
    expect(await tapPersonFollow(ME, 'p2', 'ask')).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledWith(describeFollowRefusal(FOLLOW_BLOCKED), 'error');
    expect(seen).toEqual([['p2', null]]);
    expect(listOwedWrites(ME)).toEqual([]);

    h.showToast.mockReset();
    h.askToFollow.mockRejectedValueOnce(new ApiRefusalError(401, null, 'expired'));
    expect(await tapPersonFollow(ME, 'p3', 'ask')).toBe('pending');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('never goes under another account, nor with nobody signed in', async () => {
    h.askToFollow.mockImplementationOnce(unreachable);
    await tapPersonFollow(ME, 'p2', 'ask');
    h.askToFollow.mockReset().mockResolvedValue('pending');
    setCurrentUserId('Member-2');
    await flushOwedWrites(ME, 'session start');
    setCurrentUserId(null);
    await flushOwedWrites(ME, 'foreground');
    expect(h.askToFollow).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });
});

describe('a refused withdraw or leave', () => {
  it('puts the ledger back to what stood before the tap, since the server still holds it', async () => {
    h.withdrawFollowRequest.mockRejectedValueOnce(new ApiRefusalError(403, null, 'no'));
    expect(await tapPersonFollow(ME, 'p2', 'withdraw', 'pending')).toBe('dropped');
    h.leaveFollow.mockRejectedValueOnce(new ApiRefusalError(403, null, 'no'));
    expect(await tapPersonFollow(ME, 'p3', 'leave', 'accepted')).toBe('dropped');
    expect(seen).toEqual([
      ['p2', 'pending'],
      ['p3', 'accepted'],
    ]);
  });
});

describe('a reader who changed meanwhile', () => {
  it('gets nothing written into their ledger and no toast from the earlier reader answer', async () => {
    let answer!: (s: FollowStatus) => void;
    h.askToFollow.mockReturnValueOnce(new Promise<FollowStatus>((r) => (answer = r)));
    const tap = tapPersonFollow(ME, 'p2', 'ask');
    await Promise.resolve();
    setCurrentUserId('Member-2'); // B signs in while A's ask is out
    answer('accepted');
    await tap;
    expect(seen).toEqual([]);
    expect(h.showToast).not.toHaveBeenCalled();
  });
});
