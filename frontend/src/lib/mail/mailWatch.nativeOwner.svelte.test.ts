// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { MailSessionState } from './mailSession';

/**
 * ON ANDROID A BACKGROUNDED PAGE NEVER WATCHES (1.8.4-alpha.6, measured on the Mi 9T): after the app
 * left the screen, the page's watcher read the wait's small answer and then hung on its delta until
 * the app came back - a paused WebView defers the page's large IPC answers. So the owner of the watch
 * is decided by ONE durable fact, the sealed copy:
 *
 * - armed (the switch on, the password remembered): the page arms, THEN hands the watch to the native
 *   watcher (`native`), and never runs a loop of its own - on screen or off, no hand-over per trip;
 * - not armed ("remember" unticked): the page watches ON SCREEN ONLY, claiming first, and stops when
 *   the app leaves the screen - one watcher at a time, and nothing handed to native;
 * - iOS and the web are unchanged (the web's loop runs whatever the screen says, and no Android op).
 */

const env = vi.hoisted(() => ({
  android: true,
  ios: false,
  onScreen: true,
  screenListeners: [] as ((onScreen: boolean) => void)[],
  /** Every bridge op and watcher transition, in order. */
  log: [] as string[],
  /** Watcher runs going at once, and the most ever seen. */
  active: 0,
  maxActive: 0,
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
  onAppScreenChange: (listener: (onScreen: boolean) => void) => {
    env.screenListeners.push(listener);
    return () => {};
  },
  isAppOnScreen: () => env.onScreen,
}));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => env.android,
  isIosTauriRuntime: () => env.ios,
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => env.android || env.ios }));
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
    stop = async () => {
      if (!this.going) return;
      this.going = false;
      env.active -= 1;
      env.log.push('stopped');
    };
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn(), takeDownMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

const ADDRESS = 'ada.lovelace@etu.emse.fr';
const ready = (remembered: boolean): MailSessionState => ({
  kind: 'ready',
  account: { address: ADDRESS } as Extract<MailSessionState, { kind: 'ready' }>['account'],
  remembered,
});

/** A fresh document: the controller is once per document, so each test imports it anew. */
async function documentWith(remembered: boolean): Promise<void> {
  vi.resetModules();
  const store = { sessionState: ready(remembered), eligibility: 'eligible' };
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
  const { watchMailNotifications } = await import('./mailWatch.svelte');
  watchMailNotifications();
  flushSync();
}

/** The app leaves or comes back on screen: the activity's event, then the controller reads it. */
async function screen(onScreen: boolean): Promise<void> {
  env.onScreen = onScreen;
  for (const listener of env.screenListeners) listener(onScreen);
  flushSync();
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  env.android = true;
  env.ios = false;
  env.onScreen = true;
  env.screenListeners = [];
  env.log = [];
  env.active = 0;
  env.maxActive = 0;
});

describe('Android, the password remembered: the native watcher owns the watch', () => {
  it('arms, THEN hands over - and the page runs no loop, on screen or off', async () => {
    await documentWith(true);
    await vi.waitFor(() => expect(env.log).toContain('native'));
    // The hand-over comes after the arm: the native op queue runs it once the copy is sealed.
    expect(env.log.indexOf('arm')).toBeLessThan(env.log.indexOf('native'));
    expect(env.log).not.toContain('watch');
    expect(env.log).not.toContain('claim');

    // HOME, then back: nothing changes hands - no stop, no claim, no second sign-in to hand over.
    env.log.length = 0;
    await screen(false);
    await screen(true);
    await settle();
    expect(env.log).toEqual([]);
    expect(env.maxActive).toBe(0);
  });
});

describe('Android, nothing remembered: the page watches on screen only', () => {
  it('claims then watches on screen, stops off screen, and never hands anything to native', async () => {
    await documentWith(false);
    await vi.waitFor(() => expect(env.log).toContain('watch'));
    expect(env.log.indexOf('claim')).toBeLessThan(env.log.indexOf('watch'));

    await screen(false);
    await vi.waitFor(() => expect(env.log).toContain('release'));
    // Stopped BEFORE it lets the watch go: a release never precedes the run's end.
    expect(env.log.indexOf('stopped')).toBeLessThan(env.log.indexOf('release'));
    expect(env.active).toBe(0);

    env.log.length = 0;
    await screen(true);
    await vi.waitFor(() => expect(env.log).toEqual(['claim', 'watch']));

    // One watcher at a time, throughout; and with no sealed copy, nothing is ever handed to native.
    expect(env.maxActive).toBe(1);
    expect(env.log).not.toContain('native');
  });
});

describe('iOS and the web are unchanged', () => {
  it('the web: the loop runs whatever the screen says, and no Android op is sent', async () => {
    env.android = false;
    await documentWith(true);
    await vi.waitFor(() => expect(env.log).toContain('watch'));
    await screen(false);
    await settle();
    expect(env.log).toEqual(['watch']);
  });

  it('iOS: the loop runs on screen only, as before, and no Android op is sent', async () => {
    env.android = false;
    env.ios = true;
    await documentWith(true);
    await vi.waitFor(() => expect(env.log).toContain('watch'));
    await screen(false);
    await settle();
    expect(env.log).toEqual(['watch', 'stopped']);
  });
});
