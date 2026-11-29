// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';

/**
 * A REFUSED CLAIM LEAVES NOTHING UP (review of #4262). `apply` takes the run and holds the service
 * BEFORE the claim answers; a claim the native side failed (`claim-failed`) or could not be sent
 * rejects, the page watch never starts - and the run, the service and its "watching" notification
 * go with it, until a fact changes.
 */

const native = vi.hoisted(() => ({
  claim: vi.fn(() => Promise.reject(new Error('the native side could not hand the watch over'))),
  start: vi.fn(() => true),
  stop: vi.fn(),
  release: vi.fn(),
  watcherStart: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidPageReplaced: vi.fn(),
  armAndroidMailWatch: vi.fn(() => true),
  claimAndroidMailWatch: native.claim,
  releaseAndroidMailWatch: native.release,
  startAndroidMailService: native.start,
  stopAndroidMailService: native.stop,
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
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
vi.mock('./mailClient.svelte', () => {
  const client = {
    userId: 'u1',
    store: { sessionState: { kind: 'ready', remembered: false }, eligibility: 'eligible' },
  };
  return { currentMailClient: () => client };
});
vi.mock('./mailWatchSwitch.svelte', () => ({
  mailNotificationsWanted: () => true,
  forgetMailNotificationsSwitch: vi.fn(),
}));
vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: vi.fn(async () => {}),
  forgetEveryNativeMailCopy: vi.fn(),
  platformCursorStore: vi.fn(),
}));
vi.mock('./mailWatcher', () => ({
  MailWatcher: class {
    start = native.watcherStart;
    stop = () => Promise.resolve();
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

import { watchMailNotifications } from './mailWatch.svelte';

describe('a claim the native side refused (Android)', () => {
  it('ends the run: the page watch never starts, and the service notification goes', async () => {
    watchMailNotifications();
    flushSync();
    // The run was taken and the service held before the claim answered.
    expect(native.claim).toHaveBeenCalledTimes(1);
    expect(native.start).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(native.stop).toHaveBeenCalledWith('the watch stopped'));
    expect(native.watcherStart).not.toHaveBeenCalled();
    expect(native.release).toHaveBeenCalledTimes(1);
    // Ended until a fact changes: no second claim, no second service start.
    flushSync();
    expect(native.claim).toHaveBeenCalledTimes(1);
    expect(native.start).toHaveBeenCalledTimes(1);
  });
});
