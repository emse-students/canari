// @vitest-environment happy-dom
/**
 * THE TAB BY ELIGIBILITY (owner, 2026-12-08, reversing 2026-11-29): the tab is drawn for a KNOWN
 * eligible address only. `unknown` (signed in before the claim) hides it and offers the feed's
 * activation card (`mailActivationDue`); `not_eligible` (NO_SCHOOL_MAIL) hides both, silently.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'user-1' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
}));
vi.mock('./mailWatch.svelte', () => ({ watchMailNotifications: vi.fn() }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));

import {
  currentMailClient,
  followMailSwitch,
  mailActivationDue,
  mailTabVisible,
  type MailClient,
} from './mailClient.svelte';

/** A class, not an object literal: `current` is `$state`, which proxies plain objects only. */
class FakeClient {
  readonly userId = 'user-1';
  eligibilityRead = false;
  readonly store: { eligibility: string };
  readonly session = { state: { kind: 'signed_out' } };
  readonly end = vi.fn(async () => {});
  readonly warmUp = vi.fn(async () => {});
  constructor(eligibility: string) {
    this.store = { eligibility };
  }
  async readEligibility(): Promise<void> {
    this.eligibilityRead = true;
  }
}

async function follow(eligibility: 'eligible' | 'unknown' | 'not_eligible') {
  const client = new FakeClient(eligibility) as unknown as MailClient;
  followMailSwitch('user-1', true, () => client);
  await vi.waitFor(() => expect((client as unknown as FakeClient).eligibilityRead).toBe(true));
}

describe('the mail tab and the activation offer, by eligibility', () => {
  beforeEach(async () => {
    followMailSwitch('user-1', false);
    await vi.waitFor(() => expect(currentMailClient()).toBeNull());
  });

  it('a known school address shows the tab and offers no activation', async () => {
    await follow('eligible');
    expect(mailTabVisible()).toBe(true);
    expect(mailActivationDue()).toBe(false);
  });

  it('no address yet hides the tab and offers the activation', async () => {
    await follow('unknown');
    expect(mailTabVisible()).toBe(false);
    expect(mailActivationDue()).toBe(true);
  });

  it('an account that can never have school mail: no tab, no offer', async () => {
    await follow('not_eligible');
    expect(mailTabVisible()).toBe(false);
    expect(mailActivationDue()).toBe(false);
  });
});
