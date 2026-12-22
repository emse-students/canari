import { describe, expect, it } from 'vitest';
import { clearAccountSuspension, noteAccountSuspended } from '$lib/stores/accountSuspension';
import { suspensionToDraw } from '$lib/stores/accountSuspension.svelte';

describe('suspensionToDraw - the page mirror of the plain store', () => {
  it('follows every note and every clear of the plain store', () => {
    clearAccountSuspension();
    expect(suspensionToDraw()).toBeNull();
    noteAccountSuspended({ suspendedAt: '2026-12-22T10:00:00Z', reason: 'r' });
    expect(suspensionToDraw()).toEqual({ suspendedAt: '2026-12-22T10:00:00Z', reason: 'r' });
    clearAccountSuspension();
    expect(suspensionToDraw()).toBeNull();
  });
});
