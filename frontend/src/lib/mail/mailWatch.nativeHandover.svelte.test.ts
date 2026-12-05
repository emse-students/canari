// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { MailSessionState } from './mailSession';

/**
 * THE HAND-OVER TO NATIVE WAITS FOR THE PAGE'S RUN TO END (review S4 of #4293). The page watches on
 * screen with nothing sealed; then "remember" holds (a new sign-in with it ticked) and the copy is
 * armed. The page's run is stopped, and only once it has ENDED does the page let the watch go
 * (`release`) and hand it to the native watcher (`native`) - never two writers of one cursor, even
 * while the run's stop is still finishing its last call.
 */

const env = vi.hoisted(() => ({
  log: [] as string[],
  active: 0,
  maxActive: 0,
  finishStop: null as (() => void) | null,
  client: null as unknown,
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidMailTab: vi.fn(),
  announceAndroidPageReplaced: vi.fn(() => env.log.push('page')),
  armAndroidMailWatch: vi.fn(() => {
    env.log.push('arm');
    return true;
  }),
  claimAndroidMailWatch: vi.fn(async () => {
    env.log.push('claim');
  }),
  handAndroidMailWatchToNative: vi.fn(() => env.log.push('native')),
  releaseAndroidMailWatch: vi.fn(() => env.log.push('release')),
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
vi.mock('./mailClient.svelte', () => ({ currentMailClient: () => env.client }));
vi.mock('./mailWatchSwitch.svelte', () => ({
  mailNotificationsWanted: () => true,
  forgetMailNotificationsSwitch: vi.fn(),
}));
vi.mock('./mailWatchCursor', () => ({
  eraseNativeMailPassword: vi.fn(async () => {
    env.log.push('forget');
  }),
  forgetEveryNativeMailCopy: vi.fn(),
  platformCursorStore: vi.fn(),
}));
vi.mock('./mailWatcher', () => ({
  MailWatcher: class {
    private going = false;
    start = () => {
      if (this.going) return;
      this.going = true;
      env.active += 1;
      env.maxActive = Math.max(env.maxActive, env.active);
      env.log.push('watch');
    };
    // The stop ends only when the test lets it: a run still finishing its last call.
    stop = async () => {
      if (!this.going) return;
      this.going = false;
      await new Promise<void>((resolveIt) => (env.finishStop = resolveIt));
      env.active -= 1;
      env.log.push('stopped');
    };
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn(), takeDownMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

import { watchMailNotifications } from './mailWatch.svelte';

const ADDRESS = 'ada.lovelace@etu.emse.fr';
const ready = (remembered: boolean): MailSessionState => ({
  kind: 'ready',
  account: { address: ADDRESS } as Extract<MailSessionState, { kind: 'ready' }>['account'],
  remembered,
});

/** The open mailbox as the controller reads it: reactive, as `MailStore`'s state is. */
const store = $state({ sessionState: ready(false), eligibility: 'eligible' });
env.client = {
  userId: 'u1',
  store,
  session: {
    generation: 0,
    get state() {
      return store.sessionState;
    },
    rememberedForNativeWatch: async () =>
      store.sessionState.kind === 'ready' && store.sessionState.remembered
        ? { account: ADDRESS, password: 'pw' }
        : null,
  },
};

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('Android, the copy becomes armed while the page watches on screen', () => {
  it('the page run ends, THEN the page lets go, THEN the watch is handed to native', async () => {
    watchMailNotifications();
    flushSync();
    await vi.waitFor(() => expect(env.log).toContain('watch'));

    store.sessionState = ready(true);
    flushSync();
    await vi.waitFor(() => expect(env.log).toContain('arm'));
    await settle();
    // The copy is armed, but the run has not ended yet: nothing handed over, nothing released.
    expect(env.log).not.toContain('native');
    expect(env.log).not.toContain('release');

    env.finishStop?.();
    await vi.waitFor(() => expect(env.log).toContain('native'));
    const at = (op: string) => env.log.lastIndexOf(op);
    expect(at('stopped')).toBeLessThan(at('release'));
    expect(at('release')).toBeLessThan(at('native'));
    expect(env.maxActive).toBe(1);
    // And the page does not start a loop of its own again: the native watcher owns the watch now.
    expect(env.log.filter((op) => op === 'watch')).toHaveLength(1);
  });
});
