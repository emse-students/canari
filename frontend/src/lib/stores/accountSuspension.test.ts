// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAccountSuspension,
  getAccountSuspension,
  isAccountSuspended,
  noteAccountSuspended,
  noteSuspensionFromBody,
  noteSuspensionFromCloseCode,
  onAccountSuspended,
} from '$lib/stores/accountSuspension';

beforeEach(() => clearAccountSuspension());

describe('the account suspension store', () => {
  it('is empty until a suspension is noted', () => {
    expect(getAccountSuspension()).toBeNull();
  });

  it('keeps details already learned when a later bare note arrives', () => {
    noteAccountSuspended({ suspendedAt: '2026-12-20T10:00:00.000Z', reason: 'why' });
    noteAccountSuspended();
    expect(getAccountSuspension()).toEqual({
      suspendedAt: '2026-12-20T10:00:00.000Z',
      reason: 'why',
    });
  });

  it('notes a body by its code only, never by its words', () => {
    expect(noteSuspensionFromBody({ code: 'OTHER', message: 'account suspended' })).toBe(false);
    expect(getAccountSuspension()).toBeNull();
    expect(noteSuspensionFromBody({ code: 'ACCOUNT_SUSPENDED' })).toBe(true);
    expect(getAccountSuspension()).toEqual({ suspendedAt: null, reason: null });
    expect(noteSuspensionFromBody(null)).toBe(false);
  });

  it('clears', () => {
    noteAccountSuspended();
    clearAccountSuspension();
    expect(getAccountSuspension()).toBeNull();
  });

  it('runs every registered stopper ONCE, on the first note only, whatever follows', () => {
    const stop = vi.fn();
    const off = onAccountSuspended(stop);

    noteAccountSuspended();
    noteAccountSuspended({ suspendedAt: '2026-12-20T10:00:00.000Z', reason: 'r' });

    expect(stop).toHaveBeenCalledTimes(1);
    off();
  });

  it('runs them again for a new suspension after a clear', () => {
    const stop = vi.fn();
    const off = onAccountSuspended(stop);

    noteAccountSuspended();
    clearAccountSuspension();
    noteAccountSuspended();

    expect(stop).toHaveBeenCalledTimes(2);
    off();
  });

  it('lets one failing stopper keep none of the others from running', () => {
    const second = vi.fn();
    const offA = onAccountSuspended(() => {
      throw new Error('boom');
    });
    const offB = onAccountSuspended(second);

    noteAccountSuspended();

    expect(second).toHaveBeenCalledTimes(1);
    offA();
    offB();
  });

  it('tells a reconnect whether the account is suspended', () => {
    expect(isAccountSuspended()).toBe(false);
    noteAccountSuspended();
    expect(isAccountSuspended()).toBe(true);
    clearAccountSuspension();
    expect(isAccountSuspended()).toBe(false);
  });

  it('forgets an unregistered stopper', () => {
    const stop = vi.fn();
    onAccountSuspended(stop)();

    noteAccountSuspended();

    expect(stop).not.toHaveBeenCalled();
  });

  it('a 4403 marks only the account that owned the socket', () => {
    // A socket of the account that is still active: noted.
    expect(noteSuspensionFromCloseCode(4403, { opened: 'a', active: 'a' })).toBe(true);
    expect(isAccountSuspended()).toBe(true);
    clearAccountSuspension();
    // A late close of a socket whose account signed out and another signed in: ignored.
    expect(noteSuspensionFromCloseCode(4403, { opened: 'a', active: 'b' })).toBe(true);
    expect(isAccountSuspended()).toBe(false);
    // Another code is never the suspension.
    expect(noteSuspensionFromCloseCode(1006, { opened: 'a', active: 'a' })).toBe(false);
  });
});
