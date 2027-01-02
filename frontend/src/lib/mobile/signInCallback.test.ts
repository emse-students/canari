import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OIDC_MOBILE_HTTPS_REDIRECT_URI, OIDC_MOBILE_REDIRECT_URI } from './appSiteAssociation';
import {
  HTTPS_SIGN_IN_PROVIDER_CLIENT_ID,
  choosesHttpsSignInCallback,
  nativeHttpsCallback,
  usesHttpsSignInCallback,
} from './signInCallback';

const platform = vi.hoisted(() => vi.fn(() => 'ios'));
vi.mock('@tauri-apps/plugin-os', () => ({ platform, version: () => '18.0' }));
const invoke = vi.hoisted(() => vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const base = {
  served: true,
  hostVerification: 'verified' as const,
  providerClientId: HTTPS_SIGN_IN_PROVIDER_CLIENT_ID,
  os: 'android',
  osVersion: '14',
};

describe('which return a phone sign-in asks for', () => {
  it.each([
    [{}, true],
    [{ served: false }, false],
    [{ hostVerification: 'unverified' as const }, false],
    [{ hostVerification: 'unknown' as const }, false],
    [{ os: 'ios', osVersion: '18', hostVerification: 'unknown' as const }, true],
    [{ providerClientId: 'local-client' }, false],
    [{ providerClientId: '' }, false],
    [{ os: 'ios', osVersion: '17.4' }, true],
    [{ os: 'ios', osVersion: '18' }, true],
    [{ os: 'ios', osVersion: '17.3.1' }, false],
    [{ os: 'ios', osVersion: '16.7' }, false],
    [{ os: 'ios', osVersion: '' }, false],
    [{ os: 'windows' }, false],
  ])('%o -> %s', (facts, expected) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(choosesHttpsSignInCallback({ ...base, ...facts })).toBe(expected);
  });

  describe('on this device', () => {
    beforeEach(() => {
      vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', HTTPS_SIGN_IN_PROVIDER_CLIENT_ID);
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      platform.mockReset().mockReturnValue('ios');
      invoke.mockReset();
    });

    it('keeps the custom scheme while the switch is off, without reading the platform', async () => {
      await expect(usesHttpsSignInCallback()).resolves.toBe(false);
      expect(platform).not.toHaveBeenCalled();
    });

    it.each([
      ['verified', true],
      ['unverified', false],
      ['unknown', false],
      ['selected', false],
    ])('asks Android about the sign-in host: %s -> %s', async (state, expected) => {
      platform.mockReturnValue('android');
      invoke.mockResolvedValue({ state, reason: 'r' });
      await expect(usesHttpsSignInCallback(true)).resolves.toBe(expected);
      expect(invoke).toHaveBeenCalledWith('plugin:customtabs|sign_in_link_state', {
        host: new URL(OIDC_MOBILE_HTTPS_REDIRECT_URI).host,
      });
    });

    it('keeps the custom scheme when the command fails', async () => {
      platform.mockReturnValue('android');
      invoke.mockRejectedValue(new Error('no such command'));
      await expect(usesHttpsSignInCallback(true)).resolves.toBe(false);
      expect(console.error).toHaveBeenCalled();
    });

    it('does not ask on iOS, and refuses another provider', async () => {
      await expect(usesHttpsSignInCallback(true)).resolves.toBe(true);
      vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'local-client');
      await expect(usesHttpsSignInCallback(true)).resolves.toBe(false);
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  it('tells only the iOS session about the https return', () => {
    expect(nativeHttpsCallback(OIDC_MOBILE_HTTPS_REDIRECT_URI)).toBe(
      OIDC_MOBILE_HTTPS_REDIRECT_URI
    );
    expect(nativeHttpsCallback(OIDC_MOBILE_REDIRECT_URI)).toBeUndefined();
    platform.mockReturnValueOnce('android');
    expect(nativeHttpsCallback(OIDC_MOBILE_HTTPS_REDIRECT_URI)).toBeUndefined();
  });

  it('the one provider that accepts the https return is the one the build is matched against', () => {
    const blueprint = readFileSync(
      resolve(__dirname, '../../../../infrastructure/authentik/blueprints/50-providers.yaml'),
      'utf8'
    );
    const dev = blueprint.slice(
      blueprint.indexOf('name: "miconnect-canari-dev"'),
      blueprint.indexOf('name: "miconnect-canari-local"')
    );
    expect(dev).toContain(`url: "${OIDC_MOBILE_HTTPS_REDIRECT_URI}"`);
    expect(dev).toContain(`client_id: "${HTTPS_SIGN_IN_PROVIDER_CLIENT_ID}"`);
  });
});
