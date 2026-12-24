// @vitest-environment happy-dom
/**
 * A FOLLOW OR UNFOLLOW OF AN ASSOCIATION TAPPED OFFLINE IS OWED (offline audit row 22): kept on the
 * device before the first attempt, sent ONCE however many triggers fire, replayed after a kill under
 * the account that owes it and no other, latest wins per association, and the server's answers settle it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({
  followAssociation: vi.fn(),
  unfollowAssociation: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));
vi.mock('$lib/associations/api', async (orig) => ({
  ...(await orig<typeof import('$lib/associations/api')>()),
  followAssociation: h.followAssociation,
  unfollowAssociation: h.unfollowAssociation,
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
import {
  setAssociationFollowLedgerSink,
  takeBellReset,
  tapAssociationFollow,
} from './associationFollowWritesOwed';

const ME = 'Member-1';
const unreachable = () =>
  Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
const seen: Array<[string, boolean]> = [];

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(ME);
  Object.values(h).forEach((f) => f.mockReset());
  seen.length = 0;
  setAssociationFollowLedgerSink((id, followed) => seen.push([id, followed]));
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  setAssociationFollowLedgerSink(null);
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('an association follow tapped with no network', () => {
  it('goes at once online, tells the ledger, and hands the bell reset to the tap once', async () => {
    h.followAssociation.mockResolvedValue({ ok: true, bellReset: true });
    expect(await tapAssociationFollow(ME, 'a1', 'follow')).toBe('sent');
    expect(seen).toEqual([['a1', true]]);
    expect(takeBellReset('a1')).toBe(true);
    expect(takeBellReset('a1')).toBe(false);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('is kept (pending), survives a kill, and is sent ONCE at the reconnect', async () => {
    h.followAssociation.mockImplementationOnce(unreachable);
    expect(await tapAssociationFollow(ME, 'a1', 'follow')).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);

    resetOwedWritesForTest(); // the kill: page-life facts gone, the ledger stays on the device
    registerOwedWriteHandlers();
    h.followAssociation.mockReset().mockResolvedValue({ ok: true });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'session start');
    expect(h.followAssociation).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([['a1', true]]);
    expect(listOwedWrites(ME)).toEqual([]);
  });

  it('follow then unfollow offline owes the unfollow alone', async () => {
    h.followAssociation.mockImplementation(unreachable);
    h.unfollowAssociation.mockImplementation(unreachable);
    await tapAssociationFollow(ME, 'a1', 'follow');
    await tapAssociationFollow(ME, 'a1', 'unfollow');
    expect(listOwedWrites(ME)).toHaveLength(1);
    h.followAssociation.mockReset();
    h.unfollowAssociation.mockReset().mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.followAssociation).not.toHaveBeenCalled();
    expect(h.unfollowAssociation).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([['a1', false]]);
  });
});

describe('what the server answers at the replay wins', () => {
  it('leaving a follow that is gone (404) is settled, said nowhere', async () => {
    h.unfollowAssociation.mockRejectedValueOnce(new ApiRefusalError(404, null, 'none'));
    expect(await tapAssociationFollow(ME, 'a1', 'unfollow')).toBe('sent');
    expect(seen).toEqual([['a1', false]]);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('a refused follow is told, the ledger put back, the entry dropped; a 401 stays', async () => {
    h.followAssociation.mockRejectedValueOnce(new ApiRefusalError(404, null, 'gone'));
    expect(await tapAssociationFollow(ME, 'a1', 'follow')).toBe('dropped');
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([['a1', false]]);
    expect(listOwedWrites(ME)).toEqual([]);

    h.showToast.mockReset();
    h.followAssociation.mockRejectedValueOnce(new ApiRefusalError(401, null, 'expired'));
    expect(await tapAssociationFollow(ME, 'a2', 'follow')).toBe('pending');
    expect(h.showToast).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('never goes under another account, nor with nobody signed in', async () => {
    h.followAssociation.mockImplementationOnce(unreachable);
    await tapAssociationFollow(ME, 'a1', 'follow');
    h.followAssociation.mockReset().mockResolvedValue({ ok: true });
    setCurrentUserId('Member-2');
    await flushOwedWrites(ME, 'session start');
    setCurrentUserId(null);
    await flushOwedWrites(ME, 'foreground');
    expect(h.followAssociation).not.toHaveBeenCalled();
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('writes nothing into the ledger of a reader who changed while it was out', async () => {
    let answer!: (v: { ok: boolean }) => void;
    h.followAssociation.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const tap = tapAssociationFollow(ME, 'a1', 'follow');
    await Promise.resolve();
    setCurrentUserId('Member-2');
    answer({ ok: true });
    await tap;
    expect(seen).toEqual([]);
  });
});
