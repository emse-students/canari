// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

vi.mock('$lib/stores/auth', () => ({
  confirmChosenSignOut: vi.fn(async () => true),
  endSessionByChoice: vi.fn(async () => undefined),
  leaveSignedOut: vi.fn(async () => undefined),
  learnSuspensionDetails: vi.fn(async () => undefined),
}));

import Overlay from './AccountSuspendedOverlay.svelte';
import { clearAccountSuspension, noteAccountSuspended } from '$lib/stores/accountSuspension.svelte';
import { endSessionByChoice, leaveSignedOut, learnSuspensionDetails } from '$lib/stores/auth';
import { m } from '$lib/paraglide/messages';

const mounted: (() => void)[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  clearAccountSuspension();
  vi.clearAllMocks();
});

function render() {
  const instance = mount(Overlay, { target: document.body });
  mounted.push(() => unmount(instance));
}

describe('AccountSuspendedOverlay', () => {
  it('draws nothing while the account is not suspended', () => {
    render();
    expect(document.querySelector('[data-testid="account-suspended"]')).toBeNull();
  });

  it('says the account is suspended, with the date and the reason when known, and offers one way out', () => {
    noteAccountSuspended({
      suspendedAt: '2026-12-20T10:00:00.000Z',
      reason: 'repeated harassment',
    });
    render();
    flushSync();
    expect(document.body.textContent).toContain(m.account_suspended_title());
    expect(document.querySelector('[data-testid="account-suspended-since"]')).not.toBeNull();
    expect(
      document.querySelector('[data-testid="account-suspended-reason"]')?.textContent
    ).toContain('repeated harassment');
    const buttons = [...document.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes(m.account_suspended_signout())
    );
    expect(buttons).toHaveLength(1);
  });

  it('is not dismissible: no close button, and Escape leaves it on screen', () => {
    noteAccountSuspended();
    render();
    flushSync();
    expect(document.querySelector('[data-testid="account-suspended-since"]')).toBeNull();
    expect(document.querySelector('[aria-label="' + m.common_close_label() + '"]')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    flushSync();
    expect(document.querySelector('[data-testid="account-suspended"]')).not.toBeNull();
  });

  it('signs out through the same path as the maintenance screen, under its own cause', async () => {
    noteAccountSuspended();
    render();
    flushSync();
    const button = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(m.account_suspended_signout())
    )!;
    button.click();
    await vi.waitFor(() => expect(leaveSignedOut).toHaveBeenCalledTimes(1));
    expect(endSessionByChoice).toHaveBeenCalledWith('account-suspended');
  });

  it('asks the server for the date and the reason once when only the bare refusal is known', () => {
    noteAccountSuspended();
    render();
    flushSync();
    expect(learnSuspensionDetails).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when the details are already known', () => {
    noteAccountSuspended({ suspendedAt: '2026-12-20T10:00:00.000Z', reason: 'r' });
    render();
    flushSync();
    expect(learnSuspensionDetails).not.toHaveBeenCalled();
  });
});
