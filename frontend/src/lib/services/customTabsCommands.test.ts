import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { SignInPageRefusedError, openCustomTab } from './customTabsCommands';

afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VITE_AUTHENTIK_URL', 'https://idp.example');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

/** THE WEBVIEW IS GRANTED `open_custom_tab`: only the identity provider's https pages may reach it. */
describe('openCustomTab', () => {
  it('opens an identity provider page and reads the outcome', async () => {
    invoke.mockResolvedValue({ outcome: 'handedOff' });
    await expect(openCustomTab('https://idp.example/application/o/authorize/?a=b')).resolves.toBe(
      'handedOff'
    );
    expect(invoke).toHaveBeenCalledWith('plugin:customtabs|open_custom_tab', {
      url: 'https://idp.example/application/o/authorize/?a=b',
    });
  });

  it.each([
    'https://evil.example/phish',
    'http://miconnect.emse.fr/application/o/authorize/',
    'https://lydia-app.com/collect/payment/abc',
    'javascript:alert(1)',
  ])('refuses %s with a typed error, logged, without calling the plugin', async (url) => {
    await expect(openCustomTab(url)).rejects.toBeInstanceOf(SignInPageRefusedError);
    expect(invoke).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});
