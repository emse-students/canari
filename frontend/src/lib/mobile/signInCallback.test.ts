import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OIDC_MOBILE_HTTPS_REDIRECT_URI, OIDC_MOBILE_REDIRECT_URI } from './appSiteAssociation';
import {
  HTTPS_SIGN_IN_PROVIDER_CLIENT_ID,
  choosesHttpsSignInCallback,
  nativeHttpsCallback,
  usesHttpsSignInCallback,
} from './signInCallback';

const platform = vi.hoisted(() => vi.fn(() => 'ios'));
vi.mock('@tauri-apps/plugin-os', () => ({ platform, version: () => '18.0' }));

const base = {
  served: true,
  verifiedBuild: true,
  providerClientId: HTTPS_SIGN_IN_PROVIDER_CLIENT_ID,
  os: 'android',
  osVersion: '14',
};

describe('which return a phone sign-in asks for', () => {
  it.each([
    [{}, true],
    [{ served: false }, false],
    [{ verifiedBuild: false }, false],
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
    afterEach(() => {
      vi.unstubAllEnvs();
      platform.mockClear();
    });

    /** A verified pre-release build against the dev provider, on the iPhone the mock names. */
    function verifiedDevBuild(): void {
      vi.stubEnv('VITE_APP_LINK_VERIFIED_BUILD', 'true');
      vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', HTTPS_SIGN_IN_PROVIDER_CLIENT_ID);
      vi.spyOn(console, 'info').mockImplementation(() => {});
    }

    it('keeps the custom scheme while the switch is off, without reading the platform', () => {
      verifiedDevBuild();
      expect(usesHttpsSignInCallback()).toBe(false);
      expect(platform).not.toHaveBeenCalled();
    });

    it('reads the build and the provider from the environment', () => {
      verifiedDevBuild();
      expect(usesHttpsSignInCallback(true)).toBe(true);
      vi.stubEnv('VITE_APP_LINK_VERIFIED_BUILD', '');
      expect(usesHttpsSignInCallback(true)).toBe(false);
      vi.stubEnv('VITE_APP_LINK_VERIFIED_BUILD', 'true');
      vi.stubEnv('VITE_AUTHENTIK_CLIENT_ID', 'local-client');
      expect(usesHttpsSignInCallback(true)).toBe(false);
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
