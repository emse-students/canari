// @vitest-environment happy-dom
/**
 * THE TAB OF AN OFFLINE COLD START (Mi 9T, 1.9.0-alpha.6, 2026-12-06). With no network no `/api/version`
 * answer comes, so the strict switch (`serverMailMode`) reads `off`: the tab was hidden and the sealed
 * copy never opened. The tab goes by `mailTabMode` (the live answer, else the device's hint), and the
 * strict switch is deliberately left `off` here to prove the tab does not read it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mode = vi.hoisted(() => ({ tab: 'on' as 'on' | 'off' }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'user-1' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'off',
  mailTabMode: () => mode.tab,
}));
vi.mock('./mailWatch.svelte', () => ({ watchMailNotifications: vi.fn() }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import {
  currentMailClient,
  followMailSwitch,
  mailTabVisible,
  type MailClient,
} from './mailClient.svelte';

/** A class, not an object literal: `current` is `$state`, which proxies plain objects only. */
class FakeClient {
  readonly userId = 'user-1';
  eligibilityRead = false;
  readonly store = { eligibility: 'eligible' };
  readonly session = { state: { kind: 'signed_out' } };
  readonly end = vi.fn(async () => {});
  readonly warmUp = vi.fn(async () => {});
  async readEligibility(): Promise<void> {
    this.eligibilityRead = true;
  }
}

function fakeClient() {
  const fake = new FakeClient();
  return { client: fake as unknown as MailClient, end: fake.end, warmUp: fake.warmUp };
}

describe('the mail tab with no live answer (offline cold start)', () => {
  beforeEach(async () => {
    mode.tab = 'on';
    // No client survives from one case to the next.
    followMailSwitch('user-1', false);
    await vi.waitFor(() => expect(currentMailClient()).toBeNull());
  });

  it('a remembered mode on shows the tab and opens the mailbox for its sealed copy', async () => {
    const { client, warmUp } = fakeClient();
    followMailSwitch('user-1', mode.tab === 'on', () => client);
    await vi.waitFor(() => expect(warmUp).toHaveBeenCalled());
    expect(currentMailClient()).toBe(client);
    expect(mailTabVisible()).toBe(true);
  });

  it('the answer that says off hides the tab and ends the client', async () => {
    const { client, end } = fakeClient();
    followMailSwitch('user-1', true, () => client);
    await vi.waitFor(() => expect(mailTabVisible()).toBe(true));
    mode.tab = 'off';
    expect(mailTabVisible()).toBe(false);
    followMailSwitch('user-1', false, () => client);
    await vi.waitFor(() =>
      expect(end).toHaveBeenCalledWith('mail switched off', { keepRemembered: true })
    );
  });
});
