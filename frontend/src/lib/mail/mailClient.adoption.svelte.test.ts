// @vitest-environment happy-dom
/**
 * THE "ACTIVER" RE-SIGN-IN FLIPS THE TAB WITHOUT A RESTART (review of #4612): the same user id keeps
 * the same mail client, whose eligibility was read once as `unknown`. The REAL adoption path
 * (`handleOidcCallback` -> `adoptSignedInSession`) stores the school address and tells the mail
 * client, which reads its eligibility again: the tab is drawn and the card leaves - no timer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'user-1' }));
vi.mock('$lib/stores/user', () => ({
  currentUserId: () => 'user-1',
  saveUserLocally: vi.fn(),
  clearUserLocally: vi.fn(),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
}));
vi.mock('./mailWatch.svelte', () => ({ watchMailNotifications: vi.fn() }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailNotify', () => ({ forgetMailNoticeTaps: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'client');

import {
  currentMailClient,
  followMailSwitch,
  mailActivationDue,
  mailTabVisible,
  rereadEligibility,
  watchMailTab,
} from './mailClient.svelte';
import { handleOidcCallback } from '$lib/stores/auth';

async function signIn(body: Record<string, unknown>): Promise<void> {
  localStorage.setItem('canari_oidc_state', 'st');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
  await handleOidcCallback('code', 'st');
}

describe('the mail tab after the activation re-sign-in', () => {
  beforeEach(async () => {
    localStorage.clear();
    followMailSwitch('user-1', false);
    await vi.waitFor(() => expect(currentMailClient()).toBeNull());
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('flips from the card to the tab as the adoption stores the address', async () => {
    watchMailTab();
    followMailSwitch('user-1', true);
    await vi.waitFor(() => expect(mailActivationDue()).toBe(true));
    expect(mailTabVisible()).toBe(false);

    await signIn({
      access_token: 'h.e30.s',
      school_mail: 'jane.doe@etu.emse.fr',
      user: { id: 'user-1' },
    });

    await vi.waitFor(() => expect(mailTabVisible()).toBe(true));
    expect(mailActivationDue()).toBe(false);
  });

  it('rereadEligibility with no client is a no-op', async () => {
    followMailSwitch('user-1', false);
    await vi.waitFor(() => expect(currentMailClient()).toBeNull());
    await expect(rereadEligibility()).resolves.toBeUndefined();
  });
});
