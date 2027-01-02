import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OIDC_MOBILE_HTTPS_REDIRECT_URI, OIDC_MOBILE_REDIRECT_URI } from './appSiteAssociation';
import { choosesHttpsSignInCallback, nativeHttpsCallback } from './signInCallback';

const platform = vi.hoisted(() => vi.fn(() => 'ios'));
vi.mock('@tauri-apps/plugin-os', () => ({ platform, version: () => '18.0' }));

const base = { served: true, devBuild: true, os: 'android', osVersion: '14' };

describe('which return a phone sign-in asks for', () => {
  it.each([
    [{}, true],
    [{ served: false }, false],
    [{ devBuild: false }, false],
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

  it('tells only the iOS session about the https return', () => {
    expect(nativeHttpsCallback(OIDC_MOBILE_HTTPS_REDIRECT_URI)).toBe(
      OIDC_MOBILE_HTTPS_REDIRECT_URI
    );
    expect(nativeHttpsCallback(OIDC_MOBILE_REDIRECT_URI)).toBeUndefined();
    platform.mockReturnValueOnce('android');
    expect(nativeHttpsCallback(OIDC_MOBILE_HTTPS_REDIRECT_URI)).toBeUndefined();
  });

  it('the dev provider accepts the https return a dev build sends', () => {
    const blueprint = readFileSync(
      resolve(__dirname, '../../../../infrastructure/authentik/blueprints/50-providers.yaml'),
      'utf8'
    );
    const dev = blueprint.slice(
      blueprint.indexOf('name: "miconnect-canari-dev"'),
      blueprint.indexOf('name: "miconnect-canari-local"')
    );
    expect(dev).toContain(`url: "${OIDC_MOBILE_HTTPS_REDIRECT_URI}"`);
  });
});
