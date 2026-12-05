// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';

/**
 * THE KILL SWITCH REACHES THE NATIVE WATCHER (review of #4213, P1). With the server's `mail_mode`
 * off no mail client is built, so the decision that erases the sealed copy - keyed on a client - never
 * ran, and a copy sealed earlier kept a native watcher signing in to Partage at every boot. The
 * controller itself, on Android, with no client and the mail read off: every copy is forgotten.
 */

const bridge = vi.hoisted(() => ({
  order: [] as string[],
  forget: vi.fn((..._args: unknown[]) => {
    bridge.order.push('forget');
    return true;
  }),
  page: vi.fn(() => {
    bridge.order.push('page');
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidPageReplaced: bridge.page,
  armAndroidMailWatch: vi.fn(() => true),
  claimAndroidMailWatch: vi.fn(async () => {}),
  forgetAndroidMailWatch: bridge.forget,
  releaseAndroidMailWatch: vi.fn(),
  announceAndroidMailTab: vi.fn(),
  handAndroidMailWatchToNative: vi.fn(),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'off',
  serverMailModeKnown: () => true,
  isVersionVerdictSettled: () => true,
}));
vi.mock('$lib/utils/appForeground', () => ({
  onAppScreenChange: () => () => {},
  isAppOnScreen: () => true,
}));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => true,
  isIosTauriRuntime: () => false,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => true }));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailClient.svelte', () => ({ currentMailClient: () => null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn(), takeDownMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

import { watchMailNotifications } from './mailWatch.svelte';

describe('the server turns the mail off, with no mail client built (Android)', () => {
  it('forgets every native copy once, and hands the old document watch on', () => {
    watchMailNotifications();
    flushSync();
    // Every copy (`null`): with no client there is no account to name.
    expect(bridge.forget).toHaveBeenCalledWith(null);
    expect(bridge.forget).toHaveBeenCalledTimes(1);
    // The facts are settled (the mail is off): no run will claim the watch, so `page` hands it on.
    expect(bridge.page).toHaveBeenCalledTimes(1);
    // Re-review P3-1: the forget is sent BEFORE the watch is handed on, so native finds no copy.
    expect(bridge.order).toEqual(['forget', 'page']);
  });
});
