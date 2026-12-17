// @vitest-environment happy-dom
// The registration proves a foreground session to the native side ONLY when the server answered it
// (backlog "push payloads", WP-W4): never a resume, a skipped registration, or a failed one.
import { JWT_AUTH } from '../../test/pushAuth';
const tauriInvokeStub = vi.fn((cmd: string) => {
  if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
  if (cmd === 'get_fcm_token') return Promise.resolve('tok-1');
  return Promise.resolve(undefined);
});
Object.defineProperty(globalThis, '__TAURI_INTERNALS__', {
  value: { invoke: tauriInvokeStub, transformCallback: vi.fn() },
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

import { startPushService } from './PushNotificationService';

describe('startPushService - the wake session proof', () => {
  const begin = vi.fn(() => 7);
  const proven = vi.fn(() => true);

  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    osPlatformStub.mockReturnValue('android');
    (window as unknown as { canariWakes?: unknown }).canariWakes = { begin, proven };
    globalThis.fetch = vi.fn().mockImplementation(async () => Response.json({ pushSecret: 's' }));
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-1');
      return Promise.resolve(undefined);
    });
  });

  it('proves the session it began in once the server answered, and only then', async () => {
    // Registration succeeded: begun before the request, proven after the answer.
    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(proven).toHaveBeenCalledWith(7);

    // A resume that skips the registration (token and locale unchanged): nothing was sent, nothing proven.
    proven.mockClear();
    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(proven).not.toHaveBeenCalled();

    // Registration failed (a 500 answers nothing durable): nothing proven.
    tauriInvokeStub.mockImplementation((cmd: string) => {
      if (cmd === 'complete_owed_push_token_deletion') return Promise.resolve(true);
      if (cmd === 'get_fcm_token') return Promise.resolve('tok-2');
      return Promise.resolve(undefined);
    });
    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () => new Response('boom', { status: 500 }));
    await startPushService('https://api', JWT_AUTH, 'dev-1');
    expect(globalThis.fetch).toHaveBeenCalled();
    expect(proven).not.toHaveBeenCalled();
  });

  it('a build without the bridge proves nothing and says so', async () => {
    delete (window as unknown as { canariWakes?: unknown }).canariWakes;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await startPushService('https://api', JWT_AUTH, 'dev-2');
    expect(proven).not.toHaveBeenCalled();
    expect(warn.mock.calls.some((c) => String(c[0]).includes('canariWakes is absent'))).toBe(true);
    warn.mockRestore();
  });
});
