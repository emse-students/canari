// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAccountSuspension,
  getAccountSuspension,
  noteAccountSuspended,
  noteSuspensionFromBody,
} from '$lib/stores/accountSuspension.svelte';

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
});
