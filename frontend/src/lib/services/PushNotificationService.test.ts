// @vitest-environment happy-dom
// Stub Tauri internals before any import so the CJS module picks them up.
// Vitest v4 does not support vi.mock for CJS modules like @tauri-apps/api/core.
// We therefore stub the global object that the CJS module uses internally.
import { JWT_AUTH } from '../../test/pushAuth';
const tauriInvokeStub = vi.fn((cmd: string) => {
  if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
  if (cmd === 'get_fcm_token') return Promise.resolve('tok-123');
  return Promise.resolve(undefined);
});

Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {
  value: {
    invoke: tauriInvokeStub,
    transformCallback: vi.fn(),
  },
  writable: true,
  configurable: true,
});

const { osPlatformStub } = vi.hoisted(() => ({ osPlatformStub: vi.fn(() => 'android') }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: osPlatformStub }));

vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: vi.fn().mockResolvedValue(true),
  requestPermission: vi.fn().mockResolvedValue('granted'),
}));

vi.mock('$lib/stores/user', () => ({ currentUserId: vi.fn(() => 'user-1') }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: vi.fn(() => true) }));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: vi.fn() }));

import { endPushRegistration, startPushService } from './PushNotificationService';

/** What the iOS shell publishes (`CanariPublishForeground`): the flag, then the event. */
function shellPublishes(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(
    new CustomEvent('canari:foreground', { detail: { foreground, opening: null } })
  );
}

describe('startPushService - rotation de token FCM', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    // The service asks the OS, not the user agent, so this is what decides the platform now.
    osPlatformStub.mockReturnValue('android');
    // No iOS shell here: the flag is absent unless a test publishes it.
    delete (window as unknown as Record<string, unknown>).__canariForeground;

    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () => Response.json({ pushSecret: 'secret' }));
  });

  it('1er appel enregistre, ré-appel inchangé skip, ré-appel après rotation ré-enregistre', async () => {
    // 1er appel : enregistrement complet.
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-123');
      return Promise.resolve(undefined);
    });

    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    // The Android token is tagged platform: 'android' for the FCM gateway.
    expect(JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body).platform).toBe(
      'android'
    );
    // Android takes a wake-up push, and every registration says so (the server stores `wakeVersion`).
    expect(JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body).wake).toBe(true);
    // At version 2 (WP-W4): it takes the envelope wake too, so a sendPushToUser push may be a wake.
    expect(JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body).wakeVersion).toBe(
      2
    );
    // And the group-call protocol it carries (WP-GC2): the server rings it for a group call only so.
    expect(
      JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body).groupCallVersion
    ).toBe(2);

    // Re-call (foreground return) without token change -> no re-POST.
    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    // FCM token rotated (onNewToken wrote the new one locally) -> re-call re-registers.
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-456');
      return Promise.resolve(undefined);
    });

    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    const lastBody = JSON.parse((vi.mocked(globalThis.fetch).mock.calls[1][1] as any).body);
    expect(lastBody.token).toBe('tok-456');
  });

  it('iOS enregistre le token FCM avec platform: ios (FCM relaie vers APNs)', async () => {
    osPlatformStub.mockReturnValue('ios');
    shellPublishes(true);

    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-ios');
      return Promise.resolve(undefined);
    });

    await startPushService('https://api', JWT_AUTH, 'dev-ios');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body);
    expect(body.platform).toBe('ios');
    // WP-W5: an iPhone declares the envelope wake too (version 2, `wake: true` beside it for a
    // server that predates versions); the estate's `push_mode` stays the other lock.
    expect(body.wake).toBe(true);
    expect(body.wakeVersion).toBe(2);
  });

  it('a background launch of the iOS app does not register: it waits for the native on-screen state (WP-W5)', async () => {
    osPlatformStub.mockReturnValue('ios');
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-bg');
      return Promise.resolve(undefined);
    });
    // The shell says off screen while the page itself says `visible`, as WKWebView does.
    shellPublishes(false);
    const started = startPushService('https://api', JWT_AUTH, 'dev-bg');
    // Let every awaited step before the registration run: nothing may be sent while off screen.
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(globalThis.fetch).not.toHaveBeenCalled();

    shellPublishes(true);
    await started;
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('a sign-out while the iOS registration is held sends nothing and warns of nothing (WP-W5)', async () => {
    osPlatformStub.mockReturnValue('ios');
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-so');
      return Promise.resolve(undefined);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      shellPublishes(false);
      const started = startPushService('https://api', JWT_AUTH, 'dev-so');
      for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
      await endPushRegistration('chosen');
      shellPublishes(true);
      await started;
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('desktop (ni Android ni iOS) est un noop : aucune registration', async () => {
    osPlatformStub.mockReturnValue('windows');
    await startPushService('https://api', JWT_AUTH, 'dev-desktop');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('an iPad whose WebView calls itself Macintosh still registers as ios', async () => {
    shellPublishes(true);
    // The regression this file could not have caught before: the platform used to come from the user
    // agent, and an iPad WKWebView says "Macintosh" - so an iPad fell through to `null` and the whole
    // service returned as desktop, with no token and no report. `detectRuntimeDeviceOs` answers with
    // the compile-time target inside a Tauri build, so the lying user agent no longer decides.
    osPlatformStub.mockReturnValue('ios');
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      configurable: true,
    });

    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-ipad');
      return Promise.resolve(undefined);
    });

    await startPushService('https://api', JWT_AUTH, 'dev-ipad');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse((vi.mocked(globalThis.fetch).mock.calls[0][1] as any).body).platform).toBe(
      'ios'
    );
  });
});

describe('confirmedTokensOf (2026-12-31)', () => {
  it('hands the registered tokens to the iOS native side, named by account and device', async () => {
    const { confirmedTokensOf } = await import('./PushNotificationService');
    expect(confirmedTokensOf('ios', 'u1', 'd1', 'fcm', 'voip')).toEqual({
      userId: 'u1',
      deviceId: 'd1',
      fcm: 'fcm',
      voip: 'voip',
    });
    expect(confirmedTokensOf('ios', 'u1', 'd1', 'fcm', null)?.voip).toBeNull();
    expect(confirmedTokensOf('ios', 'u1', 'd1', 'fcm', '')?.voip).toBeNull();
  });

  it('says nothing off iOS: Android has its own native refresh', async () => {
    const { confirmedTokensOf } = await import('./PushNotificationService');
    expect(confirmedTokensOf('android', 'u1', 'd1', 'fcm', null)).toBeNull();
  });
});
