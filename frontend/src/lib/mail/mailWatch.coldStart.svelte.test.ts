// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { MailSessionState } from './mailSession';

/**
 * A STATE NOT YET KNOWN NEVER ERASES THE SEALED COPY (1.8.4-alpha.6, Mi 9T, 2026-11-30). The Android
 * controller with the copy armed: the mailbox goes `needs_password` because the device key is not
 * unlocked yet at a cold start, or `unavailable` because the school reports the account inactive -
 * neither is a fact about the password, so the copy stays as it was sealed. Only a
 * password the server refused erases it.
 */

const native = vi.hoisted(() => ({
  arm: vi.fn((..._args: unknown[]) => true),
  erase: vi.fn(async (_userId: string) => {}),
  client: null as unknown,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidPageReplaced: vi.fn(),
  armAndroidMailWatch: native.arm,
  claimAndroidMailWatch: vi.fn(async () => {}),
  releaseAndroidMailWatch: vi.fn(),
  announceAndroidMailTab: vi.fn(),
  handAndroidMailWatchToNative: vi.fn(),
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
vi.mock('./mailClient.svelte', () => ({ currentMailClient: () => native.client }));
vi.mock('./mailWatchSwitch.svelte', () => ({
  mailNotificationsWanted: () => true,
  forgetMailNotificationsSwitch: vi.fn(),
}));
vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: native.erase,
  forgetEveryNativeMailCopy: vi.fn(),
  platformCursorStore: vi.fn(),
}));
vi.mock('./mailWatcher', () => ({
  MailWatcher: class {
    start = () => new Promise(() => {});
    stop = () => Promise.resolve();
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn(), takeDownMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

import { watchMailNotifications } from './mailWatch.svelte';

const ADDRESS = 'ada.lovelace@etu.emse.fr';
const READY: MailSessionState = {
  kind: 'ready',
  account: { address: ADDRESS } as Extract<MailSessionState, { kind: 'ready' }>['account'],
  remembered: true,
};

/** The open mailbox as the controller reads it: its state is reactive, as `MailStore`'s is. */
const store = $state({ sessionState: READY as MailSessionState, eligibility: 'eligible' });
native.client = {
  userId: 'u1',
  store,
  session: {
    generation: 0,
    state: READY,
    rememberedForNativeWatch: async () => ({ account: ADDRESS, password: 'pw' }),
  },
};

/** Moves the mailbox to `next` and lets the controller read it. */
function moveTo(next: MailSessionState) {
  store.sessionState = next;
  flushSync();
}

describe('the sealed copy across states that are not yet known (Android)', () => {
  it('kept through a locked key and an inactive account; erased only by a refused password', async () => {
    watchMailNotifications();
    flushSync();
    await vi.waitFor(() => expect(native.arm).toHaveBeenCalledTimes(1));

    // A cold start's resume before the unlock: the key is not held yet.
    moveTo({ kind: 'needs_password', account: ADDRESS, reason: 'device_locked' });
    moveTo(READY);

    // The school reports the account inactive, then active again.
    moveTo({ kind: 'unavailable', account: ADDRESS });
    moveTo(READY);
    await Promise.resolve();
    // Never erased, so never armed again either: the copy sealed at the start is the one that stays.
    expect(native.erase).not.toHaveBeenCalled();
    expect(native.arm).toHaveBeenCalledTimes(1);

    // A FACT: the server refused the remembered password.
    moveTo({ kind: 'needs_password', account: ADDRESS, reason: 'password_refused' });
    expect(native.erase).toHaveBeenCalledWith('u1');
  });
});
